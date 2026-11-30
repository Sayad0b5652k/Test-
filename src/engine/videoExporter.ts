import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import {
  AspectRatio,
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import {
  getCanvasDimensions,
  preloadSceneImages,
  renderSceneFrame,
} from './canvasRenderer';
import { getDocumentaryAmbientLoop, getSfxBuffer } from '../audio/sfxEngine';

export type ExportQualityMode = 'safe_mobile' | 'desktop_mp4';

export interface ExportProgress {
  phase: 'preparing' | 'mixing_audio' | 'encoding_video' | 'finalizing';
  percent: number;
  currentFrame: number;
  totalFrames: number;
  method: 'mp4_webcodecs' | 'recorder_safe';
}

export interface ExportVideoOptions {
  project: StoryboardProject;
  sceneRange: { startIdx: number; endIdx: number };
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  qualityMode: ExportQualityMode;
  onProgress: (p: ExportProgress) => void;
  abortSignal?: AbortSignal;
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth < 860;
}

function getEffectiveSceneDuration(
  sceneDuration: number,
  audioAsset?: SceneAudioAsset
): number {
  if (audioAsset && audioAsset.durationSec > 0.4) {
    return Math.max(audioAsset.durationSec + 0.45, 2.5);
  }
  return Math.max(3, sceneDuration);
}

async function buildMasterAudioTrack(
  project: StoryboardProject,
  startIdx: number,
  endIdx: number,
  audioAssets: Record<string, SceneAudioAsset>,
  settings: StudioAudioSettings,
  sampleRate: number
): Promise<{
  masterBuffer: AudioBuffer;
  timeline: { startSec: number; durationSec: number }[];
  totalSec: number;
}> {
  const selectedScenes = project.scenes.slice(startIdx, endIdx + 1);

  const timeline: { startSec: number; durationSec: number }[] = [];
  let cursor = 0;
  for (const s of selectedScenes) {
    const asset = audioAssets[s.id];
    const dur = getEffectiveSceneDuration(s.durationSec, asset);
    timeline.push({ startSec: cursor, durationSec: dur });
    cursor += dur;
  }

  const totalSec = Math.max(1, cursor);
  const totalSamples = Math.ceil(totalSec * sampleRate);
  const offline = new OfflineAudioContext(2, totalSamples, sampleRate);

  selectedScenes.forEach((s, i) => {
    const asset = audioAssets[s.id];
    const voiceBuf = settings.voiceEnhanceEnabled
      ? asset?.enhancedBuffer || asset?.rawBuffer
      : asset?.rawBuffer || asset?.enhancedBuffer;

    if (voiceBuf) {
      const src = offline.createBufferSource();
      src.buffer = voiceBuf;
      const gain = offline.createGain();
      gain.gain.value = 1.0;
      src.connect(gain);
      gain.connect(offline.destination);
      src.start(timeline[i].startSec + 0.12);
    }
  });

  if (settings.sfxEnabled && settings.sfxVolume > 0.01) {
    const [popBuf, markerBuf, whooshBuf] = await Promise.all([
      getSfxBuffer('pop', sampleRate),
      getSfxBuffer('marker', sampleRate),
      getSfxBuffer('whoosh', sampleRate),
    ]);

    selectedScenes.forEach((s, i) => {
      const slot = timeline[i];
      const kindBuf =
        s.visualType === 'highlighter_quote' || s.visualType === 'news_clipping'
          ? markerBuf
          : s.visualType === 'comparison' || s.visualType === 'timeline' || s.visualType === 'split_dossier'
            ? whooshBuf
            : popBuf;

      const sfxSrc = offline.createBufferSource();
      sfxSrc.buffer = kindBuf;
      const sfxGain = offline.createGain();
      sfxGain.gain.value = settings.sfxVolume;
      sfxSrc.connect(sfxGain);
      sfxGain.connect(offline.destination);
      sfxSrc.start(slot.startSec + (s.visualType === 'highlighter_quote' ? slot.durationSec * 0.2 : 0.04));
    });
  }

  if (settings.ambientBedEnabled && settings.ambientVolume > 0.005) {
    const bgmSourceBuf = settings.customBgmBuffer || (await getDocumentaryAmbientLoop(sampleRate));
    const bgmGain = offline.createGain();
    const baseVol = settings.ambientVolume;
    const hasAnyVoice = selectedScenes.some((s) =>
      Boolean(audioAssets[s.id]?.rawBuffer || audioAssets[s.id]?.enhancedBuffer)
    );
    bgmGain.gain.setValueAtTime(hasAnyVoice ? baseVol * 0.42 : baseVol, 0);

    if (totalSec > 1.2) {
      bgmGain.gain.setValueAtTime(hasAnyVoice ? baseVol * 0.42 : baseVol, totalSec - 0.8);
      bgmGain.gain.linearRampToValueAtTime(0.001, totalSec);
    }

    const loopDur = bgmSourceBuf.duration;
    let bgmOffset = 0;
    while (bgmOffset < totalSec) {
      const seg = offline.createBufferSource();
      seg.buffer = bgmSourceBuf;
      seg.connect(bgmGain);
      const remaining = totalSec - bgmOffset;
      seg.start(bgmOffset, 0, Math.min(loopDur, remaining));
      bgmOffset += loopDur;
    }
    bgmGain.connect(offline.destination);
  }

  const masterBuffer = await offline.startRendering();
  return { masterBuffer, timeline, totalSec };
}

export function supportsWebCodecsMp4(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof AudioEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof AudioData !== 'undefined'
  );
}

async function canUseWebCodecsConfig(width: number, height: number, fps: number, sampleRate: number): Promise<boolean> {
  if (!supportsWebCodecsMp4()) return false;
  try {
    const vCheck = await VideoEncoder.isConfigSupported({
      codec: 'avc1.42001f',
      width,
      height,
      bitrate: 2_500_000,
      framerate: fps,
    });
    const aCheck = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: 2,
      bitrate: 128_000,
    });
    return Boolean(vCheck.supported && aCheck.supported);
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function exportProjectVideo(
  opts: ExportVideoOptions
): Promise<{ blob: Blob; ext: 'mp4' | 'webm' }> {
  const { project, sceneRange, audioAssets, settings, qualityMode, onProgress, abortSignal } = opts;
  const { startIdx, endIdx } = sceneRange;
  const selectedScenes = project.scenes.slice(startIdx, endIdx + 1);

  const isCompact = qualityMode === 'safe_mobile';
  const fps = isCompact ? 24 : 30;
  const sampleRate = isCompact ? 24000 : 44100;
  const dims = getCanvasDimensions(project.aspectRatio as AspectRatio, isCompact);

  onProgress({
    phase: 'preparing',
    percent: 2,
    currentFrame: 0,
    totalFrames: 1,
    method: qualityMode === 'desktop_mp4' ? 'mp4_webcodecs' : 'recorder_safe',
  });

  // Pre-decode any uploaded photos / news clippings so Canvas draws synchronously without memory thrash
  await preloadSceneImages(selectedScenes);

  onProgress({
    phase: 'mixing_audio',
    percent: 5,
    currentFrame: 0,
    totalFrames: 1,
    method: qualityMode === 'desktop_mp4' ? 'mp4_webcodecs' : 'recorder_safe',
  });

  const { masterBuffer, timeline, totalSec } = await buildMasterAudioTrack(
    project,
    startIdx,
    endIdx,
    audioAssets,
    settings,
    sampleRate
  );

  const totalFrames = Math.max(1, Math.ceil(totalSec * fps));
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not initialize rendering canvas.');

  // Only use WebCodecs MP4 when explicitly in desktop_mp4 mode AND hardware codec check passes.
  // On mobile WebViews, MediaRecorder uses native OS pipeline safely without GPU OOM tab crashes!
  const useWebCodecs =
    qualityMode === 'desktop_mp4' && (await canUseWebCodecsConfig(dims.width, dims.height, fps, sampleRate));

  if (useWebCodecs) {
    try {
      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        video: {
          codec: 'avc',
          width: dims.width,
          height: dims.height,
        },
        audio: {
          codec: 'aac',
          sampleRate: masterBuffer.sampleRate,
          numberOfChannels: 2,
        },
        fastStart: 'in-memory',
      });

      let encodeError: Error | null = null;
      const videoEncoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (e) => {
          encodeError = e instanceof Error ? e : new Error('Video encoder failure');
        },
      });

      videoEncoder.configure({
        codec: 'avc1.42001f',
        width: dims.width,
        height: dims.height,
        bitrate: dims.width > 1000 ? 3_400_000 : 2_400_000,
        framerate: fps,
      });

      const audioEncoder = new AudioEncoder({
        output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        error: (e) => {
          encodeError = e instanceof Error ? e : new Error('Audio encoder failure');
        },
      });

      audioEncoder.configure({
        codec: 'mp4a.40.2',
        sampleRate: masterBuffer.sampleRate,
        numberOfChannels: 2,
        bitrate: 128_000,
      });

      const sr = masterBuffer.sampleRate;
      const left = masterBuffer.getChannelData(0);
      const right = masterBuffer.numberOfChannels > 1 ? masterBuffer.getChannelData(1) : left;
      const chunkFrames = 1024;
      for (let offset = 0; offset < masterBuffer.length; offset += chunkFrames) {
        const count = Math.min(chunkFrames, masterBuffer.length - offset);
        const planar = new Float32Array(count * 2);
        planar.set(left.subarray(offset, offset + count), 0);
        planar.set(right.subarray(offset, offset + count), count);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: sr,
          numberOfFrames: count,
          numberOfChannels: 2,
          timestamp: Math.round((offset / sr) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
      }

      let activeSlotIdx = 0;
      for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
        if (abortSignal?.aborted) {
          videoEncoder.close();
          audioEncoder.close();
          throw new Error('Export cancelled.');
        }
        if (encodeError) throw encodeError;

        // Strict GPU memory backpressure — never allow more than 2 frames queued
        while (videoEncoder.encodeQueueSize >= 2) {
          await sleep(16);
        }

        const tSec = frameIdx / fps;
        while (
          activeSlotIdx < timeline.length - 1 &&
          tSec >= timeline[activeSlotIdx].startSec + timeline[activeSlotIdx].durationSec
        ) {
          activeSlotIdx++;
        }

        const slot = timeline[activeSlotIdx];
        const sceneProgress = Math.max(
          0,
          Math.min(1, (tSec - slot.startSec) / Math.max(0.1, slot.durationSec))
        );

        renderSceneFrame(ctx, {
          scene: selectedScenes[activeSlotIdx],
          sceneIndex: startIdx + activeSlotIdx,
          totalScenes: project.scenes.length,
          progress: sceneProgress,
          visualStyle: project.visualStyle,
          aspectRatio: project.aspectRatio,
          showCaptions: settings.showCaptions,
          showSourceTags: settings.showSourceTags,
          showHandInWhiteboard: settings.showHandInWhiteboard,
          projectTitle: project.title,
        });

        const videoFrame = new VideoFrame(canvas, {
          timestamp: Math.round(tSec * 1_000_000),
          duration: Math.round((1 / fps) * 1_000_000),
        });
        videoEncoder.encode(videoFrame, { keyFrame: frameIdx % (fps * 2) === 0 });
        videoFrame.close();

        if (frameIdx % 2 === 0) {
          onProgress({
            phase: 'encoding_video',
            percent: Math.min(94, Math.round(8 + (frameIdx / totalFrames) * 86)),
            currentFrame: frameIdx + 1,
            totalFrames,
            method: 'mp4_webcodecs',
          });
          await sleep(3);
        }
      }

      onProgress({
        phase: 'finalizing',
        percent: 96,
        currentFrame: totalFrames,
        totalFrames,
        method: 'mp4_webcodecs',
      });

      await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
      videoEncoder.close();
      audioEncoder.close();
      muxer.finalize();

      const { buffer } = target;
      return { blob: new Blob([buffer], { type: 'video/mp4' }), ext: 'mp4' };
    } catch (webCodecsErr) {
      if (abortSignal?.aborted) throw webCodecsErr;
      console.warn('WebCodecs failed, falling back safely to MediaRecorder:', webCodecsErr);
    }
  }

  // Safe Low-Memory Hardware-Backed MediaRecorder Pipeline (Crash-free on Mobile WebView)
  return new Promise<{ blob: Blob; ext: 'mp4' | 'webm' }>((resolve, reject) => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const actx = new AudioCtx({ sampleRate: masterBuffer.sampleRate });
    actx.resume().catch(() => {});

    const dest = actx.createMediaStreamDestination();
    const masterSrc = actx.createBufferSource();
    masterSrc.buffer = masterBuffer;
    masterSrc.connect(dest);

    // Draw initial frame before captureStream starts
    renderSceneFrame(ctx, {
      scene: selectedScenes[0],
      sceneIndex: startIdx,
      totalScenes: project.scenes.length,
      progress: 0,
      visualStyle: project.visualStyle,
      aspectRatio: project.aspectRatio,
      showCaptions: settings.showCaptions,
      showSourceTags: settings.showSourceTags,
      showHandInWhiteboard: settings.showHandInWhiteboard,
      projectTitle: project.title,
    });

    const canvasStream = canvas.captureStream(fps);
    const combinedStream = new MediaStream([
      ...canvasStream.getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);

    const candidateMimes = [
      { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' as const },
      { mime: 'video/mp4', ext: 'mp4' as const },
      { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' as const },
      { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' as const },
      { mime: 'video/webm', ext: 'webm' as const },
    ];

    const picked = candidateMimes.find(
      (c) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mime)
    ) || { mime: 'video/webm', ext: 'webm' as const };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(combinedStream, {
        mimeType: picked.mime,
        videoBitsPerSecond: isCompact ? 1_800_000 : 2_800_000,
      });
    } catch {
      recorder = new MediaRecorder(combinedStream);
    }

    const chunks: BlobPart[] = [];
    let finished = false;
    let intervalId = 0;

    const cleanup = () => {
      if (intervalId) window.clearInterval(intervalId);
      canvasStream.getTracks().forEach((t) => t.stop());
      dest.stream.getTracks().forEach((t) => t.stop());
      actx.close().catch(() => {});
    };

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    recorder.onstop = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve({ blob: new Blob(chunks, { type: picked.mime }), ext: picked.ext });
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('Device video recorder failed. Try exporting a smaller Part (5 scenes).'));
    };

    recorder.start(500);
    masterSrc.start();
    const startMs = performance.now();

    intervalId = window.setInterval(() => {
      if (abortSignal?.aborted) {
        if (!finished) {
          finished = true;
          try {
            masterSrc.stop();
          } catch {
            // ignore
          }
          if (recorder.state !== 'inactive') recorder.stop();
          cleanup();
          reject(new Error('Export cancelled.'));
        }
        return;
      }

      const elapsedSec = (performance.now() - startMs) / 1000;
      if (elapsedSec >= totalSec) {
        window.clearInterval(intervalId);
        intervalId = 0;
        onProgress({
          phase: 'finalizing',
          percent: 98,
          currentFrame: totalFrames,
          totalFrames,
          method: 'recorder_safe',
        });
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }

      let slotIdx = 0;
      while (
        slotIdx < timeline.length - 1 &&
        elapsedSec >= timeline[slotIdx].startSec + timeline[slotIdx].durationSec
      ) {
        slotIdx++;
      }
      const slot = timeline[slotIdx];
      const sceneProgress = Math.max(
        0,
        Math.min(1, (elapsedSec - slot.startSec) / Math.max(0.1, slot.durationSec))
      );

      renderSceneFrame(ctx, {
        scene: selectedScenes[slotIdx],
        sceneIndex: startIdx + slotIdx,
        totalScenes: project.scenes.length,
        progress: sceneProgress,
        visualStyle: project.visualStyle,
        aspectRatio: project.aspectRatio,
        showCaptions: settings.showCaptions,
        showSourceTags: settings.showSourceTags,
        showHandInWhiteboard: settings.showHandInWhiteboard,
        projectTitle: project.title,
      });

      const frameEst = Math.min(totalFrames, Math.floor(elapsedSec * fps));
      onProgress({
        phase: 'encoding_video',
        percent: Math.min(95, Math.round(6 + (elapsedSec / totalSec) * 89)),
        currentFrame: frameEst,
        totalFrames,
        method: 'recorder_safe',
      });
    }, Math.round(1000 / fps));
  });
}

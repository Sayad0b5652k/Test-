import {
  ArrayBufferTarget,
  FileSystemWritableFileStreamTarget,
  Muxer,
} from 'mp4-muxer';
import {
  AspectRatio,
  ExportResolution,
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import {
  getCanvasDimensions,
  preloadSceneImages,
  renderSceneFrame,
} from './canvasRenderer';
import { getDocumentaryAmbientLoop, getSfxBuffer, sfxKindForScene } from '../audio/sfxEngine';

export type ExportQualityMode = 'cloud_mp4' | 'browser_mp4' | 'safe_mobile';

export interface ExportCapabilities {
  cloudFfmpeg: boolean;
  maxResolution: ExportResolution;
}

export interface ExportProgress {
  phase: 'preparing' | 'mixing_audio' | 'uploading' | 'encoding_video' | 'finalizing';
  percent: number;
  currentFrame: number;
  totalFrames: number;
  method: 'cloud_ffmpeg' | 'mp4_webcodecs' | 'recorder_safe';
  detail?: string;
  etaSec?: number;
}

export interface ExportResult {
  downloadUrl: string;
  serverDownloadUrl?: string;
  previewUrl: string;
  blob?: Blob;
  sizeBytes: number;
  ext: 'mp4' | 'webm';
  methodUsed: 'cloud_ffmpeg' | 'mp4_webcodecs' | 'recorder_safe';
  isObjectUrl: boolean;
}

export interface ExportVideoOptions {
  project: StoryboardProject;
  sceneRange: { startIdx: number; endIdx: number };
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  qualityMode: ExportQualityMode;
  resolution?: ExportResolution;
  downloadFilename?: string;
  onProgress: (p: ExportProgress) => void;
  abortSignal?: AbortSignal;
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth < 860;
}

export async function fetchExportCapabilities(): Promise<ExportCapabilities> {
  try {
    const res = await fetch('/api/export/capabilities', {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { cloudFfmpeg: false, maxResolution: '1080p' };
    const data = (await res.json()) as Partial<ExportCapabilities>;
    return {
      cloudFfmpeg: Boolean(data.cloudFfmpeg),
      maxResolution:
        data.maxResolution === '2160p' || data.maxResolution === '720p'
          ? data.maxResolution
          : '1080p',
    };
  } catch {
    return { cloudFfmpeg: false, maxResolution: '1080p' };
  }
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
      const kind = sfxKindForScene(s.visualType);
      const kindBuf = kind === 'marker' ? markerBuf : kind === 'whoosh' ? whooshBuf : popBuf;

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

function encodeAudioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = 2;
  const sampleRate = buffer.sampleRate;
  const bytesPerSample = 2;
  const frameCount = buffer.length;
  const dataBytes = frameCount * numChannels * bytesPerSample;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  let byteOffset = 44;
  for (let i = 0; i < frameCount; i++) {
    const l = Math.max(-1, Math.min(1, ch0[i]));
    const r = Math.max(-1, Math.min(1, ch1[i]));
    view.setInt16(byteOffset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(byteOffset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    byteOffset += 4;
  }

  return out;
}

/**
 * Compresses the mastered AudioBuffer (~30 MB raw WAV for a 169s video) down to ~2.5 MB AAC M4A
 * using WebCodecs + mp4-muxer, or gzipped WAV when AudioEncoder is unavailable.
 */
async function encodeAudioBufferToCompressedUpload(
  buffer: AudioBuffer
): Promise<{ body: ArrayBuffer; formatLabel: string }> {
  if (typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    try {
      const check = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: buffer.sampleRate,
        numberOfChannels: 2,
        bitrate: 128_000,
      });
      if (check.supported) {
        const target = new ArrayBufferTarget();
        const muxer = new Muxer({
          target,
          audio: {
            codec: 'aac',
            sampleRate: buffer.sampleRate,
            numberOfChannels: 2,
          },
          fastStart: 'in-memory',
        });

        let encErr: Error | null = null;
        const encoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (e) => {
            encErr = e instanceof Error ? e : new Error('AAC encode failure');
          },
        });
        encoder.configure({
          codec: 'mp4a.40.2',
          sampleRate: buffer.sampleRate,
          numberOfChannels: 2,
          bitrate: 128_000,
        });

        const sr = buffer.sampleRate;
        const left = buffer.getChannelData(0);
        const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
        const chunkFrames = 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkFrames) {
          if (encErr) throw encErr;
          const count = Math.min(chunkFrames, buffer.length - offset);
          const planar = new Float32Array(count * 2);
          planar.set(left.subarray(offset, offset + count), 0);
          planar.set(right.subarray(offset, offset + count), count);
          const ad = new AudioData({
            format: 'f32-planar',
            sampleRate: sr,
            numberOfFrames: count,
            numberOfChannels: 2,
            timestamp: Math.round((offset / sr) * 1_000_000),
            data: planar,
          });
          encoder.encode(ad);
          ad.close();
        }
        await encoder.flush();
        if (encErr) throw encErr;
        muxer.finalize();
        if (encoder.state !== 'closed') encoder.close();
        if (target.buffer.byteLength > 128) {
          return { body: target.buffer, formatLabel: 'AAC audio' };
        }
      }
    } catch {
      // Fall through cleanly to gzipped WAV or raw WAV
    }
  }

  const wavBuf = encodeAudioBufferToWav(buffer);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const gzStream = new Blob([wavBuf]).stream().pipeThrough(new CompressionStream('gzip'));
      const gzBuf = await new Response(gzStream).arrayBuffer();
      if (gzBuf.byteLength > 64 && gzBuf.byteLength < wavBuf.byteLength) {
        return { body: gzBuf, formatLabel: 'compressed WAV' };
      }
    } catch {
      // ignore gzip failure
    }
  }

  return { body: wavBuf, formatLabel: 'WAV audio' };
}

/** Downscales large embedded data-URL photos before uploading JSON over mobile 4G. */
async function shrinkImageDataUrlForCloud(dataUrl: string, maxSide: number): Promise<string> {
  if (!dataUrl.startsWith('data:image/') || dataUrl.length < 220_000) return dataUrl;
  const isPng = dataUrl.startsWith('data:image/png');
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const largest = Math.max(w, h);
        if (largest <= maxSide && dataUrl.length < 480_000) {
          resolve(dataUrl);
          return;
        }
        const scale = largest > maxSide ? maxSide / largest : 1;
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const c = document.createElement('canvas');
        c.width = tw;
        c.height = th;
        const cx = c.getContext('2d');
        if (!cx) {
          resolve(dataUrl);
          return;
        }
        cx.drawImage(img, 0, 0, tw, th);
        const compressed = c.toDataURL(isPng ? 'image/webp' : 'image/jpeg', 0.85);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function prepareSlimProjectForCloud(
  project: StoryboardProject,
  startIdx: number,
  endIdx: number,
  targetMaxSide: number
): Promise<StoryboardProject> {
  const scenes = await Promise.all(
    project.scenes.map(async (sc, idx) => {
      if (idx < startIdx || idx > endIdx) {
        return { ...sc, imageDataUrl: undefined };
      }
      if (!sc.imageDataUrl) return sc;
      const slimImg = await shrinkImageDataUrlForCloud(sc.imageDataUrl, targetMaxSide);
      return slimImg === sc.imageDataUrl ? sc : { ...sc, imageDataUrl: slimImg };
    })
  );
  return {
    ...project,
    scenes,
    thumbnail: { ...project.thumbnail, imageDataUrl: undefined },
  };
}

export function supportsWebCodecsMp4(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof AudioEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof AudioData !== 'undefined'
  );
}

function getBitrateForResolution(res: ExportResolution): number {
  if (res === '2160p') return 18_000_000;
  if (res === '1080p') return 7_500_000;
  return 3_800_000;
}

async function pickSupportedVideoConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
  sampleRate: number
): Promise<VideoEncoderConfig | null> {
  if (!supportsWebCodecsMp4()) return null;

  try {
    const aCheck = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: 2,
      bitrate: 160_000,
    });
    if (!aCheck.supported) return null;
  } catch {
    return null;
  }

  const maxSide = Math.max(width, height);
  const codecs =
    maxSide >= 2160
      ? ['avc1.640033', 'avc1.4d0033', 'avc1.420033', 'avc1.640032', 'avc1.4d0032']
      : maxSide >= 1080
        ? ['avc1.64002a', 'avc1.4d002a', 'avc1.42002a', 'avc1.640028', 'avc1.4d0028']
        : ['avc1.64001f', 'avc1.4d001f', 'avc1.42001f'];

  for (const hw of ['prefer-hardware', 'no-preference'] as const) {
    for (const codec of codecs) {
      try {
        const cfg: VideoEncoderConfig = {
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          hardwareAcceleration: hw,
        };
        const check = await VideoEncoder.isConfigSupported(cfg);
        if (check.supported) {
          return cfg;
        }
      } catch {
        // try next codec profile/level
      }
    }
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runCloudServerExport(opts: {
  project: StoryboardProject;
  sceneRange: { startIdx: number; endIdx: number };
  timeline: { startSec: number; durationSec: number }[];
  masterBuffer: AudioBuffer;
  resolution: ExportResolution;
  settings: StudioAudioSettings;
  downloadFilename?: string;
  onProgress: (p: ExportProgress) => void;
  abortSignal?: AbortSignal;
}): Promise<ExportResult> {
  const {
    project,
    sceneRange,
    timeline,
    masterBuffer,
    resolution,
    settings,
    downloadFilename,
    onProgress,
    abortSignal,
  } = opts;

  const fps = 24;
  const timelineDurations = timeline.map((t) => t.durationSec);
  const targetDims = getCanvasDimensions(project.aspectRatio as AspectRatio, resolution);

  onProgress({
    phase: 'uploading',
    percent: 7,
    currentFrame: 0,
    totalFrames: 1,
    method: 'cloud_ffmpeg',
    detail: 'Optimizing scene images for upload...',
  });

  const slimProject = await prepareSlimProjectForCloud(
    project,
    sceneRange.startIdx,
    sceneRange.endIdx,
    Math.max(targetDims.width, targetDims.height)
  );

  onProgress({
    phase: 'uploading',
    percent: 9,
    currentFrame: 0,
    totalFrames: 1,
    method: 'cloud_ffmpeg',
    detail: 'Connecting to cloud renderer...',
  });

  const initRes = await fetch('/api/export/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: abortSignal,
    body: JSON.stringify({
      project: slimProject,
      sceneRange,
      timelineDurations,
      resolution,
      fps,
      settings: {
        showCaptions: settings.showCaptions,
        showSourceTags: settings.showSourceTags,
        showHandInWhiteboard: settings.showHandInWhiteboard,
      },
    }),
  });

  const initData = (await initRes.json().catch(() => ({}))) as {
    jobId?: string;
    totalFrames?: number;
    error?: string;
  };
  if (!initRes.ok || !initData.jobId) {
    throw new Error(initData.error || `Cloud export init failed (${initRes.status}).`);
  }

  const jobId = initData.jobId;
  const totalFrames = initData.totalFrames || 1;

  const abortListener = () => {
    fetch(`/api/export/cancel/${encodeURIComponent(jobId)}`, { method: 'POST' }).catch(() => {});
  };
  abortSignal?.addEventListener('abort', abortListener, { once: true });

  try {
    onProgress({
      phase: 'uploading',
      percent: 11,
      currentFrame: 0,
      totalFrames,
      method: 'cloud_ffmpeg',
      detail: 'Compressing audio for fast 4G upload...',
    });

    const { body: compressedAudio, formatLabel } =
      await encodeAudioBufferToCompressedUpload(masterBuffer);
    const audioUploadMb = (compressedAudio.byteLength / (1024 * 1024)).toFixed(2);

    onProgress({
      phase: 'uploading',
      percent: 13,
      currentFrame: 0,
      totalFrames,
      method: 'cloud_ffmpeg',
      detail: `Uploading ${audioUploadMb} MB ${formatLabel}...`,
    });

    const audioRes = await fetch(`/api/export/upload-audio/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      signal: abortSignal,
      body: compressedAudio,
    });
    if (!audioRes.ok) {
      const errData = (await audioRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'Could not upload mastered audio to server.');
    }

    onProgress({
      phase: 'encoding_video',
      percent: 15,
      currentFrame: 0,
      totalFrames,
      method: 'cloud_ffmpeg',
    });

    const startRes = await fetch(`/api/export/start/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      signal: abortSignal,
    });
    if (!startRes.ok) {
      const errData = (await startRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'Could not start cloud render job.');
    }

    while (true) {
      if (abortSignal?.aborted) {
        throw new Error('Export cancelled.');
      }
      await sleep(400);
      if (abortSignal?.aborted) {
        throw new Error('Export cancelled.');
      }

      const statusRes = await fetch(`/api/export/status/${encodeURIComponent(jobId)}`, {
        signal: abortSignal,
      });
      if (!statusRes.ok) {
        throw new Error(`Export status check failed (${statusRes.status}).`);
      }

      const st = (await statusRes.json()) as {
        status: string;
        percent: number;
        currentFrame: number;
        totalFrames: number;
        elapsedSec?: number;
        fileSizeBytes?: number;
        error?: string;
      };

      if (st.status === 'cancelled') {
        throw new Error('Export cancelled.');
      }
      if (st.status === 'error') {
        throw new Error(st.error || 'Server FFmpeg render failed.');
      }

      if (st.status === 'ready') {
        const safeName = downloadFilename ? `&name=${encodeURIComponent(downloadFilename)}` : '';
        const serverDownloadUrl = `/api/export/download/${encodeURIComponent(jobId)}?dl=1${safeName}`;
        const inlineUrl = `/api/export/download/${encodeURIComponent(jobId)}?inline=1${safeName}`;

        onProgress({
          phase: 'finalizing',
          percent: 97,
          currentFrame: st.totalFrames,
          totalFrames: st.totalFrames,
          method: 'cloud_ffmpeg',
          detail: 'Fetching rendered MP4 for phone save...',
        });

        let blob: Blob | undefined;
        let objectUrl = '';
        if ((st.fileSizeBytes || 0) <= 140 * 1024 * 1024) {
          try {
            const dlRes = await fetch(inlineUrl, { signal: abortSignal });
            if (dlRes.ok) {
              const rawBlob = await dlRes.blob();
              blob = new Blob([rawBlob], { type: 'video/mp4' });
              objectUrl = URL.createObjectURL(blob);
            }
          } catch {
            // Fall back cleanly to serverDownloadUrl
          }
        }

        onProgress({
          phase: 'finalizing',
          percent: 100,
          currentFrame: st.totalFrames,
          totalFrames: st.totalFrames,
          method: 'cloud_ffmpeg',
        });

        return {
          downloadUrl: objectUrl || serverDownloadUrl,
          serverDownloadUrl,
          previewUrl: objectUrl || inlineUrl,
          blob,
          sizeBytes: blob?.size || st.fileSizeBytes || 0,
          ext: 'mp4',
          methodUsed: 'cloud_ffmpeg',
          isObjectUrl: Boolean(objectUrl),
        };
      }

      let etaSec: number | undefined;
      if (
        st.status === 'rendering' &&
        st.currentFrame >= 24 &&
        st.elapsedSec &&
        st.elapsedSec > 0.8 &&
        st.totalFrames > st.currentFrame
      ) {
        const rate = st.currentFrame / st.elapsedSec;
        etaSec = Math.max(1, Math.round((st.totalFrames - st.currentFrame) / rate));
      }

      onProgress({
        phase: st.status === 'finalizing' ? 'finalizing' : 'encoding_video',
        percent: Math.max(15, Math.min(96, 14 + Math.round(st.percent * 0.82))),
        currentFrame: st.currentFrame || 0,
        totalFrames: st.totalFrames || totalFrames,
        method: 'cloud_ffmpeg',
        etaSec,
      });
    }
  } finally {
    abortSignal?.removeEventListener('abort', abortListener);
  }
}

async function runBrowserWebCodecsExport(opts: {
  project: StoryboardProject;
  sceneRange: { startIdx: number; endIdx: number };
  masterBuffer: AudioBuffer;
  timeline: { startSec: number; durationSec: number }[];
  totalSec: number;
  resolution: ExportResolution;
  settings: StudioAudioSettings;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  onProgress: (p: ExportProgress) => void;
  abortSignal?: AbortSignal;
}): Promise<ExportResult> {
  const {
    project,
    sceneRange,
    masterBuffer,
    timeline,
    totalSec,
    resolution,
    settings,
    canvas,
    ctx,
    onProgress,
    abortSignal,
  } = opts;
  const { startIdx, endIdx } = sceneRange;
  const selectedScenes = project.scenes.slice(startIdx, endIdx + 1);
  const fps = 24;
  const totalFrames = Math.max(1, Math.ceil(totalSec * fps));
  const dims = { width: canvas.width, height: canvas.height };
  const bitrate = getBitrateForResolution(resolution);

  const vConfig = await pickSupportedVideoConfig(
    dims.width,
    dims.height,
    fps,
    bitrate,
    masterBuffer.sampleRate
  );
  if (!vConfig) {
    throw new Error(`Device GPU does not support WebCodecs H.264 at ${resolution}.`);
  }

  const chunkFrames = 1024;
  const expectedAudioChunks = Math.ceil(masterBuffer.length / chunkFrames) + 16;

  // Use OPFS Disk Streaming whenever available so 1080p/2160p exports don't exhaust mobile RAM
  let opfsDir: FileSystemDirectoryHandle | null = null;
  let opfsHandle: FileSystemFileHandle | null = null;
  let opfsWritable: FileSystemWritableFileStream | null = null;
  const opfsFileName = `varnan-export-${Date.now()}.mp4`;

  let target: ArrayBufferTarget | FileSystemWritableFileStreamTarget;
  let fastStart:
    | 'in-memory'
    | { expectedVideoChunks: number; expectedAudioChunks: number };

  if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
    try {
      opfsDir = await navigator.storage.getDirectory();
      opfsHandle = await opfsDir.getFileHandle(opfsFileName, { create: true });
      if (typeof opfsHandle.createWritable === 'function') {
        opfsWritable = await opfsHandle.createWritable();
        target = new FileSystemWritableFileStreamTarget(opfsWritable, {
          chunkSize: 2 * 1024 * 1024,
        });
        fastStart = {
          expectedVideoChunks: totalFrames + 16,
          expectedAudioChunks,
        };
      } else {
        target = new ArrayBufferTarget();
        fastStart = 'in-memory';
        opfsHandle = null;
      }
    } catch {
      target = new ArrayBufferTarget();
      fastStart = 'in-memory';
      opfsWritable = null;
      opfsHandle = null;
    }
  } else {
    target = new ArrayBufferTarget();
    fastStart = 'in-memory';
  }

  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: dims.width,
      height: dims.height,
      frameRate: fps,
    },
    audio: {
      codec: 'aac',
      sampleRate: masterBuffer.sampleRate,
      numberOfChannels: 2,
    },
    fastStart,
  });

  let encodeError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      encodeError = e instanceof Error ? e : new Error('Video encoder failure');
    },
  });
  videoEncoder.configure(vConfig);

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
    bitrate: 160_000,
  });

  const sr = masterBuffer.sampleRate;
  const left = masterBuffer.getChannelData(0);
  const right = masterBuffer.numberOfChannels > 1 ? masterBuffer.getChannelData(1) : left;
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

  try {
    let activeSlotIdx = 0;
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (abortSignal?.aborted) {
        throw new Error('Export cancelled.');
      }
      if (encodeError) throw encodeError;

      while (videoEncoder.encodeQueueSize >= 3) {
        await sleep(8);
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
        visualTheme: project.visualTheme,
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

      if (frameIdx % 8 === 0 || frameIdx === totalFrames - 1) {
        onProgress({
          phase: 'encoding_video',
          percent: Math.min(94, Math.round(8 + (frameIdx / totalFrames) * 86)),
          currentFrame: frameIdx + 1,
          totalFrames,
          method: 'mp4_webcodecs',
        });
        await sleep(0);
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
    muxer.finalize();

    let outBlob: Blob;
    if (opfsWritable && opfsHandle) {
      await opfsWritable.close();
      opfsWritable = null;
      const diskFile = await opfsHandle.getFile();
      outBlob = diskFile;
    } else if (target instanceof ArrayBufferTarget) {
      outBlob = new Blob([target.buffer], { type: 'video/mp4' });
    } else {
      throw new Error('Unexpected muxer target.');
    }

    const url = URL.createObjectURL(outBlob);
    return {
      downloadUrl: url,
      previewUrl: url,
      blob: outBlob,
      sizeBytes: outBlob.size,
      ext: 'mp4',
      methodUsed: 'mp4_webcodecs',
      isObjectUrl: true,
    };
  } catch (err) {
    if (opfsWritable) {
      await opfsWritable.abort().catch(() => {});
    }
    if (opfsDir) {
      opfsDir.removeEntry(opfsFileName).catch(() => {});
    }
    throw err;
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
  }
}

export async function exportProjectVideo(
  opts: ExportVideoOptions
): Promise<ExportResult> {
  const {
    project,
    sceneRange,
    audioAssets,
    settings,
    qualityMode,
    resolution = '1080p',
    downloadFilename,
    onProgress,
    abortSignal,
  } = opts;
  const { startIdx, endIdx } = sceneRange;
  const selectedScenes = project.scenes.slice(startIdx, endIdx + 1);

  const initialMethod: ExportProgress['method'] =
    qualityMode === 'cloud_mp4'
      ? 'cloud_ffmpeg'
      : qualityMode === 'browser_mp4'
        ? 'mp4_webcodecs'
        : 'recorder_safe';

  onProgress({
    phase: 'preparing',
    percent: 2,
    currentFrame: 0,
    totalFrames: 1,
    method: initialMethod,
  });

  if (qualityMode !== 'cloud_mp4') {
    await preloadSceneImages(selectedScenes);
  }

  onProgress({
    phase: 'mixing_audio',
    percent: 5,
    currentFrame: 0,
    totalFrames: 1,
    method: initialMethod,
  });

  const sampleRate = qualityMode === 'safe_mobile' ? 24000 : 44100;
  const { masterBuffer, timeline, totalSec } = await buildMasterAudioTrack(
    project,
    startIdx,
    endIdx,
    audioAssets,
    settings,
    sampleRate
  );

  if (abortSignal?.aborted) {
    throw new Error('Export cancelled.');
  }

  // 1) Try Cloud FFmpeg Render first when selected
  if (qualityMode === 'cloud_mp4') {
    try {
      return await runCloudServerExport({
        project,
        sceneRange,
        timeline,
        masterBuffer,
        resolution,
        settings,
        downloadFilename,
        onProgress,
        abortSignal,
      });
    } catch (cloudErr) {
      if (abortSignal?.aborted || (cloudErr instanceof Error && cloudErr.message === 'Export cancelled.')) {
        throw cloudErr;
      }
      console.warn('Cloud FFmpeg unavailable/failed, trying Browser GPU WebCodecs:', cloudErr);
    }
  }

  // 2) Try Browser WebCodecs MP4 (Desktop + Mobile GPU + OPFS Disk Streaming)
  const effectiveDims =
    qualityMode === 'safe_mobile'
      ? getCanvasDimensions(project.aspectRatio as AspectRatio, '540p')
      : getCanvasDimensions(project.aspectRatio as AspectRatio, resolution);

  const canvas = document.createElement('canvas');
  canvas.width = effectiveDims.width;
  canvas.height = effectiveDims.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not initialize rendering canvas.');

  if (qualityMode !== 'safe_mobile') {
    try {
      return await runBrowserWebCodecsExport({
        project,
        sceneRange,
        masterBuffer,
        timeline,
        totalSec,
        resolution,
        settings,
        canvas,
        ctx,
        onProgress,
        abortSignal,
      });
    } catch (wcErr) {
      if (abortSignal?.aborted || (wcErr instanceof Error && wcErr.message === 'Export cancelled.')) {
        throw wcErr;
      }
      console.warn('WebCodecs export failed:', wcErr);

      // If Browser GPU mode failed (e.g. phone can't do 4K WebCodecs), try Cloud FFmpeg before MediaRecorder
      if (qualityMode === 'browser_mp4') {
        const caps = await fetchExportCapabilities();
        if (caps.cloudFfmpeg) {
          return await runCloudServerExport({
            project,
            sceneRange,
            timeline,
            masterBuffer,
            resolution,
            settings,
            downloadFilename,
            onProgress,
            abortSignal,
          });
        }
      }
    }
  }

  // 3) Fallback safe recorder pipeline (guaranteed completion even on legacy devices)
  const fallbackDims = getCanvasDimensions(project.aspectRatio as AspectRatio, '720p');
  canvas.width = fallbackDims.width;
  canvas.height = fallbackDims.height;
  const fps = 24;
  const totalFrames = Math.max(1, Math.ceil(totalSec * fps));

  return new Promise<ExportResult>((resolve, reject) => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const actx = new AudioCtx({ sampleRate: masterBuffer.sampleRate });
    actx.resume().catch(() => {});

    const dest = actx.createMediaStreamDestination();
    const masterSrc = actx.createBufferSource();
    masterSrc.buffer = masterBuffer;
    masterSrc.connect(dest);

    renderSceneFrame(ctx, {
      scene: selectedScenes[0],
      sceneIndex: startIdx,
      totalScenes: project.scenes.length,
      progress: 0,
      visualStyle: project.visualStyle,
      visualTheme: project.visualTheme,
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
        videoBitsPerSecond: 3_200_000,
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
      const blob = new Blob(chunks, { type: picked.mime });
      const url = URL.createObjectURL(blob);
      resolve({
        downloadUrl: url,
        previewUrl: url,
        blob,
        sizeBytes: blob.size,
        ext: picked.ext,
        methodUsed: 'recorder_safe',
        isObjectUrl: true,
      });
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('Device video recorder failed. Please switch to Cloud Server MP4.'));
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
        visualTheme: project.visualTheme,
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

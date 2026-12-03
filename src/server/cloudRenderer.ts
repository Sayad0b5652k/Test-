import fs from 'fs';
import path from 'path';
import { gunzipSync } from 'zlib';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import type {
  AspectRatio,
  ExportResolution,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import {
  getCanvasDimensions,
  renderSceneFrame,
  type DecodedRasterImage,
} from '../engine/canvasRenderer';

const EXPORT_ROOT_DIR = '/tmp/varnan-exports';
const FFMPEG_BIN = fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : 'ffmpeg';

let fontsRegistered = false;
function ensureFontsRegistered() {
  if (fontsRegistered) return;
  fontsRegistered = true;

  const tryRegister = (filePath: string, family: string) => {
    try {
      if (fs.existsSync(filePath)) {
        GlobalFonts.registerFromPath(filePath, family);
      }
    } catch {
      // ignore missing individual weight
    }
  };

  tryRegister('/usr/share/fonts/truetype/noto/NotoSerifDisplay-Bold.ttf', 'Fraunces');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSerifDisplay-Regular.ttf', 'Fraunces');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSerifDevanagari-Bold.ttf', 'Noto Serif Devanagari');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSerifDevanagari-Regular.ttf', 'Noto Serif Devanagari');

  tryRegister('/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf', 'Plus Jakarta Sans');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', 'Plus Jakarta Sans');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf', 'Noto Sans Devanagari');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf', 'Noto Sans Devanagari');

  tryRegister('/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-SemiBold.ttf', 'JetBrains Mono');
  tryRegister('/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf', 'JetBrains Mono');
  tryRegister('/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', 'JetBrains Mono');
}

export function isCloudRenderAvailable(): boolean {
  try {
    return fs.existsSync('/usr/bin/ffmpeg');
  } catch {
    return false;
  }
}

export interface CloudExportInitPayload {
  project: StoryboardProject;
  sceneRange: { startIdx: number; endIdx: number };
  timelineDurations: number[];
  resolution: ExportResolution;
  fps?: number;
  settings: Pick<
    StudioAudioSettings,
    'showCaptions' | 'showSourceTags' | 'showHandInWhiteboard'
  >;
}

export interface CloudExportJobState {
  id: string;
  dir: string;
  outPath: string;
  audioPath: string;
  audioFormat: 'wav' | 'm4a';
  filename: string;
  status: 'initialized' | 'rendering' | 'finalizing' | 'ready' | 'error' | 'cancelled';
  percent: number;
  currentFrame: number;
  totalFrames: number;
  resolution: ExportResolution;
  fps: number;
  error?: string;
  fileSizeBytes?: number;
  createdAt: number;
  startedAt?: number;
  updatedAt: number;
  payload: CloudExportInitPayload;
  ffmpegProc?: ChildProcessWithoutNullStreams;
}

const cloudJobs = new Map<string, CloudExportJobState>();

// Periodically delete finished/old export artifacts after 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 30 * 60_000;
  for (const [id, job] of cloudJobs) {
    if (job.updatedAt < cutoff && job.status !== 'rendering') {
      try {
        fs.rmSync(job.dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      cloudJobs.delete(id);
    }
  }
}, 120_000).unref();

export function initCloudRenderJob(payload: CloudExportInitPayload): CloudExportJobState {
  fs.mkdirSync(EXPORT_ROOT_DIR, { recursive: true });
  const id = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dir = path.join(EXPORT_ROOT_DIR, id);
  fs.mkdirSync(dir, { recursive: true });

  const slug =
    (payload.project.title || 'varnan-explainer')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 40) || 'varnan-explainer';

  const resolution: ExportResolution =
    payload.resolution === '2160p' || payload.resolution === '720p' ? payload.resolution : '1080p';
  const fps = 24;
  const totalSec = Math.max(
    1,
    payload.timelineDurations.reduce((a, b) => a + Math.max(0.5, Number(b) || 3), 0)
  );
  const totalFrames = Math.max(1, Math.ceil(totalSec * fps));

  const job: CloudExportJobState = {
    id,
    dir,
    outPath: path.join(dir, 'output.mp4'),
    audioPath: path.join(dir, 'audio.wav'),
    audioFormat: 'wav',
    filename: `${slug}-${resolution}.mp4`,
    status: 'initialized',
    percent: 2,
    currentFrame: 0,
    totalFrames,
    resolution,
    fps,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    payload: { ...payload, resolution, fps },
  };
  cloudJobs.set(id, job);
  return job;
}

export function attachCloudAudioBuffer(
  jobId: string,
  rawBuffer: Buffer
): { ok: boolean; format?: 'wav' | 'm4a' } {
  const job = cloudJobs.get(jobId);
  if (!job) return { ok: false };

  // Detect gzip-compressed WAV (magic bytes 1f 8b) or pre-encoded M4A/MP4 ('ftyp' at byte 4)
  if (rawBuffer.length >= 2 && rawBuffer[0] === 0x1f && rawBuffer[1] === 0x8b) {
    const decompressed = gunzipSync(rawBuffer);
    job.audioFormat = 'wav';
    job.audioPath = path.join(job.dir, 'audio.wav');
    fs.writeFileSync(job.audioPath, decompressed);
  } else if (
    rawBuffer.length >= 12 &&
    rawBuffer.subarray(4, 8).toString('ascii') === 'ftyp'
  ) {
    job.audioFormat = 'm4a';
    job.audioPath = path.join(job.dir, 'audio.m4a');
    fs.writeFileSync(job.audioPath, rawBuffer);
  } else {
    job.audioFormat = 'wav';
    job.audioPath = path.join(job.dir, 'audio.wav');
    fs.writeFileSync(job.audioPath, rawBuffer);
  }

  job.updatedAt = Date.now();
  return { ok: true, format: job.audioFormat };
}

export function getCloudRenderJob(jobId: string): CloudExportJobState | undefined {
  return cloudJobs.get(jobId);
}

export function cancelCloudRenderJob(jobId: string): void {
  const job = cloudJobs.get(jobId);
  if (!job) return;
  job.status = 'cancelled';
  job.updatedAt = Date.now();
  try {
    job.ffmpegProc?.kill('SIGKILL');
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      fs.rmSync(job.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    cloudJobs.delete(jobId);
  }, 1500);
}

async function preloadNodeSceneImages(
  scenes: StoryboardProject['scenes'],
  maxTargetSide = 1440
): Promise<Map<string, DecodedRasterImage>> {
  const loaded = new Map<string, DecodedRasterImage>();
  const allUrls = scenes.flatMap((sc) =>
    [sc.imageDataUrl, sc.backdropImageDataUrl, sc.secondaryImageDataUrl].filter(
      (u): u is string => Boolean(u)
    )
  );
  for (const src of allUrls) {
    if (!src || loaded.has(src)) continue;
    try {
      let buf: Buffer | null = null;
      const commaIdx = src.indexOf(',');
      if (src.startsWith('data:') && commaIdx !== -1) {
        buf = Buffer.from(src.slice(commaIdx + 1), 'base64');
      } else if (/^https?:\/\//i.test(src)) {
        const res = await fetch(src, { signal: AbortSignal.timeout(5000) });
        if (res.ok) buf = Buffer.from(await res.arrayBuffer());
      }
      if (buf && buf.length > 0) {
        const img = await loadImage(buf);
        const origW = img.width;
        const origH = img.height;
        const largest = Math.max(origW, origH);

        // Pre-scale oversized scene photos once so FFmpeg frame loops don't resample thousands of times
        if (largest > maxTargetSide && origW > 0 && origH > 0) {
          const scale = maxTargetSide / largest;
          const tw = Math.max(1, Math.round(origW * scale));
          const th = Math.max(1, Math.round(origH * scale));
          const scaledCanvas = createCanvas(tw, th);
          const sctx = scaledCanvas.getContext('2d');
          sctx.drawImage(img, 0, 0, tw, th);
          const raster = scaledCanvas as unknown as DecodedRasterImage;
          raster.naturalWidth = tw;
          raster.naturalHeight = th;
          loaded.set(src, raster);
        } else {
          const raster = img as unknown as DecodedRasterImage;
          if (typeof raster.naturalWidth !== 'number') {
            raster.naturalWidth = origW;
            raster.naturalHeight = origH;
          }
          loaded.set(src, raster);
        }
      }
    } catch {
      // skip invalid image cleanly
    }
  }
  return loaded;
}

export async function writeBufferSafe(
  stream: NodeJS.WritableStream & {
    destroyed?: boolean;
    writableEnded?: boolean;
    writable?: boolean;
  },
  chunk: Uint8Array | Buffer,
  shouldAbort: () => boolean
): Promise<boolean> {
  if (shouldAbort() || stream.destroyed || stream.writableEnded || stream.writable === false) {
    return false;
  }

  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      stream.removeListener('drain', onDrain);
      stream.removeListener('error', onError);
      stream.removeListener('close', onClose);
    };
    const finish = (ok: boolean, err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(ok);
    };
    const onDrain = () => finish(true);
    const onClose = () => finish(false);
    const onError = (err: NodeJS.ErrnoException) => {
      if (
        shouldAbort() ||
        err.code === 'EPIPE' ||
        err.code === 'ERR_STREAM_DESTROYED' ||
        err.code === 'ERR_STREAM_WRITE_AFTER_END' ||
        err.code === 'ECONNRESET'
      ) {
        finish(false);
      } else {
        finish(false, err);
      }
    };

    stream.once('error', onError);
    stream.once('close', onClose);

    try {
      const ok = stream.write(chunk);
      if (ok) {
        finish(true);
      } else {
        stream.once('drain', onDrain);
      }
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (
        shouldAbort() ||
        e.code === 'EPIPE' ||
        e.code === 'ERR_STREAM_DESTROYED' ||
        e.code === 'ERR_STREAM_WRITE_AFTER_END'
      ) {
        finish(false);
      } else {
        finish(false, e);
      }
    }
  });
}

export async function runCloudRenderJob(jobId: string): Promise<void> {
  const job = cloudJobs.get(jobId);
  if (!job || job.status === 'cancelled') return;

  ensureFontsRegistered();
  job.status = 'rendering';
  job.percent = 5;
  job.startedAt = Date.now();
  job.updatedAt = Date.now();

  const { project, sceneRange, timelineDurations, resolution, settings } = job.payload;
  const startIdx = Math.max(0, sceneRange.startIdx);
  const endIdx = Math.min(project.scenes.length - 1, sceneRange.endIdx);
  const selectedScenes = project.scenes.slice(startIdx, endIdx + 1);
  if (selectedScenes.length === 0) {
    job.status = 'error';
    job.error = 'No scenes selected for export.';
    return;
  }

  const fps = job.fps;
  const dims = getCanvasDimensions(project.aspectRatio as AspectRatio, resolution);
  const preloadedImages = await preloadNodeSceneImages(
    selectedScenes,
    Math.round(Math.max(dims.width, dims.height) * 1.1)
  );
  if ((job.status as string) === 'cancelled') return;

  const timeline: { startSec: number; durationSec: number }[] = [];
  let cursor = 0;
  for (let i = 0; i < selectedScenes.length; i++) {
    const dur = Math.max(0.5, Number(timelineDurations[i]) || selectedScenes[i].durationSec || 4);
    timeline.push({ startSec: cursor, durationSec: dur });
    cursor += dur;
  }
  const totalSec = Math.max(1, cursor);
  const totalFrames = Math.max(1, Math.ceil(totalSec * fps));
  job.totalFrames = totalFrames;

  const hasAudio = fs.existsSync(job.audioPath) && fs.statSync(job.audioPath).size > 44;
  const preset = 'ultrafast';
  const crf = resolution === '1080p' ? '19' : '20';

  const args: string[] = [
    '-y',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${dims.width}x${dims.height}`,
    '-r', String(fps),
    '-i', 'pipe:0',
  ];
  if (hasAudio) {
    args.push('-i', job.audioPath);
  }
  args.push(
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', crf,
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-threads', '0'
  );
  if (hasAudio) {
    if (job.audioFormat === 'm4a') {
      args.push('-c:a', 'copy', '-shortest');
    } else {
      args.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
    }
  }
  args.push(job.outPath);

  const ffmpeg = spawn(FFMPEG_BIN, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  job.ffmpegProc = ffmpeg;

  let stderrTail = '';
  let pipeExited = false;
  let pipeErrorMessage = '';

  // Attach error listeners to all child stdio streams so early exit / EPIPE never crashes Node
  ffmpeg.stdin.on('error', (err: NodeJS.ErrnoException) => {
    pipeExited = true;
    if (
      err.code !== 'EPIPE' &&
      err.code !== 'ERR_STREAM_DESTROYED' &&
      err.code !== 'ERR_STREAM_WRITE_AFTER_END' &&
      err.code !== 'ECONNRESET'
    ) {
      pipeErrorMessage = err.message || 'FFmpeg input stream error';
    }
  });
  ffmpeg.stdout.on('error', () => {
    // ignore stdout pipe error
  });
  ffmpeg.stderr.on('error', () => {
    // ignore stderr pipe error
  });
  ffmpeg.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-1800);
  });

  const ffmpegExitPromise = new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', (err) => {
      pipeExited = true;
      reject(err);
    });
    ffmpeg.on('close', (code) => {
      pipeExited = true;
      if (job.status === 'cancelled') {
        reject(new Error('Export cancelled.'));
      } else if (code === 0 && fs.existsSync(job.outPath)) {
        resolve();
      } else {
        const reason = pipeErrorMessage || stderrTail.slice(-260) || `exit code ${code}`;
        reject(new Error(`FFmpeg failed (code ${code}): ${reason}`));
      }
    });
  });

  try {
    const canvas = createCanvas(dims.width, dims.height);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;

    let activeSlotIdx = 0;
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if ((job.status as string) === 'cancelled' || pipeExited) break;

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
        preloadedImages,
      });

      const rgba = canvas.data();
      const wrote = await writeBufferSafe(
        ffmpeg.stdin,
        rgba,
        () => pipeExited || (job.status as string) === 'cancelled'
      );
      if (!wrote) {
        break;
      }

      job.currentFrame = frameIdx + 1;
      job.percent = Math.min(93, Math.round(6 + ((frameIdx + 1) / totalFrames) * 87));
      job.updatedAt = Date.now();

      if (frameIdx % 4 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    if ((job.status as string) !== 'cancelled') {
      job.status = 'finalizing';
      job.percent = 95;
      job.updatedAt = Date.now();
      if (!ffmpeg.stdin.destroyed && !ffmpeg.stdin.writableEnded && ffmpeg.stdin.writable && !pipeExited) {
        try {
          ffmpeg.stdin.end();
        } catch {
          // ignore stream end error when pipe closed early
        }
      }
      await ffmpegExitPromise;

      const stat = fs.statSync(job.outPath);
      job.fileSizeBytes = stat.size;
      job.status = 'ready';
      job.percent = 100;
      job.updatedAt = Date.now();
    } else {
      await ffmpegExitPromise.catch(() => {});
    }
  } catch (err) {
    if ((job.status as string) !== 'cancelled') {
      job.status = 'error';
      job.error = err instanceof Error ? err.message : 'Cloud export failed.';
      job.updatedAt = Date.now();
    }
    try {
      ffmpeg.kill('SIGKILL');
    } catch {
      // ignore
    }
  } finally {
    job.ffmpegProc = undefined;
  }
}

import type { SceneAudioAsset } from '../types/studio';

/**
 * True when an AI-generated voice was made for different narration text than the scene has now.
 * Your own recordings / uploads are never flagged: that audio is yours, whatever the on-screen text says.
 */
export function isAiVoiceOutdated(narration: string, asset?: SceneAudioAsset): boolean {
  return Boolean(
    asset &&
      asset.source === 'ai_tts' &&
      asset.narrationAtGeneration !== undefined &&
      asset.narrationAtGeneration !== narration
  );
}

export interface EnhanceVoiceOptions {
  enhanceEnabled: boolean;
  trimSilence: boolean;
  pace: number; // 0.95 to 1.20
}

let sharedAudioCtx: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export async function decodeBase64Audio(base64: string, mimeType = 'audio/wav'): Promise<AudioBuffer> {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  const ctx = getSharedAudioContext();
  const arrayBuffer = bytes.buffer.slice(0);
  try {
    return await ctx.decodeAudioData(arrayBuffer);
  } catch {
    const blob = new Blob([bytes], { type: mimeType });
    const buf = await blob.arrayBuffer();
    return await ctx.decodeAudioData(buf);
  }
}

export function base64ToBlob(base64: string, mimeType = 'audio/mpeg'): Blob {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export async function decodeBlobAudio(blob: Blob): Promise<AudioBuffer> {
  const ctx = getSharedAudioContext();
  const buf = await blob.arrayBuffer();
  return await ctx.decodeAudioData(buf);
}

/**
 * Trims leading and trailing quiet room silence (below threshold) while keeping natural breathing room.
 */
export function trimAudioSilence(buffer: AudioBuffer, threshold = 0.012): AudioBuffer {
  const sampleRate = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const ch0 = buffer.getChannelData(0);

  let startSample = 0;
  let endSample = ch0.length - 1;

  for (let i = 0; i < ch0.length; i++) {
    if (Math.abs(ch0[i]) > threshold) {
      startSample = Math.max(0, i - Math.floor(sampleRate * 0.08));
      break;
    }
  }

  for (let i = ch0.length - 1; i > startSample; i--) {
    if (Math.abs(ch0[i]) > threshold) {
      endSample = Math.min(ch0.length - 1, i + Math.floor(sampleRate * 0.14));
      break;
    }
  }

  const trimmedLength = Math.max(Math.floor(sampleRate * 0.4), endSample - startSample + 1);
  const ctx = getSharedAudioContext();
  const out = ctx.createBuffer(channels, trimmedLength, sampleRate);

  for (let c = 0; c < channels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    for (let i = 0; i < trimmedLength; i++) {
      dst[i] = src[startSample + i] ?? 0;
    }
  }
  return out;
}

/**
 * Applies a studio broadcast / podcast mastering chain in the browser at zero cost:
 * 1. High-pass filter (85 Hz) to clean mic hum & room rumble
 * 2. Low-shelf warmth (+3.5 dB @ 160 Hz) for deeper, confident voice weight
 * 3. Presence boost (+4.2 dB @ 3.1 kHz) for crisp vocal articulation
 * 4. Dynamics compressor (-19 dB threshold, 4.5:1 ratio) for consistent punchy loudness
 * 5. Peak normalization (-1 dB headroom)
 */
export async function processVoiceBuffer(
  rawBuffer: AudioBuffer,
  options: EnhanceVoiceOptions
): Promise<AudioBuffer> {
  const workingBuffer = options.trimSilence ? trimAudioSilence(rawBuffer) : rawBuffer;
  const pace = Math.max(0.9, Math.min(1.25, options.pace || 1.0));

  const targetLength = Math.max(1, Math.ceil(workingBuffer.length / pace));
  const sampleRate = workingBuffer.sampleRate;
  const channels = workingBuffer.numberOfChannels;

  const offline = new OfflineAudioContext(channels, targetLength, sampleRate);
  const source = offline.createBufferSource();
  source.buffer = workingBuffer;
  source.playbackRate.value = pace;

  if (options.enhanceEnabled) {
    const highpass = offline.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 85;
    highpass.Q.value = 0.7;

    const warmth = offline.createBiquadFilter();
    warmth.type = 'lowshelf';
    warmth.frequency.value = 165;
    warmth.gain.value = 3.5;

    const presence = offline.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3150;
    presence.Q.value = 1.1;
    presence.gain.value = 4.2;

    const compressor = offline.createDynamicsCompressor();
    compressor.threshold.value = -19;
    compressor.knee.value = 14;
    compressor.ratio.value = 4.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;

    const makeupGain = offline.createGain();
    makeupGain.gain.value = 1.35;

    source.connect(highpass);
    highpass.connect(warmth);
    warmth.connect(presence);
    presence.connect(compressor);
    compressor.connect(makeupGain);
    makeupGain.connect(offline.destination);
  } else {
    source.connect(offline.destination);
  }

  source.start(0);
  const rendered = await offline.startRendering();

  // Gentle peak normalization to prevent clipping
  let peak = 0;
  for (let c = 0; c < rendered.numberOfChannels; c++) {
    const data = rendered.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > peak) peak = abs;
    }
  }
  if (peak > 0.01) {
    const targetPeak = 0.89; // -1 dBFS
    const scale = Math.min(2.2, targetPeak / peak);
    for (let c = 0; c < rendered.numberOfChannels; c++) {
      const data = rendered.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        data[i] *= scale;
      }
    }
  }

  return rendered;
}

export interface ActiveMicSession {
  stop: () => Promise<Blob>;
  getLevel: () => number;
  cancel: () => void;
}

export async function startMicRecording(): Promise<ActiveMicSession> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Microphone recording is not supported in this browser.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
    },
  });

  const ctx = getSharedAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  const srcNode = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  srcNode.connect(analyser);
  const freqData = new Uint8Array(analyser.frequencyBinCount);

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: BlobPart[] = [];

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  recorder.start(120);

  const cleanup = () => {
    srcNode.disconnect();
    stream.getTracks().forEach((t) => t.stop());
  };

  return {
    getLevel: () => {
      analyser.getByteTimeDomainData(freqData);
      let sum = 0;
      for (let i = 0; i < freqData.length; i++) {
        const v = (freqData[i] - 128) / 128;
        sum += v * v;
      }
      return Math.min(1, Math.sqrt(sum / freqData.length) * 3.5);
    },
    stop: () =>
      new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          cleanup();
          resolve(new Blob(chunks, { type: mimeType }));
        };
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else {
          cleanup();
          resolve(new Blob(chunks, { type: mimeType }));
        }
      }),
    cancel: () => {
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
    },
  };
}

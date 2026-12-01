export type SfxKind = 'pop' | 'marker' | 'whoosh' | 'tick';

/** One mapping used by BOTH live preview and MP4 export, so what you hear is what you get. */
export function sfxKindForScene(visualType: string): SfxKind {
  if (visualType === 'highlighter_quote' || visualType === 'news_clipping') return 'marker';
  if (visualType === 'comparison' || visualType === 'timeline' || visualType === 'split_dossier') return 'whoosh';
  return 'pop';
}

const sfxCache = new Map<SfxKind, AudioBuffer>();

/**
 * Generates zero-copyright, clean studio sound effects directly via Web Audio API
 * so preview and MP4 export both have crisp tactile sound design at zero cost.
 */
export async function getSfxBuffer(kind: SfxKind, sampleRate = 44100): Promise<AudioBuffer> {
  const cached = sfxCache.get(kind);
  if (cached) return cached;

  const duration = kind === 'whoosh' ? 0.34 : kind === 'marker' ? 0.28 : 0.14;
  const offline = new OfflineAudioContext(1, Math.floor(sampleRate * duration), sampleRate);

  if (kind === 'pop') {
    const osc = offline.createOscillator();
    const gain = offline.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, 0);
    osc.frequency.exponentialRampToValueAtTime(160, 0.08);
    gain.gain.setValueAtTime(0.28, 0);
    gain.gain.exponentialRampToValueAtTime(0.001, 0.11);
    osc.connect(gain);
    gain.connect(offline.destination);
    osc.start(0);
    osc.stop(0.12);
  } else if (kind === 'tick') {
    const osc = offline.createOscillator();
    const gain = offline.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(980, 0);
    osc.frequency.exponentialRampToValueAtTime(420, 0.04);
    gain.gain.setValueAtTime(0.2, 0);
    gain.gain.exponentialRampToValueAtTime(0.001, 0.05);
    osc.connect(gain);
    gain.connect(offline.destination);
    osc.start(0);
    osc.stop(0.06);
  } else {
    // Filtered noise burst for marker swipe or subtle scene whoosh
    const noiseLen = Math.floor(sampleRate * duration);
    const noiseBuf = offline.createBuffer(1, noiseLen, sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const src = offline.createBufferSource();
    src.buffer = noiseBuf;

    const filter = offline.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(kind === 'marker' ? 1900 : 380, 0);
    filter.frequency.exponentialRampToValueAtTime(kind === 'marker' ? 3200 : 1200, duration * 0.6);
    filter.Q.value = kind === 'marker' ? 2.4 : 1.1;

    const gain = offline.createGain();
    gain.gain.setValueAtTime(0.001, 0);
    gain.gain.linearRampToValueAtTime(kind === 'marker' ? 0.14 : 0.18, duration * 0.22);
    gain.gain.exponentialRampToValueAtTime(0.001, duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(offline.destination);
    src.start(0);
  }

  const buffer = await offline.startRendering();
  sfxCache.set(kind, buffer);
  return buffer;
}

/**
 * Creates a calm, minimal documentary ambient pad loop (8 seconds seamless)
 * using warm sine/triangle harmonics so creators have copyright-free BGM out of the box.
 */
let cachedAmbientLoop: AudioBuffer | null = null;

export async function getDocumentaryAmbientLoop(sampleRate = 44100): Promise<AudioBuffer> {
  if (cachedAmbientLoop) return cachedAmbientLoop;

  const duration = 8.0;
  const offline = new OfflineAudioContext(2, Math.floor(sampleRate * duration), sampleRate);

  const chordFreqs = [130.81, 196.0, 246.94, 293.66]; // C3, G3, B3, D4 (warm Cmaj9 documentary pad)
  chordFreqs.forEach((freq, idx) => {
    const osc = offline.createOscillator();
    const filter = offline.createBiquadFilter();
    const gain = offline.createGain();

    osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
    osc.frequency.value = freq;

    filter.type = 'lowpass';
    filter.frequency.value = 540;

    // Gentle swell across the 8-second loop so repeats feel organic
    gain.gain.setValueAtTime(0.03, 0);
    gain.gain.linearRampToValueAtTime(0.055, 4.0);
    gain.gain.linearRampToValueAtTime(0.03, 8.0);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(offline.destination);
    osc.start(0);
    osc.stop(duration);
  });

  cachedAmbientLoop = await offline.startRendering();
  return cachedAmbientLoop;
}

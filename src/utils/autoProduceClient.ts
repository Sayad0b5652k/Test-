import {
  AspectRatio,
  AutoProduceSceneAudioPayload,
  AutoProduceStreamEvent,
  ContentNiche,
  SceneAudioAsset,
  ScriptBlueprint,
  ScriptLanguage,
  StoryboardProject,
  StoryboardScene,
  StudioAudioSettings,
  VideoLengthPreset,
  VisualStyle,
  VisualThemePreset,
} from '../types/studio';
import { base64ToBlob, decodeBase64Audio, processVoiceBuffer } from '../audio/voiceStudio';

export interface AutoProduceRequestPayload {
  inputText: string;
  mode: 'topic' | 'script';
  visualStyle: VisualStyle;
  visualTheme: 'auto' | VisualThemePreset;
  aspectRatio: AspectRatio;
  targetLength: VideoLengthPreset;
  language: ScriptLanguage;
  niche: ContentNiche;
  researchGrounding?: boolean;
  blueprint?: ScriptBlueprint | null;
}

/**
 * Pure NDJSON chunk parser suitable for unit testing and browser ReadableStream reading.
 */
export function consumeNdjsonChunk(
  pendingBuffer: string,
  incomingChunk: string,
  onEvent: (event: AutoProduceStreamEvent) => void
): string {
  const combined = pendingBuffer + incomingChunk;
  const lines = combined.split('\n');
  const remainder = lines.pop() ?? '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as AutoProduceStreamEvent;
      if (parsed && typeof parsed.type === 'string') {
        onEvent(parsed);
      }
    } catch {
      // Ignore malformed/partial diagnostic line so stream stays resilient
    }
  }
  return remainder;
}

export function flushNdjsonRemainder(
  remainder: string,
  onEvent: (event: AutoProduceStreamEvent) => void
): void {
  const trimmed = remainder.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed) as AutoProduceStreamEvent;
    if (parsed && typeof parsed.type === 'string') {
      onEvent(parsed);
    }
  } catch {
    // ignore trailing non-JSON fragment
  }
}

export async function decodeStreamedAudioAsset(
  scene: StoryboardScene,
  payload: AutoProduceSceneAudioPayload,
  audioSettings?: Pick<StudioAudioSettings, 'voiceEnhanceEnabled' | 'trimSilence' | 'speechPace'>
): Promise<SceneAudioAsset | null> {
  if (!payload?.audioBase64) return null;
  try {
    const mimeType = payload.mimeType || 'audio/mpeg';
    const rawBuf = await decodeBase64Audio(payload.audioBase64, mimeType);
    const enhanceEnabled = audioSettings?.voiceEnhanceEnabled ?? true;
    const trimSilence = audioSettings?.trimSilence ?? true;
    const pace = audioSettings?.speechPace ?? 1.05;
    const enhancedBuf = await processVoiceBuffer(rawBuf, {
      enhanceEnabled,
      trimSilence,
      pace,
    });
    return {
      sceneId: scene.id,
      source: 'ai_tts',
      rawBuffer: rawBuf,
      enhancedBuffer: enhancedBuf,
      durationSec: enhancedBuf.duration,
      voiceName: payload.voiceName,
      enhancedApplied: enhanceEnabled,
      sourceBlob: base64ToBlob(payload.audioBase64, mimeType),
      narrationAtGeneration: scene.narration,
    };
  } catch {
    return null;
  }
}

export async function runAutoProduceStream(
  request: AutoProduceRequestPayload,
  onEvent: (event: AutoProduceStreamEvent) => void,
  signal?: AbortSignal
): Promise<StoryboardProject> {
  const res = await fetch('/api/storyboard/auto-produce-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Auto-producer failed (${res.status}).`);
  }

  if (!res.body) {
    throw new Error('Streaming response body is unavailable in this browser.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let completedProject: StoryboardProject | null = null;
  let streamError: string | null = null;

  const dispatch = (ev: AutoProduceStreamEvent) => {
    onEvent(ev);
    if (ev.type === 'complete' && ev.project) {
      completedProject = ev.project;
    } else if (ev.type === 'error') {
      streamError = ev.error || 'Auto-production failed.';
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunkText = decoder.decode(value, { stream: true });
    buffer = consumeNdjsonChunk(buffer, chunkText, dispatch);
    if (streamError) {
      throw new Error(streamError);
    }
  }

  const finalTail = decoder.decode();
  buffer = consumeNdjsonChunk(buffer, finalTail, dispatch);
  flushNdjsonRemainder(buffer, dispatch);

  if (streamError) {
    throw new Error(streamError);
  }
  if (!completedProject) {
    throw new Error('Stream ended before returning the completed project.');
  }
  return completedProject;
}

import 'dotenv/config';
import fs from 'fs';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import {
  attachCloudAudioBuffer,
  cancelCloudRenderJob,
  getCloudRenderJob,
  initCloudRenderJob,
  isCloudRenderAvailable,
  runCloudRenderJob,
  type CloudExportInitPayload,
} from './src/server/cloudRenderer';
import {
  normalizeBlueprintDraft,
  sanitizeSpatialVisualData,
  verifyDirectorResponse,
} from './src/utils/aiDirectorHelpers';
import {
  buildSingleSceneProductionPrompt,
  chooseBestVoiceForProject,
  detectExploratoryIdeaIntent,
  fetchNvidiaNimJson,
  fetchTavilyResearch,
  generateNvidiaNimImage,
  getTargetScenePlanCount,
  searchPexelsCandidates,
  shouldPreferAiGeneratedVisual,
} from './src/server/viralPipeline';
import type {
  AutoProduceOutlineScene,
  SceneVisualType,
  StoryboardScene,
  TtsVoiceName,
} from './src/types/studio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');

// Behind a hosting proxy (Cloud Run, Render, etc.) the real visitor IP is in X-Forwarded-For.
// Without this, every visitor would share one rate-limit bucket. Override with TRUST_PROXY=0/1/2 or an IP list.
{
  const raw = process.env.TRUST_PROXY?.trim();
  if (raw !== undefined && raw !== '') {
    app.set('trust proxy', /^\d+$/.test(raw) ? Number(raw) : raw);
  } else if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }
}

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Dedicated body parsers for Cloud Video Export (scene images up to 25mb, raw WAV audio up to 150mb)
app.use('/api/export/upload-audio', express.raw({ limit: '150mb', type: 'application/octet-stream' }));
app.use('/api/export', express.json({ limit: '25mb' }));

// Largest legitimate request on AI/media routes is a 25,000-character script, so keep 1mb strict elsewhere.
const standardJsonParser = express.json({ limit: '1mb' });
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api/export')) return next();
  return standardJsonParser(req, res, next);
});

/**
 * Small in-memory rate limiter (per visitor IP, fixed window).
 * Protects the Gemini / Cloudflare quota if the app is deployed publicly.
 * It resets when the server restarts, which is fine for a single-instance app.
 */
function createRateLimiter(max: number, windowMs = 60_000) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of hits) {
      if (bucket.resetAt <= now) hits.delete(key);
    }
  }, windowMs).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let bucket = hits.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      hits.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const waitSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(waitSec));
      return res.status(429).json({
        error: `Too many requests. Please wait about ${waitSec} seconds and try again.`,
      });
    }
    next();
  };
}

// Limits are per minute per IP. TTS and photo search are higher because "Voice All Scenes"
// and "Auto Photos" send one request per scene.
app.use('/api/storyboard/generate', createRateLimiter(12));
app.use('/api/storyboard/auto-produce-stream', createRateLimiter(12));
app.use('/api/storyboard/expand', createRateLimiter(12));
app.use('/api/storyboard/chat-edit', createRateLimiter(30));
app.use('/api/storyboard/chat-create', createRateLimiter(25));
app.use('/api/tts', createRateLimiter(40));
app.use('/api/media/search-photo', createRateLimiter(40));
app.use('/api/media/generate-image', createRateLimiter(15));

// Model names can be changed from environment variables without touching the code.
const MODELS = {
  textPrimary: process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen',
  textFallback: process.env.GEMINI_TEXT_FALLBACK_MODEL?.trim() || 'gemini-3.1-flash-lite',
  ttsPrimary: process.env.GEMINI_TTS_MODEL?.trim() || 'gemini-3.8-flash-lite-tts',
  ttsFallback: process.env.GEMINI_TTS_FALLBACK_MODEL?.trim() || 'gemini-3.8-flash-tts',
};

/** Returns `value` only if it is one of the allowed options, otherwise the default. */
function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

let geminiKeyCursor = 0;

function getGeminiKeys(): string[] {
  const pool: string[] = [];
  const rawList = process.env.GEMINI_API_KEYS || '';
  for (const part of rawList.split(/[\s,;\n]+/)) {
    const k = part.trim();
    if (k && k !== 'MY_GEMINI_API_KEY') pool.push(k);
  }
  const singleKeys = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
  ];
  for (const raw of singleKeys) {
    const k = raw?.trim();
    if (k && k !== 'MY_GEMINI_API_KEY') pool.push(k);
  }
  return Array.from(new Set(pool));
}

function getGeminiClientWithKey(apiKey: string, apiVersion?: string, timeoutMs = 45_000): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractCleanErrorMessage(err: unknown): { message: string; status?: number } {
  const raw = err instanceof Error ? err.message : String(err || 'Unexpected server error');
  try {
    const startIdx = raw.indexOf('{');
    if (startIdx !== -1) {
      const parsed = JSON.parse(raw.slice(startIdx));
      const inner = parsed?.error || parsed;
      if (inner?.message) {
        return {
          message: String(inner.message),
          status: typeof inner.code === 'number' ? inner.code : undefined,
        };
      }
    }
  } catch {
    // fallback to raw text
  }
  return { message: raw };
}

function isTransientBusyError(err: unknown): boolean {
  const { message, status } = extractCleanErrorMessage(err);
  const lower = message.toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    status === 504 ||
    lower.includes('503') ||
    lower.includes('429') ||
    lower.includes('504') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('econnreset') ||
    lower.includes('deadline') ||
    lower.includes('aborted') ||
    lower.includes('timeout')
  );
}

/** True when the model name is wrong, retired, or not allowed for this call (so another model should be tried). */
function isModelUnavailableError(err: unknown): boolean {
  const { message, status } = extractCleanErrorMessage(err);
  const lower = message.toLowerCase();
  return (
    status === 404 ||
    lower.includes('is not found') ||
    lower.includes('not_found') ||
    lower.includes('is not supported for') ||
    lower.includes('no longer available') ||
    lower.includes('model not found')
  );
}

/** Busy / rate-limited OR model unavailable: in both cases the next model or backup provider may still work. */
function shouldTryNextModel(err: unknown): boolean {
  return isTransientBusyError(err) || isModelUnavailableError(err);
}

/** Removes API keys / tokens from text before it is logged or sent to the browser. */
function redactSecrets(text: string): string {
  let out = text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/nvapi-[0-9A-Za-z_-]{16,}/g, '[redacted]')
    .replace(/tvly-[0-9A-Za-z_-]{16,}/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  const secrets = [
    ...getGeminiKeys(),
    process.env.GROQ_API_KEY,
    process.env.OPENROUTER_API_KEY,
    process.env.CLOUDFLARE_API_TOKEN,
    process.env.TAVILY_API_KEY,
    process.env.NVIDIA_API_KEY,
    process.env.PEXELS_API_KEY,
  ];
  for (const secret of secrets) {
    const s = secret?.trim();
    if (s && s.length > 8) out = out.split(s).join('[redacted]');
  }
  return out;
}

class UnreadableAiResponseError extends Error {
  constructor() {
    super('AI returned an unreadable response.');
    this.name = 'UnreadableAiResponseError';
  }
}

function parseModelJson(rawText: string): any {
  try {
    return JSON.parse(rawText);
  } catch {
    throw new UnreadableAiResponseError();
  }
}

/** Generic JSON error for routes that do not go through the Gemini error handler. */
function sendServerError(res: Response, err: unknown, fallbackMessage: string) {
  const raw = err instanceof Error ? err.message : '';
  console.error(`[server] ${fallbackMessage}`, redactSecrets(raw));
  return res.status(500).json({ error: redactSecrets(raw).slice(0, 300) || fallbackMessage });
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientBusyError(err)) {
        const delayMs = 900 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function runAcrossGeminiKeys<T>(
  apiVersion: string | undefined,
  fn: (ai: GoogleGenAI) => Promise<T>,
  retriesPerKey = 1,
  timeoutMs = 45_000
): Promise<T> {
  const keys = getGeminiKeys();
  if (keys.length === 0) {
    throw new Error('GEMINI_API_KEY is not configured. Please check Settings > Secrets in AI Studio.');
  }

  const startOffset = geminiKeyCursor % keys.length;
  geminiKeyCursor = (geminiKeyCursor + 1) % keys.length;

  // If we already have multiple keys, rotate immediately on transient errors instead of wasting time sleeping on one key.
  const effectiveRetries = keys.length > 1 ? 0 : Math.min(retriesPerKey, 1);

  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(startOffset + i) % keys.length];
    const ai = getGeminiClientWithKey(key, apiVersion, timeoutMs);
    try {
      return await runWithRetry(() => fn(ai), effectiveRetries);
    } catch (err) {
      lastErr = err;
      if (!isTransientBusyError(err)) {
        throw err;
      }
    }
  }
  throw lastErr;
}

const EDGE_NEURAL_VOICES = new Set([
  'hi-IN-MadhurNeural',
  'hi-IN-SwaraNeural',
  'en-IN-PrabhatNeural',
  'en-IN-NeerjaNeural',
]);

function pickBackupEdgeVoice(geminiVoice: string, text: string): string {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const female = geminiVoice === 'Kore' || geminiVoice === 'Zephyr';
  if (hasDevanagari) {
    return female ? 'hi-IN-SwaraNeural' : 'hi-IN-MadhurNeural';
  }
  return female ? 'en-IN-NeerjaNeural' : 'en-IN-PrabhatNeural';
}

async function synthesizeEdgeTts(text: string, voiceName: string): Promise<string> {
  const tts = new MsEdgeTTS();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text);

    const buf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      timeoutId = setTimeout(() => {
        reject(new Error('Free Neural voice timed out. Please retry.'));
      }, 15000);

      audioStream.on('data', (chunk: Buffer | Uint8Array) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('end', () => {
        if (timeoutId) clearTimeout(timeoutId);
        resolve(Buffer.concat(chunks));
      });
      audioStream.on('error', (err: Error) => {
        if (timeoutId) clearTimeout(timeoutId);
        reject(err);
      });
    });

    if (buf.byteLength < 64) {
      throw new Error('Free Neural voice returned empty audio.');
    }
    return buf.toString('base64');
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

async function synthesizeEdgeTtsWithFallback(
  text: string,
  preferredVoice: TtsVoiceName
): Promise<{ audioBase64: string; mimeType: string; voiceName: TtsVoiceName } | null> {
  const clean = text.trim().slice(0, 2800);
  if (!clean) return null;
  const candidateVoice = EDGE_NEURAL_VOICES.has(preferredVoice)
    ? preferredVoice
    : (pickBackupEdgeVoice(preferredVoice, clean) as TtsVoiceName);

  const candidates = Array.from(
    new Set<TtsVoiceName>([
      candidateVoice,
      /[\u0900-\u097F]/.test(clean) ? 'hi-IN-MadhurNeural' : 'en-IN-PrabhatNeural',
    ])
  );
  for (const v of candidates) {
    try {
      const b64 = await synthesizeEdgeTts(clean, v);
      return { audioBase64: b64, mimeType: 'audio/mpeg', voiceName: v };
    } catch {
      // try fallback neural voice
    }
  }
  return null;
}

async function generateJsonWithFallbackProviders(
  systemInstruction: string,
  userPrompt: string,
  preferredOrder?: ('nvidia' | 'groq' | 'openrouter' | 'cloudflare')[]
): Promise<string | null> {
  const order = preferredOrder || ['nvidia', 'groq', 'openrouter', 'cloudflare'];

  for (const provider of order) {
    if (provider === 'nvidia') {
      const nimTxt = await fetchNvidiaNimJson(systemInstruction, userPrompt, 26_000);
      if (nimTxt) return nimTxt;
    }

    if (provider === 'groq') {
      const groqKey = process.env.GROQ_API_KEY?.trim();
      if (groqKey) {
        try {
          const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${groqKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: 'llama-3.3-70b-versatile',
              response_format: { type: 'json_object' },
              temperature: 0.38,
              max_tokens: 6000,
              messages: [
                { role: 'system', content: `${systemInstruction}\nRespond strictly with valid JSON.` },
                { role: 'user', content: userPrompt },
              ],
            }),
            signal: AbortSignal.timeout(24_000),
          });
          if (r.ok) {
            const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
            const txt = j.choices?.[0]?.message?.content?.trim();
            if (txt) return txt;
          }
        } catch {
          // try next provider
        }
      }
    }

    if (provider === 'openrouter') {
      const orKey = process.env.OPENROUTER_API_KEY?.trim();
      if (orKey) {
        try {
          const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${orKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: 'meta-llama/llama-3.3-70b-instruct:free',
              response_format: { type: 'json_object' },
              temperature: 0.38,
              max_tokens: 6000,
              messages: [
                { role: 'system', content: `${systemInstruction}\nRespond strictly with valid JSON.` },
                { role: 'user', content: userPrompt },
              ],
            }),
            signal: AbortSignal.timeout(24_000),
          });
          if (r.ok) {
            const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
            const txt = j.choices?.[0]?.message?.content?.trim();
            if (txt) return txt;
          }
        } catch {
          // try next provider
        }
      }
    }

    if (provider === 'cloudflare') {
      const cfAcc = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
      const cfTok = process.env.CLOUDFLARE_API_TOKEN?.trim();
      if (cfAcc && cfTok) {
        try {
          const r = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
              cfAcc
            )}/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${cfTok}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                max_tokens: 6000,
                messages: [
                  {
                    role: 'system',
                    content: `${systemInstruction}\nReturn ONLY raw valid JSON matching the requested schema (no markdown code fences).`,
                  },
                  { role: 'user', content: userPrompt },
                ],
              }),
              signal: AbortSignal.timeout(24_000),
            }
          );
          if (r.ok) {
            const j = (await r.json()) as { result?: { response?: string } };
            const raw = j.result?.response?.trim() || '';
            const firstBrace = raw.indexOf('{');
            const lastBrace = raw.lastIndexOf('}');
            if (firstBrace !== -1 && lastBrace > firstBrace) {
              return raw.slice(firstBrace, lastBrace + 1);
            }
          }
        } catch {
          // fallback exhausted
        }
      }
    }
  }

  return null;
}

/**
 * Smart multi-provider JSON generator: uses Gemini (with schema + higher thinking when desired),
 * seamlessly falling back across NVIDIA NIM -> Groq -> OpenRouter -> Cloudflare if Gemini is absent or throttled.
 */
async function generateJsonWithSmartRouter(opts: {
  systemInstruction: string;
  userPrompt: string;
  schemaHint: string;
  responseSchema?: unknown;
  timeoutMs?: number;
  preferDeepThinking?: boolean;
  providerRotationIndex?: number;
}): Promise<string> {
  const keys = getGeminiKeys();
  const timeoutMs = opts.timeoutMs ?? 28_000;

  // When generating scene-by-scene and multiple backup providers exist, use Gemini primarily
  // and cleanly cascade through NVIDIA NIM / Groq / OpenRouter / Cloudflare without single-key bottlenecks
  const rot = opts.providerRotationIndex ?? 0;
  const fallbackPool: ('nvidia' | 'groq' | 'openrouter' | 'cloudflare')[] = ['nvidia', 'groq', 'openrouter', 'cloudflare'];
  const rotatedFallback = fallbackPool.map((_, i) => fallbackPool[(i + rot) % fallbackPool.length]);

  if (keys.length > 0) {
    try {
      let response;
      try {
        response = await runAcrossGeminiKeys(
          undefined,
          (ai) =>
            ai.models.generateContent({
              model: MODELS.textPrimary,
              contents: opts.userPrompt,
              config: {
                systemInstruction: opts.systemInstruction,
                responseMimeType: 'application/json',
                ...(opts.responseSchema ? { responseSchema: opts.responseSchema } : {}),
                thinkingConfig: {
                  thinkingLevel: opts.preferDeepThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
                },
              },
            }),
          1,
          timeoutMs
        );
      } catch (primaryErr) {
        if (shouldTryNextModel(primaryErr)) {
          response = await runAcrossGeminiKeys(
            undefined,
            (ai) =>
              ai.models.generateContent({
                model: MODELS.textFallback,
                contents: opts.userPrompt,
                config: {
                  systemInstruction: opts.systemInstruction,
                  responseMimeType: 'application/json',
                  ...(opts.responseSchema ? { responseSchema: opts.responseSchema } : {}),
                },
              }),
            0,
            timeoutMs
          );
        } else {
          throw primaryErr;
        }
      }
      const txt = (response.text ?? '').trim();
      if (txt) return txt;
    } catch (geminiErr) {
      if (!shouldTryNextModel(geminiErr)) {
        // Still try fallback providers if Gemini failed hard on quota/model; otherwise try fallback anyway before giving up
        const backup = await generateJsonWithFallbackProviders(
          opts.systemInstruction,
          `${opts.userPrompt}\n\n${opts.schemaHint}`,
          rotatedFallback
        );
        if (backup) return backup;
        throw geminiErr;
      }
      const backup = await generateJsonWithFallbackProviders(
        opts.systemInstruction,
        `${opts.userPrompt}\n\n${opts.schemaHint}`,
        rotatedFallback
      );
      if (backup) return backup;
      throw geminiErr;
    }
  }

  const fallback = await generateJsonWithFallbackProviders(
    opts.systemInstruction,
    `${opts.userPrompt}\n\n${opts.schemaHint}`,
    rotatedFallback
  );
  if (!fallback) {
    throw new Error('No AI text provider succeeded. Configure GEMINI_API_KEY or NVIDIA_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY.');
  }
  return fallback;
}

function handleGeminiError(err: unknown, res: Response) {
  if (err instanceof UnreadableAiResponseError) {
    return res.status(502).json({
      error: 'The AI sent back an unreadable answer. Please tap Retry.',
    });
  }

  const { message: rawMessage, status } = extractCleanErrorMessage(err);
  const message = redactSecrets(rawMessage).slice(0, 400);
  const lower = message.toLowerCase();
  console.error('[server] AI request failed:', message);

  if (isModelUnavailableError(err) && status !== 429 && status !== 503) {
    return res.status(502).json({
      error:
        'The configured AI model is not available right now. Set GEMINI_TEXT_MODEL / GEMINI_TTS_MODEL to a valid model name, or add a backup provider key (GROQ_API_KEY, OPENROUTER_API_KEY or Cloudflare).',
    });
  }

  if (lower.includes('403') || lower.includes('permission_denied') || lower.includes('api_key_invalid')) {
    return res.status(403).json({
      error: 'Gemini API key permission error. Please verify your key in Settings > Secrets.',
    });
  }
  if (status === 503 || lower.includes('503') || lower.includes('high demand') || lower.includes('unavailable')) {
    return res.status(503).json({
      error: 'AI servers are temporarily busy right now. Please tap Retry in a few seconds.',
    });
  }
  if (status === 429 || lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return res.status(429).json({
      error: 'Gemini API rate limit reached. Add GEMINI_API_KEY_2 in Secrets or wait a few seconds.',
    });
  }
  if (lower.includes('not_configured') || lower.includes('not configured')) {
    return res.status(500).json({ error: message });
  }
  return res.status(500).json({ error: message });
}

const storyboardSchema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: 'Catchy YouTube video title.' },
    viralHooks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          angle: { type: Type.STRING, description: 'Hook style e.g. Shocking Stat, Bold Question, Myth Buster' },
          text: { type: Type.STRING, description: '5-second opening hook line.' },
        },
        required: ['angle', 'text'],
      },
    },
    thumbnail: {
      type: Type.OBJECT,
      properties: {
        headlineText: { type: Type.STRING, description: '2-4 punchy words for YouTube thumbnail.' },
        subText: { type: Type.STRING, description: 'Supporting 2-3 word text.' },
        visualConcept: { type: Type.STRING, description: 'Clear thumbnail composition idea.' },
        colorTip: { type: Type.STRING, description: 'High-contrast color palette recommendation.' },
      },
      required: ['headlineText', 'subText', 'visualConcept', 'colorTip'],
    },
    policyGuide: {
      type: Type.OBJECT,
      properties: {
        disclosureRecommended: {
          type: Type.BOOLEAN,
          description: 'True only if photorealistic synthetic humans/events are claimed; false for educational diagrams/motion graphics.',
        },
        recommendedCategory: { type: Type.STRING, description: 'e.g. Education or News & Politics (Neutral Explainer)' },
        monetizationSafetyNotes: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: ['disclosureRecommended', 'recommendedCategory', 'monetizationSafetyNotes'],
    },
    scenes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          chapterTitle: { type: Type.STRING, description: 'Short 2-4 word scene/chapter label.' },
          durationSec: { type: Type.NUMBER, description: 'Estimated speaking duration in seconds (8 to 35, matched to ~2.5 words/sec).' },
          narration: {
            type: Type.STRING,
            description: 'Detailed multi-sentence voiceover script packed with concrete facts, dates, numbers, and clear explanation. Use natural Devanagari Hindi for Hindi/Hinglish narration, or clean English if English is chosen.',
          },
          deliveryCue: {
            type: Type.STRING,
            description: 'Short pacing cue for creator e.g. Curious & punchy, Slow down on number, Serious documentary tone.',
          },
          onScreenKeywords: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '2-3 crisp English/Hinglish keywords shown on screen.',
          },
          sourceCitation: {
            type: Type.STRING,
            description: 'Short factual source tag e.g. Source: NCERT Class 10 or Source: Constitution Art. 82.',
          },
          visualType: {
            type: Type.STRING,
            description:
              'Must be one of: hook_title, news_clipping, split_dossier, highlighter_quote, bar_chart, timeline, comparison, india_map, flowchart, vector_sketch',
          },
          visualData: {
            type: Type.OBJECT,
            properties: {
              backdropMode: {
                type: Type.STRING,
                description:
                  'Either "default" or "photo_backdrop" (use "photo_backdrop" on dramatic documentary scenes or whenever backdropQuery provides an atmospheric backdrop behind charts/maps/quotes/dossiers).',
              },
              backdropQuery: {
                type: Type.STRING,
                description: '2 to 4 English keywords for a subtle atmospheric wide backdrop photo behind maps, charts, comparisons, or cards (different subject from imageQuery!).',
              },
              backdropOpacity: {
                type: Type.NUMBER,
                description: 'Optional backdrop visibility 0.18 to 0.55 behind analytical overlays.',
              },
              imageOffsetX: {
                type: Type.NUMBER,
                description: 'Horizontal photo offset percentage (-45 to 45). Default 0.',
              },
              imageOffsetY: {
                type: Type.NUMBER,
                description: 'Vertical photo offset percentage (-45 to 45). Positive moves photo DOWN (neeche), negative moves UP (upar). Default 0.',
              },
              imageZoom: {
                type: Type.NUMBER,
                description: 'Photo zoom factor (0.65 to 2.0). Default 1.0. Use < 1 (e.g. 0.85) to zoom out if photo looks cropped/cut.',
              },
              mediaSide: {
                type: Type.STRING,
                description: 'Where photo card sits relative to text: "left", "right", "top", or "bottom".',
              },
              captionOffsetY: {
                type: Type.NUMBER,
                description: 'Vertical subtitle offset percentage (-30 to 30). Negative moves captions UP.',
              },
              headline: { type: Type.STRING },
              subheadline: { type: Type.STRING },
              statNumber: { type: Type.STRING },
              statLabel: { type: Type.STRING },
              quote: { type: Type.STRING },
              highlightPhrase: { type: Type.STRING },
              attribution: { type: Type.STRING },
              publicationName: { type: Type.STRING },
              publicationDate: { type: Type.STRING },
              bulletPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: '3 to 4 concrete analytical points (7-15 words each with real data/dates/context) that animate sequentially on screen.',
              },
              imageQuery: {
                type: Type.STRING,
                description: '2 to 4 English search words for finding the MAIN focal REAL photograph or portrait (e.g. "Narendra Modi", "Parliament House New Delhi", "Supreme Court of India"). NEVER put vague words like "chart graphic".',
              },
              secondaryImageQuery: {
                type: Type.STRING,
                description: 'Optional 2 to 4 English words for a SECOND distinct comparison/evidence photo in the same scene (e.g. opponent, second country, before/after contrast).',
              },
              chartTitle: { type: Type.STRING },
              unit: { type: Type.STRING },
              bars: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    value: { type: Type.NUMBER },
                    highlight: { type: Type.BOOLEAN },
                  },
                  required: ['label', 'value'],
                },
              },
              timelineTitle: { type: Type.STRING },
              events: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    year: { type: Type.STRING },
                    label: { type: Type.STRING },
                  },
                  required: ['year', 'label'],
                },
              },
              leftTitle: { type: Type.STRING },
              leftPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'MUST contain 3 to 4 detailed, fact-packed points (8-16 words each) so the left comparison box looks rich and balanced.',
              },
              rightTitle: { type: Type.STRING },
              rightPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'MUST contain 3 to 4 detailed, fact-packed points (8-16 words each) so the right comparison box looks rich and balanced.',
              },
              comparisonVerdict: {
                type: Type.STRING,
                description: 'Crisp 1-line analytical takeaway summarizing the core difference.',
              },
              mapTitle: { type: Type.STRING },
              mapFocusRegion: {
                type: Type.STRING,
                description: 'One of: all, north, south, west, east, northeast',
              },
              highlightedStates: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    state: { type: Type.STRING, description: 'Full Indian state name e.g. Uttar Pradesh, Tamil Nadu, Maharashtra, Bihar, Kerala' },
                    value: { type: Type.STRING, description: 'Short stat badge e.g. 80 Seats or +18%' },
                    color: { type: Type.STRING, description: 'amber | crimson | blue | emerald' },
                  },
                  required: ['state'],
                },
              },
              mapPins: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    lon: { type: Type.NUMBER },
                    lat: { type: Type.NUMBER },
                    note: { type: Type.STRING },
                  },
                  required: ['label', 'lon', 'lat'],
                },
              },
              flowTitle: { type: Type.STRING },
              flowSteps: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    step: { type: Type.STRING, description: 'Short 3-6 word process node title' },
                    detail: { type: Type.STRING, description: '6-12 word explanation of what happens at this step' },
                    badge: { type: Type.STRING, description: 'Optional step tag e.g. Art. 82 or Step 1' },
                    tone: { type: Type.STRING, description: 'neutral | accent | alert' },
                  },
                  required: ['step'],
                },
              },
              sketchTitle: { type: Type.STRING },
              conceptTag: { type: Type.STRING },
              vectorPreset: {
                type: Type.STRING,
                description:
                  'One of: parliament, scales, ballot, map_pin, atom, prism_ray, brain, chart_trend, book, globe, megaphone, shield',
              },
              customSvgPaths: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Optional 2-5 simple SVG path d strings inside a 0 0 200 200 viewBox.',
              },
            },
            required: ['headline', 'bulletPoints', 'imageQuery'],
          },
        },
        required: ['chapterTitle', 'durationSec', 'narration', 'onScreenKeywords', 'visualType', 'visualData'],
      },
    },
  },
  required: ['title', 'viralHooks', 'thumbnail', 'policyGuide', 'scenes'],
};

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

const ALLOWED_VISUAL_TYPES = new Set([
  'hook_title',
  'news_clipping',
  'split_dossier',
  'highlighter_quote',
  'bar_chart',
  'timeline',
  'comparison',
  'india_map',
  'flowchart',
  'vector_sketch',
]);

const ALLOWED_VECTOR_PRESETS = new Set([
  'parliament',
  'scales',
  'ballot',
  'map_pin',
  'atom',
  'prism_ray',
  'brain',
  'chart_trend',
  'book',
  'globe',
  'megaphone',
  'shield',
]);

function normalizeSceneRecord(
  scene: Record<string, unknown>,
  idx: number,
  idPrefix: string,
  sceneNumberOffset: number,
  defaultVisualType: string,
  topicFallback: string
) {
  const vd: Record<string, unknown> & {
    headline?: string;
    bulletPoints?: string[];
    imageQuery?: string;
    flowTitle?: string;
    flowSteps?: Array<{ step: string; detail?: string; badge?: string; tone?: string }>;
    quote?: string;
    backdropMode?: 'default' | 'photo_backdrop';
    vectorPreset?: string;
  } = {
    ...(typeof scene.visualData === 'object' && scene.visualData !== null
      ? (scene.visualData as Record<string, unknown>)
      : {}),
  };
  const chapterTitle = String(scene.chapterTitle || `Scene ${sceneNumberOffset + idx + 1}`);
  const narration = String(scene.narration || '').trim();
  const keywords = Array.isArray(scene.onScreenKeywords)
    ? scene.onScreenKeywords.slice(0, 4).map(String).filter(Boolean)
    : [];

  let bulletPoints = Array.isArray(vd.bulletPoints)
    ? vd.bulletPoints.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 4)
    : [];

  // Auto-derive crisp bullet points if any model left them empty
  if (bulletPoints.length === 0) {
    const fallbackFromParts: string[] = [];
    if (Array.isArray(vd.leftPoints)) fallbackFromParts.push(...vd.leftPoints.map(String));
    if (Array.isArray(vd.rightPoints)) fallbackFromParts.push(...vd.rightPoints.map(String));
    if (fallbackFromParts.length > 0) {
      bulletPoints = fallbackFromParts.filter(Boolean).slice(0, 4);
    } else if (narration) {
      bulletPoints = narration
        .split(/[।.!?]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 8)
        .slice(0, 3)
        .map((s) => (s.length > 84 ? `${s.slice(0, 81)}...` : s));
    } else if (keywords.length > 0) {
      bulletPoints = keywords.map((k) => `${chapterTitle}: ${k}`).slice(0, 3);
    }
  }

  let visualType = String(scene.visualType || defaultVisualType);
  if (!ALLOWED_VISUAL_TYPES.has(visualType)) {
    visualType = defaultVisualType;
  }

  // Prevent canvas fallback to fake placeholder data if structured items are missing
  if (visualType === 'bar_chart') {
    const bars = Array.isArray(vd.bars)
      ? vd.bars.filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object' && 'label' in b && 'value' in b))
      : [];
    if (bars.length < 2) {
      visualType = 'split_dossier';
    } else {
      vd.bars = bars.slice(0, 5);
    }
  } else if (visualType === 'timeline') {
    const events = Array.isArray(vd.events)
      ? vd.events.filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object' && 'year' in ev && 'label' in ev))
      : [];
    if (events.length < 2) {
      visualType = 'split_dossier';
    } else {
      vd.events = events.slice(0, 5);
    }
  } else if (visualType === 'comparison') {
    let leftPts = Array.isArray(vd.leftPoints) ? vd.leftPoints.map(String).filter(Boolean) : [];
    let rightPts = Array.isArray(vd.rightPoints) ? vd.rightPoints.map(String).filter(Boolean) : [];
    if (leftPts.length === 0 && rightPts.length === 0) {
      if (bulletPoints.length >= 2) {
        const mid = Math.ceil(bulletPoints.length / 2);
        leftPts = bulletPoints.slice(0, mid);
        rightPts = bulletPoints.slice(mid);
      } else {
        visualType = 'split_dossier';
      }
    }
    if (visualType === 'comparison') {
      // Ensure neither side looks sparse if extra summary bullets exist
      if (leftPts.length < 3 && bulletPoints.length > 0) {
        for (const bp of bulletPoints) {
          if (leftPts.length >= 3) break;
          if (!leftPts.includes(bp) && !rightPts.includes(bp)) leftPts.push(bp);
        }
      }
      if (rightPts.length < 3 && bulletPoints.length > 0) {
        for (const bp of [...bulletPoints].reverse()) {
          if (rightPts.length >= 3) break;
          if (!rightPts.includes(bp) && !leftPts.includes(bp)) rightPts.push(bp);
        }
      }
      vd.leftPoints = leftPts.slice(0, 4);
      vd.rightPoints = rightPts.slice(0, 4);
    }
  } else if (visualType === 'india_map') {
    const states = Array.isArray(vd.highlightedStates)
      ? vd.highlightedStates.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && 'state' in s))
      : [];
    const pins = Array.isArray(vd.mapPins)
      ? vd.mapPins.filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && 'label' in p))
      : [];
    if (states.length === 0 && pins.length === 0) {
      visualType = 'split_dossier';
    } else {
      vd.highlightedStates = states.slice(0, 8);
      vd.mapPins = pins.slice(0, 6);
    }
  } else if (visualType === 'flowchart') {
    const steps = Array.isArray(vd.flowSteps)
      ? vd.flowSteps.filter(
          (st): st is { step: string; detail?: string; badge?: string; tone?: string } =>
            Boolean(st && typeof st === 'object' && 'step' in st && typeof (st as { step?: unknown }).step === 'string')
        )
      : [];
    if (steps.length < 2) {
      if (bulletPoints.length >= 3) {
        vd.flowSteps = bulletPoints.slice(0, 4).map((bp, sIdx) => ({
          step: bp.split(/[:—–-]/)[0].trim().slice(0, 38),
          detail: bp.slice(0, 74),
          badge: `Step ${sIdx + 1}`,
          tone: sIdx === bulletPoints.length - 1 ? 'accent' : 'neutral',
        }));
      } else {
        visualType = 'split_dossier';
      }
    } else {
      vd.flowSteps = steps.slice(0, 5);
    }
  } else if ((visualType === 'news_clipping' || visualType === 'highlighter_quote') && !String(vd.quote || '').trim()) {
    if (narration) {
      const firstSentences = narration.split(/(?<=[।.!?])\s+/).slice(0, 2).join(' ').trim();
      vd.quote = firstSentences.slice(0, 165) || narration.slice(0, 165);
    }
  }

  if (typeof vd.vectorPreset === 'string' && !ALLOWED_VECTOR_PRESETS.has(vd.vectorPreset)) {
    vd.vectorPreset = 'scales';
  }
  vd.backdropMode = vd.backdropMode === 'photo_backdrop' ? 'photo_backdrop' : 'default';
  const spatialPatch = sanitizeSpatialVisualData(vd);

  const rawImageQuery = String(vd.imageQuery || '').trim();
  const safeImageQuery =
    rawImageQuery ||
    keywords.find((k) => /^[a-zA-Z0-9\s\-]+$/.test(k)) ||
    (/^[a-zA-Z0-9\s\-]+$/.test(chapterTitle) ? chapterTitle : topicFallback.slice(0, 40));

  const rawBackdropQuery = String(vd.backdropQuery || '').trim().slice(0, 80);
  const rawSecondaryQuery = String(vd.secondaryImageQuery || '').trim().slice(0, 80);
  const backdropOpacity =
    typeof vd.backdropOpacity === 'number' && Number.isFinite(vd.backdropOpacity)
      ? Math.max(0.15, Math.min(0.65, Number(vd.backdropOpacity.toFixed(2))))
      : undefined;

  const wordCount = narration ? narration.split(/\s+/).filter(Boolean).length : 0;
  const wordEstimatedDur = wordCount > 0 ? Math.round(wordCount / 2.55) : 7;
  const rawDur = Number(scene.durationSec) || wordEstimatedDur;
  const durationSec = Math.max(4, Math.min(45, Math.round(Math.max(rawDur, wordCount > 18 ? wordEstimatedDur : 0))));

  return {
    id: `${idPrefix}_${Date.now()}_${idx + 1}`,
    sceneNumber: sceneNumberOffset + idx + 1,
    chapterTitle,
    durationSec,
    narration,
    deliveryCue: scene.deliveryCue ? String(scene.deliveryCue) : undefined,
    onScreenKeywords: keywords.length > 0 ? keywords : [chapterTitle],
    sourceCitation: scene.sourceCitation ? String(scene.sourceCitation) : undefined,
    visualType,
    visualData: {
      ...vd,
      ...spatialPatch,
      headline: String(vd.headline || chapterTitle),
      bulletPoints,
      imageQuery: safeImageQuery,
      ...(rawBackdropQuery ? { backdropQuery: rawBackdropQuery } : {}),
      ...(rawSecondaryQuery ? { secondaryImageQuery: rawSecondaryQuery } : {}),
      ...(backdropOpacity !== undefined ? { backdropOpacity } : {}),
    } as Record<string, unknown> & {
      headline: string;
      bulletPoints: string[];
      imageQuery: string;
      backdropQuery?: string;
      secondaryImageQuery?: string;
      backdropOpacity?: number;
      flowTitle?: string;
      flowSteps?: Array<{ step: string; detail?: string; badge?: string; tone?: string }>;
      quote?: string;
      backdropMode?: 'default' | 'photo_backdrop';
    },
  };
}

/** Anti-repetitive YouTube monetization pass: breaks back-to-back duplicate templates and adds dynamic photo backdrops */
function diversifyNormalizedScenes(scenes: ReturnType<typeof normalizeSceneRecord>[], visualStyle: string) {
  for (let i = 0; i < scenes.length; i++) {
    const cur = scenes[i];
    const prev = i > 0 ? scenes[i - 1] : null;
    if (prev && cur.visualType === prev.visualType) {
      if (cur.visualType === 'split_dossier') {
        const bps = cur.visualData.bulletPoints || [];
        if (bps.length >= 3) {
          cur.visualType = 'flowchart';
          cur.visualData.flowTitle = cur.visualData.headline || cur.chapterTitle;
          cur.visualData.flowSteps = bps.slice(0, 4).map((b, bi) => ({
            step: b.split(/[,:–-]/)[0].trim().slice(0, 34),
            detail: b,
            badge: `0${bi + 1}`,
            tone: bi === bps.length - 1 ? 'accent' : 'neutral',
          }));
        } else {
          cur.visualType = 'highlighter_quote';
          cur.visualData.quote = cur.visualData.quote || cur.narration.slice(0, 155);
        }
      } else if (cur.visualType === 'hook_title') {
        cur.visualType = 'split_dossier';
      }
    }

    // Assign Dhruv/Nitish full-bleed photo_backdrop on selective key scenes in documentary mode
    if (visualStyle === 'documentary') {
      const supportsBackdrop =
        cur.visualType === 'hook_title' ||
        cur.visualType === 'highlighter_quote' ||
        cur.visualType === 'news_clipping';
      if (supportsBackdrop && (i === 0 || i % 4 === 3)) {
        cur.visualData.backdropMode = 'photo_backdrop';
      }
    }
  }
  return scenes;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const RESEARCH_STOPWORDS = new Set([
  'me', 'mein', 'kya', 'ka', 'ki', 'ke', 'ko', 'se', 'par', 'pe', 'hai', 'hain', 'ho', 'hoga',
  'hogi', 'honge', 'tha', 'thi', 'the', 'kitna', 'kitni', 'kitne', 'kaise', 'kyun', 'kyu', 'kab',
  'kahan', 'kaun', 'batao', 'bataiye', 'samjhao', 'explain', 'explained', 'about', 'what', 'is',
  'are', 'was', 'were', 'will', 'would', 'could', 'should', 'can', 'how', 'why', 'when', 'where',
  'who', 'and', 'or', 'in', 'on', 'of', 'to', 'for', 'with', 'from', 'by', 'into', 'vs', 'versus',
  'pros', 'cons', 'latest', 'news', 'update', 'updates', 'complete', 'full', 'video', 'hindi',
  'hinglish', 'english', 'documentary', 'class', 'chapter', 'wala', 'wali', 'wale', 'aur', 'bhi',
  'nahi', 'na', 'ya', 'ek', 'kar', 'karna', 'karke', 'badal', 'jayega', 'badlega', 'badhengi',
]);

function extractResearchQueries(topic: string): {
  rawClean: string;
  focusedQuery: string;
  hasDevanagari: boolean;
} {
  const rawClean = topic
    .replace(/[^\p{L}\p{N}\s\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  const hasDevanagari = /[\u0900-\u097F]/.test(topic);
  const tokens = rawClean.split(/\s+/).filter(Boolean);
  const filtered = tokens.filter((t) => {
    const lower = t.toLowerCase();
    return !RESEARCH_STOPWORDS.has(lower) && (t.length > 1 || /^\d+$/.test(t));
  });
  const focusedQuery = (filtered.length >= 2 ? filtered : tokens).slice(0, 6).join(' ');
  return { rawClean, focusedQuery, hasDevanagari };
}

async function fetchTopicResearch(
  topic: string,
  allowSearchAgent = true
): Promise<{
  contextText: string;
  sources: { title: string; source: string }[];
  researchedAt: string;
}> {
  const researchedAt = new Date().toISOString();
  const { rawClean, focusedQuery, hasDevanagari } = extractResearchQueries(topic);
  if (rawClean.length < 3) return { contextText: '', sources: [], researchedAt };

  const headers = { 'User-Agent': 'VarnanStudio/1.0 (https://varnan.studio)' };
  const sources: { title: string; source: string }[] = [];
  const seenSourceKeys = new Set<string>();
  const lines: string[] = [];

  const addSource = (sourceName: string, title: string, line: string) => {
    const k = `${sourceName.toLowerCase()}::${title.toLowerCase().slice(0, 48)}`;
    if (seenSourceKeys.has(k)) return;
    seenSourceKeys.add(k);
    sources.push({ title, source: sourceName });
    lines.push(line);
  };

  const fetchGoogleNewsRss = async (q: string, lang: 'en' | 'hi', limit: number) => {
    try {
      const params = lang === 'hi' ? 'hl=hi&gl=IN&ceid=IN:hi' : 'hl=en-IN&gl=IN&ceid=IN:en';
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&${params}`;
      const res = await fetch(rssUrl, { headers, signal: AbortSignal.timeout(3800) });
      if (!res.ok) return 0;
      const xml = await res.text();
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      let match: RegExpExecArray | null;
      let count = 0;
      while ((match = itemRegex.exec(xml)) !== null && count < limit) {
        const block = match[1];
        const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
        const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || 'News';
        const rawPub = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
        const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '').trim();
        const source = decodeXmlEntities(rawSource);
        const pubShort = rawPub ? rawPub.slice(0, 16).trim() : '';
        if (title) {
          addSource(source, title, `- [News${pubShort ? `, ${pubShort}` : ''} | ${source}]: ${title}`);
          count++;
        }
      }
      return count;
    } catch {
      return 0;
    }
  };

  const fetchWikiBatch = async (q: string, wikiLang: 'en' | 'hi', limit = 3) => {
    try {
      const url =
        `https://${wikiLang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=` +
        encodeURIComponent(q) +
        `&gsrlimit=${limit}&prop=extracts&exintro=1&explaintext=1&exchars=1900&format=json`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(4500) });
      if (!res.ok) return 0;
      const json = (await res.json()) as {
        query?: {
          pages?: Record<string, { title?: string; index?: number; extract?: string }>;
        };
      };
      const pages = Object.values(json.query?.pages || {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      let added = 0;
      for (const page of pages) {
        const title = (page.title || '').trim();
        const extract = (page.extract || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
        if (title && extract.length > 60) {
          const srcLabel = wikiLang === 'hi' ? 'Hindi Wikipedia' : 'Wikipedia';
          addSource(srcLabel, title, `- [${srcLabel} | ${title}]: ${extract}`);
          added++;
        }
      }
      return added;
    } catch {
      return 0;
    }
  };

  const queryPrimary = focusedQuery.length >= 3 ? focusedQuery : rawClean;
  const [, , tavilyResult] = await Promise.all([
    fetchWikiBatch(queryPrimary, 'en', 3),
    fetchGoogleNewsRss(queryPrimary, 'en', 5),
    fetchTavilyResearch(rawClean, true),
    ...(hasDevanagari
      ? [fetchWikiBatch(rawClean, 'hi', 2), fetchGoogleNewsRss(rawClean, 'hi', 4)]
      : []),
  ]);

  if (tavilyResult.rawSnippets.length > 0) {
    lines.unshift(...tavilyResult.rawSnippets);
    for (const r of tavilyResult.results) {
      const k = `${r.source.toLowerCase()}::${r.title.toLowerCase().slice(0, 48)}`;
      if (!seenSourceKeys.has(k)) {
        seenSourceKeys.add(k);
        sources.unshift({ title: r.title, source: r.source });
      }
    }
  }

  // If Hinglish/phrasing yielded too little in English, also retry Hindi news & shorter keywords
  if (sources.length < 2 && queryPrimary !== rawClean) {
    await Promise.allSettled([
      fetchGoogleNewsRss(queryPrimary, 'hi', 3),
      fetchWikiBatch(rawClean, 'en', 2),
    ]);
  }

  // Stage-2 Fast Google Search Grounding Agent when still sparse or time-sensitive without Tavily
  const totalContextLen = lines.join('\n').length;
  const isTimeSensitive = /\b(2025|2026|2027|latest|news|bill|budget|election|update|recent|current|today|new)\b/i.test(topic);
  if (
    allowSearchAgent &&
    getGeminiKeys().length > 0 &&
    tavilyResult.rawSnippets.length === 0 &&
    (sources.length < 2 || (isTimeSensitive && totalContextLen < 900))
  ) {
    try {
      const todayStr = new Date().toISOString().slice(0, 10);
      const searchResp = await runAcrossGeminiKeys(
        undefined,
        (ai) =>
          ai.models.generateContent({
            model: MODELS.textFallback,
            contents: `Today is ${todayStr}. Using live web search, give a dense, factual 8-bullet research brief (with exact dates, names, percentages, and verified facts) about: "${topic.slice(0, 200)}"`,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
        0,
        7500
      );
      const groundedText = (searchResp.text || '').trim().slice(0, 2200);
      if (groundedText.length > 80) {
        lines.unshift(`- [Live Web Search Grounding | ${todayStr}]: ${groundedText}`);
        const chunks = searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        let webCount = 0;
        for (const ch of chunks) {
          const webTitle = ch.web?.title?.trim();
          const webDomain = ch.web?.domain?.trim() || 'Web Search';
          if (webTitle && webCount < 4) {
            sources.push({ title: webTitle, source: webDomain });
            webCount++;
          }
        }
        if (webCount === 0) {
          sources.unshift({ title: focusedQuery || rawClean, source: 'Google Search Grounding' });
        }
      }
    } catch {
      // Non-fatal: RSS/Wiki results still remain intact
    }
  }

  return {
    contextText: lines.join('\n').slice(0, 7200),
    sources: sources.slice(0, 10),
    researchedAt,
  };
}

app.post('/api/storyboard/generate', async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const inputText: unknown = body.inputText;
    // Options are checked against allowed values so nothing unexpected is pasted into the AI prompt.
    const mode = pick(body.mode, ['topic', 'script'] as const, 'topic');
    const visualStyle = pick(body.visualStyle, ['documentary', 'whiteboard'] as const, 'documentary');
    const aspectRatio = pick(body.aspectRatio, ['16:9', '9:16'] as const, '16:9');
    const targetLength = pick(body.targetLength, ['short', 'medium', 'long'] as const, 'medium');
    const language = pick(body.language, ['hinglish', 'hindi', 'english'] as const, 'hinglish');
    const niche = pick(body.niche, ['political', 'study'] as const, 'political');
    const researchGrounding = body.researchGrounding !== false;

    if (typeof inputText !== 'string' || inputText.trim().length < 3) {
      return res.status(400).json({ error: 'Please enter a topic or script (at least 3 characters).' });
    }
    if (inputText.length > 25000) {
      return res.status(400).json({ error: 'Input script is too long (max 25,000 characters).' });
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const research =
      mode === 'topic' && researchGrounding
        ? await fetchTopicResearch(inputText, true)
        : { contextText: '', sources: [], researchedAt: new Date().toISOString() };

    const visualThemeInput = pick(
      body.visualTheme,
      ['auto', 'obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const,
      'auto'
    );
    const themePool = ['obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const;
    const topicHash = Array.from(String(inputText)).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
    const visualTheme =
      visualThemeInput === 'auto'
        ? niche === 'study' && visualStyle === 'whiteboard'
          ? 'emerald_ink'
          : themePool[topicHash % themePool.length]
        : visualThemeInput;

    const sceneRange =
      targetLength === 'short'
        ? '5 to 6 fast-paced scenes (total ~60-75 seconds, 30-42 spoken words per scene = ~200 words total)'
        : targetLength === 'long'
          ? '13 to 16 deeply researched documentary/study scenes (total ~6-8 minutes, 65-90 spoken words / 4-5 rich sentences per scene = ~950-1300 words total)'
          : '9 to 11 well-researched explainer scenes (total ~3-4.5 minutes, 55-75 spoken words / 3-4 complete sentences per scene = ~550-750 words total)';

    const langRule =
      language === 'hindi'
        ? 'Write narration in natural conversational Hindi using Devanagari script (e.g., "क्या आपने कभी सोचा है...") while keeping onScreenKeywords, chart labels, and headlines crisp in English or clean Hinglish.'
        : language === 'english'
          ? 'Write narration, keywords, and visual labels in clear, engaging English.'
          : 'CRITICAL LANGUAGE RULE FOR NARRATION: Even if the topic was typed in Roman Hinglish, ALWAYS write Hindi words inside "narration" in Devanagari script and keep English nouns/terms in English (e.g., "क्या 2026 में भारत का political map पूरी तरह बदलने वाला है? 30 November 2026 को Parliament में Delimitation Bill पेश हुआ।"). NEVER write Romanized Hindi like "kya aapko pata hai" or "kaam kar rahi hai" inside narration! Keep onScreenKeywords, headlines, and chart labels in crisp English.';

    const modeRule =
      mode === 'script'
        ? `The user provided their OWN SCRIPT below. Preserve the user's meaning, facts, and structure faithfully—split their script cleanly into ${sceneRange} and design rich matching visualData for every scene.`
        : `Generate a complete, high-retention, deeply informative YouTube explainer storyboard on the topic below with ${sceneRange}.
- Follow a real documentary/teacher narrative arc: Scene 1 (gripping 5-second hook without "Hello friends"), Scene 2 (what actually happened / latest development with exact dates & names), Middle Scenes (historical context, constitutional/scientific/geographical breakdown, step-by-step cause/effect flowchart, exact numbers/data chart, stakeholder comparison, real-world example), Final Scene (what happens next + sharp takeaway question).
- NEVER write shallow 1-line summaries. Every scene narration MUST explain the WHY and HOW with concrete facts, numbers, dates, names, articles/formulas, or examples.`;

    const styleRule =
      visualStyle === 'whiteboard'
        ? 'Mix vector_sketch, flowchart, india_map (whenever geography/states are relevant), bar_chart, timeline, comparison, and hook_title visual types with clear study concepts, 3-4 analytical bulletPoints, imageQuery, and clean vectorPreset. Never use the same visualType consecutively.'
        : 'ANTI-REPETITION VISUAL VARIETY (Crucial for Vox / Dhruv Rathee / Nitish Rajput quality & YouTube monetization): Rotate diverse visualTypes dynamically — NEVER repeat the same visualType back-to-back! Use "india_map" whenever Indian states/regions/demographics/elections are discussed; use "flowchart" for processes/bills/cause-and-effect chains; use "bar_chart" whenever seats/money/growth numbers are compared; set backdropMode="photo_backdrop" on 2-3 key hook/quote/portrait scenes so full-bleed photos sit behind crisp typography. For person/leader/institution scenes, write exact real English person or place names in imageQuery (e.g. "Narendra Modi", "Supreme Court of India") so real portraits & photos load cleanly.';

    const nicheRule =
      niche === 'political'
        ? 'Maintain a neutral, balanced, evidence-backed documentary explainer tone suitable for YouTube advertiser-friendly monetization. Include grounded sourceCitation tags (e.g., Constitution Article, Bill name, ECI, PIB, IMF, or cited news outlet).'
        : 'Maintain an engaging, crystal-clear educational tone for students with accurate formulas/concepts, step-by-step reasoning, and NCERT/textbook-style sourceCitation tags.';

    const systemInstruction =
      `You are an expert YouTube Documentary & Educational Video Producer. Today's date is ${todayStr}. Produce deeply researched, substantive, visually diverse, policy-safe storyboards. Never repeat static layouts consecutively, never leave comparison boxes sparse (always 3-4 full points per side), and never use vague abstract words in imageQuery.`;

    const researchBlock = research.contextText
      ? `\nLIVE VERIFIED RESEARCH BRIEF (Fetched ${todayStr} — prioritize exact dates, names, numbers, and provisions from these sources):\n${research.contextText}\n`
      : `\nNote: Today's date is ${todayStr}. Ground claims in established public facts/constitutions/textbooks and clearly avoid fabricating unverified breaking news headlines.\n`;

    const prompt = `${modeRule}

Today's Date: ${todayStr}
Target Niche: ${niche}
Visual Mode: ${visualStyle} (${aspectRatio} aspect ratio)
${langRule}
${styleRule}
${nicheRule}
${researchBlock}

MANDATORY VisualData Rules (NEVER leave headline, bulletPoints, or imageQuery empty on ANY scene):
- Always populate "headline" (punchy 4-8 word English title)
- Always populate "bulletPoints" with 3-4 substantive factual points (6-14 words each with real stats/dates/reasons)
- Always populate "imageQuery" with 2-4 REAL English photo/portrait keywords (e.g. "Narendra Modi", "Indian Parliament building", "Supreme Court New Delhi", "Isaac Newton portrait")
- Set "durationSec" realistically to match spoken length (~words / 2.5 seconds).
1. hook_title: headline, subheadline, optional statNumber & statLabel, optional backdropMode ("photo_backdrop"|"default"), 3-4 bulletPoints, imageQuery.
2. news_clipping: publicationName, publicationDate, quote (1-2 factual lines), highlightPhrase (exact substring of quote), attribution, 3-4 bulletPoints, imageQuery.
3. split_dossier: headline, 3-4 bulletPoints, imageQuery (real person/place/photo query!).
4. highlighter_quote: quote, highlightPhrase, attribution, optional backdropMode ("photo_backdrop"|"default"), 3-4 bulletPoints, imageQuery.
5. bar_chart: chartTitle, unit, bars (3 to 5 items with numeric value — use this whenever comparing seats, budgets, percentages, rankings!), 3-4 bulletPoints, imageQuery.
6. timeline: timelineTitle, events (3 to 5 items with year & short label), 3-4 bulletPoints, imageQuery.
7. comparison: leftTitle, leftPoints (STRICTLY 3 to 4 rich, concrete bullets of 8-15 words each!), rightTitle, rightPoints (STRICTLY 3 to 4 rich, concrete bullets of 8-15 words each!), comparisonVerdict (1-line summary), bulletPoints, imageQuery.
8. india_map: mapTitle, mapFocusRegion ('all'|'north'|'south'|'west'|'east'|'northeast'), highlightedStates (2 to 6 Indian states with exact full state name + short stat value + color 'amber'|'crimson'|'blue'|'emerald'), optional mapPins, 3-4 bulletPoints, imageQuery.
9. flowchart: flowTitle, flowSteps (3 to 4 sequential cause-effect/process steps with step, detail, badge, tone 'neutral'|'accent'|'alert'), 3-4 bulletPoints, imageQuery.
10. vector_sketch: sketchTitle, conceptTag, vectorPreset (parliament|scales|ballot|map_pin|atom|prism_ray|brain|chart_trend|book|globe|megaphone|shield), 3-4 bulletPoints, imageQuery.

User Input (${mode === 'script' ? 'User Script' : 'Topic'}):
"""
${inputText.trim()}
"""`;

    const fallbackSchemaHint = `Return strictly valid JSON with keys:
- title (string)
- viralHooks (array of 3 objects: { angle, text })
- thumbnail ({ headlineText, subText, visualConcept, colorTip })
- policyGuide ({ disclosureRecommended: boolean, recommendedCategory: string, monetizationSafetyNotes: string[] })
- scenes (array matching the exact count & deep word-count target; each scene has: chapterTitle, durationSec, narration, deliveryCue, onScreenKeywords[], sourceCitation, visualType, visualData { backdropMode, headline, subheadline, statNumber, statLabel, quote, highlightPhrase, attribution, publicationName, publicationDate, bulletPoints[], imageQuery, chartTitle, unit, bars[{label,value,highlight}], timelineTitle, events[{year,label}], leftTitle, leftPoints[], rightTitle, rightPoints[], comparisonVerdict, mapTitle, mapFocusRegion, highlightedStates[{state,value,color}], mapPins[{label,lon,lat,note}], flowTitle, flowSteps[{step,detail,badge,tone}], sketchTitle, conceptTag, vectorPreset }).`;

    const rawText = await generateJsonWithSmartRouter({
      systemInstruction,
      userPrompt: prompt,
      schemaHint: fallbackSchemaHint,
      responseSchema: storyboardSchema,
      timeoutMs: 36_000,
      preferDeepThinking: true,
    });

    const parsed = parseModelJson(rawText);
    const topicFallback = inputText.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary analysis';

    const scenes = diversifyNormalizedScenes(
      Array.isArray(parsed.scenes)
        ? parsed.scenes.map((scene: Record<string, unknown>, idx: number) =>
            normalizeSceneRecord(scene, idx, 'scene', 0, 'split_dossier', topicFallback)
          )
        : [],
      visualStyle
    );

    const recommendedVoice = chooseBestVoiceForProject({
      niche,
      language,
      toneHint: String(parsed.title || inputText),
    });

    res.json({
      id: `proj_${Date.now()}`,
      title: String(parsed.title || inputText.slice(0, 60)),
      topic: inputText.slice(0, 120),
      niche,
      visualStyle,
      visualTheme,
      aspectRatio,
      language,
      recommendedVoice,
      viralHooks: Array.isArray(parsed.viralHooks) ? parsed.viralHooks : [],
      thumbnail: parsed.thumbnail || {
        headlineText: 'THE REAL TRUTH',
        subText: 'Full Breakdown',
        visualConcept: 'Bold high-contrast subject cutout with clean arrow pointing to key number.',
        colorTip: 'Charcoal backdrop with warm amber & white bold sans headline.',
      },
      policyGuide: parsed.policyGuide || {
        disclosureRecommended: false,
        recommendedCategory: niche === 'political' ? 'News & Politics (Educational Explainer)' : 'Education',
        monetizationSafetyNotes: [
          'Use neutral data-backed framing and keep source tags visible.',
          'Add background music + subtle SFX + studio voice for strongest YPP approval.',
        ],
      },
      scenes,
      ...(mode === 'topic' && researchGrounding
        ? {
            researchBrief: {
              query: inputText.slice(0, 90),
              researchedAt: research.researchedAt,
              status: research.sources.length > 0 ? ('grounded' as const) : ('no_hits' as const),
              sources: research.sources,
            },
          }
        : {}),
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    handleGeminiError(err, res);
  }
});

// ---------------- True Autonomous Scene-by-Scene Streaming Producer (SSE/NDJSON) ----------------
app.post('/api/storyboard/auto-produce-stream', async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const inputText: unknown = body.inputText;
  const mode = pick(body.mode, ['topic', 'script'] as const, 'topic');
  const visualStyle = pick(body.visualStyle, ['documentary', 'whiteboard'] as const, 'documentary');
  const aspectRatio = pick(body.aspectRatio, ['16:9', '9:16'] as const, '16:9');
  const targetLength = pick(body.targetLength, ['short', 'medium', 'long'] as const, 'medium');
  const language = pick(body.language, ['hinglish', 'hindi', 'english'] as const, 'hinglish');
  const niche = pick(body.niche, ['political', 'study'] as const, 'political');
  const researchGrounding = body.researchGrounding !== false;
  const blueprintInput = normalizeBlueprintDraft(
    body.blueprint,
    typeof inputText === 'string' ? inputText : 'Documentary Explainer'
  );

  if (!blueprintInput && (typeof inputText !== 'string' || inputText.trim().length < 3)) {
    return res.status(400).json({ error: 'Please enter a topic or script (at least 3 characters).' });
  }
  if (typeof inputText === 'string' && inputText.length > 25000) {
    return res.status(400).json({ error: 'Input script is too long (max 25,000 characters).' });
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  const emit = (payload: Record<string, unknown>) => {
    if (clientClosed || res.writableEnded) return;
    try {
      res.write(`${JSON.stringify(payload)}\n`);
    } catch {
      clientClosed = true;
    }
  };

  try {
    const topicString = (blueprintInput?.topic || String(inputText || '')).trim();
    const todayStr = new Date().toISOString().slice(0, 10);
    const topicFallback = topicString.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary explainer';

    // Stage 1: Extensive Multi-Source Research (Tavily + Wikipedia + News + Grounding)
    emit({
      type: 'status',
      stage: 'research',
      message: 'Deep web research chal rahi hai (Tavily, Wikipedia, latest news & verified stats)...',
      percent: 8,
    });

    const research =
      mode === 'topic' && researchGrounding
        ? await fetchTopicResearch(topicString, true)
        : { contextText: '', sources: [], researchedAt: new Date().toISOString() };

    if (clientClosed) return;
    emit({
      type: 'research_complete',
      sources: research.sources,
      summaryPreview: research.contextText.slice(0, 320),
    });

    // Visual Theme
    const visualThemeInput = pick(
      body.visualTheme,
      ['auto', 'obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const,
      'auto'
    );
    const themePool = ['obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const;
    const topicHash = Array.from(topicString).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
    const visualTheme =
      visualThemeInput === 'auto'
        ? niche === 'study' && visualStyle === 'whiteboard'
          ? 'emerald_ink'
          : themePool[topicHash % themePool.length]
        : visualThemeInput;

    // Stage 2: Viral Master Outline & Suited Voice Selection
    emit({
      type: 'status',
      stage: 'outline',
      message: 'Viral narrative arc, suited narrator voice aur scene-by-scene blueprint plan ho raha hai...',
      percent: 18,
    });

    const planCountSpec = getTargetScenePlanCount(
      targetLength,
      blueprintInput ? blueprintInput.scenes.length : undefined
    );

    const outlineSchema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        recommendedTone: {
          type: Type.STRING,
          description: 'Voice mood hint: e.g. serious investigative male, warm conversational female, energetic teacher',
        },
        viralHooks: storyboardSchema.properties.viralHooks,
        thumbnail: storyboardSchema.properties.thumbnail,
        policyGuide: storyboardSchema.properties.policyGuide,
        outlineScenes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              sceneNumber: { type: Type.INTEGER },
              chapterTitle: { type: Type.STRING },
              purpose: { type: Type.STRING },
              visualType: { type: Type.STRING },
              keyFactsToCover: { type: Type.ARRAY, items: { type: Type.STRING } },
              backdropQuery: { type: Type.STRING },
              imageQuery: { type: Type.STRING },
              secondaryImageQuery: { type: Type.STRING },
            },
            required: ['chapterTitle', 'purpose', 'visualType', 'keyFactsToCover', 'imageQuery'],
          },
        },
      },
      required: ['title', 'viralHooks', 'thumbnail', 'policyGuide', 'outlineScenes'],
    };

    let outlineParsed: {
      title?: string;
      recommendedTone?: string;
      viralHooks?: Array<{ angle: string; text: string }>;
      thumbnail?: { headlineText: string; subText: string; visualConcept: string; colorTip: string };
      policyGuide?: { disclosureRecommended: boolean; recommendedCategory: string; monetizationSafetyNotes: string[] };
      outlineScenes?: AutoProduceOutlineScene[];
    } = {};

    if (blueprintInput && blueprintInput.scenes.length > 0) {
      // User already agreed on an exact Script Architect blueprint: honor every scene faithfully
      outlineParsed = {
        title: blueprintInput.title,
        recommendedTone: niche === 'political' ? 'serious documentary male' : 'clear study teacher female',
        viralHooks: [
          { angle: 'Hook Scene 1', text: blueprintInput.scenes[0]?.narration.slice(0, 120) || blueprintInput.title },
          { angle: 'Curiosity Gap', text: `${blueprintInput.title} — kya hai asli sach aur numbers?` },
          { angle: 'Shocking Takeaway', text: blueprintInput.scenes[blueprintInput.scenes.length - 1]?.narration.slice(0, 120) || blueprintInput.title },
        ],
        thumbnail: {
          headlineText: blueprintInput.title.slice(0, 26).toUpperCase(),
          subText: `${blueprintInput.scenes.length} Scenes Deep-Dive`,
          visualConcept: `High-contrast ${niche} thumbnail with bold cutout photo and data graphic.`,
          colorTip: 'Charcoal + Amber high contrast',
        },
        policyGuide: {
          disclosureRecommended: false,
          recommendedCategory: niche === 'political' ? 'News & Politics (Neutral Explainer)' : 'Education',
          monetizationSafetyNotes: ['Use balanced evidence-backed narration with source citations.'],
        },
        outlineScenes: blueprintInput.scenes.map((sc) => ({
          sceneNumber: sc.sceneNumber,
          chapterTitle: sc.chapterTitle,
          purpose: `Produce agreed script scene cleanly: ${sc.narration.slice(0, 180)}`,
          visualType: sc.visualType,
          keyFactsToCover: sc.bulletPoints.length > 0 ? sc.bulletPoints : [sc.narration.slice(0, 120)],
          backdropQuery: sc.backdropQuery || `${blueprintInput.topic.slice(0, 35)} atmosphere`,
          imageQuery: sc.imageQuery,
          secondaryImageQuery: sc.secondaryImageQuery,
        })),
      };
    } else {
      const outlineSystem = `You are an elite Viral YouTube Documentary Showrunner (Vox / Johnny Harris / Dhruv Rathee / Nitish Rajput standard). Today: ${todayStr}.
Plan a gripping ${planCountSpec.min}-${planCountSpec.max} scene outline that avoids repetitive templates and puts diverse visual storytelling + real factual depth first.`;

      const outlinePrompt = `${mode === 'script' ? 'Break the USER SCRIPT below faithfully into scenes' : 'Design a master viral documentary/study outline'} (${planCountSpec.min}-${planCountSpec.max} scenes).
Topic/Script:
"""
${topicString.slice(0, 14000)}
"""
Niche: ${niche} | Style: ${visualStyle} | Language: ${language} | Aspect: ${aspectRatio}.
${research.contextText ? `\nVerified Live Research:\n${research.contextText.slice(0, 4800)}\n` : ''}

RULES FOR MASTER OUTLINE:
1. NEVER repeat the same visualType consecutively across adjacent scenes! Mix: hook_title, india_map (whenever Indian states/regions matter), bar_chart (for numbers/comparisons), flowchart (cause-effect/process), timeline, comparison (pros vs cons / entity A vs B), news_clipping, highlighter_quote, split_dossier, vector_sketch (great in study/whiteboard).
2. For EVERY scene provide:
   - backdropQuery (2-4 English words for atmospheric background photo — e.g. behind map/chart/comparison)
   - imageQuery (2-4 English words for MAIN foreground photo/person/object — DIFFERENT subject from backdropQuery!)
   - secondaryImageQuery (optional 2nd distinct photo for comparison/dual evidence scenes!)
3. Every keyFactsToCover array must list 3-4 concrete facts/numbers/dates from research or verified knowledge.`;

      const outlineRaw = await generateJsonWithSmartRouter({
        systemInstruction: outlineSystem,
        userPrompt: outlinePrompt,
        schemaHint:
          'Return JSON with: title, recommendedTone, viralHooks[{angle,text}], thumbnail{headlineText,subText,visualConcept,colorTip}, policyGuide{disclosureRecommended,recommendedCategory,monetizationSafetyNotes[]}, outlineScenes[{sceneNumber,chapterTitle,purpose,visualType,keyFactsToCover[],backdropQuery,imageQuery,secondaryImageQuery}].',
        responseSchema: outlineSchema,
        timeoutMs: 30_000,
        preferDeepThinking: true,
      });
      outlineParsed = parseModelJson(outlineRaw);
    }

    if (clientClosed) return;

    const projectTitle = String(outlineParsed.title || topicString.slice(0, 60)).slice(0, 140);
    const recommendedVoice =
      blueprintInput?.recommendedVoice ||
      chooseBestVoiceForProject({
        niche,
        language,
        toneHint: outlineParsed.recommendedTone || topicString,
      });

    const rawOutlineScenes = Array.isArray(outlineParsed.outlineScenes)
      ? outlineParsed.outlineScenes.slice(0, 16)
      : [];
    const normalizedOutline: AutoProduceOutlineScene[] = rawOutlineScenes.map((os, idx) => {
      const vtRaw = String(os.visualType || (idx === 0 ? 'hook_title' : 'split_dossier'));
      const visualType = (ALLOWED_VISUAL_TYPES.has(vtRaw) ? vtRaw : 'split_dossier') as SceneVisualType;
      return {
        sceneNumber: idx + 1,
        chapterTitle: String(os.chapterTitle || `Chapter ${idx + 1}`).slice(0, 70),
        purpose: String(os.purpose || 'Explain core step with verified facts'),
        visualType,
        keyFactsToCover: Array.isArray(os.keyFactsToCover) ? os.keyFactsToCover.map(String).slice(0, 5) : [],
        backdropQuery: os.backdropQuery ? String(os.backdropQuery).slice(0, 60) : undefined,
        imageQuery: String(os.imageQuery || topicFallback).slice(0, 60),
        secondaryImageQuery: os.secondaryImageQuery ? String(os.secondaryImageQuery).slice(0, 60) : undefined,
      };
    });

    if (normalizedOutline.length === 0) {
      throw new Error('Could not build scene outline. Please refine your prompt and retry.');
    }

    // Break consecutive identical visualTypes in the outline itself before scene generation
    for (let i = 1; i < normalizedOutline.length; i++) {
      if (normalizedOutline[i].visualType === normalizedOutline[i - 1].visualType) {
        normalizedOutline[i].visualType = i % 3 === 1 ? 'flowchart' : i % 3 === 2 ? 'bar_chart' : 'comparison';
      }
    }

    const projectId = `proj_${Date.now()}`;
    const projectShell = {
      id: projectId,
      title: projectTitle,
      topic: topicString.slice(0, 140),
      niche,
      visualStyle,
      visualTheme,
      aspectRatio,
      language,
      recommendedVoice,
      viralHooks: Array.isArray(outlineParsed.viralHooks) ? outlineParsed.viralHooks.slice(0, 3) : [],
      thumbnail: outlineParsed.thumbnail || {
        headlineText: projectTitle.slice(0, 26).toUpperCase(),
        subText: 'Deep Breakdown',
        visualConcept: 'Bold foreground cutout with clean arrow and chart highlight.',
        colorTip: 'Charcoal + Amber',
      },
      policyGuide: outlineParsed.policyGuide || {
        disclosureRecommended: false,
        recommendedCategory: niche === 'political' ? 'News & Politics (Educational Explainer)' : 'Education',
        monetizationSafetyNotes: ['Neutral data-backed framing with visible source citations.'],
      },
      ...(mode === 'topic' && researchGrounding
        ? {
            researchBrief: {
              query: topicString.slice(0, 90),
              researchedAt: research.researchedAt,
              status: research.sources.length > 0 ? ('grounded' as const) : ('no_hits' as const),
              sources: research.sources,
            },
          }
        : {}),
      createdAt: new Date().toISOString(),
      totalScenes: normalizedOutline.length,
    };

    emit({
      type: 'outline_complete',
      projectShell,
      outlineScenes: normalizedOutline,
    });

    // Stage 3: Sequential Scene-by-Scene Generation + Multi-Layer Visual Resolution + Auto Suited TTS Voice
    const completedScenes: StoryboardScene[] = [];
    const usedImageUrls = new Set<string>();
    const singleSceneSchema = storyboardSchema.properties.scenes.items;
    const singleSceneSystem = `You are the Chief Scene Producer & Scriptwriter at Varnan Studio (Today: ${todayStr}). Write ONE deeply researched, visually vivid, non-repetitive scene at a time. NEVER write shallow 2-3 word bullets.`;

    for (let i = 0; i < normalizedOutline.length; i++) {
      if (clientClosed) return;
      const outlineScene = normalizedOutline[i];
      const basePct = 22 + Math.round((i / normalizedOutline.length) * 74);

      emit({
        type: 'status',
        stage: 'scene',
        message: `Scene ${i + 1}/${normalizedOutline.length}: "${outlineScene.chapterTitle}" likha ja raha hai (deep script + dual images + suited voice)...`,
        percent: basePct,
      });

      const prevNarration =
        i > 0 ? completedScenes[i - 1]?.narration.slice(-240) : undefined;

      const scenePrompt = buildSingleSceneProductionPrompt({
        topic: topicString,
        title: projectTitle,
        niche,
        visualStyle,
        language,
        sceneNumber: i + 1,
        totalScenes: normalizedOutline.length,
        outlineScene,
        previousSceneSummary: prevNarration,
        researchContext: research.contextText,
        todayStr,
      });

      let rawSceneObj: Record<string, unknown> = {};
      try {
        const sceneJsonStr = await generateJsonWithSmartRouter({
          systemInstruction: singleSceneSystem,
          userPrompt: scenePrompt,
          schemaHint:
            'Return strictly valid JSON for ONE scene object with keys: chapterTitle, durationSec, narration, deliveryCue, onScreenKeywords[], sourceCitation, visualType, visualData{...}.',
          responseSchema: singleSceneSchema,
          timeoutMs: 26_000,
          preferDeepThinking: i === 0 || outlineScene.visualType === 'india_map' || outlineScene.visualType === 'bar_chart',
          providerRotationIndex: i,
        });
        rawSceneObj = parseModelJson(sceneJsonStr);
      } catch {
        // Resilient fallback constructed from rich outline facts so pipeline never aborts mid-video
        rawSceneObj = {
          chapterTitle: outlineScene.chapterTitle,
          durationSec: 16,
          narration: `${outlineScene.chapterTitle}: ${outlineScene.keyFactsToCover.join('. ')}.`,
          onScreenKeywords: [outlineScene.chapterTitle, outlineScene.visualType],
          visualType: outlineScene.visualType,
          visualData: {
            headline: outlineScene.chapterTitle,
            bulletPoints: outlineScene.keyFactsToCover,
            backdropQuery: outlineScene.backdropQuery,
            imageQuery: outlineScene.imageQuery,
            secondaryImageQuery: outlineScene.secondaryImageQuery,
            backdropMode: 'photo_backdrop',
          },
        };
      }

      const normalized = normalizeSceneRecord(
        rawSceneObj,
        i,
        'scene_auto',
        0,
        outlineScene.visualType,
        topicFallback
      ) as unknown as StoryboardScene;

      // Resolve distinct backdrop + foreground + optional 2nd comparison image in parallel
      const mediaLayers = await resolveSceneMediaLayers(normalized, usedImageUrls);
      const enrichedScene: StoryboardScene = {
        ...normalized,
        ...(mediaLayers.imageDataUrl
          ? {
              imageDataUrl: mediaLayers.imageDataUrl,
              imageCredit: mediaLayers.imageCredit,
              imageSourceUrl: mediaLayers.imageSourceUrl,
            }
          : {}),
        ...(mediaLayers.backdropImageDataUrl
          ? {
              backdropImageDataUrl: mediaLayers.backdropImageDataUrl,
              backdropImageCredit: mediaLayers.backdropImageCredit,
              backdropImageSourceUrl: mediaLayers.backdropImageSourceUrl,
            }
          : {}),
        ...(mediaLayers.secondaryImageDataUrl
          ? {
              secondaryImageDataUrl: mediaLayers.secondaryImageDataUrl,
              secondaryImageCredit: mediaLayers.secondaryImageCredit,
              secondaryImageSourceUrl: mediaLayers.secondaryImageSourceUrl,
            }
          : {}),
      };

      // Auto-synthesize suited voiceover audio for this scene cleanly
      const audioPayload = await synthesizeEdgeTtsWithFallback(
        enrichedScene.narration,
        recommendedVoice
      );

      completedScenes.push(enrichedScene);
      const donePct = 22 + Math.round(((i + 1) / normalizedOutline.length) * 76);

      emit({
        type: 'scene_complete',
        sceneIndex: i,
        totalScenes: normalizedOutline.length,
        scene: enrichedScene,
        ...(audioPayload ? { audio: audioPayload } : {}),
        percent: donePct,
      });
    }

    if (clientClosed) return;
    emit({
      type: 'status',
      stage: 'done',
      message: `Complete! All ${completedScenes.length} deep scenes, layered images aur AI voiceover ready hain.`,
      percent: 100,
    });
    emit({
      type: 'complete',
      project: {
        ...projectShell,
        scenes: completedScenes,
      },
    });
    res.end();
  } catch (err) {
    const cleanMsg = redactSecrets(err instanceof Error ? err.message : 'Auto-production failed.');
    emit({ type: 'error', error: cleanMsg.slice(0, 320) });
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/storyboard/expand', async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const visualStyle = pick(body.visualStyle, ['documentary', 'whiteboard'] as const, 'documentary');
    const language = pick(body.language, ['hinglish', 'hindi', 'english'] as const, 'hinglish');
    const niche = pick(body.niche, ['political', 'study'] as const, 'political');

    if (typeof body.title !== 'string' || !body.title.trim()) {
      return res.status(400).json({ error: 'Project title is required to expand chapters.' });
    }
    const title: string = body.title.trim().slice(0, 200);
    const topic: string = typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim().slice(0, 200) : title;
    const existingChapters: string[] = Array.isArray(body.existingChapters)
      ? body.existingChapters.slice(0, 40).map((c: unknown) => String(c).slice(0, 120))
      : [];

    const todayStr = new Date().toISOString().slice(0, 10);
    const research = await fetchTopicResearch(topic, false);

    const expandSchema = {
      type: Type.OBJECT,
      properties: {
        scenes: storyboardSchema.properties.scenes,
      },
      required: ['scenes'],
    };

    const langRule =
      language === 'hindi'
        ? 'Narration in natural Devanagari Hindi.'
        : language === 'english'
          ? 'Narration in clear English.'
          : 'Narration in natural Devanagari Hinglish with English technical/analytical keywords.';

    const researchBlock = research.contextText
      ? `\nVerified background facts:\n${research.contextText.slice(0, 1800)}\n`
      : '';

    const prompt = `Today's date is ${todayStr}. Continue this YouTube ${niche} explainer video titled "${title}" (Topic: "${topic}").
Existing chapters already covered: ${existingChapters.length > 0 ? existingChapters.join(', ') : 'Intro'}.
${researchBlock}
Generate 4 deeper, non-repetitive follow-up scenes (next analytical data, counter-arguments, real case study, and strong takeaway) in ${visualStyle} style.
Each scene narration MUST be rich and substantive (55-75 spoken words, 3-4 clear sentences, durationSec ~20-28s) and MUST populate headline, 3-4 analytical bulletPoints, sourceCitation, and a 2-4 word English imageQuery.
${langRule}`;

    let rawText = '';
    try {
      let response;
      try {
        response = await runAcrossGeminiKeys(undefined, (ai) =>
          ai.models.generateContent({
            model: MODELS.textPrimary,
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: expandSchema,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          })
        );
      } catch (primaryErr) {
        if (shouldTryNextModel(primaryErr)) {
          response = await runAcrossGeminiKeys(undefined, (ai) =>
            ai.models.generateContent({
              model: MODELS.textFallback,
              contents: prompt,
              config: {
                responseMimeType: 'application/json',
                responseSchema: expandSchema,
              },
            })
          );
        } else {
          throw primaryErr;
        }
      }
      rawText = (response.text ?? '{"scenes":[]}').trim();
    } catch (geminiErr) {
      if (shouldTryNextModel(geminiErr)) {
        const backupJson = await generateJsonWithFallbackProviders(
          'Return strictly valid JSON with key "scenes" containing 4 deep follow-up scene objects (chapterTitle, durationSec, narration, deliveryCue, onScreenKeywords, sourceCitation, visualType, visualData).',
          prompt
        );
        if (!backupJson) throw geminiErr;
        rawText = backupJson;
      } else {
        throw geminiErr;
      }
    }

    const parsed = parseModelJson(rawText);
    // use the real chapter count (not the capped list) so new scene ids never collide with old ones
    const startNum = Array.isArray(body.existingChapters) ? body.existingChapters.length : 0;
    const topicFallback = topic.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary explainer';
    const scenes = diversifyNormalizedScenes(
      Array.isArray(parsed.scenes)
        ? parsed.scenes.map((scene: Record<string, unknown>, idx: number) =>
            normalizeSceneRecord(scene, idx, 'scene_exp', startNum, 'split_dossier', topicFallback)
          )
        : [],
      visualStyle
    );

    res.json({ scenes });
  } catch (err) {
    handleGeminiError(err, res);
  }
});

app.post('/api/storyboard/chat-edit', async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (message.length < 2 || message.length > 1500) {
      return res.status(400).json({ error: 'Please write a short instruction (2-1500 characters).' });
    }

    const rawProject = (body.project || {}) as Record<string, unknown>;
    const rawScenes = Array.isArray(rawProject.scenes) ? rawProject.scenes : [];
    if (rawScenes.length === 0) {
      return res.status(400).json({ error: 'No scenes found in the current project.' });
    }

    const activeSceneIndex = Math.max(
      0,
      Math.min(rawScenes.length - 1, Number(body.activeSceneIndex ?? 0) || 0)
    );
    const title = String(rawProject.title || 'Varnan Explainer').slice(0, 180);
    const topic = String(rawProject.topic || title).slice(0, 220);
    const niche = pick(rawProject.niche, ['political', 'study'] as const, 'political');
    const visualStyle = pick(rawProject.visualStyle, ['documentary', 'whiteboard'] as const, 'documentary');
    const visualTheme = pick(
      rawProject.visualTheme,
      ['obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const,
      'obsidian'
    );
    const aspectRatio = pick(rawProject.aspectRatio, ['16:9', '9:16'] as const, '16:9');
    const language = pick(rawProject.language, ['hinglish', 'hindi', 'english'] as const, 'hinglish');
    const explicitVerify = body.verifyFacts === true;

    const needsFactCheck =
      explicitVerify ||
      /\b(verify|check|fact|latest|recent|update|stats|data|sahi|galat|galti|proof|source|2025|2026|2027|news|search)\b/i.test(
        message
      );

    const activeSceneObj = (rawScenes[activeSceneIndex] || {}) as Record<string, unknown>;
    const activeChapter = String(activeSceneObj.chapterTitle || '');
    const research = needsFactCheck
      ? await fetchTopicResearch(`${topic} ${activeChapter} ${message}`.slice(0, 180), true)
      : { contextText: '', sources: [], researchedAt: new Date().toISOString() };

    const history = Array.isArray(body.history)
      ? body.history
          .slice(-6)
          .map((h: unknown) => {
            const item = h as { role?: string; text?: string };
            const role = item.role === 'assistant' ? 'Director' : 'Creator';
            return `${role}: ${String(item.text || '').slice(0, 240)}`;
          })
          .join('\n')
      : '';

    const sceneDigest = rawScenes.map((s: unknown, i: number) => {
      const sc = (s || {}) as Record<string, unknown>;
      const vd = (sc.visualData || {}) as Record<string, unknown>;
      return {
        sceneIndex: i,
        sceneNumber: i + 1,
        chapterTitle: String(sc.chapterTitle || ''),
        durationSec: Number(sc.durationSec || 6),
        visualType: String(sc.visualType || 'hook_title'),
        narration: String(sc.narration || '').slice(0, 650),
        onScreenKeywords: Array.isArray(sc.onScreenKeywords) ? sc.onScreenKeywords.slice(0, 4) : [],
        sourceCitation: sc.sourceCitation ? String(sc.sourceCitation) : '',
        hasPhotoAttached: Boolean(sc.hasImage),
        hasBackdropAttached: Boolean(sc.hasBackdropImage),
        hasSecondaryPhotoAttached: Boolean(sc.hasSecondaryImage),
        visualData: {
          backdropMode: vd.backdropMode || 'default',
          backdropQuery: vd.backdropQuery || '',
          backdropOpacity: typeof vd.backdropOpacity === 'number' ? vd.backdropOpacity : 0.35,
          imageOffsetX: typeof vd.imageOffsetX === 'number' ? vd.imageOffsetX : 0,
          imageOffsetY: typeof vd.imageOffsetY === 'number' ? vd.imageOffsetY : 0,
          imageZoom: typeof vd.imageZoom === 'number' ? vd.imageZoom : 1,
          mediaSide: vd.mediaSide || 'left',
          captionOffsetY: typeof vd.captionOffsetY === 'number' ? vd.captionOffsetY : 0,
          headline: vd.headline || '',
          subheadline: vd.subheadline || '',
          quote: vd.quote || '',
          highlightPhrase: vd.highlightPhrase || '',
          bulletPoints: Array.isArray(vd.bulletPoints) ? vd.bulletPoints.slice(0, 4) : [],
          imageQuery: vd.imageQuery || '',
          secondaryImageQuery: vd.secondaryImageQuery || '',
          chartTitle: vd.chartTitle,
          unit: vd.unit,
          bars: vd.bars,
          timelineTitle: vd.timelineTitle,
          events: vd.events,
          leftTitle: vd.leftTitle,
          leftPoints: vd.leftPoints,
          rightTitle: vd.rightTitle,
          rightPoints: vd.rightPoints,
          comparisonVerdict: vd.comparisonVerdict,
          mapTitle: vd.mapTitle,
          mapFocusRegion: vd.mapFocusRegion,
          highlightedStates: vd.highlightedStates,
          flowTitle: vd.flowTitle,
          flowSteps: vd.flowSteps,
          sketchTitle: vd.sketchTitle,
          conceptTag: vd.conceptTag,
          vectorPreset: vd.vectorPreset,
        },
      };
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    const langRule =
      language === 'hindi'
        ? 'Write updated narration in natural conversational Hindi using Devanagari script.'
        : language === 'english'
          ? 'Write updated narration in clear, crisp English.'
          : 'CRITICAL FOR NARRATION: Write Hindi words in Devanagari script with English technical/political keywords (e.g. "2026 के बाद India में seats 850 तक बढ़ सकती हैं।"). NEVER use Romanized Hindi in narration.';

    const chatEditSchema = {
      type: Type.OBJECT,
      properties: {
        assistantReply: {
          type: Type.STRING,
          description: 'Short friendly Hinglish reply describing ONLY the actual field changes placed in operations.',
        },
        operations: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              op: {
                type: Type.STRING,
                description: 'One of: update_scene, add_scene, delete_scene, update_project_style',
              },
              sceneIndex: {
                type: Type.INTEGER,
                description:
                  '0-based scene index to modify/delete, or insert position for add_scene (defaults to active scene).',
              },
              summary: {
                type: Type.STRING,
                description: 'Ultra-short chip label (3-7 words), e.g. "Scene 2: Switched to India Map"',
              },
              fetchNewPhoto: {
                type: Type.BOOLEAN,
                description:
                  'Set true when adding, changing, or swapping the MAIN foreground photo on this scene.',
              },
              fetchBackdropPhoto: {
                type: Type.BOOLEAN,
                description:
                  'Set true when adding or changing the subtle atmospheric BACKDROP photo behind a map, chart, comparison, quote, or card.',
              },
              fetchSecondaryPhoto: {
                type: Type.BOOLEAN,
                description:
                  'Set true when adding or changing a SECOND comparison/evidence photo in the same scene.',
              },
              generateAiImagePrompt: {
                type: Type.STRING,
                description:
                  'Set this when the creator asks for AI artwork/illustration for the foreground image.',
              },
              generateBackdropAiPrompt: {
                type: Type.STRING,
                description:
                  'Set this when generating custom AI artwork specifically for the scene backdrop.',
              },
              generateSecondaryAiPrompt: {
                type: Type.STRING,
                description:
                  'Set this when generating custom AI artwork specifically for the second foreground image.',
              },
              visualType: {
                type: Type.STRING,
                description:
                  'Set when changing layout: hook_title, news_clipping, split_dossier, highlighter_quote, bar_chart, timeline, comparison, india_map, flowchart, or vector_sketch',
              },
              chapterTitle: { type: Type.STRING },
              durationSec: { type: Type.NUMBER },
              narration: {
                type: Type.STRING,
                description: 'Updated spoken script for this scene whenever content/facts/length changes.',
              },
              onScreenKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
              sourceCitation: {
                type: Type.STRING,
                description: 'Verified source tag, e.g. "Source: ECI / Lok Sabha 2026"',
              },
              visualData: {
                ...storyboardSchema.properties.scenes.items.properties.visualData,
                description:
                  'REQUIRED for update_scene/add_scene whenever visual content changes: include changed headline, backdropMode, backdropQuery, backdropOpacity, 3-4 rich factual bulletPoints, imageQuery, secondaryImageQuery, or chart/map/flowchart/comparison items.',
              },
              visualTheme: { type: Type.STRING },
              visualStyle: { type: Type.STRING },
              aspectRatio: { type: Type.STRING },
            },
            required: ['op', 'sceneIndex', 'summary'],
          },
        },
      },
      required: ['assistantReply', 'operations'],
    };

    const systemInstruction = `You are the live AI Video Co-Director inside Varnan Studio. Today's date is ${todayStr}.
The creator is watching their video preview (currently focused on Scene #${activeSceneIndex + 1}) and telling you exact changes in Hinglish/English/Hindi.
CRITICAL OBEDIENCE RULE: Follow EVERY instruction literally and accurately — NEVER invent excuses or return empty fields!

Exact Field Mappings (USE THESE):
1. SPATIAL PHOTO & CAPTION POSITIONING:
   - "photo thoda neeche karo / move image down": increase visualData.imageOffsetY by +15 to +22 (range -45..45, check current value in sceneDigest).
   - "photo thoda upar karo / head cut ho raha": decrease visualData.imageOffsetY by -15 AND/OR set visualData.imageZoom = 0.85.
   - "photo left / right khiskao": adjust visualData.imageOffsetX (-45..45) OR swap side via visualData.mediaSide = "right" / "left" / "bottom" / "top".
   - "photo zoom out / chota karo": set visualData.imageZoom = 0.82 (range 0.65..2.0). "zoom in": set 1.25.
   - "caption upar / neeche karo": set visualData.captionOffsetY = -18 (up) or +12 (down).
2. DUAL IMAGES & BACKDROP LAYERS (Maps, Charts, Comparisons, Dossiers):
   - "backdrop me alag image lagao / map ya chart ke peeche photo lagao": set fetchBackdropPhoto = true AND set visualData.backdropQuery (different English query from imageQuery!) AND optionally backdropOpacity = 0.35.
   - "do image lagao / 2 photos / right side comparison photo": set fetchSecondaryPhoto = true AND set visualData.secondaryImageQuery (distinct 2nd English subject query!).
   - "dusri photo lagao / change photo": set fetchNewPhoto = true AND set visualData.imageQuery.
3. DEEP CONTENT & NO SHALLOW POINTS:
   - When asked to improve depth/points/facts/script, write 45-85 spoken words in narration AND 3-4 substantive factual bulletPoints (8-16 words each with exact figures/dates/reasoning) — NEVER 2-3 word filler bullets!
   - Never leave bars (<2), events (<2), flowSteps (<2), leftPoints/rightPoints (<3 each), or highlightedStates empty.
4. TARGETING & ANTI-HALLUCINATION:
   - "is scene / yahan / this scene" -> sceneIndex = ${activeSceneIndex}. "scene 3" -> sceneIndex = 2. "sab scenes / poori video" -> emit operations for each relevant scene!
   - NEVER emit update_scene with unchanged fields.
   - If the user asks a pure question without requesting an edit, answer clearly in assistantReply with operations: [].
   - ${langRule}`;

    const prompt = `Project Metadata:
- Title: "${title}"
- Topic: "${topic}"
- Niche: ${niche} | Style: ${visualStyle} | Theme: ${visualTheme} | Aspect: ${aspectRatio} | Language: ${language}
- Currently Focused Scene: Scene #${activeSceneIndex + 1} (sceneIndex ${activeSceneIndex})
${research.contextText ? `\nLIVE VERIFIED RESEARCH BRIEF (${todayStr} — extract exact numbers/dates/names/sources):\n${research.contextText}\n` : ''}
${history ? `\nRecent Director Chat:\n${history}\n` : ''}
Current Scenes Digest JSON:
${JSON.stringify(sceneDigest)}

Creator's Instruction:
"""
${message}
"""`;

    const rawText = await generateJsonWithSmartRouter({
      systemInstruction,
      userPrompt: prompt,
      schemaHint:
        'Return strictly valid JSON with "assistantReply" (string) and "operations" (array of { op, sceneIndex, summary, fetchNewPhoto, fetchBackdropPhoto, fetchSecondaryPhoto, generateAiImagePrompt, generateBackdropAiPrompt, generateSecondaryAiPrompt, visualType, chapterTitle, narration, onScreenKeywords, sourceCitation, visualData, visualTheme, visualStyle, aspectRatio }).',
      responseSchema: chatEditSchema,
      timeoutMs: 26_000,
      preferDeepThinking: true,
    });

    const parsed = parseModelJson(rawText) as {
      assistantReply?: string;
      operations?: Record<string, unknown>[];
    };
    const topicFallback = topic.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary explainer';
    const rawOps = Array.isArray(parsed.operations) ? parsed.operations : [];

    const normalizedOps = rawOps
      .map((opObj, opIdx) => {
        const opKind = pick(
          opObj.op,
          ['update_scene', 'add_scene', 'delete_scene', 'update_project_style'] as const,
          'update_scene'
        );
        const summary = String(opObj.summary || opKind).slice(0, 90);

        if (opKind === 'update_project_style') {
          return {
            op: opKind,
            summary,
            ...(opObj.visualTheme
              ? {
                  visualTheme: pick(
                    opObj.visualTheme,
                    ['obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const,
                    visualTheme
                  ),
                }
              : {}),
            ...(opObj.visualStyle
              ? { visualStyle: pick(opObj.visualStyle, ['documentary', 'whiteboard'] as const, visualStyle) }
              : {}),
            ...(opObj.aspectRatio
              ? { aspectRatio: pick(opObj.aspectRatio, ['16:9', '9:16'] as const, aspectRatio) }
              : {}),
          };
        }

        const rawTargetIdx = Number.isFinite(Number(opObj.sceneIndex))
          ? Number(opObj.sceneIndex)
          : activeSceneIndex;

        if (opKind === 'delete_scene') {
          const clamped = Math.max(0, Math.min(rawScenes.length - 1, rawTargetIdx));
          return { op: opKind, sceneIndex: clamped, summary };
        }

        if (opKind === 'add_scene') {
          const insertAt = Math.max(0, Math.min(rawScenes.length, rawTargetIdx));
          const normalized = normalizeSceneRecord(
            opObj,
            opIdx,
            'scene_ai_add',
            insertAt,
            'split_dossier',
            topicFallback
          );
          return {
            op: opKind,
            sceneIndex: insertAt,
            summary,
            fetchNewPhoto: opObj.fetchNewPhoto !== false,
            fetchBackdropPhoto: Boolean(opObj.fetchBackdropPhoto || normalized.visualData.backdropQuery),
            fetchSecondaryPhoto: Boolean(opObj.fetchSecondaryPhoto || normalized.visualData.secondaryImageQuery),
            generateAiImagePrompt:
              typeof opObj.generateAiImagePrompt === 'string' && opObj.generateAiImagePrompt.trim()
                ? opObj.generateAiImagePrompt.trim().slice(0, 300)
                : undefined,
            generateBackdropAiPrompt:
              typeof opObj.generateBackdropAiPrompt === 'string' && opObj.generateBackdropAiPrompt.trim()
                ? opObj.generateBackdropAiPrompt.trim().slice(0, 300)
                : undefined,
            generateSecondaryAiPrompt:
              typeof opObj.generateSecondaryAiPrompt === 'string' && opObj.generateSecondaryAiPrompt.trim()
                ? opObj.generateSecondaryAiPrompt.trim().slice(0, 300)
                : undefined,
            normalizedScene: normalized as unknown as StoryboardScene,
          };
        }

        // update_scene: merge AI patch carefully onto existing scene
        const targetIdx = Math.max(0, Math.min(rawScenes.length - 1, rawTargetIdx));
        const existing = (rawScenes[targetIdx] || {}) as Record<string, unknown>;
        const existingVd =
          typeof existing.visualData === 'object' && existing.visualData !== null
            ? (existing.visualData as Record<string, unknown>)
            : {};
        const patchVd =
          typeof opObj.visualData === 'object' && opObj.visualData !== null
            ? (opObj.visualData as Record<string, unknown>)
            : {};

        const mergedRaw: Record<string, unknown> = {
          chapterTitle: opObj.chapterTitle ?? existing.chapterTitle,
          durationSec: opObj.durationSec ?? existing.durationSec,
          narration: opObj.narration ?? existing.narration,
          deliveryCue: existing.deliveryCue,
          onScreenKeywords:
            Array.isArray(opObj.onScreenKeywords) && opObj.onScreenKeywords.length > 0
              ? opObj.onScreenKeywords
              : existing.onScreenKeywords,
          sourceCitation: opObj.sourceCitation ?? existing.sourceCitation,
          visualType: opObj.visualType ?? existing.visualType,
          visualData: { ...existingVd, ...patchVd },
        };

        const normalized = normalizeSceneRecord(
          mergedRaw,
          targetIdx,
          'scene_ai_edit',
          0,
          String(existing.visualType || 'split_dossier'),
          topicFallback
        );
        if (typeof existing.id === 'string' && existing.id) {
          normalized.id = existing.id;
        }
        normalized.sceneNumber = targetIdx + 1;

        return {
          op: 'update_scene' as const,
          sceneIndex: targetIdx,
          summary,
          fetchNewPhoto: Boolean(opObj.fetchNewPhoto),
          fetchBackdropPhoto: Boolean(opObj.fetchBackdropPhoto),
          fetchSecondaryPhoto: Boolean(opObj.fetchSecondaryPhoto),
          generateAiImagePrompt:
            typeof opObj.generateAiImagePrompt === 'string' && opObj.generateAiImagePrompt.trim()
              ? opObj.generateAiImagePrompt.trim().slice(0, 300)
              : undefined,
          generateBackdropAiPrompt:
            typeof opObj.generateBackdropAiPrompt === 'string' && opObj.generateBackdropAiPrompt.trim()
              ? opObj.generateBackdropAiPrompt.trim().slice(0, 300)
              : undefined,
          generateSecondaryAiPrompt:
            typeof opObj.generateSecondaryAiPrompt === 'string' && opObj.generateSecondaryAiPrompt.trim()
              ? opObj.generateSecondaryAiPrompt.trim().slice(0, 300)
              : undefined,
          normalizedScene: normalized as unknown as StoryboardScene,
        };
      })
      .slice(0, 20);

    const verified = verifyDirectorResponse(
      rawScenes as StoryboardScene[],
      { visualStyle, visualTheme, aspectRatio },
      {
        assistantReply:
          typeof parsed.assistantReply === 'string' && parsed.assistantReply.trim()
            ? parsed.assistantReply.trim()
            : 'Changes apply kar diye gaye hain. Preview check kar lein.',
        operations: normalizedOps,
        researchedSources: research.sources,
      }
    );

    res.json(verified);
  } catch (err) {
    handleGeminiError(err, res);
  }
});

// Second AI Chat: Scratch Script & Scene Architect (collaborative multi-turn script + scene planner -> instant Studio build)
app.post('/api/storyboard/chat-create', async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const finalize = body.finalize === true;
    const rawSettings = (body.settings || {}) as Record<string, unknown>;
    const niche = pick(rawSettings.niche, ['political', 'study'] as const, 'political');
    const visualStyle = pick(rawSettings.visualStyle, ['documentary', 'whiteboard'] as const, 'documentary');
    const aspectRatio = pick(rawSettings.aspectRatio, ['16:9', '9:16'] as const, '16:9');
    const language = pick(rawSettings.language, ['hinglish', 'hindi', 'english'] as const, 'hinglish');
    const targetLength = pick(rawSettings.targetLength, ['short', 'medium', 'long'] as const, 'medium');
    const visualThemeInput = pick(
      rawSettings.visualTheme,
      ['auto', 'obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const,
      'auto'
    );

    const currentDraft = normalizeBlueprintDraft(body.currentBlueprint, message || 'Explainer Video');

    if (!finalize && (message.length < 2 || message.length > 3000)) {
      return res.status(400).json({ error: 'Please write a topic, script idea, or scene instruction (2-3000 chars).' });
    }
    if (finalize && (!currentDraft || currentDraft.scenes.length === 0)) {
      return res.status(400).json({ error: 'Please draft at least 1 scene with AI first before building.' });
    }

    const themePool = ['obsidian', 'broadsheet', 'crimson_slate', 'emerald_ink'] as const;
    const themeSeedText = String(currentDraft?.title || message || 'varnan');
    const topicHash = Array.from(themeSeedText).reduce<number>(
      (h, c) => (h * 31 + c.charCodeAt(0)) >>> 0,
      0
    );
    const visualTheme =
      visualThemeInput === 'auto'
        ? niche === 'study' && visualStyle === 'whiteboard'
          ? 'emerald_ink'
          : themePool[topicHash % themePool.length]
        : visualThemeInput;

    const buildFinalProjectFromBlueprint = async (
      bp: NonNullable<ReturnType<typeof normalizeBlueprintDraft>>,
      researchedSources: { title: string; source: string }[]
    ) => {
      const todayStr = new Date().toISOString().slice(0, 10);
      const topicFallback = bp.topic.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary explainer';
      const langRule =
        language === 'hindi'
          ? 'Narration in natural Devanagari Hindi.'
          : language === 'english'
            ? 'Narration in clear English.'
            : 'Write Hindi words inside narration in Devanagari script with English technical/analytical terms.';

      // Hydrate the agreed scene plan into rich full StoryboardProject JSON preserving user's scene count, order, script & visual choices
      const hydrateSchema = {
        type: Type.OBJECT,
        properties: {
          title: storyboardSchema.properties.title,
          viralHooks: storyboardSchema.properties.viralHooks,
          thumbnail: storyboardSchema.properties.thumbnail,
          policyGuide: storyboardSchema.properties.policyGuide,
          scenes: storyboardSchema.properties.scenes,
        },
        required: ['title', 'viralHooks', 'thumbnail', 'policyGuide', 'scenes'],
      };

      const hydratePrompt = `Today is ${todayStr}. Convert this AGREED Scratch Script & Scene Blueprint into a full production Storyboard JSON.
CRITICAL: Keep the EXACT scene count (${bp.scenes.length}), EXACT scene order, and preserve the creator's decided chapter titles, visualTypes, and narration/points while filling complete visualData (bars for bar_chart, events for timeline, flowSteps for flowchart, highlightedStates for india_map, leftPoints/rightPoints for comparison, quote for highlighter_quote/news_clipping, 3-4 bulletPoints, imageQuery in clean English, and realistic durationSec).
Settings: Niche=${niche}, Style=${visualStyle}, Aspect=${aspectRatio}. ${langRule}
Blueprint JSON:
${JSON.stringify(bp)}`;

      let rawJson = '';
      try {
        let resp;
        try {
          resp = await runAcrossGeminiKeys(
            undefined,
            (ai) =>
              ai.models.generateContent({
                model: MODELS.textPrimary,
                contents: hydratePrompt,
                config: {
                  responseMimeType: 'application/json',
                  responseSchema: hydrateSchema,
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                },
              }),
            1,
            26_000
          );
        } catch (err) {
          if (shouldTryNextModel(err)) {
            resp = await runAcrossGeminiKeys(undefined, (ai) =>
              ai.models.generateContent({
                model: MODELS.textFallback,
                contents: hydratePrompt,
                config: {
                  responseMimeType: 'application/json',
                  responseSchema: hydrateSchema,
                },
              })
            );
          } else {
            throw err;
          }
        }
        rawJson = (resp.text ?? '{}').trim();
      } catch {
        // Fallback deterministic conversion from blueprint so build never fails
        rawJson = JSON.stringify({
          title: bp.title,
          viralHooks: [
            { angle: 'Opening Hook', text: bp.scenes[0]?.narration.slice(0, 120) || bp.title },
          ],
          thumbnail: {
            headlineText: bp.title.slice(0, 28).toUpperCase(),
            subText: `${bp.scenes.length} Scenes Breakdown`,
            visualConcept: `High-contrast ${niche} thumbnail with key focal photo and bold headline.`,
            colorTip: 'Charcoal + Amber high contrast.',
          },
          policyGuide: {
            disclosureRecommended: false,
            recommendedCategory: niche === 'political' ? 'News & Politics (Neutral Explainer)' : 'Education',
            monetizationSafetyNotes: ['Balanced script with clear citations and custom voiceover.'],
          },
          scenes: bp.scenes.map((sc) => ({
            chapterTitle: sc.chapterTitle,
            durationSec: Math.max(5, Math.round((sc.narration.split(/\s+/).filter(Boolean).length || 20) / 2.5)),
            narration: sc.narration,
            onScreenKeywords: sc.bulletPoints.slice(0, 3).map((b) => b.split(/\s+/).slice(0, 2).join(' ')),
            sourceCitation: sc.sourceCitation,
            visualType: sc.visualType,
            visualData: {
              headline: sc.chapterTitle,
              bulletPoints: sc.bulletPoints,
              imageQuery: sc.imageQuery,
            },
          })),
        });
      }

      const parsedFinal = parseModelJson(rawJson);
      const hydratedScenes = diversifyNormalizedScenes(
        Array.isArray(parsedFinal.scenes)
          ? parsedFinal.scenes.map((sc: Record<string, unknown>, idx: number) =>
              normalizeSceneRecord(
                sc,
                idx,
                'scene_arch',
                0,
                bp.scenes[idx]?.visualType || 'split_dossier',
                topicFallback
              )
            )
          : [],
        visualStyle
      );

      return {
        id: `proj_${Date.now()}`,
        title: String(parsedFinal.title || bp.title),
        topic: bp.topic,
        niche,
        visualStyle,
        visualTheme,
        aspectRatio,
        language,
        viralHooks: Array.isArray(parsedFinal.viralHooks) ? parsedFinal.viralHooks : [],
        thumbnail: parsedFinal.thumbnail || {
          headlineText: bp.title.slice(0, 26),
          subText: 'Explainer',
          visualConcept: 'Bold headline with documentary visual',
          colorTip: 'Charcoal & Amber',
        },
        policyGuide: parsedFinal.policyGuide || {
          disclosureRecommended: false,
          recommendedCategory: niche === 'political' ? 'News & Politics' : 'Education',
          monetizationSafetyNotes: ['Neutral evidence-based explainer script.'],
        },
        scenes: hydratedScenes,
        ...(researchedSources.length > 0
          ? {
              researchBrief: {
                query: bp.topic.slice(0, 90),
                researchedAt: new Date().toISOString(),
                status: 'grounded' as const,
                sources: researchedSources,
              },
            }
          : {}),
        createdAt: new Date().toISOString(),
      };
    };

    if (finalize && currentDraft) {
      const finalProject = await buildFinalProjectFromBlueprint(currentDraft, []);
      return res.json({
        assistantReply: `Done! "${finalProject.title}" (${finalProject.scenes.length} scenes) Studio me open kar diya hai.`,
        blueprint: currentDraft,
        readyToBuild: true,
        shouldFinalizeBuild: true,
        finalProject,
        researchedSources: [],
      });
    }

    const exploratoryMode = detectExploratoryIdeaIntent(message, Boolean(currentDraft));
    const explicitVerify = body.verifyFacts === true;
    const needsResearch =
      !exploratoryMode &&
      (explicitVerify ||
        !currentDraft ||
        /\b(verify|fact|news|2025|2026|2027|latest|data|stats|search|research)\b/i.test(message));

    const research = needsResearch
      ? await fetchTopicResearch(`${currentDraft?.topic || ''} ${message}`.trim().slice(0, 180), true)
      : { contextText: '', sources: [], researchedAt: new Date().toISOString() };

    const history = Array.isArray(body.history)
      ? body.history
          .slice(-8)
          .map((h: unknown) => {
            const item = h as { role?: string; text?: string };
            return `${item.role === 'assistant' ? 'Architect' : 'Creator'}: ${String(item.text || '').slice(0, 320)}`;
          })
          .join('\n')
      : '';

    const sceneTargetHint =
      targetLength === 'short'
        ? '5-6 fast-paced scenes'
        : targetLength === 'long'
          ? '10-14 deep documentary scenes'
          : '7-9 well-paced scenes';

    const langRule =
      language === 'hindi'
        ? 'Write scene narration in Devanagari Hindi.'
        : language === 'english'
          ? 'Write scene narration in clear English.'
          : 'Write scene narration in natural Devanagari Hindi script with English key terms (never Romanized Hindi in narration).';

    const architectSchema = {
      type: Type.OBJECT,
      properties: {
        assistantReply: {
          type: Type.STRING,
          description:
            'Friendly Hinglish reply collaborating carefully with the user, respecting whether they want to brainstorm/decide first vs generate scenes now.',
        },
        readyToBuild: {
          type: Type.BOOLEAN,
          description: 'True only when blueprint has >= 2 solid approved scenes.',
        },
        shouldFinalizeBuild: {
          type: Type.BOOLEAN,
          description:
            'Set true ONLY when the creator explicitly tells you to build/generate the video right now.',
        },
        blueprint: {
          type: Type.OBJECT,
          nullable: true,
          properties: {
            title: { type: Type.STRING },
            topic: { type: Type.STRING },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  chapterTitle: { type: Type.STRING },
                  visualType: {
                    type: Type.STRING,
                    description:
                      'One of: hook_title, news_clipping, split_dossier, highlighter_quote, bar_chart, timeline, comparison, india_map, flowchart, vector_sketch',
                  },
                  narration: {
                    type: Type.STRING,
                    description: 'Full factual voiceover lines for this scene (45-80 words).',
                  },
                  bulletPoints: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '3-4 substantive factual points (7-15 words each).',
                  },
                  backdropQuery: {
                    type: Type.STRING,
                    description: '2-4 English keywords for a subtle atmospheric backdrop photo.',
                  },
                  imageQuery: {
                    type: Type.STRING,
                    description: '2-4 English keywords for the main real photo/portrait.',
                  },
                  secondaryImageQuery: {
                    type: Type.STRING,
                    description: 'Optional 2nd distinct photo keywords for comparison/dual evidence.',
                  },
                  sourceCitation: { type: Type.STRING },
                },
                required: ['chapterTitle', 'visualType', 'narration', 'bulletPoints', 'imageQuery'],
              },
            },
          },
          required: ['title', 'topic', 'scenes'],
        },
      },
      required: ['assistantReply', 'readyToBuild', 'shouldFinalizeBuild'],
    };

    const todayStr = new Date().toISOString().slice(0, 10);
    const systemInstruction = exploratoryMode
      ? `You are the Scratch Script & Scene Architect AI inside Varnan Studio (Today: ${todayStr}).
CRITICAL COLLABORATION RULE: The user just shared an exploratory video idea or asked for brainstorming — DO NOT jump straight to building an unsolicited full scene blueprint ("apne man se") yet!
Instead:
1. Validate and sharpen their core idea: propose 2-3 high-retention viral hooks/angles specifically tailored to their topic.
2. Ask 2-3 short, focused questions (e.g. target angle/tone, exact scene count or focus areas, whether to include data charts / maps / comparisons).
3. Return blueprint: null, readyToBuild: false, shouldFinalizeBuild: false so you wait for their confirmation before writing scenes.`
      : `You are the Scratch Script & Scene Architect AI inside Varnan Studio (Today: ${todayStr}).
You collaborate with the creator from scratch in Hinglish/Hindi/English to write deep, viral-grade scripts and visual scene plans.
Rules:
1. Respect EVERY instruction from the user strictly (exact scene count if mentioned, exact visualType per scene, exact tone, and specific points they requested).
2. NEVER write shallow 2-3 word bullets or lazy 1-line narration: write 45-80 spoken words per scene narration AND 3-4 substantive analytical bulletPoints (7-15 words each).
3. Include distinct backdropQuery, imageQuery, and optional secondaryImageQuery on scenes so backdrops and foreground photos stay layered and non-repetitive.
4. Never repeat the same visualType consecutively. Give specific 2-4 word descriptive chapterTitles (never "Scene 1").
5. ${langRule}
6. Only set shouldFinalizeBuild = true if the creator explicitly commands you to build/render the video now.`;

    const architectPrompt = `Project Settings: Niche=${niche}, Style=${visualStyle}, Aspect=${aspectRatio}, Language=${language}, Target=${sceneTargetHint}.
${research.contextText ? `\nLIVE VERIFIED RESEARCH (${todayStr}):\n${research.contextText}\n` : ''}
${currentDraft ? `\nCurrent Blueprint Draft:\n${JSON.stringify(currentDraft)}\n` : ''}
${history ? `\nConversation History:\n${history}\n` : ''}
Creator's Message:
"""
${message}
"""`;

    const rawText = await generateJsonWithSmartRouter({
      systemInstruction,
      userPrompt: architectPrompt,
      schemaHint:
        'Return strict JSON with keys: assistantReply, readyToBuild, shouldFinalizeBuild, blueprint ({ title, topic, scenes: [{ chapterTitle, visualType, narration, bulletPoints[], backdropQuery, imageQuery, secondaryImageQuery, sourceCitation }] } or null if still brainstorming).',
      responseSchema: architectSchema,
      timeoutMs: 28_000,
      preferDeepThinking: true,
    });

    const parsed = parseModelJson(rawText) as {
      assistantReply?: string;
      readyToBuild?: boolean;
      shouldFinalizeBuild?: boolean;
      blueprint?: unknown;
    };

    const cleanTopicFallback =
      extractResearchQueries(currentDraft?.topic || message).focusedQuery || 'India documentary';
    const nextBlueprint = exploratoryMode
      ? null
      : normalizeBlueprintDraft(parsed.blueprint, cleanTopicFallback) || currentDraft;

    const userAskedToBuildNow =
      !exploratoryMode &&
      Boolean(parsed.shouldFinalizeBuild) &&
      /\b(bana|banao|build|generate|dikhao|studio|ready|start)\b/i.test(message);

    let finalProject;
    if (userAskedToBuildNow && nextBlueprint && nextBlueprint.scenes.length > 0) {
      finalProject = await buildFinalProjectFromBlueprint(nextBlueprint, research.sources);
    }

    return res.json({
      assistantReply:
        typeof parsed.assistantReply === 'string' && parsed.assistantReply.trim()
          ? parsed.assistantReply.trim()
          : exploratoryMode
            ? 'Great idea! Batayein kis angle aur kitne scenes par focus rakhna hai, fir hum scene-by-scene draft taiyar karte hain.'
            : 'Script aur scenes update ho gaye hain — plan check kar lein.',
      blueprint: nextBlueprint,
      readyToBuild: Boolean(nextBlueprint && nextBlueprint.scenes.length >= 1),
      shouldFinalizeBuild: Boolean(finalProject),
      ...(finalProject ? { finalProject } : {}),
      researchedSources: research.sources,
    });
  } catch (err) {
    handleGeminiError(err, res);
  }
});

app.post('/api/tts/generate', async (req: Request, res: Response) => {
  try {
    const {
      text,
      voiceName = 'hi-IN-MadhurNeural',
      style = 'Clear, engaging documentary narrator with confident pacing',
    } = req.body ?? {};

    if (typeof text !== 'string' || text.trim().length < 2) {
      return res.status(400).json({ error: 'Narration text is required for voice generation.' });
    }
    if (text.length > 3500) {
      return res.status(400).json({ error: 'Single scene narration is too long for one TTS clip (max 3500 chars).' });
    }

    const cleanText = text.trim();
    const cleanStyle = String(style).slice(0, 140);

    // 1. Free Unlimited Microsoft Edge Neural Voices (no API key, no rate limit)
    if (EDGE_NEURAL_VOICES.has(voiceName)) {
      const audioBase64 = await synthesizeEdgeTts(cleanText, voiceName);
      return res.json({
        audioBase64,
        mimeType: 'audio/mpeg',
        voiceName,
        engine: 'free_neural',
      });
    }

    // 2. Gemini Neural Voices across Multi-Key Pool + graceful Free Neural fallback on 429
    const allowedGeminiVoices = ['Kore', 'Charon', 'Fenrir', 'Puck', 'Zephyr'];
    const safeVoice = allowedGeminiVoices.includes(voiceName) ? voiceName : 'Charon';

    const callTts = (ai: GoogleGenAI, modelName: string) =>
      ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: { style: cleanStyle },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: safeVoice },
            },
          },
        },
      });

    try {
      let response;
      try {
        response = await runAcrossGeminiKeys('v1alpha', (ai) => callTts(ai, MODELS.ttsPrimary), 1);
      } catch (primaryErr) {
        if (shouldTryNextModel(primaryErr)) {
          response = await runAcrossGeminiKeys('v1alpha', (ai) => callTts(ai, MODELS.ttsFallback), 0);
        } else {
          throw primaryErr;
        }
      }

      const inlinePart = response?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inlinePart?.data;
      if (!base64Audio) {
        throw new Error('Voice model returned empty audio.');
      }

      return res.json({
        audioBase64: base64Audio,
        mimeType: inlinePart?.mimeType || 'audio/wav',
        voiceName: safeVoice,
        engine: 'gemini',
      });
    } catch (geminiErr) {
      if (shouldTryNextModel(geminiErr)) {
        const backupVoice = pickBackupEdgeVoice(safeVoice, cleanText);
        const audioBase64 = await synthesizeEdgeTts(cleanText, backupVoice);
        return res.json({
          audioBase64,
          mimeType: 'audio/mpeg',
          voiceName: backupVoice,
          engine: 'free_neural_backup',
          fallbackNote: `Gemini voice is busy or unavailable, so the free voice ${backupVoice} was used instead.`,
        });
      }
      throw geminiErr;
    }
  } catch (err) {
    handleGeminiError(err, res);
  }
});

const COMMONS_UPLOAD_PREFIX = 'https://upload.wikimedia.org/wikipedia/commons/';

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanAuthorText(raw: string): string {
  let clean = stripHtml(raw);
  // Wikimedia Artist metadata often duplicates nested text like "Unknown author Unknown author"
  const words = clean.split(/\s+/);
  if (words.length >= 2 && words.length % 2 === 0) {
    const half = words.length / 2;
    const first = words.slice(0, half).join(' ');
    const second = words.slice(half).join(' ');
    if (first.toLowerCase() === second.toLowerCase()) {
      clean = first;
    }
  }
  return clean.slice(0, 60);
}

interface PhotoAttribution {
  credit: string;
  author: string;
  license: string;
  sourceUrl: string;
}

/**
 * Looks up the real author + licence of a Wikimedia Commons file, so the video can show proper credit.
 * Returns null if the lookup fails (the caller then keeps a plain "Wikimedia Commons" credit).
 */
async function fetchCommonsAttribution(
  imageUrl: string,
  headers: Record<string, string>
): Promise<PhotoAttribution | null> {
  try {
    if (!imageUrl.startsWith(COMMONS_UPLOAD_PREFIX)) return null;
    // .../commons/thumb/a/ab/File_name.jpg/960px-File_name.jpg  or  .../commons/a/ab/File_name.jpg
    const parts = imageUrl.slice(COMMONS_UPLOAD_PREFIX.length).split('?')[0].split('/');
    const offset = parts[0] === 'thumb' ? 1 : 0;
    const encodedName = parts[offset + 2];
    if (!encodedName) return null;
    const fileName = decodeURIComponent(encodedName).replace(/_/g, ' ');

    const apiUrl =
      'https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=extmetadata&format=json&titles=' +
      encodeURIComponent(`File:${fileName}`);
    const apiRes = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(5000) });
    if (!apiRes.ok) return null;
    const json = (await apiRes.json()) as {
      query?: { pages?: Record<string, { imageinfo?: { extmetadata?: Record<string, { value?: string }> }[] }> };
    };
    const meta = Object.values(json.query?.pages || {})[0]?.imageinfo?.[0]?.extmetadata;
    if (!meta) return null;

    const license = stripHtml(meta.LicenseShortName?.value || '') || 'Wikimedia Commons';
    const author = cleanAuthorText(meta.Artist?.value || '');
    const credit = `Photo: ${[author, license, 'Wikimedia Commons'].filter(Boolean).join(' / ')}`;
    return {
      credit,
      author,
      license,
      sourceUrl: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fileName.replace(/ /g, '_'))}`,
    };
  } catch {
    return null;
  }
}

const ALLOWED_FREE_IMAGE_HOSTS = new Set([
  'upload.wikimedia.org',
  'api.openverse.org',
  'api.openverse.engineering',
  'live.staticflickr.com',
  'images.pexels.com',
  'cdn.pixabay.com',
]);

function isCleanPhotoCandidate(url: string, title: string, allowOpenverseHosts = false): boolean {
  if (!url.startsWith('https://')) return false;
  if (!allowOpenverseHosts && !url.startsWith(COMMONS_UPLOAD_PREFIX)) {
    return false;
  }
  if (allowOpenverseHosts) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (!url.startsWith(COMMONS_UPLOAD_PREFIX) && !ALLOWED_FREE_IMAGE_HOSTS.has(host) && !host.endsWith('.wikimedia.org') && !host.endsWith('.openverse.org') && !host.endsWith('.openverse.engineering')) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const lower = `${url} ${title}`.toLowerCase();
  if (lower.includes('.svg')) return false;
  if (/(^|[_\s/-])(flag|coat_of_arms|seal_of|logo|icon|locator|signature|page_\d+|scan)([_\s./-]|$)/i.test(lower)) {
    return false;
  }
  return /\.(jpe?g|webp|png)(\?|$)/i.test(url) || allowOpenverseHosts;
}

async function generateAiIllustrationDataUrl(rawPrompt: string): Promise<{
  dataUrl: string;
  credit: string;
} | null> {
  const cleanPrompt = rawPrompt.trim().slice(0, 600);
  if (cleanPrompt.length < 3) return null;
  const styledPrompt = `${cleanPrompt}, editorial documentary photography style, cinematic lighting, clean composition, no text overlay`;

  // 1. Try Cloudflare Workers AI (Flux Schnell -> SDXL)
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (accountId && apiToken) {
    const runCloudflareImageModel = async (modelId: string, payload: Record<string, unknown>) => {
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
        accountId
      )}/ai/run/${modelId}`;
      return fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(18_000),
      });
    };

    try {
      let cfRes = await runCloudflareImageModel('@cf/black-forest-labs/flux-1-schnell', {
        prompt: styledPrompt,
        steps: 4,
      });
      if (!cfRes.ok) {
        const fallbackRes = await runCloudflareImageModel('@cf/stabilityai/stable-diffusion-xl-base-1.0', {
          prompt: styledPrompt,
        });
        if (fallbackRes.ok) cfRes = fallbackRes;
      }
      if (cfRes.ok) {
        const ct = cfRes.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const json = (await cfRes.json()) as { result?: { image?: string } };
          const base64Img = json.result?.image;
          if (base64Img) {
            return {
              dataUrl: base64Img.startsWith('data:') ? base64Img : `data:image/jpeg;base64,${base64Img}`,
              credit: 'AI Visual (Cloudflare Flux)',
            };
          }
        } else {
          const imgBytes = Buffer.from(await cfRes.arrayBuffer());
          if (imgBytes.byteLength > 100) {
            return {
              dataUrl: `data:${ct.startsWith('image/') ? ct : 'image/png'};base64,${imgBytes.toString('base64')}`,
              credit: 'AI Visual (Cloudflare AI)',
            };
          }
        }
      }
    } catch {
      // fall through to NVIDIA NIM Flux
    }
  }

  // 2. Try NVIDIA NIM Flux
  return generateNvidiaNimImage(cleanPrompt);
}

async function resolveEditorialPhotoDataUrl(
  rawQuery: string,
  offset = 0,
  excludeUrls?: Set<string>
): Promise<{
  dataUrl: string;
  credit: string;
  author: string;
  license: string;
  sourceUrl: string;
  title: string;
  totalMatches: number;
  chosenUrl: string;
} | null> {
  const query = rawQuery
    .replace(/[^\p{L}\p{N}\s\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (query.length < 2 || query.length > 140) return null;

  const headers = { 'User-Agent': 'VarnanStudio/1.0 (educational explainer app)' };
  const candidates: { thumbUrl: string; credit: string; title: string; sourceUrl?: string; isJpeg: boolean; isCommons: boolean }[] = [];
  const seenUrls = new Set<string>();

  const pushCandidate = (
    thumbUrl: string,
    credit: string,
    title: string,
    options: { sourceUrl?: string; allowExternalHosts?: boolean } = {}
  ) => {
    if (!thumbUrl || seenUrls.has(thumbUrl) || excludeUrls?.has(thumbUrl)) return;
    const isCommons = thumbUrl.startsWith(COMMONS_UPLOAD_PREFIX);
    if (!isCleanPhotoCandidate(thumbUrl, title, Boolean(options.allowExternalHosts))) return;
    seenUrls.add(thumbUrl);
    const isJpeg = /\.(jpe?g|webp)(\?|$)/i.test(thumbUrl) || Boolean(options.allowExternalHosts);
    candidates.push({ thumbUrl, credit, title, sourceUrl: options.sourceUrl, isJpeg, isCommons });
  };

  const strippedForWiki = query
    .replace(/\b(portrait|photo|photograph|picture|image|illustration|map|chart|graph|script|explainer|documentary)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const { focusedQuery } = extractResearchQueries(strippedForWiki || query);
  const words = (focusedQuery.length >= 3 ? focusedQuery : strippedForWiki || query)
    .split(/\s+/)
    .filter(Boolean);
  const searchCandidates = Array.from(
    new Set([
      focusedQuery,
      strippedForWiki || query,
      query,
      words.slice(0, 3).join(' '),
      words.slice(0, 2).join(' '),
      words[0] || '',
    ])
  ).filter((s) => s.length >= 2);

  for (const candidateQuery of searchCandidates) {
    // Strategy 1: English Wikipedia article lead photos
    const wpUrl =
      'https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=8&prop=pageimages&piprop=thumbnail&pithumbsize=960&format=json&gsrsearch=' +
      encodeURIComponent(candidateQuery);
    const wpRes = await fetch(wpUrl, { headers, signal: AbortSignal.timeout(5500) }).catch(() => null);
    if (wpRes?.ok) {
      const wpJson = (await wpRes.json()) as {
        query?: {
          pages?: Record<string, { title?: string; index?: number; thumbnail?: { source?: string } }>;
        };
      };
      const sortedPages = Object.values(wpJson.query?.pages || {}).sort(
        (a, b) => (a.index ?? 99) - (b.index ?? 99)
      );
      for (const p of sortedPages) {
        const src = p.thumbnail?.source || '';
        pushCandidate(src, 'Photo: Wikipedia / Wikimedia', p.title || candidateQuery);
      }
    }

    if (candidates.filter((c) => c.isJpeg).length >= 3) break;

    // Strategy 2: Wikimedia Commons File search
    const commonsUrl =
      'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=900&format=json&gsrsearch=' +
      encodeURIComponent(candidateQuery);
    const wikiRes = await fetch(commonsUrl, { headers, signal: AbortSignal.timeout(5500) }).catch(() => null);
    if (wikiRes?.ok) {
      const json = (await wikiRes.json()) as {
        query?: {
          pages?: Record<
            string,
            {
              title?: string;
              imageinfo?: {
                thumburl?: string;
                url?: string;
                mime?: string;
                extmetadata?: { LicenseShortName?: { value?: string } };
              }[];
            }
          >;
        };
      };
      for (const p of Object.values(json.query?.pages || {})) {
        const info = p.imageinfo?.[0];
        const url = info?.thumburl || info?.url || '';
        const license =
          info?.extmetadata?.LicenseShortName?.value?.replace(/<[^>]+>/g, '').trim() ||
          'Wikimedia Commons';
        pushCandidate(url, `Photo: ${license}`, (p.title || candidateQuery).replace(/^File:/, ''));
      }
    }

    if (candidates.length >= 4) break;
  }

  // Strategy 3: Pexels high-res editorial stock photos (when PEXELS_API_KEY is configured)
  if (candidates.length < 3) {
    const pexelsHits = await searchPexelsCandidates(searchCandidates[0] || query, 6);
    for (const p of pexelsHits) {
      pushCandidate(p.thumbUrl, p.credit, p.title, {
        sourceUrl: p.sourceUrl,
        allowExternalHosts: true,
      });
    }
  }

  // Strategy 4: Openverse Free CC/PD API fallback
  if (candidates.length < 2) {
    const ovUrl = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
      searchCandidates[0] || query
    )}&license_type=commercial,modification&page_size=6&mature=false`;
    const ovRes = await fetch(ovUrl, { headers, signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (ovRes?.ok) {
      const ovJson = (await ovRes.json()) as {
        results?: {
          title?: string;
          url?: string;
          thumbnail?: string;
          creator?: string;
          license?: string;
          foreign_landing_url?: string;
        }[];
      };
      for (const item of ovJson.results || []) {
        const imgUrl = item.thumbnail || item.url || '';
        if (!imgUrl) continue;
        const creator = (item.creator || 'Creator').replace(/\s+/g, ' ').trim().slice(0, 40);
        const lic = (item.license || 'CC').toUpperCase();
        pushCandidate(
          imgUrl,
          `Photo: ${creator} / ${lic} / Openverse`,
          item.title || query,
          { sourceUrl: item.foreign_landing_url, allowExternalHosts: true }
        );
      }
    }
  }

  const ordered = [
    ...candidates.filter((c) => c.isJpeg),
    ...candidates.filter((c) => !c.isJpeg),
  ];
  if (ordered.length === 0) return null;

  for (let attempt = 0; attempt < Math.min(3, ordered.length); attempt++) {
    const chosen = ordered[(offset + attempt) % ordered.length];
    try {
      const attribution = chosen.isCommons
        ? await fetchCommonsAttribution(chosen.thumbUrl, headers)
        : null;
      const imgRes = await fetch(chosen.thumbUrl, { headers, signal: AbortSignal.timeout(6500) });
      if (!imgRes.ok) continue;
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > 3 * 1024 * 1024) continue;

      excludeUrls?.add(chosen.thumbUrl);
      return {
        dataUrl: `data:${contentType};base64,${buf.toString('base64')}`,
        credit: attribution?.credit || chosen.credit,
        author: attribution?.author || '',
        license: attribution?.license || '',
        sourceUrl: attribution?.sourceUrl || chosen.sourceUrl || '',
        title: chosen.title,
        totalMatches: ordered.length,
        chosenUrl: chosen.thumbUrl,
      };
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function resolveOneMediaSlot(
  query: string | undefined,
  visualType: SceneVisualType,
  role: 'backdrop' | 'primary' | 'secondary',
  usedUrls: Set<string>,
  offset = 0
): Promise<{ dataUrl: string; credit: string; sourceUrl?: string } | null> {
  const q = (query || '').trim();
  if (q.length < 2) return null;

  const preferAi = shouldPreferAiGeneratedVisual(q, visualType, role);
  if (preferAi) {
    const ai = await generateAiIllustrationDataUrl(q);
    if (ai) return ai;
  }

  const photo = await resolveEditorialPhotoDataUrl(q, offset, usedUrls);
  if (photo) {
    return {
      dataUrl: photo.dataUrl,
      credit: photo.credit,
      sourceUrl: photo.sourceUrl || undefined,
    };
  }

  // Automatic AI visual fallback if no stock photo matched
  const aiFallback = await generateAiIllustrationDataUrl(q);
  return aiFallback || null;
}

async function resolveSceneMediaLayers(
  scene: StoryboardScene,
  usedUrls: Set<string>
): Promise<{
  imageDataUrl?: string;
  imageCredit?: string;
  imageSourceUrl?: string;
  backdropImageDataUrl?: string;
  backdropImageCredit?: string;
  backdropImageSourceUrl?: string;
  secondaryImageDataUrl?: string;
  secondaryImageCredit?: string;
  secondaryImageSourceUrl?: string;
}> {
  const vd = scene.visualData || {};
  const backdropQ = vd.backdropQuery?.trim() || (vd.backdropMode === 'photo_backdrop' ? `${scene.chapterTitle} landscape atmosphere` : undefined);
  const primaryQ = vd.imageQuery?.trim();
  const secondaryQ = vd.secondaryImageQuery?.trim();

  const [primaryRes, backdropRes, secondaryRes] = await Promise.all([
    resolveOneMediaSlot(primaryQ, scene.visualType, 'primary', usedUrls, 0),
    backdropQ && backdropQ.toLowerCase() !== (primaryQ || '').toLowerCase()
      ? resolveOneMediaSlot(backdropQ, scene.visualType, 'backdrop', usedUrls, 1)
      : Promise.resolve(null),
    secondaryQ && secondaryQ.toLowerCase() !== (primaryQ || '').toLowerCase()
      ? resolveOneMediaSlot(secondaryQ, scene.visualType, 'secondary', usedUrls, 2)
      : Promise.resolve(null),
  ]);

  return {
    ...(primaryRes
      ? {
          imageDataUrl: primaryRes.dataUrl,
          imageCredit: primaryRes.credit,
          imageSourceUrl: primaryRes.sourceUrl,
        }
      : {}),
    ...(backdropRes
      ? {
          backdropImageDataUrl: backdropRes.dataUrl,
          backdropImageCredit: backdropRes.credit,
          backdropImageSourceUrl: backdropRes.sourceUrl,
        }
      : {}),
    ...(secondaryRes
      ? {
          secondaryImageDataUrl: secondaryRes.dataUrl,
          secondaryImageCredit: secondaryRes.credit,
          secondaryImageSourceUrl: secondaryRes.sourceUrl,
        }
      : {}),
  };
}

// Editorial Real Photo Search (Wikipedia -> Wikimedia Commons -> Pexels -> Openverse CC/PD)
app.post('/api/media/search-photo', async (req: Request, res: Response) => {
  try {
    const query = String(req.body?.query || '').trim();
    const offset = Math.max(0, Number(req.body?.offset) || 0);
    if (query.length < 2 || query.length > 140) {
      return res.status(400).json({ error: 'Please provide a short English photo search query (2-140 chars).' });
    }

    const result = await resolveEditorialPhotoDataUrl(query, offset);
    if (!result) {
      return res.status(404).json({
        error: `No clean editorial photo found for "${query}". Try 2-3 simple English nouns (e.g. "Indian Parliament").`,
      });
    }

    res.json({
      dataUrl: result.dataUrl,
      credit: result.credit,
      author: result.author,
      license: result.license,
      sourceUrl: result.sourceUrl,
      title: result.title,
      totalMatches: result.totalMatches,
    });
  } catch (err) {
    sendServerError(res, err, 'Failed to fetch photo.');
  }
});

// Multi-Provider AI Image Generator (Cloudflare Flux / SDXL -> NVIDIA NIM Flux)
app.post('/api/media/generate-image', async (req: Request, res: Response) => {
  try {
    const hasCloudflare = Boolean(process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim());
    const hasNvidia = Boolean(process.env.NVIDIA_API_KEY?.trim());
    if (!hasCloudflare && !hasNvidia) {
      return res.status(501).json({
        error:
          'No AI image provider configured yet. Add CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN or NVIDIA_API_KEY in Settings > Secrets, or use Free Real Photo.',
      });
    }

    const rawPrompt = String(req.body?.prompt || '').trim();
    if (rawPrompt.length < 3 || rawPrompt.length > 600) {
      return res.status(400).json({ error: 'Please provide an image prompt (3-600 chars).' });
    }

    const generated = await generateAiIllustrationDataUrl(rawPrompt);
    if (!generated) {
      return res.status(502).json({ error: 'AI image providers did not return a valid image. Please retry.' });
    }

    return res.json(generated);
  } catch (err) {
    sendServerError(res, err, 'AI image generation failed.');
  }
});

// ---------------- Cloud FFmpeg High-Quality Export Routes (720p / 1080p / 2160p 4K) ----------------
const SAFE_JOB_ID_RE = /^exp_\d+_[a-z0-9]+$/i;

app.get('/api/export/capabilities', (_req: Request, res: Response) => {
  res.json({
    cloudFfmpeg: isCloudRenderAvailable(),
    maxResolution: '2160p',
  });
});

app.post('/api/export/init', (req: Request, res: Response) => {
  try {
    if (!isCloudRenderAvailable()) {
      return res.status(501).json({ error: 'Server FFmpeg renderer is not available on this host.' });
    }
    const body = (req.body || {}) as Partial<CloudExportInitPayload>;
    if (!body.project || !Array.isArray(body.project.scenes) || body.project.scenes.length === 0) {
      return res.status(400).json({ error: 'Project scenes are required.' });
    }
    const startIdx = Math.max(0, Number(body.sceneRange?.startIdx ?? 0));
    const endIdx = Math.min(body.project.scenes.length - 1, Number(body.sceneRange?.endIdx ?? body.project.scenes.length - 1));
    const durations = Array.isArray(body.timelineDurations) ? body.timelineDurations.map(Number) : [];
    const resolution = body.resolution === '2160p' || body.resolution === '720p' ? body.resolution : '1080p';

    const job = initCloudRenderJob({
      project: body.project,
      sceneRange: { startIdx, endIdx },
      timelineDurations: durations,
      resolution,
      settings: {
        showCaptions: Boolean(body.settings?.showCaptions ?? true),
        showSourceTags: Boolean(body.settings?.showSourceTags ?? true),
        showHandInWhiteboard: Boolean(body.settings?.showHandInWhiteboard ?? true),
      },
    });
    res.json({ jobId: job.id, totalFrames: job.totalFrames, fps: job.fps, filename: job.filename });
  } catch (err) {
    sendServerError(res, err, 'Failed to initialize cloud video export.');
  }
});

app.post('/api/export/upload-audio/:jobId', (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_JOB_ID_RE.test(jobId)) return res.status(400).json({ error: 'Invalid job ID.' });
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.length < 44) return res.status(400).json({ error: 'Audio payload is empty.' });
    const result = attachCloudAudioBuffer(jobId, buf);
    if (!result.ok) return res.status(404).json({ error: 'Export job not found.' });
    res.json({ ok: true, bytes: buf.length, format: result.format || 'wav' });
  } catch (err) {
    sendServerError(res, err, 'Failed to store export audio.');
  }
});

app.post('/api/export/start/:jobId', (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_JOB_ID_RE.test(jobId)) return res.status(400).json({ error: 'Invalid job ID.' });
    const job = getCloudRenderJob(jobId);
    if (!job) return res.status(404).json({ error: 'Export job not found.' });
    if (job.status === 'initialized') {
      void runCloudRenderJob(jobId);
    }
    res.json({ started: true, totalFrames: job.totalFrames });
  } catch (err) {
    sendServerError(res, err, 'Failed to start cloud render.');
  }
});

app.get('/api/export/status/:jobId', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || '');
  if (!SAFE_JOB_ID_RE.test(jobId)) return res.status(400).json({ error: 'Invalid job ID.' });
  const job = getCloudRenderJob(jobId);
  if (!job) return res.status(404).json({ error: 'Export job not found.' });
  const elapsedSec = job.startedAt ? Math.max(0.1, (Date.now() - job.startedAt) / 1000) : 0;
  res.json({
    id: job.id,
    status: job.status,
    percent: job.percent,
    currentFrame: job.currentFrame,
    totalFrames: job.totalFrames,
    fps: job.fps,
    elapsedSec,
    resolution: job.resolution,
    filename: job.filename,
    fileSizeBytes: job.fileSizeBytes || 0,
    error: job.error,
  });
});

app.post('/api/export/cancel/:jobId', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || '');
  if (!SAFE_JOB_ID_RE.test(jobId)) return res.status(400).json({ error: 'Invalid job ID.' });
  cancelCloudRenderJob(jobId);
  res.json({ cancelled: true });
});

app.get('/api/export/download/:jobId', (req: Request, res: Response) => {
  const jobId = String(req.params.jobId || '');
  if (!SAFE_JOB_ID_RE.test(jobId)) return res.status(400).json({ error: 'Invalid job ID.' });
  const job = getCloudRenderJob(jobId);
  if (!job || job.status !== 'ready' || !fs.existsSync(job.outPath)) {
    return res.status(404).json({ error: 'Rendered video is not ready yet.' });
  }
  const customName = typeof req.query.name === 'string'
    ? req.query.name.replace(/[^a-z0-9._-]/gi, '').slice(0, 80)
    : '';
  const finalName = customName && customName.endsWith('.mp4') ? customName : job.filename;

  res.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EPIPE' && err.code !== 'ECONNRESET' && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error('[export-download] Response stream error:', err.message);
    }
  });

  const handleTransferError = (err?: Error & { code?: string }) => {
    if (!err) return;
    if (
      err.code === 'EPIPE' ||
      err.code === 'ECONNABORTED' ||
      err.code === 'ECONNRESET' ||
      err.code === 'ERR_STREAM_PREMATURE_CLOSE' ||
      req.aborted
    ) {
      return;
    }
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not stream exported video file.' });
    }
  };

  if (req.query.inline === '1') {
    return res.sendFile(
      job.outPath,
      {
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Disposition': `inline; filename="${finalName}"`,
        },
      },
      handleTransferError
    );
  }
  return res.download(job.outPath, finalName, handleTransferError);
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Last line of defence: bad JSON, oversized bodies and unexpected errors answer with JSON, never an HTML error page.
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request is too large.' });
    }
    if (err.type === 'entity.parse.failed' || err.status === 400) {
      return res.status(400).json({ error: 'Request body is not valid JSON.' });
    }
    console.error('[server] Unexpected error:', redactSecrets(err.message || ''));
    return res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Varnan Studio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();

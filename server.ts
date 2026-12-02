import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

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

// Largest legitimate request is a 25,000-character script, so 1mb is plenty.
app.use(express.json({ limit: '1mb' }));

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
app.use('/api/storyboard', createRateLimiter(10));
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
    lower.includes('503') ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('econnreset') ||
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
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  const secrets = [
    ...getGeminiKeys(),
    process.env.GROQ_API_KEY,
    process.env.OPENROUTER_API_KEY,
    process.env.CLOUDFLARE_API_TOKEN,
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

async function generateJsonWithFallbackProviders(
  systemInstruction: string,
  userPrompt: string
): Promise<string | null> {
  // 1. Optional Groq (Llama 3.3 70B)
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
          temperature: 0.4,
          max_tokens: 8192,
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

  // 2. Optional OpenRouter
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
          temperature: 0.4,
          max_tokens: 8192,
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

  // 3. Optional Cloudflare Workers AI Llama 3.3 70B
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
            max_tokens: 8192,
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

  return null;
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
              'Must be one of: hook_title, news_clipping, split_dossier, highlighter_quote, bar_chart, timeline, comparison, vector_sketch',
          },
          visualData: {
            type: Type.OBJECT,
            properties: {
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
                description: '3 to 4 concrete analytical points (6-14 words each with real data/dates/context) that animate sequentially on screen.',
              },
              imageQuery: {
                type: Type.STRING,
                description: '2 to 4 English search words for finding a real historical/editorial photo or illustration.',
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
              leftPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
              rightTitle: { type: Type.STRING },
              rightPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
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
  const vd = {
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

  // Prevent canvas fallback to fake placeholder Option A / 1950 timeline if model omitted structured data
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
    const leftPts = Array.isArray(vd.leftPoints) ? vd.leftPoints.map(String).filter(Boolean) : [];
    const rightPts = Array.isArray(vd.rightPoints) ? vd.rightPoints.map(String).filter(Boolean) : [];
    if (leftPts.length === 0 && rightPts.length === 0) {
      if (bulletPoints.length >= 2) {
        const mid = Math.ceil(bulletPoints.length / 2);
        vd.leftPoints = bulletPoints.slice(0, mid);
        vd.rightPoints = bulletPoints.slice(mid);
      } else {
        visualType = 'split_dossier';
      }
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

  const rawImageQuery = String(vd.imageQuery || '').trim();
  const safeImageQuery =
    rawImageQuery ||
    keywords.find((k) => /^[a-zA-Z0-9\s\-]+$/.test(k)) ||
    (/^[a-zA-Z0-9\s\-]+$/.test(chapterTitle) ? chapterTitle : topicFallback.slice(0, 40));

  const wordCount = narration ? narration.split(/\s+/).filter(Boolean).length : 0;
  const wordEstimatedDur = wordCount > 0 ? Math.round(wordCount / 2.55) : 7;
  const rawDur = Number(scene.durationSec) || wordEstimatedDur;
  const durationSec = Math.max(4, Math.min(40, Math.round(Math.max(rawDur, wordCount > 18 ? wordEstimatedDur : 0))));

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
      headline: String(vd.headline || chapterTitle),
      bulletPoints,
      imageQuery: safeImageQuery,
    },
  };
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
        `&gsrlimit=${limit}&prop=extracts&exintro=1&explaintext=1&exchars=1300&format=json`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(4000) });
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
        const extract = (page.extract || '').replace(/\s+/g, ' ').trim().slice(0, 1150);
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
  await Promise.allSettled([
    fetchWikiBatch(queryPrimary, 'en', 3),
    fetchGoogleNewsRss(queryPrimary, 'en', 5),
    ...(hasDevanagari
      ? [fetchWikiBatch(rawClean, 'hi', 2), fetchGoogleNewsRss(rawClean, 'hi', 4)]
      : []),
  ]);

  // If Hinglish/phrasing yielded too little in English, also retry Hindi news & shorter keywords
  if (sources.length < 2 && queryPrimary !== rawClean) {
    await Promise.allSettled([
      fetchGoogleNewsRss(queryPrimary, 'hi', 3),
      fetchWikiBatch(rawClean, 'en', 2),
    ]);
  }

  // Stage-2 Fast Google Search Grounding Agent when Wikipedia/RSS returned sparse factual extracts
  const totalContextLen = lines.join('\n').length;
  const isTimeSensitive = /\b(2025|2026|2027|latest|news|bill|budget|election|update|recent|current|today|new)\b/i.test(topic);
  if (allowSearchAgent && getGeminiKeys().length > 0 && (sources.length < 2 || (isTimeSensitive && totalContextLen < 750))) {
    try {
      const todayStr = new Date().toISOString().slice(0, 10);
      const searchResp = await runAcrossGeminiKeys(
        undefined,
        (ai) =>
          ai.models.generateContent({
            model: MODELS.textFallback,
            contents: `Today is ${todayStr}. Using live web search, give a dense, factual 6-bullet research brief (with exact dates, names, numbers, and policy/study facts) about: "${topic.slice(0, 180)}"`,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
        0,
        6500
      );
      const groundedText = (searchResp.text || '').trim().slice(0, 1600);
      if (groundedText.length > 80) {
        lines.unshift(`- [Live Web Search Grounding | ${todayStr}]: ${groundedText}`);
        const chunks = searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        let webCount = 0;
        for (const ch of chunks) {
          const webTitle = ch.web?.title?.trim();
          const webDomain = ch.web?.domain?.trim() || 'Web Search';
          if (webTitle && webCount < 3) {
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
    contextText: lines.join('\n').slice(0, 4200),
    sources: sources.slice(0, 8),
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
- Follow a real documentary/teacher narrative arc: Scene 1 (gripping 5-second hook without "Hello friends"), Scene 2 (what actually happened / latest development with exact dates & names), Middle Scenes (historical context, constitutional/scientific mechanism, exact numbers/data, stakeholder perspectives or counter-arguments, real-world example), Final Scene (what happens next + sharp takeaway question).
- NEVER write shallow 1-line summaries. Every scene narration MUST explain the WHY and HOW with concrete facts, numbers, dates, names, articles/formulas, or examples.`;

    const styleRule =
      visualStyle === 'whiteboard'
        ? 'Prioritize vector_sketch, timeline, comparison, and hook_title visual types with clear study concepts, 3-4 analytical bulletPoints, imageQuery, and clean vectorPreset.'
        : 'Mix visual types dynamically across scenes (hook_title -> news_clipping -> split_dossier -> bar_chart -> timeline -> comparison -> highlighter_quote) like Vox / Nitish Rajput editorial explainers. EVERY single scene MUST include 3-4 concrete bulletPoints AND an English imageQuery.';

    const nicheRule =
      niche === 'political'
        ? 'Maintain a neutral, balanced, evidence-backed documentary explainer tone suitable for YouTube advertiser-friendly monetization. Include grounded sourceCitation tags (e.g., Constitution Article, Bill name, ECI, PIB, IMF, or cited news outlet).'
        : 'Maintain an engaging, crystal-clear educational tone for students with accurate formulas/concepts, step-by-step reasoning, and NCERT/textbook-style sourceCitation tags.';

    const systemInstruction =
      `You are an expert YouTube Documentary & Educational Video Producer. Today's date is ${todayStr}. Produce deeply researched, substantive, policy-safe, high-retention storyboards. Never invent unverified post-date events, never produce thin 1-sentence filler scenes, and never leave bulletPoints or imageQuery empty.`;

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
- Always populate "imageQuery" with 2-4 concrete English photo search words (e.g. "Indian Parliament building", "Supreme Court Delhi", "Isaac Newton")
- Set "durationSec" realistically to match spoken length (~words / 2.5 seconds).
1. hook_title: headline, subheadline, optional statNumber & statLabel, 3-4 bulletPoints, imageQuery.
2. news_clipping: publicationName, publicationDate, quote (1-2 factual lines), highlightPhrase (exact substring of quote), attribution, 3-4 bulletPoints, imageQuery.
3. split_dossier: headline, 3-4 bulletPoints, imageQuery.
4. highlighter_quote: quote, highlightPhrase, attribution, 3-4 bulletPoints, imageQuery.
5. bar_chart: chartTitle, unit, bars (3 to 5 items with numeric value), 3-4 bulletPoints, imageQuery.
6. timeline: timelineTitle, events (3 to 5 items with year & short label), 3-4 bulletPoints, imageQuery.
7. comparison: leftTitle, leftPoints (3 bullets), rightTitle, rightPoints (3 bullets), bulletPoints (3-4 summary bullets), imageQuery.
8. vector_sketch: sketchTitle, conceptTag, vectorPreset (parliament|scales|ballot|map_pin|atom|prism_ray|brain|chart_trend|book|globe|megaphone|shield), 3-4 bulletPoints, imageQuery.

User Input (${mode === 'script' ? 'User Script' : 'Topic'}):
"""
${inputText.trim()}
"""`;

    const fallbackSchemaHint = `Return strictly valid JSON with keys:
- title (string)
- viralHooks (array of 3 objects: { angle, text })
- thumbnail ({ headlineText, subText, visualConcept, colorTip })
- policyGuide ({ disclosureRecommended: boolean, recommendedCategory: string, monetizationSafetyNotes: string[] })
- scenes (array matching the exact count & deep word-count target; each scene has: chapterTitle, durationSec, narration, deliveryCue, onScreenKeywords[], sourceCitation, visualType, visualData { headline, subheadline, statNumber, statLabel, quote, highlightPhrase, attribution, publicationName, publicationDate, bulletPoints[], imageQuery, chartTitle, unit, bars[{label,value,highlight}], timelineTitle, events[{year,label}], leftTitle, leftPoints[], rightTitle, rightPoints[], sketchTitle, conceptTag, vectorPreset }).`;

    let rawText = '';
    try {
      let response;
      try {
        response = await runAcrossGeminiKeys(undefined, (ai) =>
          ai.models.generateContent({
            model: MODELS.textPrimary,
            contents: prompt,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: storyboardSchema,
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
                systemInstruction,
                responseMimeType: 'application/json',
                responseSchema: storyboardSchema,
              },
            })
          );
        } else {
          throw primaryErr;
        }
      }
      rawText = (response.text ?? '{}').trim();
    } catch (geminiErr) {
      if (shouldTryNextModel(geminiErr)) {
        const backupJson = await generateJsonWithFallbackProviders(
          systemInstruction,
          `${prompt}\n\n${fallbackSchemaHint}`
        );
        if (!backupJson) throw geminiErr;
        rawText = backupJson;
      } else {
        throw geminiErr;
      }
    }

    const parsed = parseModelJson(rawText);
    const topicFallback = inputText.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary analysis';

    const scenes = Array.isArray(parsed.scenes)
      ? parsed.scenes.map((scene: Record<string, unknown>, idx: number) =>
          normalizeSceneRecord(scene, idx, 'scene', 0, 'split_dossier', topicFallback)
        )
      : [];

    res.json({
      id: `proj_${Date.now()}`,
      title: String(parsed.title || inputText.slice(0, 60)),
      topic: inputText.slice(0, 120),
      niche,
      visualStyle,
      aspectRatio,
      language,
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
    const scenes = Array.isArray(parsed.scenes)
      ? parsed.scenes.map((scene: Record<string, unknown>, idx: number) =>
          normalizeSceneRecord(scene, idx, 'scene_exp', startNum, 'split_dossier', topicFallback)
        )
      : [];

    res.json({ scenes });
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

function isCleanPhotoCandidate(url: string, title: string): boolean {
  // Only Wikimedia COMMONS files: they are freely licensed. Pictures stored directly on Wikipedia
  // (/wikipedia/en/...) are often "fair use" and must not be reused in monetized videos.
  if (!url.startsWith(COMMONS_UPLOAD_PREFIX)) return false;
  const lower = `${url} ${title}`.toLowerCase();
  if (lower.includes('.svg')) return false;
  if (/(^|[_\s/-])(flag|emblem|coat_of_arms|seal_of|logo|icon|locator|signature|page_\d+|scan)([_\s./-]|$)/i.test(lower)) {
    return false;
  }
  return /\.(jpe?g|webp|png)(\?|$)/i.test(url);
}

// Editorial Real Photo Search (Wikipedia lead photography FIRST -> Wikimedia Commons fallback, proxied safely)
app.post('/api/media/search-photo', async (req: Request, res: Response) => {
  try {
    const query = String(req.body?.query || '')
      .replace(/[^\p{L}\p{N}\s\-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const offset = Math.max(0, Number(req.body?.offset) || 0);
    if (query.length < 2 || query.length > 140) {
      return res.status(400).json({ error: 'Please provide a short English photo search query (2-140 chars).' });
    }

    const headers = { 'User-Agent': 'VarnanStudio/1.0 (educational explainer app)' };
    const candidates: { thumbUrl: string; credit: string; title: string; isJpeg: boolean }[] = [];
    const seenUrls = new Set<string>();

    const pushCandidate = (thumbUrl: string, credit: string, title: string) => {
      if (seenUrls.has(thumbUrl)) return;
      if (!isCleanPhotoCandidate(thumbUrl, title)) return;
      seenUrls.add(thumbUrl);
      const isJpeg = /\.(jpe?g|webp)(\?|$)/i.test(thumbUrl);
      candidates.push({ thumbUrl, credit, title, isJpeg });
    };

    const words = query.split(/\s+/).filter(Boolean);
    const searchCandidates =
      words.length > 2 ? [query, words.slice(0, 3).join(' '), words.slice(0, 2).join(' ')] : [query];

    for (const candidateQuery of Array.from(new Set(searchCandidates))) {
      // Strategy 1: English Wikipedia article lead photos (editorial, relevant, high signal)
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

      // Strategy 2: Wikimedia Commons File search (prefer real JPEG/WebP photographs)
      const commonsUrl =
        'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=900&format=json&gsrsearch=' +
        encodeURIComponent(`${candidateQuery} photo`);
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

    // Rank real JPEG/WebP photos ahead of PNG diagrams
    const ordered = [
      ...candidates.filter((c) => c.isJpeg),
      ...candidates.filter((c) => !c.isJpeg),
    ];

    if (ordered.length === 0) {
      return res.status(404).json({
        error: `No clean editorial photo found for "${query}". Try 2-3 simple English nouns (e.g. "Indian Parliament").`,
      });
    }

    const chosen = ordered[offset % ordered.length];
    const attribution = await fetchCommonsAttribution(chosen.thumbUrl, headers);
    const imgRes = await fetch(chosen.thumbUrl, { headers, signal: AbortSignal.timeout(6500) });
    if (!imgRes.ok) {
      return res.status(502).json({ error: 'Could not download Wikimedia photo.' });
    }

    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (buf.byteLength > 3 * 1024 * 1024) {
      return res.status(413).json({ error: 'Matched photo is too large (>3MB).' });
    }

    res.json({
      dataUrl: `data:${contentType};base64,${buf.toString('base64')}`,
      credit: attribution?.credit || chosen.credit,
      author: attribution?.author || '',
      license: attribution?.license || '',
      sourceUrl: attribution?.sourceUrl || '',
      title: chosen.title,
      totalMatches: ordered.length,
    });
  } catch (err) {
    sendServerError(res, err, 'Failed to fetch photo.');
  }
});

// Cloudflare Workers AI Free-Tier Flux Image & Thumbnail Generator (uses `steps`, with SDXL fallback)
app.post('/api/media/generate-image', async (req: Request, res: Response) => {
  try {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

    if (!accountId || !apiToken) {
      return res.status(501).json({
        error:
          'Cloudflare AI is not configured yet. Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Settings > Secrets, or use Free Real Photo / Upload Clipping.',
      });
    }

    const rawPrompt = String(req.body?.prompt || '').trim();
    if (rawPrompt.length < 3 || rawPrompt.length > 600) {
      return res.status(400).json({ error: 'Please provide an image prompt (3-600 chars).' });
    }

    const styledPrompt = `${rawPrompt}, editorial documentary photography style, cinematic lighting, clean composition, no text overlay`;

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
      });
    };

    let cfRes = await runCloudflareImageModel('@cf/black-forest-labs/flux-1-schnell', {
      prompt: styledPrompt,
      steps: 4,
    });

    if (!cfRes.ok) {
      // Fallback to Stable Diffusion XL Base 1.0 if Flux rejects parameters or is busy
      const fallbackRes = await runCloudflareImageModel('@cf/stabilityai/stable-diffusion-xl-base-1.0', {
        prompt: styledPrompt,
      });
      if (fallbackRes.ok) {
        cfRes = fallbackRes;
      }
    }

    if (!cfRes.ok) {
      const errText = await cfRes.text();
      return res.status(cfRes.status).json({
        error: `Cloudflare AI error (${cfRes.status}): ${errText.slice(0, 180)}`,
      });
    }

    const ct = cfRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const json = (await cfRes.json()) as {
        success?: boolean;
        result?: { image?: string };
        errors?: { message?: string }[];
      };
      const base64Img = json.result?.image;
      if (!base64Img) {
        return res.status(502).json({
          error: json.errors?.[0]?.message || 'Cloudflare AI did not return an image.',
        });
      }
      return res.json({
        dataUrl: base64Img.startsWith('data:') ? base64Img : `data:image/jpeg;base64,${base64Img}`,
        credit: 'AI Illustration (Cloudflare Flux)',
      });
    }

    const imgBytes = Buffer.from(await cfRes.arrayBuffer());
    return res.json({
      dataUrl: `data:${ct.startsWith('image/') ? ct : 'image/png'};base64,${imgBytes.toString('base64')}`,
      credit: 'AI Illustration (Cloudflare AI)',
    });
  } catch (err) {
    sendServerError(res, err, 'Cloudflare image generation failed.');
  }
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

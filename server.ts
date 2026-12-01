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

function getGeminiClientWithKey(apiKey: string, apiVersion?: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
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
  retriesPerKey = 1
): Promise<T> {
  const keys = getGeminiKeys();
  if (keys.length === 0) {
    throw new Error('GEMINI_API_KEY is not configured. Please check Settings > Secrets in AI Studio.');
  }

  const startOffset = geminiKeyCursor % keys.length;
  geminiKeyCursor = (geminiKeyCursor + 1) % keys.length;

  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(startOffset + i) % keys.length];
    const ai = getGeminiClientWithKey(key, apiVersion);
    try {
      return await runWithRetry(() => fn(ai), retriesPerKey);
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
          messages: [
            { role: 'system', content: `${systemInstruction}\nRespond strictly with valid JSON.` },
            { role: 'user', content: userPrompt },
          ],
        }),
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
          messages: [
            { role: 'system', content: `${systemInstruction}\nRespond strictly with valid JSON.` },
            { role: 'user', content: userPrompt },
          ],
        }),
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
            max_tokens: 4096,
            messages: [
              {
                role: 'system',
                content: `${systemInstruction}\nReturn ONLY raw valid JSON matching the requested schema (no markdown code fences).`,
              },
              { role: 'user', content: userPrompt },
            ],
          }),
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
          durationSec: { type: Type.NUMBER, description: 'Estimated speaking duration in seconds (4 to 18).' },
          narration: {
            type: Type.STRING,
            description: 'Voiceover script. Use natural Devanagari Hindi for Hindi/Hinglish narration so TTS pronounces naturally, or clean English if English is chosen.',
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
                description: '2 to 4 crisp short analytical points that animate sequentially on screen.',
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

function normalizeSceneRecord(
  scene: Record<string, unknown>,
  idx: number,
  idPrefix: string,
  sceneNumberOffset: number,
  defaultVisualType: string,
  topicFallback: string
) {
  const vd = (typeof scene.visualData === 'object' && scene.visualData !== null
    ? scene.visualData
    : {}) as Record<string, unknown>;
  const chapterTitle = String(scene.chapterTitle || `Scene ${sceneNumberOffset + idx + 1}`);
  const narration = String(scene.narration || '');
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
    } else if (keywords.length > 0) {
      bulletPoints = keywords.map((k) => `${chapterTitle}: ${k}`).slice(0, 3);
    } else if (narration) {
      bulletPoints = narration
        .split(/[।.!?]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 6)
        .slice(0, 3)
        .map((s) => (s.length > 74 ? `${s.slice(0, 71)}...` : s));
    }
  }

  const rawImageQuery = String(vd.imageQuery || '').trim();
  const safeImageQuery =
    rawImageQuery ||
    keywords.find((k) => /^[a-zA-Z0-9\s\-]+$/.test(k)) ||
    (/^[a-zA-Z0-9\s\-]+$/.test(chapterTitle) ? chapterTitle : topicFallback.slice(0, 40));

  return {
    id: `${idPrefix}_${Date.now()}_${idx + 1}`,
    sceneNumber: sceneNumberOffset + idx + 1,
    chapterTitle,
    durationSec: Math.max(4, Math.min(25, Number(scene.durationSec) || 7)),
    narration,
    deliveryCue: scene.deliveryCue ? String(scene.deliveryCue) : undefined,
    onScreenKeywords: keywords.length > 0 ? keywords : [chapterTitle],
    sourceCitation: scene.sourceCitation ? String(scene.sourceCitation) : undefined,
    visualType: String(scene.visualType || defaultVisualType),
    visualData: {
      ...vd,
      headline: String(vd.headline || chapterTitle),
      bulletPoints,
      imageQuery: safeImageQuery,
    },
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

    if (typeof inputText !== 'string' || inputText.trim().length < 3) {
      return res.status(400).json({ error: 'Please enter a topic or script (at least 3 characters).' });
    }
    if (inputText.length > 25000) {
      return res.status(400).json({ error: 'Input script is too long (max 25,000 characters).' });
    }

    const sceneRange =
      targetLength === 'short'
        ? '5 to 6 fast-paced scenes (total ~45-60 seconds)'
        : targetLength === 'long'
          ? '12 to 16 detailed documentary/study scenes (total ~4-7 minutes)'
          : '8 to 10 well-paced scenes (total ~2-3.5 minutes)';

    const langRule =
      language === 'hindi'
        ? 'Write narration in natural conversational Hindi using Devanagari script (e.g., "क्या आपने कभी सोचा है...") while keeping onScreenKeywords, chart labels, and headlines crisp in English or clean Hinglish.'
        : language === 'english'
          ? 'Write narration, keywords, and visual labels in clear, engaging English.'
          : 'Write narration in natural conversational Hinglish using Devanagari for Hindi words + English technical terms (so voiceover pronounces Hindi naturally without robotic accent!), while keeping onScreenKeywords, headlines, and chart labels in crisp English.';

    const modeRule =
      mode === 'script'
        ? `The user provided their OWN SCRIPT below. Preserve the user's meaning, facts, and structure faithfully—split their script cleanly into ${sceneRange} and design matching visualData for every scene.`
        : `Generate a complete high-retention YouTube explainer storyboard on the topic below with ${sceneRange}. Start Scene 1 with a gripping 5-second hook (never start with "Hello friends welcome to my channel").`;

    const styleRule =
      visualStyle === 'whiteboard'
        ? 'Prioritize vector_sketch, timeline, comparison, and hook_title visual types with clear study concepts, 3 analytical bulletPoints, imageQuery, and clean vectorPreset.'
        : 'Mix visual types dynamically across scenes (hook_title -> news_clipping -> split_dossier -> bar_chart -> timeline -> comparison) like Vox / Nitish Rajput editorial explainers. EVERY single scene MUST include 3 analytical bulletPoints AND an English imageQuery.';

    const nicheRule =
      niche === 'political'
        ? 'Maintain a neutral, balanced, evidence-backed documentary explainer tone suitable for YouTube advertiser-friendly monetization. Include grounded sourceCitation tags (e.g., Constitution Article, ECI, PIB, IMF, or public report).'
        : 'Maintain an engaging, crystal-clear educational tone for students with accurate formulas/concepts and NCERT/textbook-style sourceCitation tags.';

    const systemInstruction =
      'You are an expert YouTube Documentary & Educational Video Producer. Produce structured, policy-safe, high-retention storyboards. Never leave bulletPoints or imageQuery empty.';

    const prompt = `${modeRule}

Target Niche: ${niche}
Visual Mode: ${visualStyle} (${aspectRatio} aspect ratio)
${langRule}
${styleRule}
${nicheRule}

MANDATORY VisualData Rules (NEVER leave headline, bulletPoints, or imageQuery empty on ANY scene):
- Always populate "headline" (punchy 4-8 word English title)
- Always populate "bulletPoints" with 3 concise factual points (5-10 words each) so the viewer sees clear animated points without manual editing
- Always populate "imageQuery" with 2-4 concrete English photo search words (e.g. "Indian Parliament building", "Supreme Court Delhi", "Isaac Newton")
1. hook_title: headline, subheadline, optional statNumber & statLabel, 3 bulletPoints, imageQuery.
2. news_clipping: publicationName, publicationDate, quote (1-2 lines), highlightPhrase (exact substring of quote), attribution, 3 bulletPoints, imageQuery.
3. split_dossier: headline, 3-4 bulletPoints, imageQuery.
4. highlighter_quote: quote, highlightPhrase, attribution, 3 bulletPoints, imageQuery.
5. bar_chart: chartTitle, unit, bars (3 to 5 items with numeric value), 3 bulletPoints, imageQuery.
6. timeline: timelineTitle, events (3 to 5 items with year & short label), 3 bulletPoints, imageQuery.
7. comparison: leftTitle, leftPoints (2-3 bullets), rightTitle, rightPoints (2-3 bullets), bulletPoints (3 summary bullets), imageQuery.
8. vector_sketch: sketchTitle, conceptTag, vectorPreset (parliament|scales|ballot|map_pin|atom|prism_ray|brain|chart_trend|book|globe|megaphone|shield), 3 bulletPoints, imageQuery.

User Input (${mode === 'script' ? 'User Script' : 'Topic'}):
"""
${inputText.trim()}
"""`;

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
          `${prompt}\nReturn JSON with keys: title, viralHooks (3 items with angle,text), thumbnail ({headlineText,subText,visualConcept,colorTip}), policyGuide ({disclosureRecommended,recommendedCategory,monetizationSafetyNotes}), and scenes (array).`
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
    const existingChapters: string[] = Array.isArray(body.existingChapters)
      ? body.existingChapters.slice(0, 40).map((c: unknown) => String(c).slice(0, 120))
      : [];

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
          : 'Narration in natural Devanagari Hinglish with English keywords.';

    const prompt = `Continue this YouTube ${niche} explainer video titled "${title}".
Existing chapters already covered: ${existingChapters.length > 0 ? existingChapters.join(', ') : 'Intro'}.
Generate 4 deeper, non-repetitive follow-up scenes (next analytical points, counter-arguments, case study, or strong takeaway) in ${visualStyle} style.
Every scene MUST populate headline, 3 analytical bulletPoints, and a 2-4 word English imageQuery.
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
          'Return valid JSON with key "scenes" containing 4 follow-up scene objects.',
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
    const topicFallback = title.replace(/[^\x20-\x7E]/g, ' ').trim() || 'documentary explainer';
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
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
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
    const apiRes = await fetch(apiUrl, { headers });
    if (!apiRes.ok) return null;
    const json = (await apiRes.json()) as {
      query?: { pages?: Record<string, { imageinfo?: { extmetadata?: Record<string, { value?: string }> }[] }> };
    };
    const meta = Object.values(json.query?.pages || {})[0]?.imageinfo?.[0]?.extmetadata;
    if (!meta) return null;

    const license = stripHtml(meta.LicenseShortName?.value || '') || 'Wikimedia Commons';
    const author = stripHtml(meta.Artist?.value || '').slice(0, 60);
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
    const query = String(req.body?.query || '').trim();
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
      const wpRes = await fetch(wpUrl, { headers }).catch(() => null);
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
      const wikiRes = await fetch(commonsUrl, { headers }).catch(() => null);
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
    const imgRes = await fetch(chosen.thumbUrl, { headers });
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

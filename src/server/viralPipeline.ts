import type {
  ContentNiche,
  SceneVisualType,
  ScriptLanguage,
  TtsVoiceName,
  VideoLengthPreset,
  VisualStyle,
} from '../types/studio';

export interface ResearchSourceItem {
  title: string;
  source: string;
  snippet?: string;
}

/**
 * Picks the highest-fit narrator voice automatically based on niche, language, and tone cue.
 * Free unlimited Neural voices ensure instant, natural Hindi/Hinglish/English delivery out-of-the-box.
 */
export function chooseBestVoiceForProject(opts: {
  niche: ContentNiche;
  language: ScriptLanguage;
  toneHint?: string;
}): TtsVoiceName {
  const hint = (opts.toneHint || '').toLowerCase();
  const wantsFemale = /\b(female|woman|warm|swara|neerja|kore|conversational|gentle|calm)\b/.test(hint);
  const wantsMale = /\b(male|man|deep|serious|bold|investigative|madhur|prabhat|dramatic)\b/.test(hint);

  if (opts.language === 'english') {
    if (wantsFemale && !wantsMale) return 'en-IN-NeerjaNeural';
    if (opts.niche === 'study' && !wantsMale) return 'en-IN-NeerjaNeural';
    return 'en-IN-PrabhatNeural';
  }

  // Hindi / Hinglish (Devanagari narration reads crisply with hi-IN neural voices)
  if (wantsFemale && !wantsMale) return 'hi-IN-SwaraNeural';
  if (opts.niche === 'study' && !wantsMale) return 'hi-IN-SwaraNeural';
  return 'hi-IN-MadhurNeural';
}

/**
 * Distinguishes exploratory brainstorming ("ek video idea hai...", "soch raha hu...")
 * from direct scene-writing / blueprint creation commands ("6 scenes ka script likho", "is par draft banao").
 * Prevents chat-create from bulldozing user ideas into unsolicited cookie-cutter drafts.
 */
export function detectExploratoryIdeaIntent(
  message: string,
  hasExistingBlueprint: boolean
): boolean {
  const text = (message || '').trim().toLowerCase();
  if (!text) return false;

  // If user explicitly requests scene count, visual layout, or writing/drafting now -> NOT exploratory
  const explicitDraftSignal =
    /\b(\d+\s*scenes?|scene\s*\d+|draft|blueprint|script\s*(likh|banao|do|dedo|taiyar|write|generate)|scenes?\s*(banao|decide|likh|add|remove|change|update|karo)|bana\s*ke\s*dikha|build\s*(now|video|it)|ab\s*banao|india_map|bar_chart|flowchart|comparison|timeline)\b/i.test(
      text
    );
  if (explicitDraftSignal) return false;

  // On turn 1 (no blueprint yet), if message is short/conversational idea sharing or asking for suggestions
  const exploratorySignals =
    /\b(idea|soch|socha|discuss|brainstorm|suggest|suggestion|kya\s*lagta|kaise\s*rahega|batao\s*kya|help\s*me\s*think|angle|hook|pehle\s*pucho|puch|clarify|talk|plan\s*kare|baat\s*kare)\b/i.test(
      text
    ) ||
    text.endsWith('?') ||
    (!hasExistingBlueprint && text.split(/\s+/).length <= 16 && !/\b(create|make|write|generate|banao|likho)\b/i.test(text));

  return !hasExistingBlueprint && exploratorySignals;
}

/**
 * Determines target scene count & deep word density guidelines per video length preset.
 */
export function getTargetScenePlanCount(
  targetLength: VideoLengthPreset,
  requestedSceneCount?: number
): { min: number; max: number; defaultCount: number; wordsPerScene: string } {
  if (typeof requestedSceneCount === 'number' && Number.isFinite(requestedSceneCount)) {
    const clamped = Math.max(3, Math.min(16, Math.round(requestedSceneCount)));
    return {
      min: clamped,
      max: clamped,
      defaultCount: clamped,
      wordsPerScene: targetLength === 'short' ? '32-48 words' : '55-82 words',
    };
  }
  if (targetLength === 'short') {
    return { min: 5, max: 6, defaultCount: 5, wordsPerScene: '32-45 words (fast high-retention Reels/Shorts punch)' };
  }
  if (targetLength === 'long') {
    return { min: 10, max: 14, defaultCount: 11, wordsPerScene: '65-95 words (deep documentary analysis with stats & why/how)' };
  }
  return { min: 7, max: 9, defaultCount: 8, wordsPerScene: '55-80 words (substantive 4-5 sentence explanation with concrete facts)' };
}

/**
 * Decides whether a given visual slot benefits from AI generative artwork vs real editorial photography.
 * Concept metaphors, historical reconstructions, futuristic projections, and abstract scientific diagrams
 * look stronger when AI-generated via Cloudflare Flux / NVIDIA NIM, whereas leaders/buildings/real places use Wikimedia/Pexels.
 */
export function shouldPreferAiGeneratedVisual(
  query: string,
  visualType: SceneVisualType,
  role: 'backdrop' | 'primary' | 'secondary'
): boolean {
  const q = (query || '').toLowerCase();
  if (!q) return false;
  if (
    /\b(futuristic|cyber|neon|symbolic|metaphor|silhouette|dramatic\s+lighting|illustration|diagram|3d|abstract|galaxy|atom|molecule|circuit|microscopic|cellular|blood\s+flow|ancient\s+civilization|battlefield|dystopian|conceptual|warfare\s+network)\b/i.test(
      q
    )
  ) {
    return true;
  }
  // Atmospheric backdrops behind maps/charts/flowcharts often benefit from stylized editorial textures/scenes if abstract
  if (
    role === 'backdrop' &&
    ['india_map', 'bar_chart', 'flowchart', 'timeline'].includes(visualType) &&
    /\b(economy|data|constellation|network|grid|parchment|energy|climate|constitution)\b/i.test(q)
  ) {
    return true;
  }
  return false;
}

/**
 * Tavily Search API integration (`POST https://api.tavily.com/search`).
 * Free tier gives 1,000 credits/month; basic=1 credit, advanced=2 credits.
 */
export async function fetchTavilyResearch(
  topicQuery: string,
  deepMode = true
): Promise<{ answer: string; results: ResearchSourceItem[]; rawSnippets: string[] }> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey || topicQuery.trim().length < 3) {
    return { answer: '', results: [], rawSnippets: [] };
  }

  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: topicQuery.slice(0, 260),
        search_depth: deepMode ? 'advanced' : 'basic',
        max_results: 6,
        include_answer: true,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(9500),
    });
    if (!res.ok) return { answer: '', results: [], rawSnippets: [] };
    const data = (await res.json()) as {
      answer?: string;
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    const results: ResearchSourceItem[] = [];
    const rawSnippets: string[] = [];
    if (data.answer && data.answer.trim().length > 20) {
      rawSnippets.push(`- [Tavily Deep Answer]: ${data.answer.trim().slice(0, 900)}`);
    }
    for (const item of data.results || []) {
      const title = (item.title || '').trim();
      const content = (item.content || '').replace(/\s+/g, ' ').trim();
      let domain = 'Web';
      if (item.url) {
        try {
          domain = new URL(item.url).hostname.replace(/^www\./, '');
        } catch {
          domain = 'Web';
        }
      }
      if (title && content.length > 40) {
        results.push({ title, source: domain, snippet: content.slice(0, 480) });
        rawSnippets.push(`- [Tavily | ${domain} | ${title}]: ${content.slice(0, 580)}`);
      }
    }
    return {
      answer: (data.answer || '').trim(),
      results,
      rawSnippets,
    };
  } catch {
    return { answer: '', results: [], rawSnippets: [] };
  }
}

/**
 * NVIDIA NIM OpenAI-compatible JSON completion (`https://integrate.api.nvidia.com/v1/chat/completions`).
 * Free developer key (`nvapi-...` from build.nvidia.com).
 */
export async function fetchNvidiaNimJson(
  systemInstruction: string,
  userPrompt: string,
  timeoutMs = 26_000
): Promise<string | null> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) return null;

  const candidateModels = [
    process.env.NVIDIA_TEXT_MODEL?.trim() || 'meta/llama-3.3-70b-instruct',
    'qwen/qwen2.5-72b-instruct',
  ];

  for (const model of candidateModels) {
    try {
      const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: `${systemInstruction}\nReturn strictly valid raw JSON with no markdown code fences.`,
            },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.35,
          max_tokens: 4096,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = json.choices?.[0]?.message?.content?.trim() || '';
      const firstBrace = raw.indexOf('{');
      const lastBrace = raw.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        return raw.slice(firstBrace, lastBrace + 1);
      }
    } catch {
      // try next NIM model
    }
  }
  return null;
}

/**
 * NVIDIA NIM FLUX Image Generation (`https://integrate.api.nvidia.com/v1/genai/...`).
 */
export async function generateNvidiaNimImage(
  rawPrompt: string
): Promise<{ dataUrl: string; credit: string } | null> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey || rawPrompt.trim().length < 3) return null;

  const styledPrompt = `${rawPrompt}, editorial documentary photography style, cinematic natural lighting, clean composition, no text overlay`;
  const endpoints = [
    {
      url: 'https://integrate.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell',
      body: { prompt: styledPrompt, width: 1024, height: 576, steps: 4, seed: 0 },
      credit: 'AI Visual (NVIDIA NIM Flux Schnell)',
    },
    {
      url: 'https://integrate.api.nvidia.com/v1/genai/black-forest-labs/flux.1-dev',
      body: { prompt: styledPrompt, width: 1024, height: 576, steps: 20, cfg_scale: 3.5, seed: 0 },
      credit: 'AI Visual (NVIDIA NIM Flux Dev)',
    },
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(ep.body),
        signal: AbortSignal.timeout(22_000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        artifacts?: Array<{ base64?: string; finishReason?: string }>;
        image?: string;
        data?: Array<{ b64_json?: string }>;
      };
      const b64 = json.artifacts?.[0]?.base64 || json.image || json.data?.[0]?.b64_json;
      if (b64 && b64.length > 100) {
        return {
          dataUrl: b64.startsWith('data:') ? b64 : `data:image/jpeg;base64,${b64}`,
          credit: ep.credit,
        };
      }
    } catch {
      // try next NIM image endpoint
    }
  }
  return null;
}

/**
 * Pexels Free Stock Photo API (`https://api.pexels.com/v1/search`).
 * Uses `Authorization: <PEXELS_API_KEY>`.
 */
export async function searchPexelsCandidates(
  query: string,
  perPage = 6
): Promise<Array<{ thumbUrl: string; credit: string; title: string; sourceUrl: string }>> {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey || query.trim().length < 2) return [];

  try {
    const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query.slice(0, 100))}&per_page=${Math.min(15, perPage)}`;
    const res = await fetch(url, {
      headers: { Authorization: apiKey },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      photos?: Array<{
        url?: string;
        alt?: string;
        photographer?: string;
        src?: { large?: string; medium?: string; landscape?: string };
      }>;
    };
    const out: Array<{ thumbUrl: string; credit: string; title: string; sourceUrl: string }> = [];
    for (const p of json.photos || []) {
      const thumbUrl = p.src?.large || p.src?.landscape || p.src?.medium || '';
      if (!thumbUrl.startsWith('https://images.pexels.com/')) continue;
      out.push({
        thumbUrl,
        credit: `Photo: ${p.photographer || 'Photographer'} / Pexels`,
        title: p.alt || query,
        sourceUrl: p.url || 'https://www.pexels.com',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function buildSingleSceneProductionPrompt(params: {
  topic: string;
  title: string;
  niche: ContentNiche;
  visualStyle: VisualStyle;
  language: ScriptLanguage;
  sceneNumber: number;
  totalScenes: number;
  outlineScene: {
    chapterTitle: string;
    purpose: string;
    visualType: SceneVisualType;
    keyFactsToCover: string[];
    backdropQuery?: string;
    imageQuery: string;
    secondaryImageQuery?: string;
  };
  previousSceneSummary?: string;
  researchContext: string;
  todayStr: string;
}): string {
  const langRule =
    params.language === 'hindi'
      ? 'Write narration in natural conversational Hindi (Devanagari script).'
      : params.language === 'english'
        ? 'Write narration in crisp, engaging English.'
        : 'CRITICAL NARRATION RULE: Write spoken Hindi words in Devanagari script with English technical/political/study terms (e.g. "क्या 2026 में India की geopolitics बदल रही है?"). NEVER write Romanized Hindi inside narration! Keep headline, bulletPoints, chart labels, and image queries in crisp English.';

  return `You are producing ONE high-retention scene (${params.sceneNumber} of ${params.totalScenes}) for a viral-grade documentary/explainer video: "${params.title}".
Today's Date: ${params.todayStr} | Niche: ${params.niche} | Visual Engine: ${params.visualStyle}

Scene Assignment:
- Chapter Title: "${params.outlineScene.chapterTitle}"
- Narrative Purpose in Arc: ${params.outlineScene.purpose}
- Assigned Visual Layout: ${params.outlineScene.visualType}
- Key Facts / Proof to Cover: ${params.outlineScene.keyFactsToCover.join(' | ')}
- Suggested Backdrop Query: ${params.outlineScene.backdropQuery || ''}
- Suggested Primary Image Query: ${params.outlineScene.imageQuery}
- Suggested Secondary Image Query: ${params.outlineScene.secondaryImageQuery || ''}
${params.previousSceneSummary ? `\nPrevious Scene Ended With:\n"${params.previousSceneSummary}"\nContinue smoothly into THIS scene without repeating intros.` : ''}

Verified Live Research Facts:
${params.researchContext || '(Rely strictly on established verified historical/constitutional/textbook facts; avoid inventing fake news numbers.)'}

QUALITY BAR (CRITICAL — NO LOW-EFFORT 2-WORD TEMPLATES):
1. ${langRule}
2. Narration MUST be 48–85 spoken words (3–5 rich sentences) explaining WHY, HOW, exact dates, figures, named entities, or causal mechanism with engaging YouTube pacing.
3. "bulletPoints" MUST have 3–4 substantive analytical facts (each 7–15 words long with a concrete statistic, reason, date, or mechanism — NEVER 2–3 word filler!).
4. Multi-Layer Visual Slots:
   - Populate "backdropQuery" (2–4 clear English words for an atmospheric wide backdrop image behind the scene — works on india_map, bar_chart, comparison, hook_title, split_dossier, timeline, flowchart, quote!).
   - Populate "imageQuery" (2–4 English words for the MAIN focal real person/place/photo).
   - Populate "secondaryImageQuery" whenever the scene compares two entities, contrasts before/after, shows two regions, or benefits from dual evidence photos!
   - If visualType is "hook_title", "news_clipping", "highlighter_quote", or hero "split_dossier", set backdropMode = "photo_backdrop" when dramatic photography enhances mood.
5. Layout-specific structured accuracy:
   - bar_chart: 3-5 accurate numeric bars + unit + chartTitle.
   - india_map: 2-6 real Indian state names with exact short values + mapFocusRegion + optional mapPins (lat/lon).
   - comparison: STRICTLY 3-4 detailed points (8-16 words each) in BOTH leftPoints and rightPoints + leftTitle + rightTitle + comparisonVerdict.
   - flowchart: 3-5 clear sequential steps with step, detail, badge, tone.
   - timeline: 3-5 exact year + milestone events.
   - vector_sketch: relevant vectorPreset + sketchTitle + conceptTag.

Return strictly valid JSON for this ONE scene with keys:
chapterTitle, durationSec, narration, deliveryCue, onScreenKeywords[], sourceCitation, visualType, visualData { backdropMode, backdropQuery, backdropOpacity, headline, subheadline, statNumber, statLabel, quote, highlightPhrase, attribution, publicationName, publicationDate, bulletPoints[], imageQuery, secondaryImageQuery, chartTitle, unit, bars[], timelineTitle, events[], leftTitle, leftPoints[], rightTitle, rightPoints[], comparisonVerdict, mapTitle, mapFocusRegion, highlightedStates[], mapPins[], flowTitle, flowSteps[], sketchTitle, conceptTag, vectorPreset }.`;
}

import type {
  AiDirectorChatResponse,
  AiDirectorOperation,
  MediaSidePlacement,
  SceneVisualData,
  SceneVisualType,
  StoryboardScene,
  TtsVoiceName,
} from '../types/studio';

export const ALLOWED_MEDIA_SIDES: readonly MediaSidePlacement[] = ['left', 'right', 'top', 'bottom'];

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeSpatialVisualData(vd: Record<string, unknown>): Partial<SceneVisualData> {
  const out: Partial<SceneVisualData> = {};

  if (vd.imageOffsetX !== undefined && vd.imageOffsetX !== null && vd.imageOffsetX !== '') {
    out.imageOffsetX = Math.round(clampNumber(vd.imageOffsetX, -45, 45, 0));
  }
  if (vd.imageOffsetY !== undefined && vd.imageOffsetY !== null && vd.imageOffsetY !== '') {
    out.imageOffsetY = Math.round(clampNumber(vd.imageOffsetY, -45, 45, 0));
  }
  if (vd.imageZoom !== undefined && vd.imageZoom !== null && vd.imageZoom !== '') {
    out.imageZoom = Number(clampNumber(vd.imageZoom, 0.65, 2.0, 1).toFixed(2));
  }
  if (typeof vd.mediaSide === 'string' && (ALLOWED_MEDIA_SIDES as readonly string[]).includes(vd.mediaSide)) {
    out.mediaSide = vd.mediaSide as MediaSidePlacement;
  }
  if (vd.captionOffsetY !== undefined && vd.captionOffsetY !== null && vd.captionOffsetY !== '') {
    out.captionOffsetY = Math.round(clampNumber(vd.captionOffsetY, -30, 30, 0));
  }
  return out;
}

function stableStringify(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => stableStringify(v)).join(',')}]`;
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

export function describeSceneDiff(prev: StoryboardScene, next: StoryboardScene): string[] {
  const changes: string[] = [];
  if ((prev.chapterTitle || '').trim() !== (next.chapterTitle || '').trim()) {
    changes.push('Chapter title');
  }
  if ((prev.narration || '').trim() !== (next.narration || '').trim()) {
    changes.push('Narration');
  }
  if ((prev.visualType || '') !== (next.visualType || '')) {
    changes.push(`Layout -> ${next.visualType}`);
  }
  if ((prev.sourceCitation || '').trim() !== (next.sourceCitation || '').trim()) {
    changes.push('Source citation');
  }
  if (stableStringify(prev.onScreenKeywords || []) !== stableStringify(next.onScreenKeywords || [])) {
    changes.push('Keywords');
  }

  const pVd = prev.visualData || {};
  const nVd = next.visualData || {};

  if ((pVd.backdropMode || 'default') !== (nVd.backdropMode || 'default')) {
    changes.push(nVd.backdropMode === 'photo_backdrop' ? 'Full-bleed photo backdrop' : 'Editorial card frame');
  }
  if ((pVd.backdropQuery || '').trim() !== (nVd.backdropQuery || '').trim()) {
    changes.push('Backdrop photo query');
  }
  if (
    pVd.backdropOpacity !== nVd.backdropOpacity &&
    Number(((pVd.backdropOpacity ?? 0.35) as number).toFixed(2)) !==
      Number(((nVd.backdropOpacity ?? 0.35) as number).toFixed(2))
  ) {
    changes.push(`Backdrop opacity ${nVd.backdropOpacity ?? 0.35}`);
  }
  if ((pVd.imageOffsetX ?? 0) !== (nVd.imageOffsetX ?? 0) || (pVd.imageOffsetY ?? 0) !== (nVd.imageOffsetY ?? 0)) {
    const dy = (nVd.imageOffsetY ?? 0) - (pVd.imageOffsetY ?? 0);
    const dx = (nVd.imageOffsetX ?? 0) - (pVd.imageOffsetX ?? 0);
    const parts: string[] = [];
    if (dy > 0) parts.push(`moved down (${nVd.imageOffsetY}%)`);
    else if (dy < 0) parts.push(`moved up (${nVd.imageOffsetY}%)`);
    if (dx !== 0) parts.push(`pan X ${nVd.imageOffsetX}%`);
    changes.push(`Photo ${parts.join(', ')}`);
  }
  if (Number((pVd.imageZoom ?? 1).toFixed(2)) !== Number((nVd.imageZoom ?? 1).toFixed(2))) {
    changes.push(`Photo zoom ${nVd.imageZoom ?? 1}x`);
  }
  if ((pVd.mediaSide || 'left') !== (nVd.mediaSide || 'left')) {
    changes.push(`Photo position -> ${nVd.mediaSide}`);
  }
  if ((pVd.captionOffsetY ?? 0) !== (nVd.captionOffsetY ?? 0)) {
    changes.push(`Captions Y ${nVd.captionOffsetY}%`);
  }
  if ((pVd.headline || '').trim() !== (nVd.headline || '').trim()) {
    changes.push('Headline');
  }
  if ((pVd.quote || '').trim() !== (nVd.quote || '').trim()) {
    changes.push('Quote text');
  }
  if ((pVd.imageQuery || '').trim() !== (nVd.imageQuery || '').trim()) {
    changes.push('Photo query');
  }
  if ((pVd.secondaryImageQuery || '').trim() !== (nVd.secondaryImageQuery || '').trim()) {
    changes.push('2nd photo query');
  }
  if (stableStringify(pVd.bulletPoints || []) !== stableStringify(nVd.bulletPoints || [])) {
    changes.push('Bullet points');
  }
  if (stableStringify(pVd.bars || []) !== stableStringify(nVd.bars || [])) {
    changes.push('Chart bars');
  }
  if (stableStringify(pVd.events || []) !== stableStringify(nVd.events || [])) {
    changes.push('Timeline events');
  }
  if (
    stableStringify(pVd.leftPoints || []) !== stableStringify(nVd.leftPoints || []) ||
    stableStringify(pVd.rightPoints || []) !== stableStringify(nVd.rightPoints || [])
  ) {
    changes.push('Comparison points');
  }
  if (stableStringify(pVd.highlightedStates || []) !== stableStringify(nVd.highlightedStates || [])) {
    changes.push('Map states');
  }
  if (stableStringify(pVd.flowSteps || []) !== stableStringify(nVd.flowSteps || [])) {
    changes.push('Flowchart steps');
  }
  if ((pVd.vectorPreset || '') !== (nVd.vectorPreset || '')) {
    changes.push(`Sketch -> ${nVd.vectorPreset}`);
  }
  if (Math.round(prev.durationSec || 0) !== Math.round(next.durationSec || 0)) {
    changes.push(`Duration ${next.durationSec}s`);
  }

  return changes;
}

/**
 * Filters out hallucinated / empty update_scene operations that change zero actual fields
 * and builds an honest assistantReply if nothing was actually modified.
 */
export function verifyDirectorResponse(
  rawScenes: StoryboardScene[],
  currentStyle: { visualStyle: string; visualTheme?: string; aspectRatio: string },
  response: AiDirectorChatResponse
): AiDirectorChatResponse {
  const verifiedOps: AiDirectorOperation[] = [];

  for (const op of response.operations || []) {
    if (op.op === 'update_project_style') {
      const styleChanged =
        (op.visualStyle && op.visualStyle !== currentStyle.visualStyle) ||
        (op.visualTheme && op.visualTheme !== currentStyle.visualTheme) ||
        (op.aspectRatio && op.aspectRatio !== currentStyle.aspectRatio);
      if (styleChanged) {
        verifiedOps.push(op);
      }
      continue;
    }

    if (op.op === 'delete_scene') {
      if (rawScenes.length > 1) {
        verifiedOps.push(op);
      }
      continue;
    }

    if (op.op === 'add_scene' && op.normalizedScene) {
      verifiedOps.push(op);
      continue;
    }

    if (op.op === 'update_scene' && op.normalizedScene) {
      const idx = Math.max(
        0,
        Math.min(rawScenes.length - 1, typeof op.sceneIndex === 'number' ? op.sceneIndex : 0)
      );
      const prev = rawScenes[idx];
      if (!prev) continue;
      const diffLabels = describeSceneDiff(prev, op.normalizedScene);
      const hasMediaWork = Boolean(
        op.fetchNewPhoto ||
          op.fetchBackdropPhoto ||
          op.fetchSecondaryPhoto ||
          op.generateAiImagePrompt ||
          op.generateBackdropAiPrompt ||
          op.generateSecondaryAiPrompt
      );
      if (diffLabels.length === 0 && !hasMediaWork) {
        // Drop hallucinated no-op operation
        continue;
      }

      const verifiedSummary =
        diffLabels.length > 0
          ? `Scene ${idx + 1}: ${diffLabels.slice(0, 3).join(', ')}`
          : op.summary || `Scene ${idx + 1}: Updated media`;

      verifiedOps.push({
        ...op,
        summary: verifiedSummary.slice(0, 90),
      });
    }
  }

  if (verifiedOps.length === 0) {
    return {
      ...response,
      operations: [],
      assistantReply:
        (response.operations || []).length > 0
          ? 'Is instruction par koi actual visual ya script change apply nahi ho paya — kripya exact change batayein (jaise "photo neeche karo", "zoom 0.85 karo", "4 points add karo", ya "backdrop aur 2nd photo lagao").'
          : response.assistantReply ||
            'Koi badlav apply nahi hua. Kripya batayein kis scene me kya edit karna hai.',
    };
  }

  return {
    ...response,
    operations: verifiedOps,
  };
}

export interface BlueprintSceneDraft {
  sceneNumber: number;
  chapterTitle: string;
  visualType: SceneVisualType;
  narration: string;
  bulletPoints: string[];
  imageQuery: string;
  backdropQuery?: string;
  secondaryImageQuery?: string;
  sourceCitation?: string;
}

export interface ScriptBlueprintDraft {
  title: string;
  topic: string;
  recommendedVoice?: TtsVoiceName;
  scenes: BlueprintSceneDraft[];
}

export function normalizeBlueprintDraft(
  raw: unknown,
  fallbackTopic: string
): ScriptBlueprintDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawScenes = Array.isArray(obj.scenes) ? obj.scenes : [];
  if (rawScenes.length === 0) return null;

  const scenes: BlueprintSceneDraft[] = rawScenes
    .slice(0, 18)
    .map((item, idx) => {
      const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        sceneNumber: idx + 1,
        chapterTitle: String(s.chapterTitle || `Scene ${idx + 1}`).trim().slice(0, 80),
        visualType: (typeof s.visualType === 'string' && s.visualType
          ? s.visualType
          : idx === 0
            ? 'hook_title'
            : 'split_dossier') as SceneVisualType,
        narration: String(s.narration || '').trim(),
        bulletPoints: Array.isArray(s.bulletPoints)
          ? s.bulletPoints.map((b) => String(b).trim()).filter(Boolean).slice(0, 4)
          : [],
        imageQuery: String(s.imageQuery || fallbackTopic || 'documentary explainer').trim().slice(0, 80),
        backdropQuery: s.backdropQuery ? String(s.backdropQuery).trim().slice(0, 80) : undefined,
        secondaryImageQuery: s.secondaryImageQuery
          ? String(s.secondaryImageQuery).trim().slice(0, 80)
          : undefined,
        sourceCitation: s.sourceCitation ? String(s.sourceCitation).trim().slice(0, 70) : undefined,
      };
    });

  return {
    title: String(obj.title || fallbackTopic || 'Untitled Explainer').trim().slice(0, 140),
    topic: String(obj.topic || fallbackTopic || 'Untitled Topic').trim().slice(0, 200),
    recommendedVoice:
      typeof obj.recommendedVoice === 'string' && obj.recommendedVoice.trim()
        ? (obj.recommendedVoice.trim() as TtsVoiceName)
        : undefined,
    scenes,
  };
}

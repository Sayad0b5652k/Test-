import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeSpatialVisualData,
  describeSceneDiff,
  verifyDirectorResponse,
  normalizeBlueprintDraft,
} from './aiDirectorHelpers';
import type { AiDirectorChatResponse, StoryboardScene } from '../types/studio';

function makeBaseScene(overrides?: Partial<StoryboardScene>): StoryboardScene {
  return {
    id: 'scene-1',
    sceneNumber: 1,
    chapterTitle: 'The Big Shift',
    durationSec: 18,
    narration: 'Sansad me seats 550 se badhkar 850 hone ki charcha hai.',
    onScreenKeywords: ['550 Seats', '850 Target'],
    sourceCitation: 'Source: The Hindu',
    visualType: 'split_dossier',
    visualData: {
      headline: 'Seats 550 se 850?',
      bulletPoints: ['Current strength is 543', 'Delimitation freeze ends after 2026'],
      imageQuery: 'Parliament House New Delhi',
      imageOffsetX: 0,
      imageOffsetY: 0,
      imageZoom: 1,
      mediaSide: 'left',
      captionOffsetY: 0,
      backdropMode: 'default',
    },
    ...overrides,
  };
}

describe('sanitizeSpatialVisualData', () => {
  it('clamps out-of-range offsets, zoom, and rejects invalid mediaSide', () => {
    const clean = sanitizeSpatialVisualData({
      imageOffsetX: -120,
      imageOffsetY: 99,
      imageZoom: 5.5,
      captionOffsetY: -60,
      mediaSide: 'diagonal',
    });

    assert.equal(clean.imageOffsetX, -45);
    assert.equal(clean.imageOffsetY, 45);
    assert.equal(clean.imageZoom, 2);
    assert.equal(clean.captionOffsetY, -30);
    assert.equal(clean.mediaSide, undefined);
  });

  it('preserves valid framing values and lower-bound zoom', () => {
    const clean = sanitizeSpatialVisualData({
      imageOffsetY: 18,
      imageZoom: 0.4,
      mediaSide: 'right',
    });

    assert.equal(clean.imageOffsetY, 18);
    assert.equal(clean.imageZoom, 0.65);
    assert.equal(clean.mediaSide, 'right');
  });
});

describe('describeSceneDiff & verifyDirectorResponse', () => {
  it('filters out hallucinated no-op update_scene ops and replaces fake reply', () => {
    const base = makeBaseScene();
    const hallucinated: AiDirectorChatResponse = {
      assistantReply: 'Maine Scene 1 me photo thoda neeche kar diya hai!',
      researchedSources: [],
      operations: [
        {
          op: 'update_scene',
          sceneIndex: 0,
          summary: 'Moved photo down slightly',
          normalizedScene: makeBaseScene(), // zero actual changes!
        },
      ],
    };

    const verified = verifyDirectorResponse(
      [base],
      { visualStyle: 'documentary', visualTheme: 'obsidian', aspectRatio: '16:9' },
      hallucinated
    );

    assert.equal(verified.operations.length, 0);
    assert.match(verified.assistantReply, /apply nahi ho paya/i);
  });

  it('keeps genuine spatial move/zoom edits and generates exact diff summary', () => {
    const prev = makeBaseScene();
    const next = makeBaseScene({
      visualData: {
        ...prev.visualData,
        imageOffsetY: 16,
        imageZoom: 0.85,
        mediaSide: 'right',
      },
    });

    const diffs = describeSceneDiff(prev, next);
    assert.ok(diffs.some((d) => d.includes('moved down (16%)')));
    assert.ok(diffs.some((d) => d.includes('Photo zoom 0.85x')));
    assert.ok(diffs.some((d) => d.includes('Photo position -> right')));

    const verified = verifyDirectorResponse(
      [prev],
      { visualStyle: 'documentary', visualTheme: 'obsidian', aspectRatio: '16:9' },
      {
        assistantReply: 'Photo ko neeche aur right side shift kar diya hai.',
        researchedSources: [],
        operations: [
          {
            op: 'update_scene',
            sceneIndex: 0,
            summary: 'Old summary',
            normalizedScene: next,
          },
        ],
      }
    );

    assert.equal(verified.operations.length, 1);
    const verifiedSummary = verified.operations[0]?.summary ?? '';
    assert.match(verifiedSummary, /^Scene 1:/);
    assert.match(verifiedSummary, /moved down \(16%\)/);
  });

  it('keeps update_scene when fetchNewPhoto, fetchBackdropPhoto, or fetchSecondaryPhoto is requested', () => {
    const prev = makeBaseScene();
    const verifiedMain = verifyDirectorResponse(
      [prev],
      { visualStyle: 'documentary', visualTheme: 'obsidian', aspectRatio: '16:9' },
      {
        assistantReply: 'Nayi photo la rahe hain.',
        researchedSources: [],
        operations: [
          {
            op: 'update_scene',
            sceneIndex: 0,
            summary: 'Fetch fresh photo',
            fetchNewPhoto: true,
            normalizedScene: makeBaseScene(),
          },
        ],
      }
    );
    assert.equal(verifiedMain.operations.length, 1);

    const verifiedBackdrop = verifyDirectorResponse(
      [prev],
      { visualStyle: 'documentary', visualTheme: 'obsidian', aspectRatio: '16:9' },
      {
        assistantReply: 'Map ke peeche backdrop aur 2nd comparison photo laga di hai.',
        researchedSources: [],
        operations: [
          {
            op: 'update_scene',
            sceneIndex: 0,
            summary: 'Layer backdrop + secondary photo',
            fetchBackdropPhoto: true,
            fetchSecondaryPhoto: true,
            normalizedScene: makeBaseScene({
              visualData: {
                ...prev.visualData,
                backdropQuery: 'India Parliament aerial night',
                secondaryImageQuery: 'Election Commission building Delhi',
              },
            }),
          },
        ],
      }
    );
    assert.equal(verifiedBackdrop.operations.length, 1);
    assert.match(verifiedBackdrop.operations[0]?.summary ?? '', /Backdrop photo query/);
  });
});

describe('normalizeBlueprintDraft', () => {
  it('returns null when scenes array is missing or empty', () => {
    assert.equal(normalizeBlueprintDraft(null, 'Budget 2026'), null);
    assert.equal(normalizeBlueprintDraft({ title: 'Test', scenes: [] }, 'Budget 2026'), null);
  });

  it('normalizes scenes sequentially, clamps bullets, and preserves backdrop/secondary queries', () => {
    const draft = normalizeBlueprintDraft(
      {
        title: 'AI Jobs Impact 2026',
        scenes: [
          {
            chapterTitle: 'Hook',
            narration: 'Kya AI aapki job lega?',
            bulletPoints: ['P1', 'P2', 'P3', 'P4', 'P5'],
            imageQuery: 'software engineer desk',
            backdropQuery: 'neural network abstract dark',
            secondaryImageQuery: 'factory automation robot arm',
          },
          {
            chapterTitle: 'Data Chart',
            visualType: 'bar_chart',
            narration: 'Stat dekhiye.',
          },
        ],
      },
      'AI Jobs'
    );

    assert.ok(draft);
    assert.equal(draft.scenes.length, 2);
    assert.equal(draft.scenes[0].sceneNumber, 1);
    assert.equal(draft.scenes[0].visualType, 'hook_title');
    assert.equal(draft.scenes[0].bulletPoints.length, 4);
    assert.equal(draft.scenes[0].backdropQuery, 'neural network abstract dark');
    assert.equal(draft.scenes[0].secondaryImageQuery, 'factory automation robot arm');
    assert.equal(draft.scenes[1].sceneNumber, 2);
    assert.equal(draft.scenes[1].visualType, 'bar_chart');
    assert.equal(draft.scenes[1].imageQuery, 'AI Jobs');
  });
});

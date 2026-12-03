import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSingleSceneProductionPrompt,
  chooseBestVoiceForProject,
  detectExploratoryIdeaIntent,
  getTargetScenePlanCount,
  shouldPreferAiGeneratedVisual,
} from './viralPipeline';

describe('chooseBestVoiceForProject', () => {
  it('picks natural Devanagari Hindi neural voices for political vs study hinglish projects', () => {
    assert.equal(
      chooseBestVoiceForProject({ niche: 'political', language: 'hinglish' }),
      'hi-IN-MadhurNeural'
    );
    assert.equal(
      chooseBestVoiceForProject({ niche: 'study', language: 'hindi' }),
      'hi-IN-SwaraNeural'
    );
    assert.equal(
      chooseBestVoiceForProject({
        niche: 'political',
        language: 'hinglish',
        toneHint: 'warm calm female documentary voice',
      }),
      'hi-IN-SwaraNeural'
    );
  });

  it('picks Indian English neural voices for english projects', () => {
    assert.equal(
      chooseBestVoiceForProject({ niche: 'political', language: 'english' }),
      'en-IN-PrabhatNeural'
    );
    assert.equal(
      chooseBestVoiceForProject({ niche: 'study', language: 'english' }),
      'en-IN-NeerjaNeural'
    );
  });
});

describe('detectExploratoryIdeaIntent', () => {
  it('detects exploratory brainstorming without bulldozing into a script draft', () => {
    assert.equal(
      detectExploratoryIdeaIntent('Ek video idea hai AI jobs par, kya angle rakhein?', false),
      true
    );
    assert.equal(
      detectExploratoryIdeaIntent('Main ek video banana soch raha hu semiconductor par', false),
      true
    );
  });

  it('allows immediate drafting when scene count, layout, or direct draft instruction is given', () => {
    assert.equal(
      detectExploratoryIdeaIntent('India vs China par 6 scenes ka script likho aur scene 2 me map rakhna', false),
      false
    );
    assert.equal(
      detectExploratoryIdeaIntent('Haan ab ispar scenes banao', true),
      false
    );
  });
});

describe('getTargetScenePlanCount', () => {
  it('respects explicit blueprint scene counts and enforces dense word budgets', () => {
    const custom = getTargetScenePlanCount('medium', 6);
    assert.equal(custom.min, 6);
    assert.equal(custom.max, 6);

    const longSpec = getTargetScenePlanCount('long');
    assert.ok(longSpec.min >= 10);
    assert.match(longSpec.wordsPerScene, /65-95 words/);
  });
});

describe('shouldPreferAiGeneratedVisual', () => {
  it('routes conceptual/futuristic/backdrop textures to AI generation and real photos to stock/editorial', () => {
    assert.equal(
      shouldPreferAiGeneratedVisual('futuristic cyber warfare network neon', 'split_dossier', 'primary'),
      true
    );
    assert.equal(
      shouldPreferAiGeneratedVisual('Indian economy data grid', 'bar_chart', 'backdrop'),
      true
    );
    assert.equal(
      shouldPreferAiGeneratedVisual('Parliament House New Delhi', 'split_dossier', 'primary'),
      false
    );
  });
});

describe('buildSingleSceneProductionPrompt', () => {
  it('injects dual-image backdrop slots, previous scene context, and strict anti-slop rules', () => {
    const prompt = buildSingleSceneProductionPrompt({
      topic: 'Semiconductor Mission India',
      title: 'India Chip Manufacturing Push',
      niche: 'political',
      visualStyle: 'documentary',
      language: 'hinglish',
      sceneNumber: 2,
      totalScenes: 8,
      outlineScene: {
        chapterTitle: 'Fab Policy Shift',
        purpose: 'Compare Gujarat and Assam semiconductor investments',
        visualType: 'india_map',
        keyFactsToCover: ['Rs 76,000 crore ISM outlay', 'Tata Electronics Dholera fab'],
        backdropQuery: 'silicon wafer circuit factory',
        imageQuery: 'Dholera Gujarat industrial corridor',
        secondaryImageQuery: 'Assam semiconductor assembly plant',
      },
      previousSceneSummary: 'पिछले scene में हमने देखा कि India 90% chips import करता है।',
      researchContext: '- [Tavily]: India approved 5 semiconductor units under ISM totaling Rs 1.52 lakh crore.',
      todayStr: '2026-12-03',
    });

    assert.match(prompt, /Scene 2 of 8|2 of 8/);
    assert.match(prompt, /backdropQuery/);
    assert.match(prompt, /secondaryImageQuery/);
    assert.match(prompt, /48–85 spoken words/);
    assert.match(prompt, /Tavily/);
  });
});

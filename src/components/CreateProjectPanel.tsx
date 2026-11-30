import React, { useState } from 'react';
import { ArrowRight, BookOpen, FileText, Landmark, Loader2 } from 'lucide-react';
import {
  AspectRatio,
  ContentNiche,
  InputMode,
  ScriptLanguage,
  StoryboardProject,
  VideoLengthPreset,
  VisualStyle,
} from '../types/studio';

interface CreateProjectPanelProps {
  onProjectCreated: (project: StoryboardProject) => void;
  onLoadSample: (kind: 'political' | 'study') => void;
}

const QUICK_TOPICS: { label: string; niche: ContentNiche; style: VisualStyle; topic: string }[] = [
  {
    label: 'One Nation One Election: Pros, Cons & Constitution',
    niche: 'political',
    style: 'documentary',
    topic: 'One Nation One Election in India: Constitutional requirements, cost impact, and pros vs cons',
  },
  {
    label: 'Why Rupee Falls Against USD (Macro Economics)',
    niche: 'political',
    style: 'documentary',
    topic: 'Why Indian Rupee fluctuates against US Dollar: RBI reserves, imports, and inflation explained',
  },
  {
    label: 'Human Heart Blood Flow & Double Circulation',
    niche: 'study',
    style: 'whiteboard',
    topic: 'Human Heart Double Circulation Class 10 Biology step-by-step diagram explanation',
  },
  {
    label: 'Ohm’s Law & Series vs Parallel Circuits',
    niche: 'study',
    style: 'whiteboard',
    topic: 'Ohms Law V=IR and Series vs Parallel resistance explained with real examples',
  },
];

export const CreateProjectPanel: React.FC<CreateProjectPanelProps> = ({
  onProjectCreated,
  onLoadSample,
}) => {
  const [mode, setMode] = useState<InputMode>('topic');
  const [inputText, setInputText] = useState('');
  const [niche, setNiche] = useState<ContentNiche>('political');
  const [visualStyle, setVisualStyle] = useState<VisualStyle>('documentary');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [targetLength, setTargetLength] = useState<VideoLengthPreset>('medium');
  const [language, setLanguage] = useState<ScriptLanguage>('hinglish');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inputText.trim().length < 3) {
      setErrorMsg('Please enter a topic or paste your script first.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/storyboard/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          inputText,
          visualStyle,
          aspectRatio,
          targetLength,
          language,
          niche,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate storyboard.');
      }
      onProjectCreated(data as StoryboardProject);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200/80 pb-6">
        <div>
          <p className="text-xs font-medium tracking-wide text-[#1E3A8A]">
            Storyboard & Visual Planner
          </p>
          <h1 className="font-editorial mt-1.5 text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
            Turn a topic or script into animated scenes.
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-zinc-600">
            Generate balanced, source-cited scenes in Documentary Motion style for political
            explainers or 3-ink Whiteboard 2.0 style for study lessons.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onLoadSample('political')}
            className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0"
          >
            Load Political Sample
          </button>
          <button
            type="button"
            onClick={() => onLoadSample('study')}
            className="rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0"
          >
            Load Study Sample
          </button>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs sm:p-8"
      >
        {/* Mode Switch */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 rounded-lg bg-[#EFECE6] p-1">
            <button
              type="button"
              onClick={() => setMode('topic')}
              className={`flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'topic' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Auto-Write from Topic
            </button>
            <button
              type="button"
              onClick={() => setMode('script')}
              className={`flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'script' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Paste My Own Script
            </button>
          </div>

          <span className="text-xs text-zinc-500">
            {mode === 'topic'
              ? 'AI writes hook + scenes'
              : 'Keeps your exact words, builds matching visuals'}
          </span>
        </div>

        {/* Text Area */}
        <textarea
          rows={mode === 'script' ? 7 : 3}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={
            mode === 'topic'
              ? 'Example: Delimitation Commission 2026 in India — why Lok Sabha seats might change...'
              : 'Paste your full Hindi, Hinglish, or English YouTube script here...'
          }
          className="w-full rounded-xl border border-zinc-200 bg-[#FAF8F5] p-4 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#1E3A8A]"
        />

        {/* Quick Topic Prompts */}
        {mode === 'topic' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-500">Quick ideas:</span>
            {QUICK_TOPICS.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setInputText(item.topic);
                  setNiche(item.niche);
                  setVisualStyle(item.style);
                }}
                className="rounded-md border border-zinc-200/80 bg-[#FAF8F5] px-2.5 py-1 text-xs text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-[#EFECE6]"
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {/* Configuration Grid */}
        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-zinc-200/70 pt-6 sm:grid-cols-2 lg:grid-cols-3">
          {/* Niche */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">
              Channel Niche
            </label>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#EFECE6] p-1">
              <button
                type="button"
                onClick={() => {
                  setNiche('political');
                  setVisualStyle('documentary');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  niche === 'political' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600'
                }`}
              >
                <Landmark className="h-3.5 w-3.5" />
                Political
              </button>
              <button
                type="button"
                onClick={() => {
                  setNiche('study');
                  setVisualStyle('whiteboard');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${
                  niche === 'study' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                Study
              </button>
            </div>
          </div>

          {/* Visual Theme */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">
              Visual Engine
            </label>
            <select
              value={visualStyle}
              onChange={(e) => setVisualStyle(e.target.value as VisualStyle)}
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-[#1E3A8A]"
            >
              <option value="documentary">Documentary Motion (Vox / Editorial)</option>
              <option value="whiteboard">Whiteboard 2.0 (3-Ink Hand Sketch)</option>
            </select>
          </div>

          {/* Format & Aspect */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">
              Video Format
            </label>
            <select
              value={aspectRatio}
              onChange={(e) => {
                const r = e.target.value as AspectRatio;
                setAspectRatio(r);
                if (r === '9:16') setTargetLength('short');
              }}
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-[#1E3A8A]"
            >
              <option value="16:9">16:9 YouTube Landscape (1280×720)</option>
              <option value="9:16">9:16 YouTube Shorts (720×1280)</option>
            </select>
          </div>

          {/* Target Length */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">
              Target Video Length
            </label>
            <select
              value={targetLength}
              onChange={(e) => setTargetLength(e.target.value as VideoLengthPreset)}
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-[#1E3A8A]"
            >
              <option value="short">Shorts (45–60 sec · 5–6 scenes)</option>
              <option value="medium">Standard Explainer (2–4 min · 8–10 scenes)</option>
              <option value="long">Deep-Dive (5–8+ min · 12–16 scenes)</option>
            </select>
          </div>

          {/* Narration Language */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">
              Voiceover Language
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as ScriptLanguage)}
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-[#1E3A8A]"
            >
              <option value="hinglish">Hinglish (Devanagari Voice + English Screen)</option>
              <option value="hindi">Pure Hindi (Devanagari)</option>
              <option value="english">English</option>
            </select>
          </div>

          {/* Submit */}
          <div className="flex items-end">
            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#1E3A8A] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#172E6E] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Building Storyboard...
                </>
              ) : (
                <>
                  Generate Storyboard
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/70 px-4 py-3 text-xs text-red-700">
            <span className="font-medium">{errorMsg}</span>
            <button
              type="submit"
              disabled={loading}
              className="rounded-md border border-red-300 bg-white px-3 py-1 font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              Try Again
            </button>
          </div>
        )}
      </form>
    </div>
  );
};

import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Circle,
  FileText,
  Globe,
  Landmark,
  Loader2,
  MessageSquareText,
} from 'lucide-react';
import {
  AspectRatio,
  AutoProduceOutlineScene,
  ContentNiche,
  InputMode,
  SceneAudioAsset,
  ScriptLanguage,
  StoryboardProject,
  StoryboardScene,
  StudioAudioSettings,
  VideoLengthPreset,
  VisualStyle,
  VisualThemePreset,
} from '../types/studio';
import { decodeStreamedAudioAsset, runAutoProduceStream } from '../utils/autoProduceClient';
import { CustomSelect, CustomSelectOption } from './CustomSelect';
import { ScriptArchitectChat } from './ScriptArchitectChat';

const VISUAL_STYLE_OPTIONS: CustomSelectOption[] = [
  { value: 'documentary', label: 'Documentary Motion (Vox / Editorial)' },
  { value: 'whiteboard', label: 'Whiteboard 2.0 (3-Ink Hand Sketch)' },
];

const VISUAL_THEME_OPTIONS: CustomSelectOption[] = [
  { value: 'auto', label: 'Auto-Vary Palette (Anti-Repeat)' },
  { value: 'obsidian', label: 'Obsidian Amber (Dark Documentary)' },
  { value: 'broadsheet', label: 'Broadsheet Newsprint (Warm Editorial)' },
  { value: 'crimson_slate', label: 'Crimson Slate (Investigative)' },
  { value: 'emerald_ink', label: 'Emerald Ink (Policy & Economics)' },
];

const ASPECT_RATIO_OPTIONS: CustomSelectOption[] = [
  { value: '16:9', label: '16:9 YouTube Landscape (1280×720)' },
  { value: '9:16', label: '9:16 YouTube Shorts (720×1280)' },
];

const TARGET_LENGTH_OPTIONS: CustomSelectOption[] = [
  { value: 'short', label: 'Shorts (45–60 sec · 5–6 scenes)' },
  { value: 'medium', label: 'Standard Explainer (2–4 min · 8–10 scenes)' },
  { value: 'long', label: 'Deep-Dive (5–8+ min · 12–16 scenes)' },
];

const LANGUAGE_OPTIONS: CustomSelectOption[] = [
  { value: 'hinglish', label: 'Hinglish (Devanagari Voice + English Screen)' },
  { value: 'hindi', label: 'Pure Hindi (Devanagari)' },
  { value: 'english', label: 'English' },
];

interface CreateProjectPanelProps {
  onProjectCreated: (
    project: StoryboardProject,
    predecodedAudio?: Record<string, SceneAudioAsset>
  ) => void;
  onLoadSample: (kind: 'political' | 'study') => void;
  onArchitectModeChange?: (active: boolean) => void;
  audioSettings?: StudioAudioSettings;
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

interface StreamProgressState {
  message: string;
  percent: number;
  sourcesCount: number;
  voiceName?: string;
  outline: AutoProduceOutlineScene[];
  completedSceneNumbers: number[];
  completedScenes: StoryboardScene[];
}

export const CreateProjectPanel: React.FC<CreateProjectPanelProps> = ({
  onProjectCreated,
  onLoadSample,
  onArchitectModeChange,
  audioSettings,
}) => {
  const [mode, setMode] = useState<InputMode>('topic');
  const [inputText, setInputText] = useState('');
  const [niche, setNiche] = useState<ContentNiche>('political');
  const [visualStyle, setVisualStyle] = useState<VisualStyle>('documentary');
  const [visualTheme, setVisualTheme] = useState<'auto' | VisualThemePreset>('auto');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [targetLength, setTargetLength] = useState<VideoLengthPreset>('medium');
  const [language, setLanguage] = useState<ScriptLanguage>('hinglish');
  const [researchGrounding, setResearchGrounding] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [streamProgress, setStreamProgress] = useState<StreamProgressState | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inputText.trim().length < 3) {
      setErrorMsg('Please enter a topic or paste your script first.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setStreamProgress({
      message:
        mode === 'topic' && researchGrounding
          ? 'Researching verified news, Wikipedia & live web facts...'
          : 'Planning scene outline and visual layers...',
      percent: 6,
      sourcesCount: 0,
      outline: [],
      completedSceneNumbers: [],
      completedScenes: [],
    });

    const decodedAudioMap: Record<string, SceneAudioAsset> = {};
    const audioDecodePromises: Promise<void>[] = [];

    try {
      const completedProject = await runAutoProduceStream(
        {
          mode: mode === 'script' ? 'script' : 'topic',
          inputText,
          visualStyle,
          visualTheme,
          aspectRatio,
          targetLength,
          language,
          niche,
          researchGrounding: mode === 'topic' ? researchGrounding : false,
        },
        (ev) => {
          if (ev.type === 'status') {
            setStreamProgress((prev) =>
              prev ? { ...prev, message: ev.message, percent: ev.percent } : prev
            );
          } else if (ev.type === 'research_complete') {
            setStreamProgress((prev) =>
              prev ? { ...prev, sourcesCount: ev.sources.length } : prev
            );
          } else if (ev.type === 'outline_complete') {
            setStreamProgress((prev) =>
              prev
                ? {
                    ...prev,
                    outline: ev.outlineScenes,
                    voiceName: ev.projectShell.recommendedVoice,
                  }
                : prev
            );
          } else if (ev.type === 'scene_complete') {
            const sc = ev.scene;
            if (ev.audio) {
              const p = decodeStreamedAudioAsset(sc, ev.audio, audioSettings).then((asset) => {
                if (asset) decodedAudioMap[sc.id] = asset;
              });
              audioDecodePromises.push(p);
            }
            setStreamProgress((prev) =>
              prev
                ? {
                    ...prev,
                    percent: ev.percent,
                    message: `Scene ${ev.sceneIndex + 1}/${ev.totalScenes} ready: ${sc.chapterTitle}`,
                    completedSceneNumbers: [...prev.completedSceneNumbers, sc.sceneNumber],
                    completedScenes: [...prev.completedScenes, sc],
                  }
                : prev
            );
          }
        }
      );

      await Promise.allSettled(audioDecodePromises);
      onProjectCreated(completedProject, decodedAudioMap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  };

  if (mode === 'architect') {
    return (
      <ScriptArchitectChat
        niche={niche}
        visualStyle={visualStyle}
        visualTheme={visualTheme}
        aspectRatio={aspectRatio}
        targetLength={targetLength}
        language={language}
        audioSettings={audioSettings}
        onChangeNiche={setNiche}
        onChangeVisualStyle={setVisualStyle}
        onChangeVisualTheme={setVisualTheme}
        onChangeAspectRatio={(r) => {
          setAspectRatio(r);
          if (r === '9:16') setTargetLength('short');
        }}
        onChangeTargetLength={setTargetLength}
        onChangeLanguage={setLanguage}
        isFullScreen
        onExitFullScreen={() => {
          setMode('topic');
          onArchitectModeChange?.(false);
        }}
        onProjectCreated={(built, predecodedAudio) => {
          setMode('topic');
          onArchitectModeChange?.(false);
          onProjectCreated(built, predecodedAudio);
        }}
      />
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200/80 pb-6">
        <div>
          <p className="text-xs font-medium tracking-wide text-accent">
            Autonomous Video Producer &amp; Visual Planner
          </p>
          <h1 className="font-editorial mt-1.5 text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
            Turn a topic or script into animated scenes.
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-zinc-600">
            Researches verified facts, picks a suited voice, and builds every scene sequentially with
            deep scripts, backdrop layers, maps, and dual editorial photos.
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

      <div className="rounded-2xl border border-zinc-200/90 bg-white p-6 shadow-xs sm:p-8">
        {/* Mode Switch */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex w-full flex-wrap items-center gap-1 rounded-lg bg-panel-2 p-1 sm:w-auto">
            <button
              type="button"
              onClick={() => setMode('topic')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap sm:flex-initial sm:px-3.5 ${
                mode === 'topic' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              Auto-Produce from Topic
            </button>
            <button
              type="button"
              onClick={() => setMode('script')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap sm:flex-initial sm:px-3.5 ${
                mode === 'script' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              Paste My Own Script
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('architect');
                onArchitectModeChange?.(true);
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:text-zinc-900 whitespace-nowrap sm:flex-initial sm:px-3.5"
            >
              <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-accent" />
              AI Script &amp; Scene Chat
            </button>
          </div>

          <span className="text-xs text-zinc-500">
            {mode === 'topic'
              ? 'Researches + produces scene-by-scene with voices'
              : 'Keeps your exact words, builds visuals & voices'}
          </span>
        </div>

        <form id="storyboard-create-form" onSubmit={handleSubmit}>
          <textarea
            rows={mode === 'script' ? 7 : 3}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={
              mode === 'topic'
                ? 'Example: Delimitation Commission 2026 in India — why Lok Sabha seats might change...'
                : 'Paste your full Hindi, Hinglish, or English YouTube script here...'
            }
            className="w-full rounded-xl border border-zinc-200 bg-panel p-4 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-accent"
          />

          {mode === 'topic' && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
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
                    className="max-w-full rounded-md border border-zinc-200/80 bg-panel px-2.5 py-1 text-left text-xs text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-panel-2"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200/80 bg-panel px-3 py-1.5 text-xs text-zinc-700 hover:border-zinc-300">
                <input
                  type="checkbox"
                  checked={researchGrounding}
                  onChange={(e) => setResearchGrounding(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                />
                <Globe className="h-3.5 w-3.5 text-accent" />
                <span className="font-medium">Live News, Tavily &amp; Wikipedia Grounding</span>
                <span className="text-zinc-500">(verified facts before scene-by-scene scripting)</span>
              </label>
            </div>
          )}
        </form>

        {/* Configuration Grid */}
        <div className="mt-6 grid grid-cols-1 gap-4 border-t border-zinc-200/70 pt-6 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Channel Niche</label>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-panel-2 p-1">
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

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Visual Engine</label>
            <CustomSelect
              value={visualStyle}
              onChange={(val) => setVisualStyle(val as VisualStyle)}
              options={VISUAL_STYLE_OPTIONS}
              ariaLabel="Visual Engine"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Video Format</label>
            <CustomSelect
              value={aspectRatio}
              onChange={(val) => {
                const r = val as AspectRatio;
                setAspectRatio(r);
                if (r === '9:16') setTargetLength('short');
              }}
              options={ASPECT_RATIO_OPTIONS}
              ariaLabel="Video Format"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Target Video Length</label>
            <CustomSelect
              value={targetLength}
              onChange={(val) => setTargetLength(val as VideoLengthPreset)}
              options={TARGET_LENGTH_OPTIONS}
              ariaLabel="Target Video Length"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Voiceover Language</label>
            <CustomSelect
              value={language}
              onChange={(val) => setLanguage(val as ScriptLanguage)}
              options={LANGUAGE_OPTIONS}
              ariaLabel="Voiceover Language"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-700">Color Palette</label>
            <CustomSelect
              value={visualTheme}
              onChange={(val) => setVisualTheme(val as 'auto' | VisualThemePreset)}
              options={VISUAL_THEME_OPTIONS}
              ariaLabel="Color Palette"
            />
          </div>

          <div className="flex items-end sm:col-span-2 lg:col-span-3">
            <button
              type="submit"
              form="storyboard-create-form"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Producing Scene-by-Scene...
                </>
              ) : (
                <>
                  Auto-Produce Video
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </div>

        {/* Live Sequential Scene-by-Scene Production Progress */}
        {loading && streamProgress && (
          <div
            data-testid="auto-produce-progress"
            className="mt-4 rounded-xl border border-zinc-200/90 bg-panel p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-zinc-900">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" />
                <span>{streamProgress.message}</span>
              </div>
              <span className="font-mono-nums font-semibold text-accent">
                {Math.min(100, Math.max(0, Math.round(streamProgress.percent)))}%
              </span>
            </div>

            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
              <div
                className="h-full rounded-full bg-accent transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(4, streamProgress.percent))}%` }}
              />
            </div>

            {(streamProgress.sourcesCount > 0 || streamProgress.voiceName) && (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-zinc-600">
                {streamProgress.sourcesCount > 0 && (
                  <span>{streamProgress.sourcesCount} verified web/news sources</span>
                )}
                {streamProgress.voiceName && (
                  <span>Suited Voice: {streamProgress.voiceName.replace('Neural', '')}</span>
                )}
              </div>
            )}

            {streamProgress.outline.length > 0 && (
              <div className="mt-3 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {streamProgress.outline.map((item) => {
                  const done = streamProgress.completedSceneNumbers.includes(item.sceneNumber);
                  return (
                    <div
                      key={item.sceneNumber}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                        done
                          ? 'border-emerald-200 bg-white text-zinc-900'
                          : 'border-zinc-200/70 bg-white/50 text-zinc-500'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        {done ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        ) : (
                          <Circle className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
                        )}
                        <span className="truncate">
                          {item.sceneNumber}. {item.chapterTitle}
                        </span>
                      </span>
                      <span className="font-mono-nums shrink-0 text-[10px] text-zinc-500">
                        {item.visualType}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/70 px-4 py-3 text-xs text-red-700">
            <span className="font-medium">{errorMsg}</span>
            <button
              type="submit"
              form="storyboard-create-form"
              disabled={loading}
              className="rounded-md border border-red-300 bg-white px-3 py-1 font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
            >
              Try Again
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

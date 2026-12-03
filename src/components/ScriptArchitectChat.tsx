import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Circle,
  Film,
  Layers,
  Loader2,
  MessageSquareText,
  Mic,
  MicOff,
  SearchCheck,
  Send,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ArchitectChatResponse,
  AspectRatio,
  AutoProduceOutlineScene,
  ContentNiche,
  SceneAudioAsset,
  ScriptBlueprint,
  ScriptLanguage,
  StoryboardProject,
  StudioAudioSettings,
  VideoLengthPreset,
  VisualStyle,
  VisualThemePreset,
} from '../types/studio';
import { decodeStreamedAudioAsset, runAutoProduceStream } from '../utils/autoProduceClient';
import { CustomSelect } from './CustomSelect';

interface ArchitectTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sourcesCount?: number;
  error?: boolean;
}

interface ScriptArchitectChatProps {
  niche: ContentNiche;
  visualStyle: VisualStyle;
  visualTheme: 'auto' | VisualThemePreset;
  aspectRatio: AspectRatio;
  targetLength: VideoLengthPreset;
  language: ScriptLanguage;
  audioSettings?: StudioAudioSettings;
  onChangeNiche?: (niche: ContentNiche) => void;
  onChangeVisualStyle?: (style: VisualStyle) => void;
  onChangeVisualTheme?: (theme: 'auto' | VisualThemePreset) => void;
  onChangeAspectRatio?: (ratio: AspectRatio) => void;
  onChangeTargetLength?: (len: VideoLengthPreset) => void;
  onChangeLanguage?: (lang: ScriptLanguage) => void;
  isFullScreen?: boolean;
  onExitFullScreen?: () => void;
  onProjectCreated: (
    project: StoryboardProject,
    predecodedAudio?: Record<string, SceneAudioAsset>
  ) => void;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

const STARTER_PROMPTS = [
  'India vs China semiconductor race par 6 scenes ka script plan likho — scene 2 me map aur scene 4 me bar chart rakhna.',
  'Class 10 Electricity & Ohm Law par 5 whiteboard scenes ka step-by-step script decide karo.',
  'Delimitation 2026 ke pros/cons par documentary idea discuss karo — pehle script structure decide karte hain.',
];

interface ArchitectBuildProgress {
  message: string;
  percent: number;
  outline: AutoProduceOutlineScene[];
  doneScenes: number[];
}

export const ScriptArchitectChat: React.FC<ScriptArchitectChatProps> = ({
  niche,
  visualStyle,
  visualTheme,
  aspectRatio,
  targetLength,
  language,
  audioSettings,
  onChangeNiche,
  onChangeVisualStyle,
  onChangeVisualTheme,
  onChangeAspectRatio,
  onChangeTargetLength,
  onChangeLanguage,
  isFullScreen = false,
  onExitFullScreen,
  onProjectCreated,
}) => {
  const [turns, setTurns] = useState<ArchitectTurn[]>([]);
  const [blueprint, setBlueprint] = useState<ScriptBlueprint | null>(null);
  const [draft, setDraft] = useState('');
  const [verifyFacts, setVerifyFacts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildProgress, setBuildProgress] = useState<ArchitectBuildProgress | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [mobilePane, setMobilePane] = useState<'chat' | 'plan'>('chat');
  const [showSettingsModal, setShowSettingsModal] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speechSupported = Boolean(getSpeechRecognitionCtor());

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns.length, busy, building]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const toggleVoiceInput = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = language === 'english' ? 'en-IN' : 'hi-IN';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (ev) => {
      const spoken = ev.results?.[0]?.[0]?.transcript?.trim();
      if (spoken) {
        setDraft((prev) => (prev ? `${prev.trim()} ${spoken}` : spoken));
      }
    };
    rec.onerror = () => setIsListening(false);
    rec.onend = () => setIsListening(false);
    recognitionRef.current = rec;
    setIsListening(true);
    rec.start();
  };

  const produceFromBlueprintStream = async (activeBlueprint: ScriptBlueprint) => {
    setBuilding(true);
    setMobilePane('plan');
    setBuildProgress({
      message: 'Initializing scene-by-scene production from blueprint...',
      percent: 8,
      outline: [],
      doneScenes: [],
    });

    const decodedAudioMap: Record<string, SceneAudioAsset> = {};
    const decodePromises: Promise<void>[] = [];

    try {
      const completed = await runAutoProduceStream(
        {
          mode: 'topic',
          inputText: activeBlueprint.topic || activeBlueprint.title,
          visualStyle,
          visualTheme,
          aspectRatio,
          targetLength,
          language,
          niche,
          researchGrounding: verifyFacts,
          blueprint: activeBlueprint,
        },
        (ev) => {
          if (ev.type === 'status') {
            setBuildProgress((prev) =>
              prev ? { ...prev, message: ev.message, percent: ev.percent } : prev
            );
          } else if (ev.type === 'outline_complete') {
            setBuildProgress((prev) =>
              prev ? { ...prev, outline: ev.outlineScenes } : prev
            );
          } else if (ev.type === 'scene_complete') {
            const sc = ev.scene;
            if (ev.audio) {
              const p = decodeStreamedAudioAsset(sc, ev.audio, audioSettings).then((asset) => {
                if (asset) decodedAudioMap[sc.id] = asset;
              });
              decodePromises.push(p);
            }
            setBuildProgress((prev) =>
              prev
                ? {
                    ...prev,
                    percent: ev.percent,
                    message: `Scene ${ev.sceneIndex + 1}/${ev.totalScenes} produced: ${sc.chapterTitle}`,
                    doneScenes: [...prev.doneScenes, sc.sceneNumber],
                  }
                : prev
            );
          }
        }
      );

      await Promise.allSettled(decodePromises);
      onProjectCreated(completed, decodedAudioMap);
    } finally {
      setBuilding(false);
    }
  };

  const sendMessage = async (text: string) => {
    const clean = text.trim();
    if (!clean || busy || building) return;

    setTurns((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text: clean }]);
    setDraft('');
    setBusy(true);

    try {
      const res = await fetch('/api/storyboard/chat-create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: clean,
          history: turns.slice(-8).map((t) => ({ role: t.role, text: t.text })),
          currentBlueprint: blueprint,
          verifyFacts,
          settings: {
            niche,
            visualStyle,
            visualTheme,
            aspectRatio,
            targetLength,
            language,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<ArchitectChatResponse> & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Script Architect error (${res.status}).`);
      }

      const nextBp = data.blueprint || blueprint;
      if (data.blueprint) {
        setBlueprint(data.blueprint);
      }

      setTurns((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: data.assistantReply || 'Script plan update ho gaya hai.',
          sourcesCount: Array.isArray(data.researchedSources) ? data.researchedSources.length : 0,
        },
      ]);

      if (data.shouldFinalizeBuild) {
        if (nextBp && nextBp.scenes.length > 0) {
          setBusy(false);
          await produceFromBlueprintStream(nextBp);
          return;
        }
        if (data.finalProject) {
          onProjectCreated(data.finalProject);
        }
      }
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Script chat failed.',
          error: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleBuildVideo = async () => {
    if (!blueprint || blueprint.scenes.length === 0 || building || busy) return;
    try {
      await produceFromBlueprintStream(blueprint);
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: `be_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Video build failed.',
          error: true,
        },
      ]);
    }
  };

  const chatPane = (
    <div
      className={`flex min-h-0 flex-col ${
        isFullScreen
          ? `${mobilePane === 'chat' ? 'flex-1' : 'hidden'} lg:flex lg:col-span-7`
          : 'gap-2.5 lg:col-span-7'
      }`}
    >
      <div
        ref={scrollRef}
        className={`flex flex-col gap-3 overflow-y-auto ${
          isFullScreen
            ? 'min-h-0 flex-1 bg-[#FAF8F5] px-3 py-4 sm:px-6'
            : 'h-[340px] sm:h-[380px] rounded-xl border border-zinc-200/90 bg-[#FAF8F5] p-3.5 sm:p-5'
        }`}
      >
        {turns.length === 0 ? (
          <div className="my-auto mx-auto flex max-w-xl flex-col gap-3 px-1">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-selected text-accent">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-zinc-900">
                  Scratch Script &amp; Scene Architect
                </p>
                <p className="text-xs text-zinc-600">
                  Pehle idea discuss karein ya scratch se script plan finalize karein — har scene
                  ek-ek karke layered visuals aur suited voice ke saath Studio me banega.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] font-medium text-zinc-500">Try a starter:</span>
              {STARTER_PROMPTS.map((starter) => (
                <button
                  key={starter}
                  type="button"
                  onClick={() => void sendMessage(starter)}
                  className="rounded-lg border border-[var(--line)] bg-white px-3 py-2.5 text-left text-xs text-zinc-700 transition-colors hover:border-accent hover:text-zinc-900"
                >
                  {starter}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((t) => (
            <div
              key={t.id}
              className={`flex max-w-2xl flex-col gap-1 rounded-xl px-3.5 py-2.5 text-xs leading-relaxed sm:text-[13px] ${
                t.role === 'user'
                  ? 'self-end bg-accent text-white'
                  : t.error
                    ? 'self-start border border-red-200 bg-red-50 text-red-700'
                    : 'self-start border border-[var(--line)] bg-white text-zinc-800'
              }`}
            >
              <p>{t.text}</p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {typeof t.sourcesCount === 'number' && t.sourcesCount > 0 && (
                  <span className="text-[10px] font-medium text-accent">
                    Checked {t.sourcesCount} live sources
                  </span>
                )}
                {isFullScreen && t.role === 'assistant' && !t.error && blueprint && (
                  <button
                    type="button"
                    onClick={() => setMobilePane('plan')}
                    className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline lg:hidden"
                  >
                    <Layers className="h-3 w-3" />
                    View Plan ({blueprint.scenes.length})
                  </button>
                )}
              </div>
            </div>
          ))
        )}

        {(busy || building) && (
          <div className="self-start flex max-w-md items-center gap-2 rounded-xl border border-[var(--line)] bg-white px-3.5 py-2.5 text-xs text-zinc-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span>
              {building
                ? buildProgress?.message || 'Scene-by-scene Studio video aur voice build ho rahi hai...'
                : 'AI script aur scene plan discuss/update kar raha hai...'}
            </span>
          </div>
        )}
      </div>

      {/* Chat Composer */}
      <div
        className={
          isFullScreen
            ? 'shrink-0 border-t border-[var(--line)] bg-white px-3 py-2.5 sm:px-5'
            : 'shrink-0 flex flex-col gap-2 rounded-xl border border-zinc-300 bg-white p-2.5 focus-within:border-accent'
        }
      >
        <textarea
          rows={2}
          value={draft}
          disabled={busy || building}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendMessage(draft);
            }
          }}
          placeholder="Idea discuss karein, script lines likhein, ya scene visuals batayein..."
          className={`w-full resize-none text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none ${
            isFullScreen
              ? 'rounded-lg border border-zinc-200/80 bg-[#F7F5F0] px-3 py-2 focus:border-accent focus:bg-white'
              : 'bg-transparent'
          }`}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setVerifyFacts((v) => !v)}
              className={`flex h-9 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                verifyFacts
                  ? 'border-accent bg-selected text-accent'
                  : 'border-zinc-200/80 bg-[#F7F5F0] text-zinc-600 hover:bg-zinc-100'
              }`}
            >
              <SearchCheck className="h-3.5 w-3.5" />
              Live Facts
            </button>
            {speechSupported && (
              <button
                type="button"
                onClick={toggleVoiceInput}
                disabled={busy || building}
                className={`flex h-9 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium ${
                  isListening
                    ? 'border-red-300 bg-red-50 text-red-600'
                    : 'border-zinc-200/80 bg-[#F7F5F0] text-zinc-600 hover:bg-zinc-100'
                }`}
              >
                {isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                {isListening ? 'Listening...' : 'Speak'}
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={busy || building || draft.trim().length < 2}
            onClick={() => void sendMessage(draft)}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        </div>
      </div>
    </div>
  );

  const planPane = (
    <div
      className={`flex min-h-0 flex-col justify-between gap-3 ${
        isFullScreen
          ? `${mobilePane === 'plan' ? 'flex-1' : 'hidden'} bg-white p-4 lg:flex lg:col-span-5 lg:border-l lg:border-[var(--line)]`
          : 'rounded-xl border border-zinc-200/90 bg-panel p-4 lg:col-span-5'
      }`}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="h-4 w-4 shrink-0 text-accent" />
          <span className="truncate text-xs font-semibold text-zinc-900">
            {blueprint ? blueprint.title : 'Decided Scene Plan'}
          </span>
        </div>
        {blueprint && (
          <span className="font-mono-nums shrink-0 text-[11px] font-semibold text-accent">
            {blueprint.scenes.length} Scenes
          </span>
        )}
      </div>

      {building && buildProgress && (
        <div className="shrink-0 rounded-lg border border-zinc-200 bg-[#FAF8F5] p-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate font-semibold text-zinc-900">{buildProgress.message}</span>
            <span className="font-mono-nums shrink-0 font-semibold text-accent">
              {Math.round(buildProgress.percent)}%
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
            <div
              className="h-full rounded-full bg-accent transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(4, buildProgress.percent))}%` }}
            />
          </div>
        </div>
      )}

      <div
        className={`flex flex-1 flex-col gap-2 overflow-y-auto pr-1 ${
          isFullScreen ? 'min-h-0' : 'max-h-[315px]'
        }`}
      >
        {!blueprint || blueprint.scenes.length === 0 ? (
          <div className="my-auto flex flex-col items-center gap-2 py-8 text-center">
            <Film className="h-7 w-7 text-zinc-300" />
            <p className="text-xs font-medium text-zinc-600">
              Abhi koi scene plan lock nahi hua hai
            </p>
            <p className="max-w-[230px] text-[11px] leading-relaxed text-zinc-500">
              Chat me apna idea explore karein ya script plan maangein — finalize hone par har scene
              layered photos aur AI voice ke saath banega.
            </p>
          </div>
        ) : (
          blueprint.scenes.map((sc) => {
            const isDone = building && buildProgress?.doneScenes.includes(sc.sceneNumber);
            return (
              <div
                key={sc.sceneNumber}
                className={`rounded-lg border p-3 ${
                  isDone ? 'border-emerald-200 bg-emerald-50/40' : 'border-[var(--line)] bg-[#FAF8F5]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-zinc-900">
                    {building ? (
                      isDone ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      ) : (
                        <Circle className="h-3.5 w-3.5 shrink-0 text-zinc-300" />
                      )
                    ) : null}
                    <span className="truncate">
                      {sc.sceneNumber}. {sc.chapterTitle}
                    </span>
                  </span>
                  <span className="font-mono-nums shrink-0 text-[10px] font-medium text-accent">
                    {sc.visualType}
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-700">{sc.narration}</p>
                <p className="mt-1.5 text-[10px] text-zinc-500">
                  {sc.bulletPoints.length} screen points · Photo: {sc.imageQuery}
                  {sc.backdropQuery ? ` · Backdrop: ${sc.backdropQuery}` : ''}
                </p>
              </div>
            );
          })
        )}
      </div>

      <button
        type="button"
        disabled={!blueprint || blueprint.scenes.length === 0 || building || busy}
        onClick={() => void handleBuildVideo()}
        className="btn-action flex min-h-[44px] shrink-0 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-45"
      >
        {building ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Producing Scenes &amp; Voice...
          </>
        ) : (
          <>
            Build Video in Studio
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </button>
    </div>
  );

  if (!isFullScreen) {
    return (
      <div data-testid="script-architect-chat" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {chatPane}
        {planPane}
      </div>
    );
  }

  return (
    <div
      data-testid="script-architect-chat"
      className="flex h-dvh w-full flex-col overflow-hidden bg-white"
    >
      {/* Flush Slim Full-Screen Header Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--line)] bg-white px-2.5 sm:px-4">
        <button
          type="button"
          onClick={onExitFullScreen}
          className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-zinc-700 hover:bg-panel-2 whitespace-nowrap"
          aria-label="Back to Standard Create"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-accent" />
          <span className="hidden sm:inline">Standard Create</span>
          <span className="sm:hidden">Back</span>
        </button>

        {/* Mobile Chat / Scene Plan switcher */}
        <div
          role="tablist"
          aria-label="Scratch script chat and scene plan switcher"
          className="flex items-center gap-0.5 rounded-lg bg-panel-2 p-0.5 sm:gap-1 lg:hidden"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'chat'}
            onClick={() => setMobilePane('chat')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap sm:h-8 sm:text-xs ${
              mobilePane === 'chat' ? 'bg-accent text-white shadow-xs' : 'text-zinc-600'
            }`}
          >
            <MessageSquareText className="hidden h-3.5 w-3.5 sm:inline" />
            <span>Chat</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'plan'}
            onClick={() => setMobilePane('plan')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold whitespace-nowrap sm:h-8 sm:text-xs ${
              mobilePane === 'plan' ? 'bg-accent text-white shadow-xs' : 'text-zinc-600'
            }`}
          >
            <Layers className="hidden h-3.5 w-3.5 sm:inline" />
            <span>Plan ({blueprint?.scenes.length ?? 0})</span>
          </button>
        </div>

        <div className="hidden items-center gap-2 text-xs text-zinc-600 lg:flex">
          <span className="font-semibold text-zinc-900">AI Script &amp; Scene Architect</span>
          <span aria-hidden="true">·</span>
          <span className="capitalize">
            {niche} · {aspectRatio} · {language}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={() => setShowSettingsModal(true)}
            className="flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-zinc-700 hover:bg-panel-2 whitespace-nowrap"
            title="Video format, niche, language settings"
            aria-label="Script and video settings"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            disabled={!blueprint || blueprint.scenes.length === 0 || building || busy}
            onClick={() => void handleBuildVideo()}
            className="btn-action flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-bold disabled:opacity-45 whitespace-nowrap sm:px-3.5 sm:text-xs"
          >
            <span className="sm:hidden">{building ? 'Building...' : 'Build'}</span>
            <span className="hidden sm:inline">{building ? 'Building...' : 'Build Video'}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-12">
        {chatPane}
        {planPane}
      </div>

      {showSettingsModal && (
        <div
          role="dialog"
          aria-label="Project Format Settings"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-lg">
            <div className="mb-4 flex items-center justify-between border-b border-zinc-100 pb-3">
              <h3 className="text-sm font-semibold text-zinc-900">Script &amp; Video Settings</h3>
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-100"
                aria-label="Close settings"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {onChangeNiche && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Niche</label>
                  <CustomSelect
                    value={niche}
                    onChange={(v) => onChangeNiche(v as ContentNiche)}
                    options={[
                      { value: 'political', label: 'Political' },
                      { value: 'study', label: 'Study' },
                    ]}
                    ariaLabel="Niche"
                  />
                </div>
              )}
              {onChangeVisualStyle && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Style</label>
                  <CustomSelect
                    value={visualStyle}
                    onChange={(v) => onChangeVisualStyle(v as VisualStyle)}
                    options={[
                      { value: 'documentary', label: 'Documentary' },
                      { value: 'whiteboard', label: 'Whiteboard 2.0' },
                    ]}
                    ariaLabel="Visual Style"
                  />
                </div>
              )}
              {onChangeAspectRatio && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Format</label>
                  <CustomSelect
                    value={aspectRatio}
                    onChange={(v) => onChangeAspectRatio(v as AspectRatio)}
                    options={[
                      { value: '16:9', label: '16:9 Landscape' },
                      { value: '9:16', label: '9:16 Shorts' },
                    ]}
                    ariaLabel="Aspect Ratio"
                  />
                </div>
              )}
              {onChangeTargetLength && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Length</label>
                  <CustomSelect
                    value={targetLength}
                    onChange={(v) => onChangeTargetLength(v as VideoLengthPreset)}
                    options={[
                      { value: 'short', label: 'Shorts (45-60s)' },
                      { value: 'medium', label: 'Standard (2-4m)' },
                      { value: 'long', label: 'Deep-Dive (5-8m)' },
                    ]}
                    ariaLabel="Video Length"
                  />
                </div>
              )}
              {onChangeLanguage && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Language</label>
                  <CustomSelect
                    value={language}
                    onChange={(v) => onChangeLanguage(v as ScriptLanguage)}
                    options={[
                      { value: 'hinglish', label: 'Hinglish' },
                      { value: 'hindi', label: 'Pure Hindi' },
                      { value: 'english', label: 'English' },
                    ]}
                    ariaLabel="Language"
                  />
                </div>
              )}
              {onChangeVisualTheme && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Palette</label>
                  <CustomSelect
                    value={visualTheme}
                    onChange={(v) => onChangeVisualTheme(v as 'auto' | VisualThemePreset)}
                    options={[
                      { value: 'auto', label: 'Auto-Vary' },
                      { value: 'obsidian', label: 'Obsidian Amber' },
                      { value: 'broadsheet', label: 'Broadsheet' },
                      { value: 'crimson_slate', label: 'Crimson Slate' },
                      { value: 'emerald_ink', label: 'Emerald Ink' },
                    ]}
                    ariaLabel="Color Palette"
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="mt-4 w-full rounded-xl bg-accent py-2.5 text-xs font-semibold text-white hover:bg-accent-hover"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

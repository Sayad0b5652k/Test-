import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Columns2,
  Download,
  History,
  Loader2,
  MessageSquareText,
  Mic,
  MicOff,
  MonitorPlay,
  RotateCcw,
  SearchCheck,
  Send,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  AiDirectorChatResponse,
  AiDirectorChatTurn,
  AiDirectorOperation,
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import { isAiVoiceOutdated } from '../audio/voiceStudio';
import { StudioCanvasPreview } from './StudioCanvasPreview';

export type FullAiViewMode = 'chat' | 'preview' | 'split';

interface AiStudioWorkspaceProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  turns: AiDirectorChatTurn[];
  onTurnsChange: React.Dispatch<React.SetStateAction<AiDirectorChatTurn[]>>;
  onApplyDirectorResult: (
    result: AiDirectorChatResponse
  ) => Promise<{
    editedSceneIds: string[];
    changedNarrationIds: string[];
    mediaNotices: string[];
  }>;
  onRevoiceScenes: (sceneIds: string[]) => Promise<void>;
  canUndo: boolean;
  undoCount: number;
  onUndo: () => void;
  ttsBusySceneId: string | null;
  onExitFullView: () => void;
  onJumpToExport?: () => void;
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

export const AiStudioWorkspace: React.FC<AiStudioWorkspaceProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  audioAssets,
  settings,
  turns,
  onTurnsChange,
  onApplyDirectorResult,
  onRevoiceScenes,
  canUndo,
  undoCount,
  onUndo,
  ttsBusySceneId,
  onExitFullView,
  onJumpToExport,
}) => {
  const [viewMode, setViewMode] = useState<FullAiViewMode>('chat');
  const [draft, setDraft] = useState('');
  const [verifyFacts, setVerifyFacts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revoicingIds, setRevoicingIds] = useState<string[] | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speechSupported = Boolean(getSpeechRecognitionCtor());

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [turns.length, busy, viewMode]);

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
    rec.lang = project.language === 'english' ? 'en-IN' : 'hi-IN';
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

  const sendInstruction = async (instructionText: string, forceVerify = false) => {
    const clean = instructionText.trim();
    if (!clean || busy) return;

    onTurnsChange((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text: clean }]);
    setDraft('');
    setBusy(true);

    try {
      const compactProject = {
        title: project.title,
        topic: project.topic,
        niche: project.niche,
        visualStyle: project.visualStyle,
        visualTheme: project.visualTheme,
        aspectRatio: project.aspectRatio,
        language: project.language,
        scenes: project.scenes.map((sc) => ({
          id: sc.id,
          sceneNumber: sc.sceneNumber,
          chapterTitle: sc.chapterTitle,
          durationSec: sc.durationSec,
          narration: sc.narration,
          deliveryCue: sc.deliveryCue,
          onScreenKeywords: sc.onScreenKeywords,
          sourceCitation: sc.sourceCitation,
          visualType: sc.visualType,
          visualData: sc.visualData,
          hasImage: Boolean(sc.imageDataUrl),
          hasBackdropImage: Boolean(sc.backdropImageDataUrl),
          hasSecondaryImage: Boolean(sc.secondaryImageDataUrl),
        })),
      };

      const res = await fetch('/api/storyboard/chat-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: clean,
          activeSceneIndex: selectedSceneIndex,
          verifyFacts: verifyFacts || forceVerify,
          history: turns.slice(-6).map((t) => ({ role: t.role, text: t.text })),
          project: compactProject,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as Partial<AiDirectorChatResponse> & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `AI Director error (${res.status}).`);
      }

      const ops: AiDirectorOperation[] = Array.isArray(data.operations) ? data.operations : [];
      const payload: AiDirectorChatResponse = {
        assistantReply: data.assistantReply || 'Edits applied.',
        operations: ops,
        researchedSources: Array.isArray(data.researchedSources) ? data.researchedSources : [],
      };

      const applied = await onApplyDirectorResult(payload);
      const opSummaries = [
        ...ops.map((o) => o.summary).filter((s): s is string => Boolean(s)),
        ...applied.mediaNotices,
      ];

      onTurnsChange((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: payload.assistantReply,
          summaries: opSummaries,
          sourcesCount: payload.researchedSources.length,
          editedSceneIds:
            applied.changedNarrationIds.length > 0
              ? applied.changedNarrationIds
              : applied.editedSceneIds,
        },
      ]);
    } catch (err) {
      onTurnsChange((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Could not apply AI edit.',
          error: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const quickCommands: { label: string; prompt: string; verify?: boolean }[] = [
    {
      label: 'Photo neeche',
      prompt: `Scene ${selectedSceneIndex + 1} ki photo thoda neeche shift karo.`,
    },
    {
      label: 'Zoom out',
      prompt: `Scene ${selectedSceneIndex + 1} ki photo zoom out (0.82x) karo taaki poora frame dikhe.`,
    },
    {
      label: 'Points add',
      prompt: `Scene ${selectedSceneIndex + 1} me 3-4 concrete fact bullet points aur stronger narration add karo.`,
    },
    {
      label: 'Verify facts',
      prompt: `Scene ${selectedSceneIndex + 1} ke facts aur numbers live web/news se verify karke update karo.`,
      verify: true,
    },
    {
      label: 'New photo',
      prompt: `Scene ${selectedSceneIndex + 1} ke liye better real photo lagao.`,
    },
    {
      label: 'Backdrop + 2nd photo',
      prompt: `Scene ${selectedSceneIndex + 1} me background me ek alag subtle backdrop image lagao aur foreground me doosra related comparison/inset photo bhi add karo.`,
    },
  ];

  const handleRevoice = async (sceneIds: string[]) => {
    setRevoicingIds(sceneIds);
    try {
      await onRevoiceScenes(sceneIds);
    } finally {
      setRevoicingIds(null);
    }
  };

  const latestAssistantTurn = [...turns].reverse().find((t) => t.role === 'assistant');
  const staleIds =
    latestAssistantTurn?.editedSceneIds?.filter((id) => {
      const sc = project.scenes.find((s) => s.id === id);
      return sc ? isAiVoiceOutdated(sc.narration, audioAssets[id]) : false;
    }) || [];

  const activeScene = project.scenes[selectedSceneIndex];

  const renderComposer = (constrainWidth = false) => (
    <div
      data-testid="bottom-ai-chat-tab"
      className="shrink-0 border-t border-[var(--line)] bg-white px-2.5 py-2 sm:px-4 sm:py-2.5"
    >
      <div className={constrainWidth ? 'mx-auto flex w-full max-w-3xl flex-col gap-1.5' : 'flex flex-col gap-1.5'}>
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          {quickCommands.map((qc) => (
            <button
              key={qc.label}
              type="button"
              disabled={busy}
              onClick={() => void sendInstruction(qc.prompt, Boolean(qc.verify))}
              className="shrink-0 rounded-md bg-[#F4F2ED] px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-selected hover:text-accent disabled:opacity-50 whitespace-nowrap"
            >
              {qc.label}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendInstruction(draft);
          }}
          className="flex items-center gap-1.5"
        >
          <input
            type="text"
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Scene ${selectedSceneIndex + 1} me kya badalna hai?`}
            aria-label="AI video edit instruction"
            className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-zinc-200/80 bg-[#F7F5F0] px-3 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-accent focus:bg-white"
          />

          <button
            type="button"
            onClick={() => setVerifyFacts((v) => !v)}
            className={`flex h-10 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
              verifyFacts
                ? 'border-accent bg-selected text-accent'
                : 'border-zinc-200/80 bg-[#F7F5F0] text-zinc-600 hover:bg-zinc-100'
            }`}
            aria-label="Verify facts on web"
            title="Verify facts on web before editing"
          >
            <SearchCheck className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Verify</span>
          </button>

          {speechSupported && (
            <button
              type="button"
              onClick={toggleVoiceInput}
              disabled={busy}
              aria-label="Speak edit command"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                isListening
                  ? 'border-red-300 bg-red-50 text-red-600'
                  : 'border-zinc-200/80 bg-[#F7F5F0] text-zinc-600 hover:bg-zinc-100'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}

          <button
            type="submit"
            disabled={busy || draft.trim().length < 2}
            aria-label="Send edit instruction"
            className="flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-40 whitespace-nowrap"
          >
            <Send className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Apply</span>
          </button>
        </form>
      </div>
    </div>
  );

  const renderChatFeed = (compact = false) => (
    <div
      ref={chatScrollRef}
      data-testid="full-chat-feed"
      className={`min-h-0 flex-1 overflow-y-auto bg-[#FAF8F5] ${compact ? 'p-3' : 'px-3 py-4 sm:px-6'}`}
    >
      <div className={compact ? 'flex flex-col gap-2.5' : 'mx-auto flex w-full max-w-3xl flex-col gap-3'}>
        {turns.length === 0 ? (
          <div className="mx-auto my-8 flex max-w-md flex-col items-center gap-2.5 text-center">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-selected text-accent">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                Scene {selectedSceneIndex + 1} · {activeScene?.chapterTitle}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-zinc-600">
                Jo bhi badlav chahiye seedha likhein — photo position, zoom, bullet points, script ya
                live fact check. Check karne ke liye upar <strong>Preview</strong> dabayein.
              </p>
            </div>
          </div>
        ) : (
          turns.map((t) => (
            <div
              key={t.id}
              className={`flex max-w-[90%] flex-col gap-1.5 rounded-xl px-3.5 py-2.5 text-xs leading-relaxed sm:text-[13px] ${
                t.role === 'user'
                  ? 'self-end bg-accent text-white'
                  : t.error
                    ? 'self-start border border-red-200 bg-red-50 text-red-700'
                    : 'self-start border border-[var(--line)] bg-white text-zinc-800'
              }`}
            >
              <p>{t.text}</p>

              {t.summaries && t.summaries.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {t.summaries.map((sum, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded bg-[#FAF8F5] px-2 py-0.5 text-[10px] font-medium text-zinc-700"
                    >
                      <CheckCircle2 className="h-2.5 w-2.5 text-emerald-700" />
                      {sum}
                    </span>
                  ))}
                </div>
              )}

              {(typeof t.sourcesCount === 'number' && t.sourcesCount > 0) ||
              (t.role === 'assistant' && !t.error && viewMode === 'chat') ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  {typeof t.sourcesCount === 'number' && t.sourcesCount > 0 && (
                    <span className="text-[10px] font-medium text-accent">
                      Verified · {t.sourcesCount} sources
                    </span>
                  )}
                  {t.role === 'assistant' && !t.error && viewMode === 'chat' && (
                    <button
                      type="button"
                      onClick={() => setViewMode('preview')}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                    >
                      <MonitorPlay className="h-3 w-3" />
                      Watch Preview
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          ))
        )}

        {busy && (
          <div className="self-start flex max-w-sm items-center gap-2 rounded-xl border border-[var(--line)] bg-white px-3.5 py-2.5 text-xs text-zinc-700">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" />
            <span>
              {verifyFacts
                ? 'Live web sources verify karke edit apply ho raha hai...'
                : `Scene ${selectedSceneIndex + 1} update ho raha hai...`}
            </span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      data-testid="full-ai-studio-workspace"
      className="flex h-dvh w-full flex-col overflow-hidden bg-white"
    >
      {/* Slim Flush Header Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--line)] bg-white px-2.5 sm:px-4">
        <button
          type="button"
          onClick={onExitFullView}
          className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-zinc-700 hover:bg-panel-2 whitespace-nowrap"
          aria-label="Back to Manual Studio"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-accent" />
          <span className="hidden sm:inline">Manual Studio</span>
          <span className="sm:hidden">Manual</span>
        </button>

        {/* AI Studio Style Mode Switcher */}
        <div
          role="tablist"
          aria-label="AI Studio full-screen view switcher"
          className="flex items-center gap-0.5 rounded-lg bg-panel-2 p-0.5 sm:gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'chat'}
            onClick={() => setViewMode('chat')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:h-8 sm:px-3.5 sm:text-xs ${
              viewMode === 'chat'
                ? 'bg-accent text-white shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <MessageSquareText className="hidden h-3.5 w-3.5 sm:inline" />
            <span>Chat</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'preview'}
            onClick={() => setViewMode('preview')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:h-8 sm:px-3.5 sm:text-xs ${
              viewMode === 'preview'
                ? 'bg-accent text-white shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <MonitorPlay className="hidden h-3.5 w-3.5 sm:inline" />
            <span>Preview</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'split'}
            onClick={() => setViewMode('split')}
            className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:h-8 sm:px-3.5 sm:text-xs ${
              viewMode === 'split'
                ? 'bg-accent text-white shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            <Columns2 className="hidden h-3.5 w-3.5 sm:inline" />
            <span className="hidden sm:inline">Video + Chat</span>
            <span className="sm:hidden">Split</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {canUndo && (
            <button
              type="button"
              onClick={onUndo}
              disabled={busy}
              className="flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-zinc-700 hover:bg-panel-2 disabled:opacity-50 whitespace-nowrap"
              title="Undo last AI edit"
              aria-label="Undo last AI edit"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Undo ({undoCount})</span>
              <span className="sm:hidden">{undoCount}</span>
            </button>
          )}
          {onJumpToExport && (
            <button
              type="button"
              onClick={onJumpToExport}
              className="btn-action flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-bold whitespace-nowrap sm:px-3 sm:text-xs"
              title="Export MP4"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export MP4</span>
              <span className="sm:hidden">Export</span>
            </button>
          )}
        </div>
      </header>

      {/* Flush Hairline Scene Strip (No Scrollbars, Minimal Weight) */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] bg-[#FAF8F5] px-2.5 sm:px-4">
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {project.scenes.map((sc, idx) => {
            const active = idx === selectedSceneIndex;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => onSelectSceneIndex(idx)}
                className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-zinc-900 font-semibold text-white'
                    : 'font-medium text-zinc-600 hover:bg-white/80 hover:text-zinc-900'
                }`}
                title={sc.chapterTitle}
              >
                {idx + 1}. {sc.chapterTitle.slice(0, 18)}
              </button>
            );
          })}
        </div>

        {viewMode === 'split' && turns.length > 0 && (
          <button
            type="button"
            onClick={() => setShowHistory((h) => !h)}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-white whitespace-nowrap lg:hidden"
            aria-label="Open edit history"
          >
            <History className="h-3 w-3 text-accent" />
            <span>{turns.length}</span>
          </button>
        )}
      </div>

      {/* MODE 1: FULL-SCREEN AI CHAT */}
      {viewMode === 'chat' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {renderChatFeed(false)}

          {staleIds.length > 0 && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 sm:px-4">
              <span>Narration badal gayi hai — AI voice update karein.</span>
              <button
                type="button"
                disabled={Boolean(revoicingIds) || Boolean(ttsBusySceneId)}
                onClick={() => void handleRevoice(staleIds)}
                className="flex shrink-0 items-center gap-1 rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
              >
                {revoicingIds ? <Loader2 className="h-3 w-3 animate-spin" /> : <Volume2 className="h-3 w-3" />}
                Update Voice ({staleIds.length})
              </button>
            </div>
          )}

          {renderComposer(true)}
        </div>
      )}

      {/* MODE 2: EDGE-TO-EDGE FULL-SCREEN VIDEO PREVIEW */}
      {viewMode === 'preview' && (
        <div data-testid="full-preview-stage" className="min-h-0 flex-1 flex flex-col overflow-hidden">
          <StudioCanvasPreview
            project={project}
            selectedSceneIndex={selectedSceneIndex}
            onSelectSceneIndex={onSelectSceneIndex}
            audioAssets={audioAssets}
            settings={settings}
            layoutMode="full_preview"
          />
        </div>
      )}

      {/* MODE 3: CLEAN VIDEO + CHAT SPLIT (Side-by-side on desktop, flush stacked on mobile) */}
      {viewMode === 'split' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-12">
          {/* Video Stage */}
          <div className="min-h-0 flex-1 flex flex-col overflow-hidden lg:col-span-7">
            <StudioCanvasPreview
              project={project}
              selectedSceneIndex={selectedSceneIndex}
              onSelectSceneIndex={onSelectSceneIndex}
              audioAssets={audioAssets}
              settings={settings}
              layoutMode="full_chat"
            />
          </div>

          {/* Desktop Side Chat Pane */}
          <div className="hidden min-h-0 flex-col border-l border-[var(--line)] bg-[#FAF8F5] lg:col-span-5 lg:flex">
            {renderChatFeed(true)}
            {staleIds.length > 0 && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                <span>Narration updated</span>
                <button
                  type="button"
                  disabled={Boolean(revoicingIds) || Boolean(ttsBusySceneId)}
                  onClick={() => void handleRevoice(staleIds)}
                  className="flex shrink-0 items-center gap-1 rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  <Volume2 className="h-3 w-3" />
                  Update Voice ({staleIds.length})
                </button>
              </div>
            )}
            {renderComposer(false)}
          </div>

          {/* Mobile Bottom Chat Dock (zero wasted welcome card when empty!) */}
          <div className="shrink-0 lg:hidden">
            {(busy || latestAssistantTurn || staleIds.length > 0) && (
              <div
                data-testid="ai-director-response-strip"
                className="flex max-h-[82px] flex-col gap-1 overflow-y-auto border-t border-[var(--line)] bg-[#FAF8F5] px-3 py-1.5"
              >
                {busy ? (
                  <div className="flex items-center gap-2 text-xs text-zinc-700">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" />
                    <span>
                      {verifyFacts
                        ? 'Live sources verify ho rahe hain...'
                        : `Scene ${selectedSceneIndex + 1} update ho raha hai...`}
                    </span>
                  </div>
                ) : (
                  latestAssistantTurn && (
                    <div className="flex items-start justify-between gap-2">
                      <p
                        className={`text-xs leading-snug ${
                          latestAssistantTurn.error ? 'font-medium text-red-700' : 'text-zinc-800'
                        }`}
                      >
                        <span className="mr-1 font-semibold text-accent">AI:</span>
                        {latestAssistantTurn.text}
                      </p>
                      {staleIds.length > 0 && (
                        <button
                          type="button"
                          disabled={Boolean(revoicingIds) || Boolean(ttsBusySceneId)}
                          onClick={() => void handleRevoice(staleIds)}
                          className="flex shrink-0 items-center gap-1 rounded bg-amber-700 px-2 py-0.5 text-[10px] font-semibold text-white whitespace-nowrap"
                        >
                          <Volume2 className="h-2.5 w-2.5" />
                          Voice
                        </button>
                      )}
                    </div>
                  )
                )}
              </div>
            )}

            {renderComposer(false)}
          </div>
        </div>
      )}

      {/* Lightweight Chat History Drawer for Split Mode */}
      {showHistory && (
        <div
          role="dialog"
          aria-label="AI Director Chat History"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-zinc-200 bg-white shadow-lg">
            <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
              <span className="text-sm font-semibold text-zinc-900">
                Edit Conversation History ({turns.length})
              </span>
              <button
                type="button"
                onClick={() => setShowHistory(false)}
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100"
                aria-label="Close chat history"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto bg-[#FAF8F5] p-4">
              {turns.length === 0 ? (
                <p className="py-8 text-center text-xs text-zinc-500">Abhi koi messages nahi hain.</p>
              ) : (
                turns.map((t) => (
                  <div
                    key={t.id}
                    className={`rounded-lg px-3 py-2 text-xs ${
                      t.role === 'user'
                        ? 'ml-8 self-end bg-accent text-white'
                        : t.error
                          ? 'mr-6 border border-red-200 bg-red-50 text-red-700'
                          : 'mr-6 border border-zinc-200 bg-white text-zinc-800'
                    }`}
                  >
                    <p>{t.text}</p>
                    {t.summaries && t.summaries.length > 0 && (
                      <p className="mt-1 text-[10px] font-medium text-emerald-700">
                        {t.summaries.join(' · ')}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

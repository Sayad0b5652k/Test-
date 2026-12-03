import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  SearchCheck,
  Send,
  Sparkles,
  Volume2,
} from 'lucide-react';
import {
  AiDirectorChatResponse,
  AiDirectorChatTurn,
  AiDirectorOperation,
  SceneAudioAsset,
  StoryboardProject,
  StoryboardScene,
} from '../types/studio';
import { isAiVoiceOutdated } from '../audio/voiceStudio';

interface AiDirectorChatProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  audioAssets: Record<string, SceneAudioAsset>;
  turns?: AiDirectorChatTurn[];
  onTurnsChange?: React.Dispatch<React.SetStateAction<AiDirectorChatTurn[]>>;
  onExpandFullView?: () => void;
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

export const AiDirectorChat: React.FC<AiDirectorChatProps> = ({
  project,
  selectedSceneIndex,
  audioAssets,
  turns: controlledTurns,
  onTurnsChange,
  onExpandFullView,
  onApplyDirectorResult,
  onRevoiceScenes,
  canUndo,
  undoCount,
  onUndo,
  ttsBusySceneId,
}) => {
  const [localTurns, setLocalTurns] = useState<AiDirectorChatTurn[]>([]);
  const turns = controlledTurns ?? localTurns;
  const setTurns = onTurnsChange ?? setLocalTurns;
  const [draft, setDraft] = useState('');
  const [verifyFacts, setVerifyFacts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revoicingIds, setRevoicingIds] = useState<string[] | null>(null);
  const [isListening, setIsListening] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const activeScene: StoryboardScene | undefined = project.scenes[selectedSceneIndex];
  const speechSupported = Boolean(getSpeechRecognitionCtor());

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns.length, busy]);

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
      const chunks: string[] = [];
      for (let i = 0; i < ev.results.length; i++) {
        const alt = ev.results[i]?.[0]?.transcript;
        if (alt) chunks.push(alt.trim());
      }
      if (chunks.length > 0) {
        setDraft((prev) => (prev ? `${prev.trim()} ${chunks.join(' ')}` : chunks.join(' ')));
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

    const userTurnId = `u_${Date.now()}`;
    setTurns((prev) => [...prev, { id: userTurnId, role: 'user', text: clean }]);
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

      setTurns((prev) => [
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
      setTurns((prev) => [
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
      label: 'Verify latest facts',
      prompt: `Scene ${selectedSceneIndex + 1} ke facts aur numbers live web/news se verify karke update karo.`,
      verify: true,
    },
    {
      label: 'More deep points',
      prompt: `Scene ${selectedSceneIndex + 1} me points kam lag rahe hain — 3-4 concrete facts aur stronger narration add karo.`,
    },
    {
      label: 'Best Visual (Map / Chart)',
      prompt: `Scene ${selectedSceneIndex + 1} ko engaging India Map, Flowchart, ya Bar Chart me convert karo agar data suit kare.`,
    },
    {
      label: 'Backdrop + 2nd Photo',
      prompt: `Scene ${selectedSceneIndex + 1} ke background me subtle real backdrop photo lagao aur foreground me doosra contrasting photo bhi jodo.`,
    },
  ];

  const handleRevoiceTurn = async (sceneIds: string[]) => {
    setRevoicingIds(sceneIds);
    try {
      await onRevoiceScenes(sceneIds);
    } finally {
      setRevoicingIds(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Focused Scene Context & Undo / Fullscreen Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200/90 bg-panel px-3 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-accent">
            Watching Scene {selectedSceneIndex + 1} of {project.scenes.length}
          </p>
          <p className="truncate text-xs font-medium text-zinc-800">
            {activeScene?.chapterTitle || 'Untitled Scene'} · {activeScene?.visualType}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {onExpandFullView && (
            <button
              type="button"
              onClick={onExpandFullView}
              className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-accent-hover whitespace-nowrap shrink-0"
            >
              Full Video AI Mode
            </button>
          )}
          {canUndo && (
            <button
              type="button"
              onClick={onUndo}
              disabled={busy}
              className="flex items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              Undo ({undoCount})
            </button>
          )}
        </div>
      </div>

      {/* Conversation History */}
      <div
        ref={scrollRef}
        className="flex h-[320px] flex-col gap-2.5 overflow-y-auto rounded-xl border border-zinc-200/80 bg-[#FAF8F5] p-3"
      >
        {turns.length === 0 ? (
          <div className="my-auto flex flex-col gap-2.5 px-2 text-center">
            <div className="mx-auto grid h-9 w-9 place-items-center rounded-xl bg-selected text-accent">
              <Sparkles className="h-4 w-4" />
            </div>
            <p className="text-xs font-semibold text-zinc-900">
              AI Director Chat — Video Dekhte Hue Seedha Edit Karo
            </p>
            <p className="text-[11px] leading-relaxed text-zinc-600">
              Left preview dekho aur yahan Hinglish me batao kya badalna hai. Manual editing tabs
              hamesha upar <strong>Manual Edit</strong> switch par safe rahenge.
            </p>
            <div className="mt-1 flex flex-col gap-1 text-left text-[11px] text-zinc-600">
              <span className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5">
                “Scene 2 me points kam hain, 2026 ke verified stats add karo”
              </span>
              <span className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5">
                “Yahan Narendra Modi ya Parliament ki real photo backdrop lagao”
              </span>
            </div>
          </div>
        ) : (
          turns.map((t) => {
            const staleIds =
              t.editedSceneIds?.filter((id) => {
                const sc = project.scenes.find((s) => s.id === id);
                return sc ? isAiVoiceOutdated(sc.narration, audioAssets[id]) : false;
              }) || [];

            return (
              <div
                key={t.id}
                className={`flex flex-col gap-1.5 rounded-lg px-3 py-2.5 text-xs ${
                  t.role === 'user'
                    ? 'ml-6 self-end bg-accent text-white'
                    : t.error
                      ? 'mr-4 border border-red-200 bg-red-50 text-red-700'
                      : 'mr-4 border border-zinc-200/90 bg-white text-zinc-800'
                }`}
              >
                <p className="leading-relaxed">{t.text}</p>

                {t.summaries && t.summaries.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {t.summaries.map((sum, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-panel px-2 py-0.5 text-[10px] font-semibold text-zinc-700"
                      >
                        <CheckCircle2 className="h-2.5 w-2.5 text-emerald-700" />
                        {sum}
                      </span>
                    ))}
                  </div>
                )}

                {typeof t.sourcesCount === 'number' && t.sourcesCount > 0 && (
                  <p className="text-[10px] font-medium text-accent">
                    Grounded from {t.sourcesCount} live news / web sources
                  </p>
                )}

                {staleIds.length > 0 && (
                  <button
                    type="button"
                    disabled={Boolean(revoicingIds) || Boolean(ttsBusySceneId)}
                    onClick={() => handleRevoiceTurn(staleIds)}
                    className="mt-1 flex w-fit items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    {revoicingIds ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Volume2 className="h-3 w-3" />
                    )}
                    Update Voice for Edited Scene{staleIds.length > 1 ? 's' : ''} ({staleIds.length})
                  </button>
                )}
              </div>
            );
          })
        )}

        {busy && (
          <div className="mr-6 flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 text-xs text-zinc-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            <span>
              {verifyFacts
                ? 'Live facts check karke scene update ho raha hai...'
                : 'AI Director scene edit kar raha hai...'}
            </span>
          </div>
        )}
      </div>

      {/* Quick Action Chips */}
      <div className="flex flex-wrap gap-1.5">
        {quickCommands.map((qc) => (
          <button
            key={qc.label}
            type="button"
            disabled={busy}
            onClick={() => void sendInstruction(qc.prompt, Boolean(qc.verify))}
            className="rounded-md border border-zinc-200 bg-panel px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {qc.label}
          </button>
        ))}
      </div>

      {/* Input Box + Fact-Check Switch + Send */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendInstruction(draft);
        }}
        className="flex flex-col gap-2 rounded-xl border border-zinc-300 bg-white p-2.5 focus-within:border-accent"
      >
        <textarea
          rows={2}
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendInstruction(draft);
            }
          }}
          placeholder={`Scene ${selectedSceneIndex + 1} ya poori video ke liye instruction likho...`}
          className="w-full resize-none bg-transparent text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setVerifyFacts((v) => !v)}
              className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                verifyFacts
                  ? 'border-accent bg-selected text-accent'
                  : 'border-zinc-200 bg-panel text-zinc-600 hover:bg-zinc-100'
              }`}
              title="Run live web & news research before editing"
            >
              <SearchCheck className="h-3 w-3" />
              Verify Facts
            </button>

            {speechSupported && (
              <button
                type="button"
                onClick={toggleVoiceInput}
                disabled={busy}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  isListening
                    ? 'border-red-300 bg-red-50 text-red-600'
                    : 'border-zinc-200 bg-panel text-zinc-600 hover:bg-zinc-100'
                }`}
                title="Bol kar edit instruction likhein"
              >
                {isListening ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                {isListening ? 'Listening...' : 'Bolke Edit'}
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={busy || draft.trim().length < 2}
            className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-45"
          >
            <Send className="h-3 w-3" />
            Apply Edit
          </button>
        </div>
      </form>
    </div>
  );
};

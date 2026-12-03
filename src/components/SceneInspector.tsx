import React, { useRef, useState } from 'react';
import {
  AudioLines,
  ImagePlus,
  Images,
  Loader2,
  MessageSquareText,
  Mic,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  AiDirectorChatResponse,
  AiDirectorChatTurn,
  AspectRatio,
  SceneAudioAsset,
  SceneBackdropMode,
  SceneVisualType,
  StudioAudioSettings,
  VisualStyle,
  VisualThemePreset,
  StoryboardProject,
  StoryboardScene,
  TtsVoiceName,
  VectorPresetId,
} from '../types/studio';
import { VECTOR_PRESETS } from '../engine/vectorLibrary';
import {
  decodeBase64Audio,
  getSharedAudioContext,
  isAiVoiceOutdated,
} from '../audio/voiceStudio';
import { CustomSelect, CustomSelectOption } from './CustomSelect';
import { AiDirectorChat } from './AiDirectorChat';

interface SceneInspectorProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  onDeleteScene: (sceneId: string) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  selectedTtsVoice: TtsVoiceName;
  onChangeTtsVoice: (v: TtsVoiceName) => void;
  onGenerateSceneTts: (scene: StoryboardScene) => Promise<void>;
  onGenerateAllTts: () => Promise<void>;
  ttsBusySceneId: string | null;
  ttsBatchProgress: { current: number; total: number } | null;
  onJumpToTeleprompter: () => void;
  settings: StudioAudioSettings;
  onUpdateProjectStyle: (style: VisualStyle) => void;
  onUpdateProjectTheme: (theme: VisualThemePreset) => void;
  onUpdateAspectRatio: (ratio: AspectRatio) => void;
  onToggleSetting: (key: 'showCaptions' | 'showSourceTags' | 'showHandInWhiteboard') => void;
  directorTurns?: AiDirectorChatTurn[];
  onDirectorTurnsChange?: React.Dispatch<React.SetStateAction<AiDirectorChatTurn[]>>;
  onExpandFullAiChat?: () => void;
  onApplyDirectorResult: (
    result: AiDirectorChatResponse
  ) => Promise<{
    editedSceneIds: string[];
    changedNarrationIds: string[];
    mediaNotices: string[];
  }>;
  onRevoiceScenes: (sceneIds: string[]) => Promise<void>;
  canUndoDirector: boolean;
  undoDirectorCount: number;
  onUndoDirectorEdit: () => void;
}

type InspectorTab = 'words' | 'visual' | 'voice' | 'look';
const INSPECTOR_TABS: { id: InspectorTab; label: string }[] = [
  { id: 'words', label: 'Words' },
  { id: 'visual', label: 'Visual' },
  { id: 'voice', label: 'Voice' },
  { id: 'look', label: 'Look' },
];

const VISUAL_TYPE_OPTIONS: { value: SceneVisualType; label: string }[] = [
  { value: 'hook_title', label: 'Hook & Stat Poster' },
  { value: 'news_clipping', label: 'News Clipping + Points' },
  { value: 'split_dossier', label: 'Photo / Split Dossier' },
  { value: 'highlighter_quote', label: 'Paper Quote + Marker' },
  { value: 'india_map', label: 'India Geo Map (Zoom & States)' },
  { value: 'flowchart', label: 'Animated Step Flowchart' },
  { value: 'bar_chart', label: 'Animated Bar Chart' },
  { value: 'timeline', label: 'Chronological Timeline' },
  { value: 'comparison', label: 'Pros / Cons Split' },
  { value: 'vector_sketch', label: 'Vector Sketch + Points' },
];

const MAP_REGION_OPTIONS: CustomSelectOption[] = [
  { value: 'all', label: 'Full India' },
  { value: 'north', label: 'North India Zoom' },
  { value: 'south', label: 'South India Zoom' },
  { value: 'west', label: 'West India Zoom' },
  { value: 'east', label: 'East India Zoom' },
  { value: 'northeast', label: 'North-East India Zoom' },
];

const THEME_OPTIONS: { id: VisualThemePreset; label: string; swatch: string }[] = [
  { id: 'obsidian', label: 'Obsidian Amber', swatch: '#F59E0B' },
  { id: 'broadsheet', label: 'Broadsheet', swatch: '#9A3412' },
  { id: 'crimson_slate', label: 'Crimson Slate', swatch: '#F43F5E' },
  { id: 'emerald_ink', label: 'Emerald Ink', swatch: '#10B981' },
];

const FREE_NEURAL_VOICES: { id: TtsVoiceName; label: string }[] = [
  { id: 'hi-IN-MadhurNeural', label: 'Madhur · Free Hindi/Hinglish Deep (Unlimited)' },
  { id: 'hi-IN-SwaraNeural', label: 'Swara · Free Hindi/Hinglish Clear (Unlimited)' },
  { id: 'en-IN-PrabhatNeural', label: 'Prabhat · Free Indian English Male (Unlimited)' },
  { id: 'en-IN-NeerjaNeural', label: 'Neerja · Free Indian English Female (Unlimited)' },
];

const GEMINI_VOICES: { id: TtsVoiceName; label: string }[] = [
  { id: 'Charon', label: 'Charon (Gemini Deep Documentary)' },
  { id: 'Kore', label: 'Kore (Gemini Clear Neutral)' },
  { id: 'Fenrir', label: 'Fenrir (Gemini Bold Analytical)' },
  { id: 'Puck', label: 'Puck (Gemini Energetic Youth)' },
  { id: 'Zephyr', label: 'Zephyr (Gemini Warm Conversational)' },
];

const VOICE_SELECT_OPTIONS: CustomSelectOption[] = [
  ...FREE_NEURAL_VOICES.map((v) => ({
    value: v.id,
    label: v.label,
    group: 'Free Unlimited Neural Voices (Recommended)',
  })),
  ...GEMINI_VOICES.map((v) => ({
    value: v.id,
    label: v.label,
    group: 'Gemini Studio Voices (Auto-Backup on Limit)',
  })),
];

const VECTOR_PRESET_OPTIONS: CustomSelectOption[] = Object.values(VECTOR_PRESETS).map((preset) => ({
  value: preset.id,
  label: preset.label,
}));

async function compressImageFileToDataUrl(file: File, maxDim = 900): Promise<string> {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file.'));
      el.src = bitmapUrl;
    });
    const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * ratio));
    const h = Math.max(1, Math.round(img.naturalHeight * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export const SceneInspector: React.FC<SceneInspectorProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  onUpdateScene,
  onDeleteScene,
  audioAssets,
  selectedTtsVoice,
  onChangeTtsVoice,
  onGenerateSceneTts,
  onGenerateAllTts,
  ttsBusySceneId,
  ttsBatchProgress,
  onJumpToTeleprompter,
  settings,
  onUpdateProjectStyle,
  onUpdateProjectTheme,
  onUpdateAspectRatio,
  onToggleSetting,
  directorTurns,
  onDirectorTurnsChange,
  onExpandFullAiChat,
  onApplyDirectorResult,
  onRevoiceScenes,
  canUndoDirector,
  undoDirectorCount,
  onUndoDirectorEdit,
}) => {
  const [editorMode, setEditorMode] = useState<'manual' | 'ai_chat'>('manual');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('words');
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [mediaBusy, setMediaBusy] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);

  const previewNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const previewCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const photoOffsetsRef = useRef<Record<string, number>>({});

  const scene = project.scenes[selectedSceneIndex];
  if (!scene) return null;

  const hasAudio = Boolean(audioAssets[scene.id]);
  const voiceOutdated = isAiVoiceOutdated(scene.narration, audioAssets[scene.id]);
  const isBusyThis = ttsBusySceneId === scene.id;

  const stopPreviewVoice = () => {
    try {
      previewNodeRef.current?.stop();
    } catch {
      // ignore
    }
    previewNodeRef.current = null;
    setPreviewPlaying(false);
  };

  const handlePreviewSelectedVoice = async () => {
    if (previewPlaying) {
      stopPreviewVoice();
      return;
    }
    setInspectorError(null);
    setPreviewBusy(true);
    try {
      const cacheKey = `${selectedTtsVoice}:${project.language}`;
      let audioBuf = previewCacheRef.current.get(cacheKey);
      if (!audioBuf) {
        const isEnglishVoice =
          selectedTtsVoice.startsWith('en-') || project.language === 'english';
        const sampleText = isEnglishVoice
          ? 'Hello! Today we will break down this complex story with clear facts and visuals.'
          : 'नमस्ते! आज हम इस विषय को साफ़ तथ्यों और आसान उदाहरणों के साथ समझेंगे।';

        const res = await fetch('/api/tts/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: sampleText,
            voiceName: selectedTtsVoice,
            style: 'Clear, natural YouTube explainer narrator',
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Voice preview failed.');
        audioBuf = await decodeBase64Audio(data.audioBase64, data.mimeType || 'audio/mpeg');
        previewCacheRef.current.set(cacheKey, audioBuf);
      }

      const ctx = getSharedAudioContext();
      if (ctx.state === 'suspended') await ctx.resume();
      stopPreviewVoice();

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(ctx.destination);
      src.onended = () => {
        if (previewNodeRef.current === src) {
          previewNodeRef.current = null;
          setPreviewPlaying(false);
        }
      };
      previewNodeRef.current = src;
      setPreviewPlaying(true);
      src.start(0);
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : 'Could not preview voice.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleGenerateOne = async () => {
    setInspectorError(null);
    try {
      await onGenerateSceneTts(scene);
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : 'TTS generation failed.');
    }
  };

  const handleGenerateAll = async () => {
    setInspectorError(null);
    try {
      await onGenerateAllTts();
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : 'Batch TTS failed.');
    }
  };

  const handleUploadLayerImage = async (
    role: 'primary' | 'backdrop' | 'secondary',
    file: File | undefined
  ) => {
    if (!file) return;
    setMediaError(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      if (role === 'backdrop') {
        onUpdateScene(scene.id, {
          backdropImageDataUrl: dataUrl,
          backdropImageCredit: 'Backdrop: Uploaded Image',
          backdropImageSourceUrl: undefined,
        });
      } else if (role === 'secondary') {
        onUpdateScene(scene.id, {
          secondaryImageDataUrl: dataUrl,
          secondaryImageCredit: '2nd Photo: Uploaded Image',
          secondaryImageSourceUrl: undefined,
        });
      } else {
        onUpdateScene(scene.id, {
          imageDataUrl: dataUrl,
          imageCredit: 'Source: Uploaded Clipping',
          imageSourceUrl: undefined,
          visualType:
            scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
              ? 'split_dossier'
              : scene.visualType,
        });
      }
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Could not load image.');
    }
  };

  const handleFetchLayerPhoto = async (role: 'primary' | 'backdrop' | 'secondary') => {
    setMediaError(null);
    setMediaBusy(`${role}:wiki`);
    try {
      const query =
        role === 'backdrop'
          ? scene.visualData.backdropQuery || scene.visualData.imageQuery || scene.chapterTitle
          : role === 'secondary'
            ? scene.visualData.secondaryImageQuery || scene.visualData.rightTitle || scene.chapterTitle
            : scene.visualData.imageQuery || scene.chapterTitle;

      const offsetKey = `${scene.id}:${role}:${query}`;
      const hasLayer =
        role === 'backdrop'
          ? Boolean(scene.backdropImageDataUrl)
          : role === 'secondary'
            ? Boolean(scene.secondaryImageDataUrl)
            : Boolean(scene.imageDataUrl);
      const offset = hasLayer ? (photoOffsetsRef.current[offsetKey] ?? 0) + 1 : 0;
      photoOffsetsRef.current[offsetKey] = offset;

      const res = await fetch('/api/media/search-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, offset }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No photo found.');

      if (role === 'backdrop') {
        onUpdateScene(scene.id, {
          backdropImageDataUrl: data.dataUrl,
          backdropImageCredit: data.credit || 'Backdrop: Stock / Wikimedia',
          backdropImageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
        });
      } else if (role === 'secondary') {
        onUpdateScene(scene.id, {
          secondaryImageDataUrl: data.dataUrl,
          secondaryImageCredit: data.credit || '2nd Photo: Stock / Wikimedia',
          secondaryImageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
        });
      } else {
        onUpdateScene(scene.id, {
          imageDataUrl: data.dataUrl,
          imageCredit: data.credit || 'Photo: Wikipedia / Wikimedia',
          imageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
          visualType:
            scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
              ? 'split_dossier'
              : scene.visualType,
        });
      }
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Photo search failed.');
    } finally {
      setMediaBusy(null);
    }
  };

  const handleGenerateLayerAiImage = async (role: 'primary' | 'backdrop' | 'secondary') => {
    setMediaError(null);
    setMediaBusy(`${role}:cf`);
    try {
      const prompt =
        role === 'backdrop'
          ? scene.visualData.backdropQuery ||
            `Atmospheric documentary backdrop for ${scene.chapterTitle}, clean wide composition, no text`
          : role === 'secondary'
            ? scene.visualData.secondaryImageQuery ||
              `Contrasting second editorial photo for ${scene.chapterTitle}, clean composition`
            : scene.visualData.imageQuery ||
              `${scene.chapterTitle}, ${project.niche} editorial explainer illustration`;

      const res = await fetch('/api/media/generate-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI image generation failed.');

      if (role === 'backdrop') {
        onUpdateScene(scene.id, {
          backdropImageDataUrl: data.dataUrl,
          backdropImageCredit: data.credit || 'AI Backdrop',
          backdropImageSourceUrl: undefined,
        });
      } else if (role === 'secondary') {
        onUpdateScene(scene.id, {
          secondaryImageDataUrl: data.dataUrl,
          secondaryImageCredit: data.credit || 'AI 2nd Photo',
          secondaryImageSourceUrl: undefined,
        });
      } else {
        onUpdateScene(scene.id, {
          imageDataUrl: data.dataUrl,
          imageCredit: data.credit || 'AI Illustration',
          imageSourceUrl: undefined,
          visualType:
            scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
              ? 'split_dossier'
              : scene.visualType,
        });
      }
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'AI image error.');
    } finally {
      setMediaBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Mode Switcher: Keep Manual Editor 100% intact + toggle to Automatic AI Chat Editor */}
      <div className="rounded-xl border border-zinc-200/90 bg-white p-4">
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-panel-2 p-1">
          <button
            type="button"
            onClick={() => setEditorMode('manual')}
            className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              editorMode === 'manual'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-500 hover:text-zinc-900'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
            Manual Edit
          </button>

          <button
            type="button"
            onClick={() => setEditorMode('ai_chat')}
            className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              editorMode === 'ai_chat'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-500 hover:text-zinc-900'
            }`}
          >
            <MessageSquareText className="h-3.5 w-3.5 text-accent" />
            AI Chat Editor
          </button>
        </div>

        {editorMode === 'ai_chat' ? (
          <div className="mt-3">
            <AiDirectorChat
              project={project}
              selectedSceneIndex={selectedSceneIndex}
              audioAssets={audioAssets}
              turns={directorTurns}
              onTurnsChange={onDirectorTurnsChange}
              onExpandFullView={onExpandFullAiChat}
              onApplyDirectorResult={onApplyDirectorResult}
              onRevoiceScenes={onRevoiceScenes}
              canUndo={canUndoDirector}
              undoCount={undoDirectorCount}
              onUndo={onUndoDirectorEdit}
              ttsBusySceneId={ttsBusySceneId}
            />
          </div>
        ) : (
          <>
            <div className="mt-3 flex items-center justify-between gap-2 border-b border-zinc-200/70 pb-3">
              <span className="text-xs font-semibold text-zinc-900">
                Edit Scene {selectedSceneIndex + 1}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleGenerateOne}
                  disabled={isBusyThis || Boolean(ttsBatchProgress)}
                  className="flex items-center gap-1.5 rounded-md btn-action px-3 py-1.5 text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {isBusyThis ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <AudioLines className="h-3 w-3" />
                  )}
                  {voiceOutdated ? 'Update Voice' : hasAudio ? 'Regenerate Voice' : 'Generate Voice'}
                </button>
                {project.scenes.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeleteScene(scene.id)}
                    className="rounded-md border border-zinc-200 p-1.5 text-zinc-500 hover:bg-red-50 hover:text-red-600"
                    title="Delete scene"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 grid grid-cols-4 gap-1 rounded-xl bg-panel-2 p-1" role="tablist">
              {INSPECTOR_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === t.id}
                  onClick={() => setInspectorTab(t.id)}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
                    inspectorTab === t.id
                      ? 'bg-white text-zinc-900 shadow-xs font-semibold'
                      : 'text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="mt-4 flex flex-col gap-3">
          {inspectorTab === 'words' && (
            <>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Chapter Label
              </label>
              <input
                type="text"
                value={scene.chapterTitle}
                onChange={(e) => onUpdateScene(scene.id, { chapterTitle: e.target.value })}
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-600">
              Voiceover Narration
            </label>
            <textarea
              rows={3}
              value={scene.narration}
              onChange={(e) => onUpdateScene(scene.id, { narration: e.target.value })}
              className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-2 text-xs leading-relaxed text-zinc-900 outline-none focus:border-accent"
            />
            {voiceOutdated && (
              <p className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800">
                Narration changed since this AI voice was made. Tap “Update Voice” so the audio matches the text.
              </p>
            )}
          </div>
          {/* Multi-Beat Staggered Points Editor */}
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-600">
              On-Screen Bullet Points (1 per line — animate sequentially)
            </label>
            <textarea
              rows={3}
              value={(scene.visualData.bulletPoints || []).join('\n')}
              placeholder="Point 1&#10;Point 2&#10;Point 3"
              onChange={(e) =>
                onUpdateScene(scene.id, {
                  visualData: {
                    ...scene.visualData,
                    bulletPoints: e.target.value.split('\n').slice(0, 4),
                  },
                })
              }
              className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-2 text-xs leading-relaxed text-zinc-900 outline-none focus:border-accent"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Keywords (comma separated)
              </label>
              <input
                type="text"
                value={scene.onScreenKeywords.join(', ')}
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    onScreenKeywords: e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                      .slice(0, 4),
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Source Citation Tag
              </label>
              <input
                type="text"
                value={scene.sourceCitation || ''}
                placeholder="e.g. Source: NCERT / ECI"
                onChange={(e) => onUpdateScene(scene.id, { sourceCitation: e.target.value })}
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          </div>
            </>
          )}

          {inspectorTab === 'visual' && (
            <>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Visual Layout
              </label>
              <CustomSelect
                value={scene.visualType}
                onChange={(val) =>
                  onUpdateScene(scene.id, { visualType: val as SceneVisualType })
                }
                options={VISUAL_TYPE_OPTIONS}
                ariaLabel="Visual Layout"
                buttonClassName="py-1.5 text-zinc-900"
              />
            </div>

            {(['hook_title', 'split_dossier', 'news_clipping', 'highlighter_quote'] as SceneVisualType[]).includes(
              scene.visualType
            ) && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                  Photo Framing Style
                </label>
                <div className="flex items-center gap-1 rounded-lg bg-panel-2 p-1">
                  {([
                    ['default', 'Editorial Card'],
                    ['photo_backdrop', 'Full-Bleed Photo Backdrop'],
                  ] as const).map(([modeId, modeLabel]) => {
                    const active = (scene.visualData.backdropMode || 'default') === modeId;
                    return (
                      <button
                        key={modeId}
                        type="button"
                        onClick={() =>
                          onUpdateScene(scene.id, {
                            visualData: {
                              ...scene.visualData,
                              backdropMode: modeId as SceneBackdropMode,
                            },
                          })
                        }
                        className={`flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                          active ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                        }`}
                      >
                        {modeLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          {/* Scene Media & News Clipping Attachment */}
          <div className="rounded-lg border border-zinc-200/80 bg-panel p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-zinc-800">
                Scene Photo / News Clipping (Zero Overlap)
              </span>
              {scene.imageDataUrl && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateScene(scene.id, { imageDataUrl: undefined, imageCredit: undefined, imageSourceUrl: undefined })
                  }
                  className="flex items-center gap-1 text-[11px] font-medium text-red-600 hover:underline"
                >
                  <X className="h-3 w-3" />
                  Remove Image
                </button>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={scene.visualData.imageQuery || ''}
                placeholder="Photo keywords (English e.g. Indian Parliament)"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, imageQuery: e.target.value },
                  })
                }
                className="min-w-[160px] flex-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>

            <div className="mt-2 flex flex-wrap gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0">
                <ImagePlus className="h-3.5 w-3.5 text-accent" />
                Upload Clipping
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadLayerImage('primary', e.target.files?.[0])}
                />
              </label>

              <button
                type="button"
                disabled={mediaBusy !== null}
                onClick={() => handleFetchLayerPhoto('primary')}
                className="flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {mediaBusy === 'primary:wiki' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5 text-accent" />
                )}
                Free Real Photo
              </button>

              <button
                type="button"
                disabled={mediaBusy !== null}
                onClick={() => handleGenerateLayerAiImage('primary')}
                className="flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {mediaBusy === 'primary:cf' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5 text-accent" />
                )}
                AI Image
              </button>
            </div>

            {scene.imageDataUrl && (
              <div className="mt-2.5 flex flex-col gap-2.5 border-t border-zinc-200/70 pt-2.5">
                <div className="flex items-center gap-3">
                  <img
                    src={scene.imageDataUrl}
                    alt={scene.chapterTitle}
                    className="h-14 w-24 rounded-md border border-zinc-200 object-cover"
                  />
                  <span className="text-[11px] text-zinc-600">
                    {scene.imageCredit || 'Attached to scene frame'}
                  </span>
                </div>

                {/* Manual Photo Position & Zoom Controls */}
                <div className="grid grid-cols-1 gap-2 rounded-md bg-white p-2.5 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-zinc-600">
                      <span>Photo Up / Down</span>
                      <span className="font-mono-nums">{scene.visualData.imageOffsetY ?? 0}%</span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={2}
                      value={scene.visualData.imageOffsetY ?? 0}
                      onChange={(e) =>
                        onUpdateScene(scene.id, {
                          visualData: {
                            ...scene.visualData,
                            imageOffsetY: Number(e.target.value),
                          },
                        })
                      }
                      aria-label="Photo vertical offset"
                      className="studio-slider w-full"
                    />
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-zinc-600">
                      <span>Photo Zoom</span>
                      <span className="font-mono-nums">{(scene.visualData.imageZoom ?? 1).toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.6}
                      step={0.05}
                      value={scene.visualData.imageZoom ?? 1}
                      onChange={(e) =>
                        onUpdateScene(scene.id, {
                          visualData: {
                            ...scene.visualData,
                            imageZoom: Number(e.target.value),
                          },
                        })
                      }
                      aria-label="Photo zoom"
                      className="studio-slider w-full"
                    />
                  </div>
                  {(scene.visualType === 'split_dossier' || scene.visualType === 'hook_title') &&
                    scene.visualData.backdropMode !== 'photo_backdrop' && (
                      <div className="flex items-center justify-between gap-2 sm:col-span-2">
                        <span className="text-[10px] font-medium text-zinc-600">Photo Side</span>
                        <div className="flex items-center gap-1 rounded bg-panel-2 p-0.5">
                          {(['left', 'right'] as const).map((side) => {
                            const active = (scene.visualData.mediaSide || 'left') === side;
                            return (
                              <button
                                key={side}
                                type="button"
                                onClick={() =>
                                  onUpdateScene(scene.id, {
                                    visualData: { ...scene.visualData, mediaSide: side },
                                  })
                                }
                                className={`rounded px-2 py-0.5 text-[10px] font-medium capitalize ${
                                  active ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600'
                                }`}
                              >
                                {side}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                </div>
              </div>
            )}

            {mediaError && (
              <p className="mt-2 text-[11px] font-medium text-red-600">{mediaError}</p>
            )}
          </div>

          {/* Dedicated Backdrop Layer + 2nd Comparison/Inset Photo Layer */}
          <div className="flex flex-col gap-3 rounded-lg border border-zinc-200/80 bg-panel p-3">
            <span className="text-[11px] font-semibold text-zinc-800">
              Layered Visuals: Backdrop &amp; 2nd Foreground Photo
            </span>

            {/* Backdrop Photo */}
            <div className="rounded-md border border-zinc-200/70 bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-700">
                  Background Backdrop (Maps, Charts &amp; Cards)
                </span>
                {scene.backdropImageDataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateScene(scene.id, {
                        backdropImageDataUrl: undefined,
                        backdropImageCredit: undefined,
                        backdropImageSourceUrl: undefined,
                      })
                    }
                    className="flex items-center gap-1 text-[10px] font-medium text-red-600 hover:underline"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </button>
                )}
              </div>

              <input
                type="text"
                value={scene.visualData.backdropQuery || ''}
                placeholder="Backdrop search keywords (e.g. Indian Parliament building aerial)"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, backdropQuery: e.target.value },
                  })
                }
                className="mt-1.5 w-full rounded-md border border-zinc-200 bg-panel px-2.5 py-1 text-xs text-zinc-900 outline-none focus:border-accent"
              />

              <div className="mt-2 flex flex-wrap gap-1.5">
                <label className="flex cursor-pointer items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50">
                  <ImagePlus className="h-3 w-3 text-accent" />
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleUploadLayerImage('backdrop', e.target.files?.[0])}
                  />
                </label>
                <button
                  type="button"
                  disabled={mediaBusy !== null}
                  onClick={() => handleFetchLayerPhoto('backdrop')}
                  className="flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {mediaBusy === 'backdrop:wiki' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Search className="h-3 w-3 text-accent" />
                  )}
                  Real Backdrop
                </button>
                <button
                  type="button"
                  disabled={mediaBusy !== null}
                  onClick={() => handleGenerateLayerAiImage('backdrop')}
                  className="flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {mediaBusy === 'backdrop:cf' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wand2 className="h-3 w-3 text-accent" />
                  )}
                  AI Backdrop
                </button>
              </div>

              {scene.backdropImageDataUrl && (
                <div className="mt-2 flex items-center gap-2.5 border-t border-zinc-100 pt-2">
                  <img
                    src={scene.backdropImageDataUrl}
                    alt="Backdrop layer"
                    className="h-10 w-16 rounded border border-zinc-200 object-cover"
                  />
                  <div className="flex-1">
                    <div className="mb-0.5 flex items-center justify-between text-[10px] text-zinc-600">
                      <span>Backdrop Strength</span>
                      <span className="font-mono-nums">
                        {Math.round((scene.visualData.backdropOpacity ?? 0.24) * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.12}
                      max={0.55}
                      step={0.02}
                      value={scene.visualData.backdropOpacity ?? 0.24}
                      onChange={(e) =>
                        onUpdateScene(scene.id, {
                          visualData: { ...scene.visualData, backdropOpacity: Number(e.target.value) },
                        })
                      }
                      aria-label="Backdrop strength"
                      className="studio-slider w-full"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* 2nd Comparison / Inset Foreground Photo */}
            <div className="rounded-md border border-zinc-200/70 bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-700">
                  2nd Scene Photo (Comparison Right / Dual Dossier / Map Inset)
                </span>
                {scene.secondaryImageDataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateScene(scene.id, {
                        secondaryImageDataUrl: undefined,
                        secondaryImageCredit: undefined,
                        secondaryImageSourceUrl: undefined,
                      })
                    }
                    className="flex items-center gap-1 text-[10px] font-medium text-red-600 hover:underline"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </button>
                )}
              </div>

              <input
                type="text"
                value={scene.visualData.secondaryImageQuery || ''}
                placeholder="2nd photo keywords (e.g. Supreme Court India facade)"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, secondaryImageQuery: e.target.value },
                  })
                }
                className="mt-1.5 w-full rounded-md border border-zinc-200 bg-panel px-2.5 py-1 text-xs text-zinc-900 outline-none focus:border-accent"
              />

              <div className="mt-2 flex flex-wrap gap-1.5">
                <label className="flex cursor-pointer items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50">
                  <ImagePlus className="h-3 w-3 text-accent" />
                  Upload
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleUploadLayerImage('secondary', e.target.files?.[0])}
                  />
                </label>
                <button
                  type="button"
                  disabled={mediaBusy !== null}
                  onClick={() => handleFetchLayerPhoto('secondary')}
                  className="flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {mediaBusy === 'secondary:wiki' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Search className="h-3 w-3 text-accent" />
                  )}
                  2nd Real Photo
                </button>
                <button
                  type="button"
                  disabled={mediaBusy !== null}
                  onClick={() => handleGenerateLayerAiImage('secondary')}
                  className="flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[10px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {mediaBusy === 'secondary:cf' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wand2 className="h-3 w-3 text-accent" />
                  )}
                  AI 2nd Photo
                </button>
              </div>

              {scene.secondaryImageDataUrl && (
                <div className="mt-2 flex items-center gap-2.5 border-t border-zinc-100 pt-2">
                  <img
                    src={scene.secondaryImageDataUrl}
                    alt="2nd photo layer"
                    className="h-10 w-16 rounded border border-zinc-200 object-cover"
                  />
                  <span className="truncate text-[10px] text-zinc-600">
                    {scene.secondaryImageCredit || 'Attached as 2nd scene photo'}
                  </span>
                </div>
              )}
            </div>
          </div>
          {scene.visualType === 'vector_sketch' && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Vector Drawing Preset
              </label>
              <CustomSelect
                value={scene.visualData.vectorPreset || 'scales'}
                onChange={(val) =>
                  onUpdateScene(scene.id, {
                    visualData: {
                      ...scene.visualData,
                      vectorPreset: val as VectorPresetId,
                      customSvgPaths: undefined,
                    },
                  })
                }
                options={VECTOR_PRESET_OPTIONS}
                ariaLabel="Vector Drawing Preset"
                buttonClassName="py-1.5 text-zinc-900"
              />
            </div>
          )}

          {(scene.visualType === 'highlighter_quote' || scene.visualType === 'news_clipping') && (
            <div className="grid grid-cols-1 gap-2">
              <label className="block text-[11px] font-medium text-zinc-600">
                Quote / Clipping Snippet & Marker Highlight
              </label>
              <input
                type="text"
                value={scene.visualData.quote || ''}
                placeholder="Quote shown on paper/news card..."
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, quote: e.target.value },
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
              <input
                type="text"
                value={scene.visualData.highlightPhrase || ''}
                placeholder="Exact words to highlight with yellow marker..."
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, highlightPhrase: e.target.value },
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          )}

          {(scene.visualType === 'hook_title' || scene.visualType === 'split_dossier') && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={scene.visualData.headline || ''}
                placeholder="Headline text"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, headline: e.target.value },
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
              <input
                type="text"
                value={scene.visualData.statNumber || ''}
                placeholder="Stat number (optional e.g. 84%)"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, statNumber: e.target.value },
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          )}

          {scene.visualType === 'india_map' && (
            <div className="flex flex-col gap-2 rounded-lg border border-zinc-200/80 bg-panel p-3">
              <span className="text-[11px] font-semibold text-zinc-800">
                India Geo Map Settings
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={scene.visualData.mapTitle || ''}
                  placeholder="Map headline (e.g. Seat Shift by State)"
                  onChange={(e) =>
                    onUpdateScene(scene.id, {
                      visualData: { ...scene.visualData, mapTitle: e.target.value },
                    })
                  }
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
                />
                <CustomSelect
                  value={scene.visualData.mapFocusRegion || 'all'}
                  onChange={(val) =>
                    onUpdateScene(scene.id, {
                      visualData: {
                        ...scene.visualData,
                        mapFocusRegion: val as 'all' | 'north' | 'south' | 'west' | 'east' | 'northeast',
                      },
                    })
                  }
                  options={MAP_REGION_OPTIONS}
                  ariaLabel="Map focus region"
                  buttonClassName="py-1.5 text-zinc-900"
                />
              </div>
              <input
                type="text"
                value={(scene.visualData.highlightedStates || [])
                  .map((h) => (h.value ? `${h.state}: ${h.value}` : h.state))
                  .join(', ')}
                placeholder="States to highlight (e.g. Uttar Pradesh: +Seats, Tamil Nadu: Frozen)"
                onChange={(e) => {
                  const parsed = e.target.value
                    .split(',')
                    .map((item) => item.trim())
                    .filter(Boolean)
                    .slice(0, 8)
                    .map((entry, idx) => {
                      const [statePart, ...rest] = entry.split(':');
                      const colors = ['amber', 'crimson', 'blue', 'emerald'] as const;
                      return {
                        state: (statePart || '').trim(),
                        value: rest.join(':').trim() || undefined,
                        color: colors[idx % colors.length],
                      };
                    });
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, highlightedStates: parsed },
                  });
                }}
                className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          )}

          {scene.visualType === 'flowchart' && (
            <div className="flex flex-col gap-2 rounded-lg border border-zinc-200/80 bg-panel p-3">
              <span className="text-[11px] font-semibold text-zinc-800">
                Flowchart Steps (1 per line: Title | Detail)
              </span>
              <input
                type="text"
                value={scene.visualData.flowTitle || ''}
                placeholder="Flowchart title"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, flowTitle: e.target.value },
                  })
                }
                className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
              <textarea
                rows={4}
                value={(scene.visualData.flowSteps || [])
                  .map((s) => (s.detail ? `${s.step} | ${s.detail}` : s.step))
                  .join('\n')}
                placeholder="Census Data | Population counted&#10;Formula | Seat share calculated"
                onChange={(e) => {
                  const steps = e.target.value
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean)
                    .slice(0, 5)
                    .map((line, i, arr) => {
                      const [stepPart, ...rest] = line.split('|');
                      return {
                        step: (stepPart || '').trim(),
                        detail: rest.join('|').trim() || undefined,
                        badge: `Step ${i + 1}`,
                        tone: i === arr.length - 1 ? ('accent' as const) : ('neutral' as const),
                      };
                    });
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, flowSteps: steps },
                  });
                }}
                className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          )}

          {scene.visualType === 'comparison' && (
            <div className="flex flex-col gap-2 rounded-lg border border-zinc-200/80 bg-panel p-3">
              <span className="text-[11px] font-semibold text-zinc-800">
                Comparison Boxes & Takeaway
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={scene.visualData.leftTitle || ''}
                  placeholder="Left box title"
                  onChange={(e) =>
                    onUpdateScene(scene.id, {
                      visualData: { ...scene.visualData, leftTitle: e.target.value },
                    })
                  }
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
                />
                <input
                  type="text"
                  value={scene.visualData.rightTitle || ''}
                  placeholder="Right box title"
                  onChange={(e) =>
                    onUpdateScene(scene.id, {
                      visualData: { ...scene.visualData, rightTitle: e.target.value },
                    })
                  }
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <textarea
                  rows={3}
                  value={(scene.visualData.leftPoints || []).join('\n')}
                  placeholder="Left points (1 per line, 3-4 recommended)"
                  onChange={(e) =>
                    onUpdateScene(scene.id, {
                      visualData: {
                        ...scene.visualData,
                        leftPoints: e.target.value.split('\n').slice(0, 4),
                      },
                    })
                  }
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-zinc-900 outline-none focus:border-accent"
                />
                <textarea
                  rows={3}
                  value={(scene.visualData.rightPoints || []).join('\n')}
                  placeholder="Right points (1 per line, 3-4 recommended)"
                  onChange={(e) =>
                    onUpdateScene(scene.id, {
                      visualData: {
                        ...scene.visualData,
                        rightPoints: e.target.value.split('\n').slice(0, 4),
                      },
                    })
                  }
                  className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-zinc-900 outline-none focus:border-accent"
                />
              </div>
              <input
                type="text"
                value={scene.visualData.comparisonVerdict || ''}
                placeholder="Bottom takeaway / verdict line (optional)"
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: { ...scene.visualData, comparisonVerdict: e.target.value },
                  })
                }
                className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-accent"
              />
            </div>
          )}
            </>
          )}

          {inspectorTab === 'voice' && (
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-zinc-900">Voiceover Controls</p>
            <p className="text-[11px] text-zinc-500">
              Free unlimited Neural Voices, Gemini Studio voices, or your own mic voice.
            </p>
          </div>
          <button
            type="button"
            onClick={onJumpToTeleprompter}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 whitespace-nowrap shrink-0"
          >
            <Mic className="h-3.5 w-3.5 text-accent" />
            Record My Voice
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <CustomSelect
            value={selectedTtsVoice}
            onChange={(val) => {
              stopPreviewVoice();
              onChangeTtsVoice(val as TtsVoiceName);
            }}
            options={VOICE_SELECT_OPTIONS}
            ariaLabel="Select AI narrator voice"
            className="min-w-[180px] flex-1"
          />

          <button
            type="button"
            onClick={handlePreviewSelectedVoice}
            disabled={previewBusy}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            title="Listen to selected voice sample"
          >
            {previewBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : previewPlaying ? (
              <Square className="h-3 w-3 fill-zinc-800 text-zinc-800" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 text-accent" />
            )}
            {previewPlaying ? 'Stop' : 'Preview'}
          </button>

          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={Boolean(ttsBatchProgress) || Boolean(ttsBusySceneId)}
            className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {ttsBatchProgress ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Voice {ttsBatchProgress.current}/{ttsBatchProgress.total}
              </>
            ) : (
              <>
                <AudioLines className="h-3.5 w-3.5" />
                Voice All Scenes
              </>
            )}
          </button>
        </div>

        {inspectorError && (
          <p className="mt-2 text-xs font-medium text-red-600">{inspectorError}</p>
        )}
      </div>
          )}

          {inspectorTab === 'look' && (
          <div className="flex flex-col gap-4">
            <div>
              <p className="mb-1.5 text-[11px] font-medium text-zinc-600">Video style</p>
              <div className="flex items-center gap-1 rounded-lg bg-panel-2 p-1">
                {([['documentary', 'Documentary Motion'], ['whiteboard', 'Whiteboard 2.0']] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onUpdateProjectStyle(id)}
                    className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      project.visualStyle === id ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-[11px] font-medium text-zinc-600">
                Color Theme (Anti-Repetition)
              </p>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-panel-2 p-1">
                {THEME_OPTIONS.map((t) => {
                  const active = (project.visualTheme || 'obsidian') === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onUpdateProjectTheme(t.id)}
                      className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        active ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                      }`}
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: t.swatch }}
                      />
                      <span className="truncate">{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-[11px] font-medium text-zinc-600">Shape</p>
              <div className="flex items-center gap-1 rounded-lg bg-panel-2 p-1">
                {([['16:9', '16:9 Long'], ['9:16', '9:16 Shorts']] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onUpdateAspectRatio(id)}
                    className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      project.aspectRatio === id ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-2.5 text-xs text-zinc-700">
              <label className="flex cursor-pointer items-center gap-2 select-none">
                <input type="checkbox" checked={settings.showCaptions} onChange={() => onToggleSetting('showCaptions')} className="h-3.5 w-3.5 rounded accent-accent" />
                Kinetic Captions
              </label>
              <label className="flex cursor-pointer items-center gap-2 select-none">
                <input type="checkbox" checked={settings.showSourceTags} onChange={() => onToggleSetting('showSourceTags')} className="h-3.5 w-3.5 rounded accent-accent" />
                Source Citations
              </label>
              {project.visualStyle === 'whiteboard' && (
                <label className="flex cursor-pointer items-center gap-2 select-none">
                  <input type="checkbox" checked={settings.showHandInWhiteboard} onChange={() => onToggleSetting('showHandInWhiteboard')} className="h-3.5 w-3.5 rounded accent-accent" />
                  Drawing Hand
                </label>
              )}
            </div>
          </div>
          )}
        </div>
          </>
        )}
      </div>
    </div>
  );
};

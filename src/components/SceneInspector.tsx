import React, { useRef, useState } from 'react';
import {
  AudioLines,
  ImagePlus,
  Images,
  Loader2,
  Mic,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  SceneAudioAsset,
  SceneVisualType,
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

interface SceneInspectorProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  onAddBlankScene: () => void;
  onDeleteScene: (sceneId: string) => void;
  onExpandChapters: () => Promise<void>;
  isExpanding: boolean;
  notice: { kind: 'info' | 'error'; text: string } | null;
  onAutoFetchAllPhotos: () => Promise<void>;
  autoPhotosBusy: boolean;
  audioAssets: Record<string, SceneAudioAsset>;
  selectedTtsVoice: TtsVoiceName;
  onChangeTtsVoice: (v: TtsVoiceName) => void;
  onGenerateSceneTts: (scene: StoryboardScene) => Promise<void>;
  onGenerateAllTts: () => Promise<void>;
  ttsBusySceneId: string | null;
  ttsBatchProgress: { current: number; total: number } | null;
  onJumpToTeleprompter: () => void;
}

const VISUAL_TYPE_OPTIONS: { value: SceneVisualType; label: string }[] = [
  { value: 'hook_title', label: 'Hook & Stat Poster' },
  { value: 'news_clipping', label: 'News Clipping + Points' },
  { value: 'split_dossier', label: 'Photo / Split Dossier' },
  { value: 'highlighter_quote', label: 'Paper Quote + Marker' },
  { value: 'bar_chart', label: 'Animated Bar Chart' },
  { value: 'timeline', label: 'Chronological Timeline' },
  { value: 'comparison', label: 'Pros / Cons Split' },
  { value: 'vector_sketch', label: 'Vector Sketch + Points' },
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
  onAddBlankScene,
  onDeleteScene,
  onExpandChapters,
  isExpanding,
  notice,
  onAutoFetchAllPhotos,
  autoPhotosBusy,
  audioAssets,
  selectedTtsVoice,
  onChangeTtsVoice,
  onGenerateSceneTts,
  onGenerateAllTts,
  ttsBusySceneId,
  ttsBatchProgress,
  onJumpToTeleprompter,
}) => {
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [mediaBusy, setMediaBusy] = useState<'wiki' | 'cf' | null>(null);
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

  const handleUploadClipping = async (file: File | undefined) => {
    if (!file) return;
    setMediaError(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      onUpdateScene(scene.id, {
        imageDataUrl: dataUrl,
        imageCredit: 'Source: Uploaded Clipping',
        imageSourceUrl: undefined,
        visualType:
          scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
            ? 'split_dossier'
            : scene.visualType,
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Could not load image.');
    }
  };

  const handleFetchWikimediaPhoto = async () => {
    setMediaError(null);
    setMediaBusy('wiki');
    try {
      const query = scene.visualData.imageQuery || scene.chapterTitle;
      const offsetKey = `${scene.id}:${query}`;
      const offset = scene.imageDataUrl ? (photoOffsetsRef.current[offsetKey] ?? 0) + 1 : 0;
      photoOffsetsRef.current[offsetKey] = offset;

      const res = await fetch('/api/media/search-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, offset }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No photo found.');

      onUpdateScene(scene.id, {
        imageDataUrl: data.dataUrl,
        imageCredit: data.credit || 'Photo: Wikipedia / Wikimedia',
        imageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
        visualType:
          scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
            ? 'split_dossier'
            : scene.visualType,
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Photo search failed.');
    } finally {
      setMediaBusy(null);
    }
  };

  const handleGenerateCloudflareImage = async () => {
    setMediaError(null);
    setMediaBusy('cf');
    try {
      const prompt =
        scene.visualData.imageQuery ||
        `${scene.chapterTitle}, ${project.niche} editorial explainer illustration`;
      const res = await fetch('/api/media/generate-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Cloudflare image generation failed.');

      onUpdateScene(scene.id, {
        imageDataUrl: data.dataUrl,
        imageCredit: data.credit || 'AI Illustration (Cloudflare Flux)',
        imageSourceUrl: undefined,
        visualType:
          scene.visualType === 'hook_title' || scene.visualType === 'vector_sketch'
            ? 'split_dossier'
            : scene.visualType,
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : 'Cloudflare image error.');
    } finally {
      setMediaBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Batch Voice Bar */}
      <div className="rounded-xl border border-zinc-200/90 bg-white p-4">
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
            className="flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 whitespace-nowrap shrink-0"
          >
            <Mic className="h-3.5 w-3.5 text-[#1E3A8A]" />
            Record My Voice
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={selectedTtsVoice}
            onChange={(e) => {
              stopPreviewVoice();
              onChangeTtsVoice(e.target.value as TtsVoiceName);
            }}
            aria-label="Select AI narrator voice"
            className="min-w-[180px] flex-1 rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-zinc-800 outline-none focus:border-[#1E3A8A]"
          >
            <optgroup label="Free Unlimited Neural Voices (Recommended)">
              {FREE_NEURAL_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Gemini Studio Voices (Auto-Backup on Limit)">
              {GEMINI_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </optgroup>
          </select>

          <button
            type="button"
            onClick={handlePreviewSelectedVoice}
            disabled={previewBusy}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            title="Listen to selected voice sample"
          >
            {previewBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1E3A8A]" />
            ) : previewPlaying ? (
              <Square className="h-3 w-3 fill-zinc-800 text-zinc-800" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 text-[#1E3A8A]" />
            )}
            {previewPlaying ? 'Stop' : 'Preview'}
          </button>

          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={Boolean(ttsBatchProgress) || Boolean(ttsBusySceneId)}
            className="flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#172E6E] disabled:opacity-50 whitespace-nowrap shrink-0"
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

      {/* Scene Timeline Rail */}
      <div className="rounded-xl border border-zinc-200/90 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-zinc-800">
            Scenes ({project.scenes.length})
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onAutoFetchAllPhotos}
              disabled={autoPhotosBusy}
              className="flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Automatically attach editorial photos to scenes missing visuals"
            >
              {autoPhotosBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Images className="h-3 w-3 text-[#1E3A8A]" />
              )}
              Auto Photos
            </button>
            <button
              type="button"
              onClick={onAddBlankScene}
              className="flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3 w-3" />
              Add Scene
            </button>
            <button
              type="button"
              onClick={onExpandChapters}
              disabled={isExpanding}
              className="flex items-center gap-1 rounded-md bg-[#F2EFE9] px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-[#E7E2D8] disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Append 4 deeper follow-up chapters using AI"
            >
              {isExpanding ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3 text-[#1E3A8A]" />
              )}
              +4 AI Chapters
            </button>
          </div>
        </div>

        {notice && (
          <p
            role="status"
            className={`mb-3 rounded-md border px-2.5 py-1.5 text-[11px] font-medium ${
              notice.kind === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {notice.text}
          </p>
        )}

        <div className="flex max-h-[200px] flex-col gap-1.5 overflow-y-auto pr-1">
          {project.scenes.map((sc, idx) => {
            const active = idx === selectedSceneIndex;
            const scAudio = audioAssets[sc.id];
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => onSelectSceneIndex(idx)}
                className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-[#1E3A8A] bg-[#EEF2FF]'
                    : 'border-zinc-200/70 bg-[#FAF8F5] hover:bg-zinc-100/80'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                    <span className="font-mono-nums font-semibold text-zinc-700">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{sc.visualType.replace('_', ' ')}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-nums">
                      {(scAudio ? scAudio.durationSec : sc.durationSec).toFixed(1)}s
                    </span>
                  </div>
                  <p className="truncate text-xs font-semibold text-zinc-900">
                    {sc.chapterTitle}
                  </p>
                </div>

                <span
                  className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${
                    isAiVoiceOutdated(sc.narration, scAudio) ? 'text-amber-700' : 'text-zinc-600'
                  }`}
                >
                  {scAudio
                    ? isAiVoiceOutdated(sc.narration, scAudio)
                      ? 'Voice outdated'
                      : scAudio.source === 'ai_tts'
                        ? 'AI Voice'
                        : 'Mic Ready'
                    : 'Silent'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Scene Editor */}
      <div className="rounded-xl border border-zinc-200/90 bg-white p-4">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200/70 pb-3">
          <span className="text-xs font-semibold text-zinc-900">
            Edit Scene {selectedSceneIndex + 1}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleGenerateOne}
              disabled={isBusyThis || Boolean(ttsBatchProgress)}
              className="flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap shrink-0"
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

        <div className="mt-3 flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Chapter Label
              </label>
              <input
                type="text"
                value={scene.chapterTitle}
                onChange={(e) => onUpdateScene(scene.id, { chapterTitle: e.target.value })}
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Visual Layout
              </label>
              <select
                value={scene.visualType}
                onChange={(e) =>
                  onUpdateScene(scene.id, { visualType: e.target.value as SceneVisualType })
                }
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              >
                {VISUAL_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-600">
              Voiceover Narration
            </label>
            <textarea
              rows={3}
              value={scene.narration}
              onChange={(e) => onUpdateScene(scene.id, { narration: e.target.value })}
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs leading-relaxed text-zinc-900 outline-none focus:border-[#1E3A8A]"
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
              className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-2 text-xs leading-relaxed text-zinc-900 outline-none focus:border-[#1E3A8A]"
            />
          </div>

          {/* Scene Media & News Clipping Attachment */}
          <div className="rounded-lg border border-zinc-200/80 bg-[#FAF8F5] p-3">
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
                className="min-w-[160px] flex-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              />
            </div>

            <div className="mt-2 flex flex-wrap gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0">
                <ImagePlus className="h-3.5 w-3.5 text-[#1E3A8A]" />
                Upload Clipping
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleUploadClipping(e.target.files?.[0])}
                />
              </label>

              <button
                type="button"
                disabled={mediaBusy !== null}
                onClick={handleFetchWikimediaPhoto}
                className="flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {mediaBusy === 'wiki' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5 text-[#1E3A8A]" />
                )}
                Free Real Photo
              </button>

              <button
                type="button"
                disabled={mediaBusy !== null}
                onClick={handleGenerateCloudflareImage}
                className="flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {mediaBusy === 'cf' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5 text-[#1E3A8A]" />
                )}
                Cloudflare AI Image
              </button>
            </div>

            {scene.imageDataUrl && (
              <div className="mt-2.5 flex items-center gap-3">
                <img
                  src={scene.imageDataUrl}
                  alt={scene.chapterTitle}
                  className="h-14 w-24 rounded-md border border-zinc-200 object-cover"
                />
                <span className="text-[11px] text-zinc-600">
                  {scene.imageCredit || 'Attached to scene frame'}
                </span>
              </div>
            )}

            {mediaError && (
              <p className="mt-2 text-[11px] font-medium text-red-600">{mediaError}</p>
            )}
          </div>

          {scene.visualType === 'vector_sketch' && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600">
                Vector Drawing Preset
              </label>
              <select
                value={scene.visualData.vectorPreset || 'scales'}
                onChange={(e) =>
                  onUpdateScene(scene.id, {
                    visualData: {
                      ...scene.visualData,
                      vectorPreset: e.target.value as VectorPresetId,
                      customSvgPaths: undefined,
                    },
                  })
                }
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              >
                {Object.values(VECTOR_PRESETS).map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              />
            </div>
          )}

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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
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
                className="w-full rounded-lg border border-zinc-200 bg-[#FAF8F5] px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-[#1E3A8A]"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

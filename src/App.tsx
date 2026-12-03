import { useEffect, useRef, useState } from 'react';
import {
  AiDirectorChatResponse,
  AiDirectorChatTurn,
  AspectRatio,
  SceneAudioAsset,
  StoryboardProject,
  StoryboardScene,
  StudioAudioSettings,
  TtsVoiceName,
  VisualStyle,
  VisualThemePreset,
} from './types/studio';
import {
  SAMPLE_POLITICAL_PROJECT,
  SAMPLE_STUDY_PROJECT,
} from './components/DemoSamples';
import { CreateProjectPanel } from './components/CreateProjectPanel';
import { StudioCanvasPreview } from './components/StudioCanvasPreview';
import { SceneInspector } from './components/SceneInspector';
import { SceneFilmstrip } from './components/SceneFilmstrip';
import { AiStudioWorkspace } from './components/AiStudioWorkspace';
import { TeleprompterStudio } from './components/TeleprompterStudio';
import { ExportAndPolicyKit } from './components/ExportAndPolicyKit';
import {
  base64ToBlob,
  decodeBase64Audio,
  decodeBlobAudio,
  isAiVoiceOutdated,
  processVoiceBuffer,
} from './audio/voiceStudio';
import {
  deleteSceneAudio,
  loadCustomBgm,
  loadProjectAudio,
  loadProjectImages,
  pruneAudioExcept,
  saveSceneAudio,
  saveSceneImage,
  saveSceneImageLayers,
} from './audio/audioStore';

type StudioTab = 'create' | 'studio' | 'teleprompter' | 'export';

const STORAGE_KEY = 'varnan_studio_active_project_v1';
const SETTINGS_KEY = 'varnan_studio_settings_v1';

const DEFAULT_AUDIO_SETTINGS: StudioAudioSettings = {
  voiceEnhanceEnabled: true,
  trimSilence: true,
  speechPace: 1.05,
  ambientBedEnabled: true,
  ambientVolume: 0.16,
  sfxEnabled: true,
  sfxVolume: 0.28,
  showCaptions: true,
  showSourceTags: true,
  showHandInWhiteboard: true,
  customBgmBuffer: null,
  customBgmName: undefined,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('studio');
  const [project, setProject] = useState<StoryboardProject>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as StoryboardProject;
        if (parsed && Array.isArray(parsed.scenes) && parsed.scenes.length > 0) {
          return parsed;
        }
      }
    } catch {
      // ignore storage read error
    }
    return SAMPLE_POLITICAL_PROJECT;
  });

  const [selectedSceneIndex, setSelectedSceneIndex] = useState(0);
  const [audioAssets, setAudioAssets] = useState<Record<string, SceneAudioAsset>>({});
  const [settings, setSettings] = useState<StudioAudioSettings>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<StudioAudioSettings>;
        // Only take known simple fields; the BGM audio itself lives in IndexedDB.
        const merged: StudioAudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
        for (const k of Object.keys(DEFAULT_AUDIO_SETTINGS) as (keyof StudioAudioSettings)[]) {
          if (k === 'customBgmBuffer' || k === 'customBgmName') continue;
          const v = parsed[k];
          if (typeof v === typeof DEFAULT_AUDIO_SETTINGS[k]) {
            (merged as unknown as Record<string, unknown>)[k] = v;
          }
        }
        return merged;
      }
    } catch {
      // ignore bad saved settings
    }
    return DEFAULT_AUDIO_SETTINGS;
  });

  useEffect(() => {
    try {
      const { customBgmBuffer: _buf, ...plain } = settings;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(plain));
    } catch {
      // storage full or blocked
    }
  }, [settings]);

  // Bring back the custom BGM file after a page reload.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const rec = await loadCustomBgm();
      if (!rec || cancelled) return;
      try {
        const buf = await decodeBlobAudio(rec.blob);
        if (!cancelled) {
          setSettings((s) => (s.customBgmBuffer ? s : { ...s, customBgmBuffer: buf, customBgmName: rec.name }));
        }
      } catch {
        // saved file could not be decoded; ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [selectedTtsVoice, setSelectedTtsVoice] = useState<TtsVoiceName>('hi-IN-MadhurNeural');
  const [ttsBusySceneId, setTtsBusySceneId] = useState<string | null>(null);
  const [ttsBatchProgress, setTtsBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [isExpanding, setIsExpanding] = useState(false);
  const [autoPhotosBusy, setAutoPhotosBusy] = useState(false);
  const [directorUndoStack, setDirectorUndoStack] = useState<StoryboardProject[]>([]);
  const [studioLayout, setStudioLayout] = useState<'split' | 'full_ai'>('split');
  const [architectFullScreen, setArchitectFullScreen] = useState(false);
  const [directorTurns, setDirectorTurns] = useState<AiDirectorChatTurn[]>([]);
  const aiPhotoOffsetsRef = useRef<Record<string, number>>({});
  // bumped when a project/sample is (re)loaded so saved voices are restored even if the project id is unchanged
  const [audioReloadTick, setAudioReloadTick] = useState(0);

  // The whole app takes the colour mood of the project's niche (Political / Study)
  const [themeNiche, setThemeNiche] = useState<'political' | 'study'>(project.niche);
  useEffect(() => {
    setThemeNiche(project.niche);
  }, [project.niche]);
  useEffect(() => {
    document.documentElement.dataset.niche = themeNiche;
  }, [themeNiche]);
  // result of "+4 AI Chapters" / "Auto Photos", shown inside the scene list so failures are never silent
  const [inspectorNotice, setInspectorNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Auto-save active project storyboard locally
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      try {
        const lightweight: StoryboardProject = {
          ...project,
          thumbnail: { ...project.thumbnail, imageDataUrl: undefined },
          scenes: project.scenes.map((s) => ({
            ...s,
            imageDataUrl: undefined,
            backdropImageDataUrl: undefined,
            secondaryImageDataUrl: undefined,
          })),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(lightweight));
      } catch {
        // ignore quota error
      }
    }
  }, [project]);

  // Restore saved voices AND photos (IndexedDB) for the active project after a reload or project switch
  const photoFetchEpochRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedAudio, storedImages] = await Promise.all([
        loadProjectAudio(project.id),
        loadProjectImages(project.id),
      ]);
      if (cancelled) return;

      if (storedImages.length > 0) {
        const imgMap = new Map(storedImages.map((img) => [img.sceneId, img]));
        setProject((prev) => {
          if (prev.id !== project.id) return prev;
          let changed = false;
          const nextScenes = prev.scenes.map((sc) => {
            const rec = imgMap.get(sc.id);
            if (!rec) return sc;
            const needPrimary = !sc.imageDataUrl && Boolean(rec.imageDataUrl);
            const needBackdrop = !sc.backdropImageDataUrl && Boolean(rec.backdropImageDataUrl);
            const needSecondary = !sc.secondaryImageDataUrl && Boolean(rec.secondaryImageDataUrl);
            if (!needPrimary && !needBackdrop && !needSecondary) return sc;
            changed = true;
            return {
              ...sc,
              imageDataUrl: sc.imageDataUrl || rec.imageDataUrl,
              imageCredit: sc.imageCredit || rec.imageCredit,
              imageSourceUrl: sc.imageSourceUrl || rec.imageSourceUrl,
              backdropImageDataUrl: sc.backdropImageDataUrl || rec.backdropImageDataUrl,
              backdropImageCredit: sc.backdropImageCredit || rec.backdropImageCredit,
              backdropImageSourceUrl: sc.backdropImageSourceUrl || rec.backdropImageSourceUrl,
              secondaryImageDataUrl: sc.secondaryImageDataUrl || rec.secondaryImageDataUrl,
              secondaryImageCredit: sc.secondaryImageCredit || rec.secondaryImageCredit,
              secondaryImageSourceUrl: sc.secondaryImageSourceUrl || rec.secondaryImageSourceUrl,
            };
          });
          return changed ? { ...prev, scenes: nextScenes } : prev;
        });
      } else {
        const needsBackdropOrPhoto = project.scenes.some(
          (sc) =>
            !sc.imageDataUrl &&
            Boolean(sc.visualData.imageQuery?.trim()) &&
            (sc.visualData.backdropMode === 'photo_backdrop' ||
              ['split_dossier', 'news_clipping', 'hook_title', 'highlighter_quote'].includes(sc.visualType))
        );
        if (needsBackdropOrPhoto) {
          void fetchPhotosForScenes(project.id, project.scenes, true);
        }
      }

      const validSceneIds = new Set(project.scenes.map((s) => s.id));
      const restored: Record<string, SceneAudioAsset> = {};
      for (const rec of storedAudio) {
        if (!validSceneIds.has(rec.sceneId)) continue;
        try {
          const rawBuf = await decodeBlobAudio(rec.blob);
          const enhancedBuf = await processVoiceBuffer(rawBuf, {
            enhanceEnabled: settings.voiceEnhanceEnabled,
            trimSilence: settings.trimSilence,
            pace: settings.speechPace,
          });
          restored[rec.sceneId] = {
            sceneId: rec.sceneId,
            source: rec.source,
            rawBuffer: rawBuf,
            enhancedBuffer: enhancedBuf,
            durationSec: enhancedBuf.duration,
            voiceName: rec.voiceName,
            enhancedApplied: settings.voiceEnhanceEnabled,
            sourceBlob: rec.blob,
            narrationAtGeneration: rec.narrationAtGeneration,
          };
        } catch {
          // a damaged saved clip is skipped; the user can regenerate it
        }
        if (cancelled) return;
      }
      if (Object.keys(restored).length > 0) {
        // anything created while we were loading wins over the restored copy
        setAudioAssets((prev) => ({ ...restored, ...prev }));
      }
      pruneAudioExcept(project.id);
    })();
    return () => {
      cancelled = true;
    };
    // run when the project changes (or is reloaded from a sample), not on every scene edit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, audioReloadTick]);

  // Keep selectedSceneIndex within bounds
  useEffect(() => {
    if (selectedSceneIndex >= project.scenes.length) {
      setSelectedSceneIndex(Math.max(0, project.scenes.length - 1));
    }
  }, [project.scenes.length, selectedSceneIndex]);

  const handleUpdateScene = (sceneId: string, patch: Partial<StoryboardScene>) => {
    setProject((prev) => {
      const nextScenes = prev.scenes.map((sc) => (sc.id === sceneId ? { ...sc, ...patch } : sc));
      if (patch.imageDataUrl || patch.backdropImageDataUrl || patch.secondaryImageDataUrl) {
        void saveSceneImageLayers(prev.id, sceneId, {
          ...(patch.imageDataUrl
            ? {
                imageDataUrl: patch.imageDataUrl,
                imageCredit: patch.imageCredit,
                imageSourceUrl: patch.imageSourceUrl,
              }
            : {}),
          ...(patch.backdropImageDataUrl
            ? {
                backdropImageDataUrl: patch.backdropImageDataUrl,
                backdropImageCredit: patch.backdropImageCredit,
                backdropImageSourceUrl: patch.backdropImageSourceUrl,
              }
            : {}),
          ...(patch.secondaryImageDataUrl
            ? {
                secondaryImageDataUrl: patch.secondaryImageDataUrl,
                secondaryImageCredit: patch.secondaryImageCredit,
                secondaryImageSourceUrl: patch.secondaryImageSourceUrl,
              }
            : {}),
        });
      }
      return { ...prev, scenes: nextScenes };
    });
  };

  const fetchPhotosForScenes = async (targetProjectId: string, targetScenes: StoryboardScene[], silentOnEmpty = false) => {
    const epoch = ++photoFetchEpochRef.current;
    const candidates = targetScenes.filter((s) => {
      if (s.imageDataUrl) return false;
      const q = s.visualData.imageQuery?.trim();
      if (!q || q.length < 2) return false;
      if (s.visualData.backdropMode === 'photo_backdrop') return true;
      return ['split_dossier', 'news_clipping', 'hook_title', 'highlighter_quote'].includes(s.visualType);
    });
    if (candidates.length === 0) {
      if (!silentOnEmpty) {
        setInspectorNotice({ kind: 'info', text: 'Every photo scene already has an image.' });
      }
      return;
    }

    setAutoPhotosBusy(true);
    if (!silentOnEmpty) setInspectorNotice(null);

    let added = 0;
    let firstError = '';
    const concurrency = 3;
    let cursor = 0;

    const worker = async () => {
      while (cursor < candidates.length) {
        if (photoFetchEpochRef.current !== epoch) return;
        const sc = candidates[cursor++];
        const query = sc.visualData.imageQuery || sc.chapterTitle;
        if (!query || query.trim().length < 2) continue;
        try {
          const res = await fetch('/api/media/search-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
          });
          const data = await res.json().catch(() => ({}));
          if (photoFetchEpochRef.current !== epoch) return;
          if (!res.ok) {
            if (!firstError) firstError = data.error || `Photo search failed (${res.status}).`;
            continue;
          }
          if (data.dataUrl) {
            setProject((prev) => {
              if (prev.id !== targetProjectId) return prev;
              return {
                ...prev,
                scenes: prev.scenes.map((item) =>
                  item.id === sc.id
                    ? {
                        ...item,
                        imageDataUrl: data.dataUrl,
                        imageCredit: data.credit || 'Photo: Wikipedia / Wikimedia',
                        imageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
                      }
                    : item
                ),
              };
            });
            saveSceneImage(
              targetProjectId,
              sc.id,
              data.dataUrl,
              data.credit || 'Photo: Wikipedia / Wikimedia',
              typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined
            );
            added += 1;
          }
        } catch (err) {
          if (!firstError) firstError = err instanceof Error ? err.message : 'Network error.';
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker()));
      if (photoFetchEpochRef.current !== epoch) return;
      if (added > 0) {
        setInspectorNotice({
          kind: 'info',
          text: `Attached real photos to ${added} of ${candidates.length} scenes automatically.`,
        });
      } else if (!silentOnEmpty) {
        setInspectorNotice({
          kind: 'error',
          text: `Added 0 of ${candidates.length} photos.${firstError ? ` ${firstError}` : ''}`,
        });
      }
    } finally {
      if (photoFetchEpochRef.current === epoch) {
        setAutoPhotosBusy(false);
      }
    }
  };

  const handleProjectCreated = (
    newProject: StoryboardProject,
    predecodedAudio?: Record<string, SceneAudioAsset>
  ) => {
    setProject(newProject);
    if (newProject.recommendedVoice) {
      setSelectedTtsVoice(newProject.recommendedVoice);
    }
    setDirectorUndoStack([]);
    setDirectorTurns([]);
    const hasStreamedAudio = predecodedAudio && Object.keys(predecodedAudio).length > 0;
    setAudioAssets(hasStreamedAudio ? predecodedAudio : {});
    if (hasStreamedAudio) {
      for (const asset of Object.values(predecodedAudio)) {
        void saveSceneAudio(newProject.id, asset);
      }
    } else {
      setAudioReloadTick((t) => t + 1);
    }

    for (const sc of newProject.scenes) {
      if (sc.imageDataUrl || sc.backdropImageDataUrl || sc.secondaryImageDataUrl) {
        void saveSceneImageLayers(newProject.id, sc.id, {
          imageDataUrl: sc.imageDataUrl,
          imageCredit: sc.imageCredit,
          imageSourceUrl: sc.imageSourceUrl,
          backdropImageDataUrl: sc.backdropImageDataUrl,
          backdropImageCredit: sc.backdropImageCredit,
          backdropImageSourceUrl: sc.backdropImageSourceUrl,
          secondaryImageDataUrl: sc.secondaryImageDataUrl,
          secondaryImageCredit: sc.secondaryImageCredit,
          secondaryImageSourceUrl: sc.secondaryImageSourceUrl,
        });
      }
    }

    setSelectedSceneIndex(0);
    setArchitectFullScreen(false);
    setActiveTab('studio');

    const missingPhotoScenes = newProject.scenes.filter(
      (s) => !s.imageDataUrl && !s.backdropImageDataUrl
    );
    if (missingPhotoScenes.length > 0) {
      setInspectorNotice({ kind: 'info', text: 'Fetching remaining scene photos...' });
      void fetchPhotosForScenes(newProject.id, newProject.scenes, true);
    } else if (hasStreamedAudio) {
      const voicedCount = Object.keys(predecodedAudio).length;
      setInspectorNotice({
        kind: 'info',
        text: `Autonomous Studio ready: ${newProject.scenes.length} layered scenes + ${voicedCount} AI voice tracks generated.`,
      });
    } else {
      setInspectorNotice(null);
    }
  };

  const handleLoadSample = (kind: 'political' | 'study') => {
    const sample = kind === 'political' ? SAMPLE_POLITICAL_PROJECT : SAMPLE_STUDY_PROJECT;
    const loadedProject = { ...sample, createdAt: new Date().toISOString() };
    setProject(loadedProject);
    setDirectorUndoStack([]);
    setDirectorTurns([]);
    setAudioAssets({});
    setAudioReloadTick((t) => t + 1);
    setSelectedSceneIndex(0);
    setActiveTab('studio');
    if (kind === 'political') {
      void fetchPhotosForScenes(loadedProject.id, loadedProject.scenes, true);
    }
  };

  const handleAddBlankScene = () => {
    const newId = `scene_manual_${Date.now()}`;
    setProject((prev) => {
      const nextNum = prev.scenes.length + 1;
      const newScene: StoryboardScene = {
        id: newId,
        sceneNumber: nextNum,
        chapterTitle: `Point ${nextNum}`,
        durationSec: 6,
        narration: 'यहाँ अपना नया पॉइंट या एक्सप्लेनेशन लिखें।',
        deliveryCue: 'Clear and conversational',
        onScreenKeywords: ['Key Point', 'Summary'],
        sourceCitation: prev.niche === 'political' ? 'Source: Public Record' : 'Source: Textbook',
        visualType: prev.visualStyle === 'whiteboard' ? 'vector_sketch' : 'hook_title',
        visualData: {
          headline: `Key Insight #${nextNum}`,
          subheadline: 'Edit this text or switch visual layout from the editor.',
          sketchTitle: `Concept ${nextNum}`,
          vectorPreset: 'scales',
        },
      };
      return { ...prev, scenes: [...prev.scenes, newScene] };
    });
    setSelectedSceneIndex(project.scenes.length);
  };

  const handleDeleteScene = (sceneId: string) => {
    setProject((prev) => {
      const filtered = prev.scenes
        .filter((s) => s.id !== sceneId)
        .map((s, idx) => ({ ...s, sceneNumber: idx + 1 }));
      return { ...prev, scenes: filtered };
    });
    setAudioAssets((prev) => {
      const next = { ...prev };
      delete next[sceneId];
      return next;
    });
    deleteSceneAudio(project.id, sceneId);
  };

  const handleExpandChapters = async () => {
    setIsExpanding(true);
    setInspectorNotice(null);
    try {
      const res = await fetch('/api/storyboard/expand', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: project.title,
          topic: project.topic,
          existingChapters: project.scenes.map((s) => s.chapterTitle),
          visualStyle: project.visualStyle,
          language: project.language,
          niche: project.niche,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not expand chapters.');
      if (Array.isArray(data.scenes) && data.scenes.length > 0) {
        setProject((prev) => ({
          ...prev,
          scenes: [...prev.scenes, ...data.scenes],
        }));
        setInspectorNotice({ kind: 'info', text: `Added ${data.scenes.length} new chapters & fetching photos...` });
        void fetchPhotosForScenes(project.id, data.scenes as StoryboardScene[], true);
      } else {
        setInspectorNotice({ kind: 'error', text: 'AI returned no new chapters. Please try again.' });
      }
    } catch (err) {
      console.error(err);
      setInspectorNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not add AI chapters.',
      });
    } finally {
      setIsExpanding(false);
    }
  };

  const handleAutoFetchAllPhotos = async () => {
    await fetchPhotosForScenes(project.id, project.scenes, false);
  };

  const generateTtsForScene = async (scene: StoryboardScene) => {
    setTtsBusySceneId(scene.id);
    try {
      const styleHint =
        scene.deliveryCue ||
        (project.niche === 'political'
          ? 'Crisp, balanced Hindi and English documentary narrator'
          : 'Friendly, clear educational teacher voice');

      const res = await fetch('/api/tts/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: scene.narration,
          voiceName: selectedTtsVoice,
          style: styleHint,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Voice generation failed.');
      }

      const mimeType = data.mimeType || 'audio/mpeg';
      const rawBuf = await decodeBase64Audio(data.audioBase64, mimeType);
      const enhancedBuf = await processVoiceBuffer(rawBuf, {
        enhanceEnabled: settings.voiceEnhanceEnabled,
        trimSilence: settings.trimSilence,
        pace: settings.speechPace,
      });

      const asset: SceneAudioAsset = {
        sceneId: scene.id,
        source: 'ai_tts',
        rawBuffer: rawBuf,
        enhancedBuffer: enhancedBuf,
        durationSec: enhancedBuf.duration,
        voiceName: (data.voiceName as TtsVoiceName) || selectedTtsVoice,
        enhancedApplied: settings.voiceEnhanceEnabled,
        sourceBlob: base64ToBlob(data.audioBase64, mimeType),
        narrationAtGeneration: scene.narration,
      };
      setAudioAssets((prev) => ({ ...prev, [scene.id]: asset }));
      saveSceneAudio(project.id, asset);
      if (typeof data.fallbackNote === 'string' && data.fallbackNote) {
        setInspectorNotice({ kind: 'info', text: data.fallbackNote });
      }
    } finally {
      setTtsBusySceneId(null);
    }
  };

  const handleGenerateAllTts = async () => {
    // voice for scenes that have none yet, plus AI voices whose narration text has changed since
    const needsVoice = project.scenes.filter(
      (s) => !audioAssets[s.id] || isAiVoiceOutdated(s.narration, audioAssets[s.id])
    );
    const targets = needsVoice.length > 0 ? needsVoice : project.scenes;
    const total = targets.length;
    const isFreeUnlimited = selectedTtsVoice.endsWith('Neural');
    setTtsBatchProgress({ current: 0, total });
    try {
      for (let i = 0; i < total; i++) {
        setTtsBatchProgress({ current: i + 1, total });
        await generateTtsForScene(targets[i]);
        if (i < total - 1) {
          await new Promise((r) => setTimeout(r, isFreeUnlimited ? 120 : 1600));
        }
      }
    } finally {
      setTtsBatchProgress(null);
    }
  };

  const handleSaveAudioAsset = (sceneId: string, asset: SceneAudioAsset) => {
    setAudioAssets((prev) => ({ ...prev, [sceneId]: asset }));
    saveSceneAudio(project.id, asset);
  };

  const handleReprocessAllVoices = async (nextSettings: StudioAudioSettings) => {
    const entries = Object.entries(audioAssets);
    if (entries.length === 0) return;

    const updated: Record<string, SceneAudioAsset> = {};
    for (const [id, asset] of entries) {
      if (!asset.rawBuffer) {
        updated[id] = asset;
        continue;
      }
      const processed = await processVoiceBuffer(asset.rawBuffer, {
        enhanceEnabled: nextSettings.voiceEnhanceEnabled,
        trimSilence: nextSettings.trimSilence,
        pace: nextSettings.speechPace,
      });
      updated[id] = {
        ...asset,
        enhancedBuffer: processed,
        durationSec: processed.duration,
        enhancedApplied: nextSettings.voiceEnhanceEnabled,
      };
    }
    setAudioAssets(updated);
  };

  const handleApplyHookToSceneOne = (hookText: string) => {
    const first = project.scenes[0];
    if (!first) return;
    handleUpdateScene(first.id, {
      narration: hookText,
      visualData: {
        ...first.visualData,
        headline: hookText.length > 76 ? `${hookText.slice(0, 72)}...` : hookText,
      },
    });
  };

  const handleUndoDirectorEdit = () => {
    setDirectorUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const prevProject = stack[stack.length - 1];
      setProject(prevProject);
      setInspectorNotice({ kind: 'info', text: 'Last AI edit reverted cleanly.' });
      return stack.slice(0, -1);
    });
  };

  const handleRevoiceScenes = async (sceneIds: string[]) => {
    const targets = project.scenes.filter((s) => sceneIds.includes(s.id));
    if (targets.length === 0) return;
    const isFreeUnlimited = selectedTtsVoice.endsWith('Neural');
    for (let i = 0; i < targets.length; i++) {
      await generateTtsForScene(targets[i]);
      if (i < targets.length - 1) {
        await new Promise((r) => setTimeout(r, isFreeUnlimited ? 120 : 1400));
      }
    }
  };

  const handleApplyDirectorResult = async (result: AiDirectorChatResponse) => {
    const baseSnapshot = project;
    const ops = Array.isArray(result.operations) ? result.operations : [];
    const editedSceneIds: string[] = [];
    const changedNarrationIds: string[] = [];
    const mediaTasks: {
      sceneId: string;
      role: 'primary' | 'backdrop' | 'secondary';
      query: string;
      aiPrompt?: string;
    }[] = [];
    const mediaNotices: string[] = [];

    let nextScenes = [...baseSnapshot.scenes];
    let nextStyle = baseSnapshot.visualStyle;
    let nextTheme = baseSnapshot.visualTheme;
    let nextRatio = baseSnapshot.aspectRatio;
    let focusIndex = selectedSceneIndex;

    for (const op of ops) {
      if (op.op === 'update_project_style') {
        if (op.visualStyle) nextStyle = op.visualStyle;
        if (op.visualTheme) nextTheme = op.visualTheme;
        if (op.aspectRatio) nextRatio = op.aspectRatio;
        continue;
      }

      if (op.op === 'delete_scene') {
        if (nextScenes.length > 1 && typeof op.sceneIndex === 'number') {
          const idx = Math.max(0, Math.min(nextScenes.length - 1, op.sceneIndex));
          const removed = nextScenes[idx];
          nextScenes.splice(idx, 1);
          deleteSceneAudio(baseSnapshot.id, removed.id);
          focusIndex = Math.max(0, Math.min(idx, nextScenes.length - 1));
        }
        continue;
      }

      if (op.op === 'add_scene' && op.normalizedScene) {
        const insertAt = Math.max(
          0,
          Math.min(nextScenes.length, typeof op.sceneIndex === 'number' ? op.sceneIndex : focusIndex + 1)
        );
        const added = { ...op.normalizedScene };
        nextScenes.splice(insertAt, 0, added);
        editedSceneIds.push(added.id);
        changedNarrationIds.push(added.id);
        focusIndex = insertAt;
        if (op.generateAiImagePrompt || op.fetchNewPhoto) {
          mediaTasks.push({
            sceneId: added.id,
            role: 'primary',
            query: added.visualData.imageQuery || added.chapterTitle,
            aiPrompt: op.generateAiImagePrompt,
          });
        }
        if (op.generateBackdropAiPrompt || op.fetchBackdropPhoto) {
          mediaTasks.push({
            sceneId: added.id,
            role: 'backdrop',
            query: added.visualData.backdropQuery || added.visualData.imageQuery || added.chapterTitle,
            aiPrompt: op.generateBackdropAiPrompt,
          });
        }
        if (op.generateSecondaryAiPrompt || op.fetchSecondaryPhoto) {
          mediaTasks.push({
            sceneId: added.id,
            role: 'secondary',
            query: added.visualData.secondaryImageQuery || added.visualData.rightTitle || added.chapterTitle,
            aiPrompt: op.generateSecondaryAiPrompt,
          });
        }
        continue;
      }

      if (op.op === 'update_scene' && op.normalizedScene) {
        const idx = Math.max(
          0,
          Math.min(nextScenes.length - 1, typeof op.sceneIndex === 'number' ? op.sceneIndex : focusIndex)
        );
        const prevScene = nextScenes[idx];
        const merged: StoryboardScene = {
          ...op.normalizedScene,
          id: prevScene.id,
          sceneNumber: idx + 1,
          imageDataUrl: prevScene.imageDataUrl,
          imageCredit: prevScene.imageCredit,
          imageSourceUrl: prevScene.imageSourceUrl,
          backdropImageDataUrl: prevScene.backdropImageDataUrl,
          backdropImageCredit: prevScene.backdropImageCredit,
          backdropImageSourceUrl: prevScene.backdropImageSourceUrl,
          secondaryImageDataUrl: prevScene.secondaryImageDataUrl,
          secondaryImageCredit: prevScene.secondaryImageCredit,
          secondaryImageSourceUrl: prevScene.secondaryImageSourceUrl,
        };
        nextScenes[idx] = merged;
        editedSceneIds.push(merged.id);
        if (merged.narration.trim() !== prevScene.narration.trim() && audioAssets[merged.id]) {
          changedNarrationIds.push(merged.id);
        }
        focusIndex = idx;

        const queryChanged =
          Boolean(merged.visualData.imageQuery?.trim()) &&
          merged.visualData.imageQuery?.trim().toLowerCase() !==
            prevScene.visualData.imageQuery?.trim().toLowerCase();

        if (op.generateAiImagePrompt || op.fetchNewPhoto || (queryChanged && !merged.imageDataUrl)) {
          mediaTasks.push({
            sceneId: merged.id,
            role: 'primary',
            query: merged.visualData.imageQuery || merged.chapterTitle,
            aiPrompt: op.generateAiImagePrompt,
          });
        }

        const backdropChanged =
          Boolean(merged.visualData.backdropQuery?.trim()) &&
          merged.visualData.backdropQuery?.trim().toLowerCase() !==
            prevScene.visualData.backdropQuery?.trim().toLowerCase();

        if (
          op.generateBackdropAiPrompt ||
          op.fetchBackdropPhoto ||
          (backdropChanged && !merged.backdropImageDataUrl)
        ) {
          mediaTasks.push({
            sceneId: merged.id,
            role: 'backdrop',
            query: merged.visualData.backdropQuery || merged.visualData.imageQuery || merged.chapterTitle,
            aiPrompt: op.generateBackdropAiPrompt,
          });
        }

        const secondaryChanged =
          Boolean(merged.visualData.secondaryImageQuery?.trim()) &&
          merged.visualData.secondaryImageQuery?.trim().toLowerCase() !==
            prevScene.visualData.secondaryImageQuery?.trim().toLowerCase();

        if (
          op.generateSecondaryAiPrompt ||
          op.fetchSecondaryPhoto ||
          (secondaryChanged && !merged.secondaryImageDataUrl)
        ) {
          mediaTasks.push({
            sceneId: merged.id,
            role: 'secondary',
            query: merged.visualData.secondaryImageQuery || merged.visualData.rightTitle || merged.chapterTitle,
            aiPrompt: op.generateSecondaryAiPrompt,
          });
        }
      }
    }

    nextScenes = nextScenes.map((sc, i) => ({ ...sc, sceneNumber: i + 1 }));

    let nextResearchBrief = baseSnapshot.researchBrief;
    if (Array.isArray(result.researchedSources) && result.researchedSources.length > 0) {
      const existing = nextResearchBrief?.sources || [];
      const seen = new Set(existing.map((s) => `${s.source}::${s.title}`.toLowerCase()));
      const combined = [...existing];
      for (const s of result.researchedSources) {
        const k = `${s.source}::${s.title}`.toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          combined.push(s);
        }
      }
      nextResearchBrief = {
        query: nextResearchBrief?.query || baseSnapshot.topic,
        researchedAt: new Date().toISOString(),
        status: 'grounded',
        sources: combined.slice(0, 12),
      };
    }

    if (ops.length === 0) {
      return { editedSceneIds: [], changedNarrationIds: [], mediaNotices: [] };
    }

    setDirectorUndoStack((stack) => [...stack.slice(-11), baseSnapshot]);
    setProject({
      ...baseSnapshot,
      visualStyle: nextStyle,
      visualTheme: nextTheme,
      aspectRatio: nextRatio,
      scenes: nextScenes,
      researchBrief: nextResearchBrief,
    });
    setSelectedSceneIndex(Math.max(0, Math.min(nextScenes.length - 1, focusIndex)));

    // Execute requested photo/AI media fetch cleanly per layer role (primary / backdrop / secondary)
    for (const task of mediaTasks.slice(0, 6)) {
      try {
        let dataUrl = '';
        let credit = '';
        let sourceUrl: string | undefined;

        if (task.aiPrompt) {
          const cfRes = await fetch('/api/media/generate-image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: task.aiPrompt }),
          });
          if (cfRes.ok) {
            const cfData = await cfRes.json();
            dataUrl = cfData.dataUrl || '';
            credit = cfData.credit || 'AI Visual';
          }
        }

        if (!dataUrl && task.query) {
          const existingScene = baseSnapshot.scenes.find((s) => s.id === task.sceneId);
          const offKey = `${task.sceneId}:${task.role}:${task.query}`;
          const alreadyHasLayer =
            task.role === 'backdrop'
              ? Boolean(existingScene?.backdropImageDataUrl)
              : task.role === 'secondary'
                ? Boolean(existingScene?.secondaryImageDataUrl)
                : Boolean(existingScene?.imageDataUrl);
          const nextOffset = alreadyHasLayer ? (aiPhotoOffsetsRef.current[offKey] ?? 0) + 1 : 0;
          aiPhotoOffsetsRef.current[offKey] = nextOffset;

          const phRes = await fetch('/api/media/search-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: task.query, offset: nextOffset }),
          });
          if (phRes.ok) {
            const phData = await phRes.json();
            dataUrl = phData.dataUrl || '';
            credit = phData.credit || 'Photo: Wikipedia / Wikimedia';
            sourceUrl = typeof phData.sourceUrl === 'string' ? phData.sourceUrl : undefined;
          }
        }

        if (dataUrl) {
          setProject((curr) => {
            if (curr.id !== baseSnapshot.id) return curr;
            return {
              ...curr,
              scenes: curr.scenes.map((sc) => {
                if (sc.id !== task.sceneId) return sc;
                if (task.role === 'backdrop') {
                  return {
                    ...sc,
                    backdropImageDataUrl: dataUrl,
                    backdropImageCredit: credit,
                    backdropImageSourceUrl: sourceUrl,
                  };
                }
                if (task.role === 'secondary') {
                  return {
                    ...sc,
                    secondaryImageDataUrl: dataUrl,
                    secondaryImageCredit: credit,
                    secondaryImageSourceUrl: sourceUrl,
                  };
                }
                return {
                  ...sc,
                  imageDataUrl: dataUrl,
                  imageCredit: credit,
                  imageSourceUrl: sourceUrl,
                };
              }),
            };
          });
          if (task.role === 'backdrop') {
            void saveSceneImageLayers(baseSnapshot.id, task.sceneId, {
              backdropImageDataUrl: dataUrl,
              backdropImageCredit: credit,
              backdropImageSourceUrl: sourceUrl,
            });
            mediaNotices.push(`Backdrop set: "${task.query.slice(0, 24)}"`);
          } else if (task.role === 'secondary') {
            void saveSceneImageLayers(baseSnapshot.id, task.sceneId, {
              secondaryImageDataUrl: dataUrl,
              secondaryImageCredit: credit,
              secondaryImageSourceUrl: sourceUrl,
            });
            mediaNotices.push(`2nd photo set: "${task.query.slice(0, 24)}"`);
          } else {
            saveSceneImage(baseSnapshot.id, task.sceneId, dataUrl, credit, sourceUrl);
            mediaNotices.push(`Attached photo: "${task.query.slice(0, 24)}"`);
          }
        }
      } catch {
        // non-fatal; user still keeps existing scene visuals
      }
    }

    return { editedSceneIds, changedNarrationIds, mediaNotices };
  };

  const navItems: { id: StudioTab; label: string }[] = [
    { id: 'create', label: 'Create' },
    { id: 'studio', label: 'Studio' },
    { id: 'teleprompter', label: 'Teleprompter' },
    { id: 'export', label: 'Export & Kit' },
  ];

  const isFullScreenShell =
    (activeTab === 'studio' && studioLayout === 'full_ai') ||
    (activeTab === 'create' && architectFullScreen);

  return (
    <div className={isFullScreenShell ? 'h-dvh w-full overflow-hidden text-zinc-900' : 'min-h-screen text-zinc-900'}>
      {/* Header hidden in true full-screen AI Chat / Preview modes so video & chat occupy 100% viewport */}
      {!isFullScreenShell && (
        <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1380px] items-center gap-5 px-5 py-3 sm:px-8">
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className="flex shrink-0 items-center gap-2.5 whitespace-nowrap"
          >
            <span className="font-editorial grid h-8 w-8 place-items-center rounded-[10px] bg-accent text-base font-bold text-white">
              V
            </span>
            <span className="font-editorial text-xl font-semibold tracking-tight text-zinc-900">
              Varnan Studio
            </span>
          </button>

          <div
            className="hidden items-center rounded-full bg-panel-2 p-1 sm:flex"
            role="group"
            aria-label="Colour mood (changes colours only, not your project)"
            title="Colour mood only: your project does not change"
          >
            {(['political', 'study'] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setThemeNiche(n)}
                aria-pressed={themeNiche === n}
                className={`rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${
                  themeNiche === n ? 'bg-accent text-white' : 'text-zinc-500 hover:text-zinc-900'
                }`}
              >
                {n === 'political' ? 'Political' : 'Study'}
              </button>
            ))}
          </div>

          <nav className="ml-auto hidden items-center gap-1 md:flex">
            {navItems.map((item, i) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'border border-[var(--line)] bg-white text-zinc-900 shadow-xs font-semibold'
                      : 'border border-transparent text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  <span
                    className={`font-mono-nums grid h-5 w-5 place-items-center rounded-full text-[11px] ${
                      active ? 'bg-accent text-white' : 'bg-panel-2 text-zinc-500'
                    }`}
                  >
                    {i + 1}
                  </span>
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => setActiveTab('export')}
            className="btn-action ml-auto shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold md:ml-0"
          >
            Export MP4
          </button>
        </div>

        <nav className="flex items-center justify-around border-t border-[var(--line)] px-3 py-2 md:hidden">
          {navItems.map((item, i) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                  active ? 'bg-accent text-white' : 'text-zinc-600'
                }`}
              >
                {i + 1} {item.label}
              </button>
            );
          })}
        </nav>
      </header>
      )}

      {/* Main Workspace */}
      <main
        className={
          isFullScreenShell
            ? 'h-dvh w-full overflow-hidden'
            : 'mx-auto max-w-[1380px] px-4 py-6 sm:px-8 sm:py-8'
        }
      >
        <div key={activeTab} className={isFullScreenShell ? 'h-full w-full' : 'rise'}>
        {activeTab === 'create' && (
          <CreateProjectPanel
            onProjectCreated={handleProjectCreated}
            onLoadSample={handleLoadSample}
            onArchitectModeChange={setArchitectFullScreen}
            audioSettings={settings}
          />
        )}

        {activeTab === 'studio' && studioLayout === 'full_ai' && (
          <AiStudioWorkspace
            project={project}
            selectedSceneIndex={selectedSceneIndex}
            onSelectSceneIndex={setSelectedSceneIndex}
            audioAssets={audioAssets}
            settings={settings}
            turns={directorTurns}
            onTurnsChange={setDirectorTurns}
            onApplyDirectorResult={handleApplyDirectorResult}
            onRevoiceScenes={handleRevoiceScenes}
            canUndo={directorUndoStack.length > 0}
            undoCount={directorUndoStack.length}
            onUndo={handleUndoDirectorEdit}
            ttsBusySceneId={ttsBusySceneId}
            onExitFullView={() => setStudioLayout('split')}
            onJumpToExport={() => setActiveTab('export')}
          />
        )}

        {activeTab === 'studio' && studioLayout === 'split' && (
          <div className="rise flex flex-col gap-6">
            {/* Project heading + Studio Layout Switcher */}
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-accent">
                  {project.niche === 'political' ? 'Political Explainer' : 'Study Lesson'} ·{' '}
                  {project.scenes.length} Scenes · {project.aspectRatio}
                </p>
                <h1 className="font-editorial mt-1 text-3xl font-semibold tracking-tight text-zinc-900">
                  {project.title}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-xl border border-[var(--line)] bg-panel-2 p-1">
                  <button
                    type="button"
                    onClick={() => setStudioLayout('split')}
                    className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-zinc-900 shadow-xs whitespace-nowrap"
                  >
                    Manual Studio
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudioLayout('full_ai')}
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold text-accent hover:bg-white/70 whitespace-nowrap"
                  >
                    Full-Page AI Chat
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('create')}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-[var(--line)] bg-white px-4 py-2 text-xs font-medium text-zinc-800 hover:bg-panel"
                >
                  New Topic / Script
                </button>
              </div>
            </div>

            {/* 2-Column Balanced Studio Workspace */}
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <div className="flex flex-col gap-4">
                  <StudioCanvasPreview
                    project={project}
                    selectedSceneIndex={selectedSceneIndex}
                    onSelectSceneIndex={setSelectedSceneIndex}
                    audioAssets={audioAssets}
                    settings={settings}
                  />
                  <SceneFilmstrip
                    project={project}
                    selectedSceneIndex={selectedSceneIndex}
                    onSelectSceneIndex={setSelectedSceneIndex}
                    audioAssets={audioAssets}
                    settings={settings}
                    onAddBlankScene={handleAddBlankScene}
                    onExpandChapters={handleExpandChapters}
                    isExpanding={isExpanding}
                    onAutoFetchAllPhotos={handleAutoFetchAllPhotos}
                    autoPhotosBusy={autoPhotosBusy}
                    notice={inspectorNotice}
                  />
                </div>
              </div>

              <div className="lg:col-span-5">
                <SceneInspector
                  project={project}
                  selectedSceneIndex={selectedSceneIndex}
                  onSelectSceneIndex={setSelectedSceneIndex}
                  onUpdateScene={handleUpdateScene}
                  onDeleteScene={handleDeleteScene}
                  audioAssets={audioAssets}
                  selectedTtsVoice={selectedTtsVoice}
                  onChangeTtsVoice={setSelectedTtsVoice}
                  onGenerateSceneTts={generateTtsForScene}
                  onGenerateAllTts={handleGenerateAllTts}
                  ttsBusySceneId={ttsBusySceneId}
                  ttsBatchProgress={ttsBatchProgress}
                  onJumpToTeleprompter={() => setActiveTab('teleprompter')}
                  settings={settings}
                  onUpdateProjectStyle={(visualStyle: VisualStyle) =>
                    setProject((p) => ({ ...p, visualStyle }))
                  }
                  onUpdateProjectTheme={(visualTheme: VisualThemePreset) =>
                    setProject((p) => ({ ...p, visualTheme }))
                  }
                  onUpdateAspectRatio={(aspectRatio: AspectRatio) =>
                    setProject((p) => ({ ...p, aspectRatio }))
                  }
                  onToggleSetting={(key) => setSettings((s) => ({ ...s, [key]: !s[key] }))}
                  directorTurns={directorTurns}
                  onDirectorTurnsChange={setDirectorTurns}
                  onExpandFullAiChat={() => setStudioLayout('full_ai')}
                  onApplyDirectorResult={handleApplyDirectorResult}
                  onRevoiceScenes={handleRevoiceScenes}
                  canUndoDirector={directorUndoStack.length > 0}
                  undoDirectorCount={directorUndoStack.length}
                  onUndoDirectorEdit={handleUndoDirectorEdit}
                />
              </div>
            </div>
          </div>
        )}

        {activeTab === 'teleprompter' && (
          <TeleprompterStudio
            project={project}
            selectedSceneIndex={selectedSceneIndex}
            onSelectSceneIndex={setSelectedSceneIndex}
            audioAssets={audioAssets}
            onSaveAudioAsset={handleSaveAudioAsset}
            settings={settings}
            onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
            onReprocessAllVoices={handleReprocessAllVoices}
          />
        )}

        {activeTab === 'export' && (
          <ExportAndPolicyKit
            project={project}
            audioAssets={audioAssets}
            settings={settings}
            onApplyHookToSceneOne={handleApplyHookToSceneOne}
            onUpdateThumbnailImage={(dataUrl) =>
              setProject((p) => ({
                ...p,
                thumbnail: { ...p.thumbnail, imageDataUrl: dataUrl },
              }))
            }
          />
        )}
        </div>
      </main>
    </div>
  );
}

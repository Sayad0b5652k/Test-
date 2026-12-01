import { useEffect, useState } from 'react';
import {
  AspectRatio,
  SceneAudioAsset,
  StoryboardProject,
  StoryboardScene,
  StudioAudioSettings,
  TtsVoiceName,
  VisualStyle,
} from './types/studio';
import {
  SAMPLE_POLITICAL_PROJECT,
  SAMPLE_STUDY_PROJECT,
} from './components/DemoSamples';
import { CreateProjectPanel } from './components/CreateProjectPanel';
import { StudioCanvasPreview } from './components/StudioCanvasPreview';
import { SceneInspector } from './components/SceneInspector';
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
  pruneAudioExcept,
  saveSceneAudio,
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
  // bumped when a project/sample is (re)loaded so saved voices are restored even if the project id is unchanged
  const [audioReloadTick, setAudioReloadTick] = useState(0);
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
          scenes: project.scenes.map((s) => ({ ...s, imageDataUrl: undefined })),
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(lightweight));
      } catch {
        // ignore quota error
      }
    }
  }, [project]);

  // Restore saved voices (IndexedDB) for the active project after a reload or project switch
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadProjectAudio(project.id);
      if (cancelled) return;
      const validSceneIds = new Set(project.scenes.map((s) => s.id));
      const restored: Record<string, SceneAudioAsset> = {};
      for (const rec of stored) {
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

  const handleProjectCreated = (newProject: StoryboardProject) => {
    setProject(newProject);
    setAudioAssets({});
    setAudioReloadTick((t) => t + 1);
    setSelectedSceneIndex(0);
    setActiveTab('studio');
  };

  const handleLoadSample = (kind: 'political' | 'study') => {
    const sample = kind === 'political' ? SAMPLE_POLITICAL_PROJECT : SAMPLE_STUDY_PROJECT;
    setProject({ ...sample, createdAt: new Date().toISOString() });
    setAudioAssets({});
    setAudioReloadTick((t) => t + 1);
    setSelectedSceneIndex(0);
    setActiveTab('studio');
  };

  const handleUpdateScene = (sceneId: string, patch: Partial<StoryboardScene>) => {
    setProject((prev) => ({
      ...prev,
      scenes: prev.scenes.map((sc) => (sc.id === sceneId ? { ...sc, ...patch } : sc)),
    }));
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
        setInspectorNotice({ kind: 'info', text: `Added ${data.scenes.length} new chapters at the end.` });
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
    setAutoPhotosBusy(true);
    setInspectorNotice(null);
    try {
      const targets = project.scenes.filter((s) => !s.imageDataUrl);
      if (targets.length === 0) {
        setInspectorNotice({ kind: 'info', text: 'Every scene already has a photo.' });
        return;
      }
      let added = 0;
      let firstError = '';
      for (const sc of targets) {
        const query = sc.visualData.imageQuery || sc.chapterTitle;
        if (!query || query.trim().length < 2) continue;
        try {
          const res = await fetch('/api/media/search-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            if (!firstError) firstError = data.error || `Photo search failed (${res.status}).`;
            continue;
          }
          if (data.dataUrl) {
            handleUpdateScene(sc.id, {
              imageDataUrl: data.dataUrl,
              imageCredit: data.credit || 'Photo: Wikipedia / Wikimedia',
              imageSourceUrl: typeof data.sourceUrl === 'string' ? data.sourceUrl : undefined,
            });
            added += 1;
          }
        } catch (err) {
          if (!firstError) firstError = err instanceof Error ? err.message : 'Network error.';
        }
      }
      if (added === targets.length) {
        setInspectorNotice({ kind: 'info', text: `Added photos to all ${added} scenes.` });
      } else {
        setInspectorNotice({
          kind: added > 0 ? 'info' : 'error',
          text: `Added ${added} of ${targets.length} photos.${firstError ? ` ${firstError}` : ''}`,
        });
      }
    } finally {
      setAutoPhotosBusy(false);
    }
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

  const navItems: { id: StudioTab; label: string }[] = [
    { id: 'create', label: 'Create' },
    { id: 'studio', label: 'Studio' },
    { id: 'teleprompter', label: 'Teleprompter' },
    { id: 'export', label: 'Export & Kit' },
  ];

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-zinc-900">
      {/* Strict 3-Zone Top Header Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/90 bg-[#FAF8F5]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-[1380px] items-center justify-between gap-8 px-5 py-3.5 sm:px-8">
          {/* Zone 1: Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className="font-editorial text-xl font-semibold tracking-tight text-zinc-900 whitespace-nowrap shrink-0"
          >
            Varnan Studio
          </button>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav className="hidden items-center gap-7 md:flex">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`border-b-2 pb-0.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#1E3A8A] text-zinc-900'
                      : 'border-transparent text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('export')}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
            >
              Export MP4
            </button>
          </div>
        </div>

        {/* Compact Mobile Navigation Row */}
        <nav className="flex items-center justify-around border-t border-zinc-200/70 px-3 py-2 md:hidden">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                  active ? 'bg-zinc-900 text-white' : 'text-zinc-600'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto max-w-[1380px] px-4 py-6 sm:px-8 sm:py-8">
        {activeTab === 'create' && (
          <CreateProjectPanel
            onProjectCreated={handleProjectCreated}
            onLoadSample={handleLoadSample}
          />
        )}

        {activeTab === 'studio' && (
          <div className="flex flex-col gap-6">
            {/* Editorial Project Header */}
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200/80 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                  <span>{project.niche === 'political' ? 'Political Explainer' : 'Study Lesson'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{project.scenes.length} Scenes</span>
                  <span aria-hidden="true">·</span>
                  <span>{project.aspectRatio}</span>
                </div>
                <h1 className="font-editorial mt-1 text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl">
                  {project.title}
                </h1>
              </div>

              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
              >
                New Topic / Script
              </button>
            </div>

            {/* 2-Column Balanced Studio Workspace */}
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <StudioCanvasPreview
                  project={project}
                  selectedSceneIndex={selectedSceneIndex}
                  onSelectSceneIndex={setSelectedSceneIndex}
                  audioAssets={audioAssets}
                  settings={settings}
                  onUpdateProjectStyle={(visualStyle: VisualStyle) =>
                    setProject((p) => ({ ...p, visualStyle }))
                  }
                  onUpdateAspectRatio={(aspectRatio: AspectRatio) =>
                    setProject((p) => ({ ...p, aspectRatio }))
                  }
                  onToggleSetting={(key) =>
                    setSettings((s) => ({ ...s, [key]: !s[key] }))
                  }
                />
              </div>

              <div className="lg:col-span-5">
                <SceneInspector
                  project={project}
                  selectedSceneIndex={selectedSceneIndex}
                  onSelectSceneIndex={setSelectedSceneIndex}
                  onUpdateScene={handleUpdateScene}
                  onAddBlankScene={handleAddBlankScene}
                  onDeleteScene={handleDeleteScene}
                  onExpandChapters={handleExpandChapters}
                  isExpanding={isExpanding}
                  notice={inspectorNotice}
                  onAutoFetchAllPhotos={handleAutoFetchAllPhotos}
                  autoPhotosBusy={autoPhotosBusy}
                  audioAssets={audioAssets}
                  selectedTtsVoice={selectedTtsVoice}
                  onChangeTtsVoice={setSelectedTtsVoice}
                  onGenerateSceneTts={generateTtsForScene}
                  onGenerateAllTts={handleGenerateAllTts}
                  ttsBusySceneId={ttsBusySceneId}
                  ttsBatchProgress={ttsBatchProgress}
                  onJumpToTeleprompter={() => setActiveTab('teleprompter')}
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
      </main>
    </div>
  );
}

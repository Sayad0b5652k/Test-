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
  decodeBase64Audio,
  processVoiceBuffer,
} from './audio/voiceStudio';

type StudioTab = 'create' | 'studio' | 'teleprompter' | 'export';

const STORAGE_KEY = 'varnan_studio_active_project_v1';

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
  const [settings, setSettings] = useState<StudioAudioSettings>(DEFAULT_AUDIO_SETTINGS);
  const [selectedTtsVoice, setSelectedTtsVoice] = useState<TtsVoiceName>('hi-IN-MadhurNeural');
  const [ttsBusySceneId, setTtsBusySceneId] = useState<string | null>(null);
  const [ttsBatchProgress, setTtsBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [isExpanding, setIsExpanding] = useState(false);
  const [autoPhotosBusy, setAutoPhotosBusy] = useState(false);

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

  // Keep selectedSceneIndex within bounds
  useEffect(() => {
    if (selectedSceneIndex >= project.scenes.length) {
      setSelectedSceneIndex(Math.max(0, project.scenes.length - 1));
    }
  }, [project.scenes.length, selectedSceneIndex]);

  const handleProjectCreated = (newProject: StoryboardProject) => {
    setProject(newProject);
    setAudioAssets({});
    setSelectedSceneIndex(0);
    setActiveTab('studio');
  };

  const handleLoadSample = (kind: 'political' | 'study') => {
    const sample = kind === 'political' ? SAMPLE_POLITICAL_PROJECT : SAMPLE_STUDY_PROJECT;
    setProject({ ...sample, createdAt: new Date().toISOString() });
    setAudioAssets({});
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
  };

  const handleExpandChapters = async () => {
    setIsExpanding(true);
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
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsExpanding(false);
    }
  };

  const handleAutoFetchAllPhotos = async () => {
    setAutoPhotosBusy(true);
    try {
      const targets = project.scenes.filter((s) => !s.imageDataUrl);
      for (const sc of targets) {
        const query = sc.visualData.imageQuery || sc.chapterTitle;
        if (!query || query.trim().length < 2) continue;
        try {
          const res = await fetch('/api/media/search-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
          });
          if (!res.ok) continue;
          const data = await res.json();
          if (data.dataUrl) {
            handleUpdateScene(sc.id, {
              imageDataUrl: data.dataUrl,
              imageCredit: data.credit || 'Photo: Wikipedia / Wikimedia',
            });
          }
        } catch {
          // continue fetching remaining scenes
        }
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

      const rawBuf = await decodeBase64Audio(data.audioBase64, data.mimeType || 'audio/mpeg');
      const enhancedBuf = await processVoiceBuffer(rawBuf, {
        enhanceEnabled: settings.voiceEnhanceEnabled,
        trimSilence: settings.trimSilence,
        pace: settings.speechPace,
      });

      setAudioAssets((prev) => ({
        ...prev,
        [scene.id]: {
          sceneId: scene.id,
          source: 'ai_tts',
          rawBuffer: rawBuf,
          enhancedBuffer: enhancedBuf,
          durationSec: enhancedBuf.duration,
          voiceName: (data.voiceName as TtsVoiceName) || selectedTtsVoice,
          enhancedApplied: settings.voiceEnhanceEnabled,
        },
      }));
    } finally {
      setTtsBusySceneId(null);
    }
  };

  const handleGenerateAllTts = async () => {
    const missingScenes = project.scenes.filter((s) => !audioAssets[s.id]);
    const targets = missingScenes.length > 0 ? missingScenes : project.scenes;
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

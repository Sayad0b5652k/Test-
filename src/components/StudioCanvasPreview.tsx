import React, { useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  AspectRatio,
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
  VisualStyle,
} from '../types/studio';
import {
  getCanvasDimensions,
  preloadSceneImages,
  renderSceneFrame,
} from '../engine/canvasRenderer';
import { getSharedAudioContext } from '../audio/voiceStudio';
import { getDocumentaryAmbientLoop, getSfxBuffer } from '../audio/sfxEngine';

interface StudioCanvasPreviewProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  onUpdateProjectStyle: (style: VisualStyle) => void;
  onUpdateAspectRatio: (ratio: AspectRatio) => void;
  onToggleSetting: (key: 'showCaptions' | 'showSourceTags' | 'showHandInWhiteboard') => void;
}

export const StudioCanvasPreview: React.FC<StudioCanvasPreviewProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  audioAssets,
  settings,
  onUpdateProjectStyle,
  onUpdateAspectRatio,
  onToggleSetting,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sceneProgress, setSceneProgress] = useState(0.55);
  const [imageRevision, setImageRevision] = useState(0);

  const playStateRef = useRef({
    playing: false,
    sceneIdx: selectedSceneIndex,
    sceneElapsed: 0,
    lastRafMs: 0,
    activeVoiceNode: null as AudioBufferSourceNode | null,
    activeBgmNode: null as AudioBufferSourceNode | null,
    bgmGainNode: null as GainNode | null,
    triggeredSceneAudioForIdx: -1,
  });

  const getSceneDuration = (idx: number) => {
    const s = project.scenes[idx];
    if (!s) return 5;
    const asset = audioAssets[s.id];
    if (asset && asset.durationSec > 0.4) {
      return Math.max(asset.durationSec + 0.45, 2.5);
    }
    return Math.max(3, s.durationSec);
  };

  const stopAudioPlayback = () => {
    const st = playStateRef.current;
    try {
      st.activeVoiceNode?.stop();
    } catch {
      // ignore
    }
    try {
      st.activeBgmNode?.stop();
    } catch {
      // ignore
    }
    st.activeVoiceNode = null;
    st.activeBgmNode = null;
    st.bgmGainNode = null;
  };

  const triggerSceneAudio = async (idx: number) => {
    if (muted) return;
    const st = playStateRef.current;
    const scene = project.scenes[idx];
    if (!scene) return;

    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    try {
      st.activeVoiceNode?.stop();
    } catch {
      // ignore
    }
    st.activeVoiceNode = null;

    const asset = audioAssets[scene.id];
    const buf = settings.voiceEnhanceEnabled
      ? asset?.enhancedBuffer || asset?.rawBuffer
      : asset?.rawBuffer || asset?.enhancedBuffer;

    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      st.activeVoiceNode = src;
    }

    if (settings.sfxEnabled && settings.sfxVolume > 0.01) {
      const kind =
        scene.visualType === 'highlighter_quote'
          ? 'marker'
          : scene.visualType === 'comparison' || scene.visualType === 'timeline'
            ? 'whoosh'
            : 'pop';
      getSfxBuffer(kind, ctx.sampleRate)
        .then((sfxBuf) => {
          if (!playStateRef.current.playing || muted) return;
          const sSrc = ctx.createBufferSource();
          sSrc.buffer = sfxBuf;
          const g = ctx.createGain();
          g.gain.value = settings.sfxVolume;
          sSrc.connect(g);
          g.connect(ctx.destination);
          sSrc.start(0);
        })
        .catch(() => {});
    }
  };

  const startAmbientBed = async () => {
    if (muted || !settings.ambientBedEnabled || settings.ambientVolume <= 0.005) return;
    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') await ctx.resume();

    const buf = settings.customBgmBuffer || (await getDocumentaryAmbientLoop(ctx.sampleRate));
    if (!playStateRef.current.playing) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = settings.ambientVolume * 0.48;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(0);
    playStateRef.current.activeBgmNode = src;
    playStateRef.current.bgmGainNode = gain;
  };

  // Sync external scene selection when paused
  useEffect(() => {
    if (!playStateRef.current.playing) {
      playStateRef.current.sceneIdx = selectedSceneIndex;
      playStateRef.current.sceneElapsed = 0;
      setSceneProgress(0.68);
    }
  }, [selectedSceneIndex]);

  // Preload any scene photos / news clippings and trigger a repaint when ready
  useEffect(() => {
    let active = true;
    preloadSceneImages(project.scenes)
      .then(() => {
        if (active) setImageRevision((r) => r + 1);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [project.scenes]);

  // Paint frame whenever static parameters or progress change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || project.scenes.length === 0) return;

    const dims = getCanvasDimensions(project.aspectRatio);
    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const idx = Math.max(0, Math.min(project.scenes.length - 1, selectedSceneIndex));
    renderSceneFrame(ctx, {
      scene: project.scenes[idx],
      sceneIndex: idx,
      totalScenes: project.scenes.length,
      progress: sceneProgress,
      visualStyle: project.visualStyle,
      aspectRatio: project.aspectRatio,
      showCaptions: settings.showCaptions,
      showSourceTags: settings.showSourceTags,
      showHandInWhiteboard: settings.showHandInWhiteboard,
      projectTitle: project.title,
    });
  }, [
    project,
    selectedSceneIndex,
    sceneProgress,
    imageRevision,
    settings.showCaptions,
    settings.showSourceTags,
    settings.showHandInWhiteboard,
  ]);

  // Animation loop while playing
  useEffect(() => {
    if (!isPlaying) {
      playStateRef.current.playing = false;
      stopAudioPlayback();
      return;
    }

    playStateRef.current.playing = true;
    playStateRef.current.sceneIdx = selectedSceneIndex;
    playStateRef.current.sceneElapsed = 0;
    playStateRef.current.triggeredSceneAudioForIdx = -1;
    playStateRef.current.lastRafMs = performance.now();
    startAmbientBed().catch(() => {});

    let rafId = 0;
    const loop = (now: number) => {
      if (!playStateRef.current.playing) return;
      const dt = Math.min(0.1, (now - playStateRef.current.lastRafMs) / 1000);
      playStateRef.current.lastRafMs = now;

      let idx = playStateRef.current.sceneIdx;
      if (idx >= project.scenes.length) {
        setIsPlaying(false);
        onSelectSceneIndex(0);
        return;
      }

      if (playStateRef.current.triggeredSceneAudioForIdx !== idx) {
        playStateRef.current.triggeredSceneAudioForIdx = idx;
        triggerSceneAudio(idx).catch(() => {});
      }

      playStateRef.current.sceneElapsed += dt;
      const dur = getSceneDuration(idx);

      if (playStateRef.current.sceneElapsed >= dur) {
        if (idx + 1 < project.scenes.length) {
          idx += 1;
          playStateRef.current.sceneIdx = idx;
          playStateRef.current.sceneElapsed = 0;
          onSelectSceneIndex(idx);
        } else {
          setSceneProgress(1);
          setIsPlaying(false);
          return;
        }
      }

      const p = Math.max(0, Math.min(1, playStateRef.current.sceneElapsed / getSceneDuration(idx)));
      setSceneProgress(p);
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      playStateRef.current.playing = false;
      stopAudioPlayback();
    };
  }, [isPlaying]);

  useEffect(() => {
    return () => stopAudioPlayback();
  }, []);

  const totalSec = project.scenes.reduce((acc, _, i) => acc + getSceneDuration(i), 0);
  const currentScene = project.scenes[selectedSceneIndex];
  const currentHasAudio = Boolean(currentScene && audioAssets[currentScene.id]);

  return (
    <div className="flex flex-col gap-3">
      {/* Top Stage Bar: Style & Ratio Switchers */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 pb-3">
        <div className="flex items-center gap-1 rounded-lg bg-[#EFECE6] p-1">
          <button
            type="button"
            onClick={() => onUpdateProjectStyle('documentary')}
            className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              project.visualStyle === 'documentary'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Documentary Motion
          </button>
          <button
            type="button"
            onClick={() => onUpdateProjectStyle('whiteboard')}
            className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              project.visualStyle === 'whiteboard'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Whiteboard 2.0
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg bg-[#EFECE6] p-1">
            <button
              type="button"
              onClick={() => onUpdateAspectRatio('16:9')}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                project.aspectRatio === '16:9'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              16:9 Long
            </button>
            <button
              type="button"
              onClick={() => onUpdateAspectRatio('9:16')}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                project.aspectRatio === '9:16'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              9:16 Shorts
            </button>
          </div>
        </div>
      </div>

      {/* Main Canvas Stage */}
      <div className="flex items-center justify-center rounded-xl border border-zinc-200/90 bg-[#E8E4DC] p-3 sm:p-4">
        <canvas
          ref={canvasRef}
          className={`rounded-lg shadow-sm transition-all duration-200 ${
            project.aspectRatio === '9:16'
              ? 'h-[430px] w-auto max-w-full sm:h-[470px]'
              : 'aspect-video w-full max-w-[780px]'
          }`}
        />
      </div>

      {/* Transport & Overlay Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-white px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onSelectSceneIndex(Math.max(0, selectedSceneIndex - 1));
            }}
            disabled={selectedSceneIndex === 0}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-40"
            title="Previous scene"
          >
            <SkipBack className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            className="flex h-9 items-center gap-2 rounded-lg bg-zinc-900 px-4 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isPlaying ? 'Pause' : 'Play Preview'}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onSelectSceneIndex(Math.min(project.scenes.length - 1, selectedSceneIndex + 1));
            }}
            disabled={selectedSceneIndex >= project.scenes.length - 1}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-40"
            title="Next scene"
          >
            <SkipForward className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setSceneProgress(0.05);
            }}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-50"
            title="Replay animation from start"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-50"
            title={muted ? 'Unmute preview' : 'Mute preview'}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>

        {/* Scrubbable Progress Slider */}
        <div className="flex min-w-[160px] flex-1 items-center gap-3">
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(sceneProgress * 100)}
            onChange={(e) => {
              setIsPlaying(false);
              setSceneProgress(Number(e.target.value) / 100);
            }}
            aria-label="Scene animation progress"
            className="studio-slider w-full"
          />
          <span className="font-mono-nums text-xs text-zinc-500 whitespace-nowrap shrink-0">
            {getSceneDuration(selectedSceneIndex).toFixed(1)}s · Total {Math.round(totalSec)}s
          </span>
        </div>
      </div>

      {/* Subtle Visual Layer Switches + Audio Readout */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-zinc-600">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex cursor-pointer items-center gap-1.5 select-none">
            <input
              type="checkbox"
              checked={settings.showCaptions}
              onChange={() => onToggleSetting('showCaptions')}
              className="h-3.5 w-3.5 rounded accent-[#1E3A8A]"
            />
            <span>Kinetic Captions</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 select-none">
            <input
              type="checkbox"
              checked={settings.showSourceTags}
              onChange={() => onToggleSetting('showSourceTags')}
              className="h-3.5 w-3.5 rounded accent-[#1E3A8A]"
            />
            <span>Source Citations</span>
          </label>
          {project.visualStyle === 'whiteboard' && (
            <label className="flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={settings.showHandInWhiteboard}
                onChange={() => onToggleSetting('showHandInWhiteboard')}
                className="h-3.5 w-3.5 rounded accent-[#1E3A8A]"
              />
              <span>Drawing Hand</span>
            </label>
          )}
        </div>

        <span className="text-xs text-zinc-500">
          Scene {selectedSceneIndex + 1} voice:{' '}
          <strong className="font-medium text-zinc-800">
            {currentHasAudio
              ? audioAssets[currentScene.id].source === 'ai_tts'
                ? 'AI Voice Ready'
                : 'Your Voice Ready'
              : 'No audio yet (silent timer)'}
          </strong>
        </span>
      </div>
    </div>
  );
};

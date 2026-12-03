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
import { getDocumentaryAmbientLoop, getSfxBuffer, sfxKindForScene } from '../audio/sfxEngine';

interface StudioCanvasPreviewProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  layoutMode?: 'default' | 'full_chat' | 'full_preview';
}

export const StudioCanvasPreview: React.FC<StudioCanvasPreviewProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  audioAssets,
  settings,
  layoutMode = 'default',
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
      const kind = sfxKindForScene(scene.visualType);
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
      visualTheme: project.visualTheme,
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

  const isFullChat = layoutMode === 'full_chat';
  const isFullPreview = layoutMode === 'full_preview';
  const isCompactFooter = isFullChat || isFullPreview;

  return (
    <div
      className={
        isCompactFooter
          ? 'flex h-full min-h-0 flex-col bg-[#161618]'
          : 'flex flex-col gap-3'
      }
    >
      {/* Main Canvas Stage */}
      <div
        className={
          isCompactFooter
            ? 'flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#161618] p-1 sm:p-2'
            : 'flex items-center justify-center rounded-xl border border-zinc-200/90 bg-panel-2 p-3 sm:p-4'
        }
      >
        <canvas
          ref={canvasRef}
          data-testid="studio-preview-canvas"
          className={`transition-all duration-200 ${
            isCompactFooter
              ? project.aspectRatio === '9:16'
                ? 'h-full max-h-full w-auto max-w-full rounded-md shadow-lg'
                : 'max-h-full max-w-full w-auto aspect-video rounded-md shadow-lg'
              : project.aspectRatio === '9:16'
                ? 'h-[430px] w-auto max-w-full rounded-lg shadow-sm sm:h-[470px]'
                : 'aspect-video w-full max-w-[780px] rounded-lg shadow-sm'
          }`}
        />
      </div>

      {/* Transport & Overlay Controls */}
      {isCompactFooter ? (
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-t border-[var(--line)] bg-white px-2.5 sm:gap-2 sm:px-4">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onSelectSceneIndex(Math.max(0, selectedSceneIndex - 1));
            }}
            disabled={selectedSceneIndex === 0}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-600 hover:bg-zinc-100 disabled:opacity-35"
            aria-label="Previous scene"
            title="Previous scene"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            className="btn-action flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold whitespace-nowrap sm:px-3 sm:text-xs"
            aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onSelectSceneIndex(Math.min(project.scenes.length - 1, selectedSceneIndex + 1));
            }}
            disabled={selectedSceneIndex >= project.scenes.length - 1}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-600 hover:bg-zinc-100 disabled:opacity-35"
            aria-label="Next scene"
            title="Next scene"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>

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
            className="studio-slider mx-1 min-w-0 flex-1"
          />

          <span className="font-mono-nums shrink-0 text-[11px] text-zinc-500 whitespace-nowrap">
            {getSceneDuration(selectedSceneIndex).toFixed(0)}s / {Math.round(totalSec)}s
          </span>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-zinc-600 hover:bg-zinc-100"
            aria-label={muted ? 'Unmute preview' : 'Mute preview'}
            title={muted ? 'Unmute preview' : 'Mute preview'}
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      ) : (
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
              className="flex h-9 items-center gap-2 rounded-lg btn-action px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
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
      )}

      {/* Subtle Visual Layer Switches + Audio Readout (omitted in compact full-screen modes to maximize video height) */}
      {!isCompactFooter && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-zinc-600">
          <span className="text-[11px] text-zinc-400">Captions, style and shape live in the Look tab</span>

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
      )}
    </div>
  );
};

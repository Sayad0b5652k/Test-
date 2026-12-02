import React, { useDeferredValue, useEffect, useRef, useState } from 'react';
import { Images, Loader2, Plus, Sparkles } from 'lucide-react';
import type { SceneAudioAsset, StoryboardProject, StudioAudioSettings } from '../types/studio';
import { getCanvasDimensions, preloadSceneImages, renderSceneFrame } from '../engine/canvasRenderer';
import { isAiVoiceOutdated } from '../audio/voiceStudio';

interface SceneFilmstripProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  onAddBlankScene: () => void;
  onExpandChapters: () => Promise<void>;
  isExpanding: boolean;
  onAutoFetchAllPhotos: () => Promise<void>;
  autoPhotosBusy: boolean;
  notice: { kind: 'info' | 'error'; text: string } | null;
}

/** One small canvas that shows the real finished frame of a scene. */
const SceneThumb: React.FC<{
  project: StoryboardProject;
  index: number;
  settings: StudioAudioSettings;
  imageRevision: number;
}> = ({ project, index, settings, imageRevision }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dims = getCanvasDimensions(project.aspectRatio, true);
    const w = Math.round(dims.width / 3);
    const h = Math.round(dims.height / 3);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      renderSceneFrame(ctx, {
        scene: project.scenes[index],
        sceneIndex: index,
        totalScenes: project.scenes.length,
        progress: 1,
        visualStyle: project.visualStyle,
        visualTheme: project.visualTheme,
        aspectRatio: project.aspectRatio,
        showCaptions: settings.showCaptions,
        showSourceTags: false,
        showHandInWhiteboard: false,
        projectTitle: project.title,
      });
    } catch {
      // a thumbnail that fails to paint should never break the studio
    }
  }, [project, index, settings.showCaptions, imageRevision]);

  return (
    <canvas
      ref={ref}
      className={`block w-full ${project.aspectRatio === '9:16' ? 'aspect-[9/16]' : 'aspect-video'}`}
    />
  );
};

export const SceneFilmstrip: React.FC<SceneFilmstripProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  audioAssets,
  settings,
  onAddBlankScene,
  onExpandChapters,
  isExpanding,
  onAutoFetchAllPhotos,
  autoPhotosBusy,
  notice,
}) => {
  // Thumbnails repaint a moment after typing stops, so editing stays smooth
  const deferredProject = useDeferredValue(project);
  const [imageRevision, setImageRevision] = useState(0);

  useEffect(() => {
    let active = true;
    preloadSceneImages(deferredProject.scenes)
      .then(() => {
        if (active) setImageRevision((r) => r + 1);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [deferredProject.scenes]);

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-white p-4" aria-label="Scenes">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-900">Scenes ({project.scenes.length})</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onAutoFetchAllPhotos}
            disabled={autoPhotosBusy}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--line)] px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-panel disabled:opacity-50"
            title="Automatically attach editorial photos to scenes missing visuals"
          >
            {autoPhotosBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Images className="h-3 w-3 text-accent" />}
            Auto Photos
          </button>
          <button
            type="button"
            onClick={onAddBlankScene}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--line)] px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-panel"
          >
            <Plus className="h-3 w-3" />
            Add Scene
          </button>
          <button
            type="button"
            onClick={onExpandChapters}
            disabled={isExpanding}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-selected px-2.5 py-1 text-xs font-semibold text-accent hover:opacity-80 disabled:opacity-50"
            title="Append 4 deeper follow-up chapters using AI"
          >
            {isExpanding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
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

      <div className="flex gap-3 overflow-x-auto pb-2">
        {project.scenes.map((sc, idx) => {
          const active = idx === selectedSceneIndex;
          const asset = audioAssets[sc.id];
          const outdated = isAiVoiceOutdated(sc.narration, asset);
          return (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSelectSceneIndex(idx)}
              aria-label={`Scene ${idx + 1}: ${sc.chapterTitle}`}
              aria-current={active}
              className={`group relative min-w-[150px] flex-1 shrink-0 overflow-hidden rounded-xl border-2 bg-white text-left transition-all hover:-translate-y-0.5 ${
                active
                  ? 'border-[var(--a2)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--a2)_28%,transparent)]'
                  : 'border-[var(--line)] hover:border-accent'
              } ${project.aspectRatio === '9:16' ? 'min-w-[96px] max-w-[130px]' : ''}`}
            >
              <SceneThumb project={deferredProject} index={idx} settings={settings} imageRevision={imageRevision} />
              <span className="absolute left-1.5 top-1.5 rounded-md bg-white/90 px-1.5 py-0.5 font-mono-nums text-[11px] font-semibold text-zinc-800">
                {idx + 1}
              </span>
              <span
                className={`absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${
                  outdated ? 'bg-amber-500' : asset ? 'bg-emerald-500' : 'bg-zinc-300'
                }`}
                title={outdated ? 'Voice outdated' : asset ? 'Voice ready' : 'No voice yet'}
              />
              <span className="block truncate px-2 py-1.5 text-[11px] font-semibold text-zinc-800">
                {sc.chapterTitle}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};

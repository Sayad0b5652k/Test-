import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Film,
  ImagePlus,
  Loader2,
  RotateCcw,
  Share2,
  ShieldCheck,
  Sparkles,
  Wand2,
  XCircle,
} from 'lucide-react';
import {
  ExportResolution,
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import {
  ExportCapabilities,
  ExportProgress,
  ExportQualityMode,
  exportProjectVideo,
  fetchExportCapabilities,
  supportsWebCodecsMp4,
} from '../engine/videoExporter';
import { getCanvasDimensions } from '../engine/canvasRenderer';
import { isAiVoiceOutdated } from '../audio/voiceStudio';

interface ExportAndPolicyKitProps {
  project: StoryboardProject;
  audioAssets: Record<string, SceneAudioAsset>;
  settings: StudioAudioSettings;
  onApplyHookToSceneOne: (hookText: string) => void;
  onUpdateThumbnailImage: (dataUrl: string) => void;
}

export const ExportAndPolicyKit: React.FC<ExportAndPolicyKitProps> = ({
  project,
  audioAssets,
  settings,
  onApplyHookToSceneOne,
  onUpdateThumbnailImage,
}) => {
  const [selectedPart, setSelectedPart] = useState<'all' | 'test1' | number>('all');
  const [showSplitParts, setShowSplitParts] = useState(false);
  const [resolution, setResolution] = useState<ExportResolution>('1080p');
  const [capabilities, setCapabilities] = useState<ExportCapabilities>({
    cloudFfmpeg: true,
    maxResolution: '2160p',
  });
  const [qualityMode, setQualityMode] = useState<ExportQualityMode>('cloud_mp4');
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [showVideoPreview, setShowVideoPreview] = useState(false);
  const [downloadResult, setDownloadResult] = useState<{
    downloadUrl: string;
    serverDownloadUrl?: string;
    previewUrl: string;
    blob?: Blob;
    isObjectUrl: boolean;
    filename: string;
    ext: 'mp4' | 'webm';
    sizeMb: string;
    resolutionLabel: string;
  } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [appliedHookIdx, setAppliedHookIdx] = useState<number | null>(null);
  const [thumbBusy, setThumbBusy] = useState(false);
  const [thumbError, setThumbError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    fetchExportCapabilities().then((caps) => {
      if (!active) return;
      setCapabilities(caps);
      if (!caps.cloudFfmpeg) {
        setQualityMode(supportsWebCodecsMp4() ? 'browser_mp4' : 'safe_mobile');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const chapterParts = useMemo(() => {
    const chunkSize = 5;
    const parts: { label: string; startIdx: number; endIdx: number }[] = [];
    for (let i = 0; i < project.scenes.length; i += chunkSize) {
      const end = Math.min(project.scenes.length - 1, i + chunkSize - 1);
      parts.push({
        label: `Part ${parts.length + 1} (Scenes ${i + 1}–${end + 1})`,
        startIdx: i,
        endIdx: end,
      });
    }
    return parts;
  }, [project.scenes.length]);

  const activeRange =
    selectedPart === 'test1'
      ? { startIdx: 0, endIdx: 0 }
      : selectedPart === 'all'
        ? { startIdx: 0, endIdx: Math.max(0, project.scenes.length - 1) }
        : chapterParts[selectedPart] || {
            startIdx: 0,
            endIdx: Math.max(0, project.scenes.length - 1),
          };

  const estimatedDuration = project.scenes
    .slice(activeRange.startIdx, activeRange.endIdx + 1)
    .reduce((acc, s) => {
      const a = audioAssets[s.id];
      return acc + (a && a.durationSec > 0.4 ? a.durationSec + 0.45 : s.durationSec);
    }, 0);

  const outdatedVoiceScenes = project.scenes
    .slice(activeRange.startIdx, activeRange.endIdx + 1)
    .map((s, i) => ({ scene: s, number: activeRange.startIdx + i + 1 }))
    .filter(({ scene }) => isAiVoiceOutdated(scene.narration, audioAssets[scene.id]));

  const outputDims = getCanvasDimensions(project.aspectRatio, resolution);

  const handleStartExport = async () => {
    setExportError(null);
    setSaveNotice(null);
    setLinkCopied(false);
    setShowVideoPreview(false);
    if (downloadResult?.isObjectUrl) {
      URL.revokeObjectURL(downloadResult.downloadUrl);
    }
    setDownloadResult(null);

    const safeSlug =
      project.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 40) || 'varnan-explainer';
    const partSuffix =
      selectedPart === 'all'
        ? ''
        : selectedPart === 'test1'
          ? '-scene1'
          : `-part${selectedPart + 1}`;
    const targetMp4Name = `${safeSlug}-${resolution}${partSuffix}.mp4`;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await exportProjectVideo({
        project,
        sceneRange: activeRange,
        audioAssets,
        settings,
        qualityMode,
        resolution,
        downloadFilename: targetMp4Name,
        onProgress: setProgress,
        abortSignal: controller.signal,
      });

      const filename =
        result.ext === 'mp4'
          ? targetMp4Name
          : targetMp4Name.replace(/\.mp4$/i, `.${result.ext}`);
      const sizeMb =
        result.sizeBytes > 0
          ? (result.sizeBytes / (1024 * 1024)).toFixed(2)
          : 'Ready';

      setDownloadResult({
        downloadUrl: result.downloadUrl,
        serverDownloadUrl: result.serverDownloadUrl,
        previewUrl: result.previewUrl,
        blob: result.blob,
        isObjectUrl: result.isObjectUrl,
        filename,
        ext: result.ext,
        sizeMb,
        resolutionLabel: `${outputDims.width}×${outputDims.height}`,
      });
      setProgress(null);

      // Auto-trigger download on desktop browsers; mobile users can use Save / Share / Direct Link below
      try {
        const a = document.createElement('a');
        a.href = result.downloadUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } catch {
        // Explicit Save / Share buttons remain visible below
      }
    } catch (err) {
      setProgress(null);
      if (err instanceof Error && err.message === 'Export cancelled.') {
        setExportError('Export cancelled.');
      } else {
        setExportError(err instanceof Error ? err.message : 'Video export failed.');
      }
    } finally {
      abortRef.current = null;
    }
  };

  const handleSaveVideoFile = async () => {
    if (!downloadResult) return;
    setSaveNotice(null);
    const mimeType = downloadResult.ext === 'mp4' ? 'video/mp4' : 'video/webm';

    const winWithPicker = window as unknown as {
      showSaveFilePicker?: (options: {
        suggestedName?: string;
        types?: { description?: string; accept: Record<string, string[]> }[];
      }) => Promise<{
        createWritable: () => Promise<{
          write: (data: Blob) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    if (typeof winWithPicker.showSaveFilePicker === 'function') {
      try {
        const fileHandle = await winWithPicker.showSaveFilePicker({
          suggestedName: downloadResult.filename,
          types: [
            {
              description: 'Video File',
              accept: { [mimeType]: [`.${downloadResult.ext}`] },
            },
          ],
        });
        const fileBlob =
          downloadResult.blob || (await (await fetch(downloadResult.downloadUrl)).blob());
        const writable = await fileHandle.createWritable();
        await writable.write(fileBlob);
        await writable.close();
        setSaveNotice(`Saved "${downloadResult.filename}" to your device.`);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        // Embedded iframes may restrict File System Access API; fall through to anchor download
      }
    }

    try {
      const a = document.createElement('a');
      a.href = downloadResult.downloadUrl;
      a.download = downloadResult.filename;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (downloadResult.serverDownloadUrl) {
        setSaveNotice(
          'Download started. If your phone browser blocks in-frame saves, tap "Share to Phone" or "Open Direct Link".'
        );
      }
    } catch {
      setSaveNotice('Tap "Share to Phone" or "Open Direct Link" to save directly on mobile.');
    }
  };

  const handleShareToPhone = async () => {
    if (!downloadResult?.blob) return;
    setSaveNotice(null);
    const mimeType = downloadResult.ext === 'mp4' ? 'video/mp4' : 'video/webm';
    const videoFile = new File([downloadResult.blob], downloadResult.filename, {
      type: mimeType,
    });

    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      setSaveNotice('Share sheet unavailable in this browser. Tap "Open Direct Link".');
      return;
    }

    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [videoFile] })) {
      setSaveNotice('This browser blocked file sharing. Tap "Open Direct Link" to download.');
      return;
    }

    try {
      await navigator.share({
        files: [videoFile],
        title: downloadResult.filename,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setSaveNotice(
        'In-frame share blocked by browser. Tap "Open Direct Link" to save in a clean tab.'
      );
    }
  };

  const handleCopyDownloadLink = async () => {
    const rawUrl = downloadResult?.serverDownloadUrl;
    if (!rawUrl) return;
    const absUrl = rawUrl.startsWith('http') ? rawUrl : `${window.location.origin}${rawUrl}`;
    try {
      await navigator.clipboard.writeText(absUrl);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2200);
    } catch {
      setSaveNotice(`Direct link: ${absUrl}`);
    }
  };

  const handleGenerateCloudflareThumb = async () => {
    setThumbError(null);
    setThumbBusy(true);
    try {
      const res = await fetch('/api/media/generate-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: `${project.thumbnail.visualConcept}, YouTube documentary thumbnail background, dramatic studio contrast, dark atmospheric tones`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not generate thumbnail.');
      onUpdateThumbnailImage(data.dataUrl);
    } catch (err) {
      setThumbError(err instanceof Error ? err.message : 'Thumbnail generation failed.');
    } finally {
      setThumbBusy(false);
    }
  };

  const handleDownloadThumbnailPng = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#13161C';
    ctx.fillRect(0, 0, 1280, 720);

    if (project.thumbnail.imageDataUrl) {
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const r = Math.max(1280 / img.width, 720 / img.height);
          const w = img.width * r;
          const h = img.height * r;
          ctx.drawImage(img, (1280 - w) / 2, (720 - h) / 2, w, h);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = project.thumbnail.imageDataUrl!;
      });
    }

    // Contrast scrim for crisp typography
    const grad = ctx.createLinearGradient(0, 0, 1280, 0);
    grad.addColorStop(0, 'rgba(15, 17, 23, 0.92)');
    grad.addColorStop(0.6, 'rgba(15, 17, 23, 0.65)');
    grad.addColorStop(1, 'rgba(15, 17, 23, 0.25)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1280, 720);

    ctx.fillStyle = '#F59E0B';
    ctx.font = '700 32px "JetBrains Mono", monospace';
    ctx.fillText(project.thumbnail.subText.toUpperCase(), 76, 160);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 84px "Fraunces", Georgia, serif';
    const words = project.thumbnail.headlineText.split(/\s+/);
    let line = '';
    let y = 290;
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > 860) {
        ctx.fillText(line, 76, y);
        y += 96;
        line = w;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, 76, y);

    ctx.fillStyle = '#E4E4E7';
    ctx.font = '600 28px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      project.niche === 'political' ? 'FACT-CHECKED EXPLAINER' : 'CONCEPT SIMPLIFIED',
      76,
      620
    );

    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = 'youtube-thumbnail.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const photoCredits = useMemo(
    () =>
      project.scenes
        .map((sc, i) => ({ sc, i }))
        .filter(({ sc }) => sc.imageDataUrl && sc.imageCredit?.startsWith('Photo:'))
        .map(({ sc, i }) => ({
          scene: i + 1,
          credit: sc.imageCredit as string,
          url: sc.imageSourceUrl,
        })),
    [project.scenes]
  );
  const creditsText = photoCredits
    .map((c) => `Scene ${c.scene} - ${c.credit}${c.url ? ` (${c.url})` : ''}`)
    .join('\n');
  const [creditsCopied, setCreditsCopied] = useState(false);
  const copyCredits = async () => {
    try {
      await navigator.clipboard.writeText(creditsText);
      setCreditsCopied(true);
      setTimeout(() => setCreditsCopied(false), 2000);
    } catch {
      setCreditsCopied(false);
    }
  };

  const voicedCount = project.scenes.filter((s) => Boolean(audioAssets[s.id])).length;

  const diversityMetrics = useMemo(() => {
    const uniqueLayouts = new Set(project.scenes.map((s) => s.visualType)).size;
    const photoBackedCount = project.scenes.filter((s) => Boolean(s.imageDataUrl)).length;
    const hasConsecutiveRepeat = project.scenes.some(
      (s, i) => i > 0 && project.scenes[i - 1].visualType === s.visualType
    );
    return {
      uniqueLayouts,
      photoBackedCount,
      hasConsecutiveRepeat,
      themeName: project.visualTheme || 'obsidian',
    };
  }, [project.scenes, project.visualTheme]);

  const resolutionChoices: { id: ExportResolution; label: string; tag: string; fps: string }[] = [
    { id: '720p', label: '720p HD', tag: 'Fastest', fps: '24 fps' },
    { id: '1080p', label: '1080p Full HD', tag: 'Recommended', fps: '24 fps' },
    { id: '2160p', label: '2160p 4K', tag: 'Ultra Crisp', fps: '24 fps' },
  ];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left: 1-Click High-Quality Video Export */}
      <div className="flex flex-col gap-5 lg:col-span-7">
        <div className="rounded-xl border border-zinc-200/90 bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200/70 pb-4">
            <div>
              <p className="text-xs font-medium text-accent">
                1-Click Full Video MP4 Renderer
              </p>
              <h2 className="font-editorial mt-1 text-2xl font-semibold text-zinc-900">
                Render & Download Video
              </h2>
            </div>
            <span className="font-mono-nums text-xs text-zinc-500">
              {project.aspectRatio} · {voicedCount}/{project.scenes.length} scenes voiced
            </span>
          </div>

          {/* Video Quality / Resolution Selector */}
          <div className="mt-4">
            <label className="mb-2 block text-xs font-semibold text-zinc-800">
              Video Resolution
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {resolutionChoices.map((rc) => {
                const dims = getCanvasDimensions(project.aspectRatio, rc.id);
                const selected = resolution === rc.id;
                return (
                  <button
                    key={rc.id}
                    type="button"
                    disabled={Boolean(progress)}
                    onClick={() => setResolution(rc.id)}
                    className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      selected
                        ? 'border-accent bg-selected'
                        : 'border-zinc-200 bg-panel hover:bg-zinc-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold text-zinc-900">{rc.label}</span>
                      <span
                        className={`text-[10px] font-semibold ${
                          selected ? 'text-accent' : 'text-zinc-500'
                        }`}
                      >
                        {rc.tag}
                      </span>
                    </div>
                    <p className="font-mono-nums mt-0.5 text-[11px] text-zinc-600">
                      {dims.width}×{dims.height} · {rc.fps}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Engine Mode Selector */}
          <div className="mt-4">
            <label className="mb-2 block text-xs font-semibold text-zinc-800">
              Render Engine
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={Boolean(progress) || !capabilities.cloudFfmpeg}
                onClick={() => setQualityMode('cloud_mp4')}
                className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors disabled:opacity-50 ${
                  qualityMode === 'cloud_mp4'
                    ? 'border-accent bg-selected'
                    : 'border-zinc-200 bg-panel hover:bg-zinc-100'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                  <Cloud className="h-3.5 w-3.5 text-accent" />
                  Cloud Server MP4 (Zero Crash)
                </div>
                <p className="mt-0.5 text-[11px] text-zinc-600">
                  Server FFmpeg H.264/AAC · 0% phone RAM · Safe for full 1080p & 4K
                </p>
              </button>

              <button
                type="button"
                disabled={Boolean(progress) || !supportsWebCodecsMp4()}
                onClick={() => setQualityMode('browser_mp4')}
                className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors disabled:opacity-50 ${
                  qualityMode === 'browser_mp4'
                    ? 'border-accent bg-selected'
                    : 'border-zinc-200 bg-panel hover:bg-zinc-100'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                  <Cpu className="h-3.5 w-3.5 text-accent" />
                  Browser GPU MP4 (Fast Hardware)
                </div>
                <p className="mt-0.5 text-[11px] text-zinc-600">
                  Uses device hardware encoder + disk stream · Auto-falls back if busy
                </p>
              </button>
            </div>
          </div>

          {/* Primary 1-Click Full Video Summary & Action */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-panel p-4">
            <div>
              <p className="text-xs font-semibold text-zinc-900">
                {selectedPart === 'all'
                  ? `Full Video (${project.scenes.length} Scenes · Single MP4)`
                  : selectedPart === 'test1'
                    ? 'Quick Preview Clip (Scene 1 Only)'
                    : chapterParts[selectedPart]?.label || `Part ${selectedPart + 1}`}
              </p>
              <p className="font-mono-nums mt-0.5 text-xs text-zinc-500">
                {outputDims.width}×{outputDims.height} MP4 · ~{estimatedDuration.toFixed(1)}s ·{' '}
                {qualityMode === 'cloud_mp4' ? 'Cloud FFmpeg' : 'Browser GPU'}
              </p>
            </div>

            {progress ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 whitespace-nowrap shrink-0"
              >
                <XCircle className="h-4 w-4" />
                Cancel Render
              </button>
            ) : downloadResult ? (
              <button
                type="button"
                onClick={handleStartExport}
                className="flex items-center gap-2 rounded-lg border border-zinc-300 bg-white px-4 py-2 text-xs font-semibold text-zinc-800 transition-colors hover:bg-zinc-50 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {selectedPart === 'all' ? `Re-Render ${resolution} MP4` : 'Re-Render Clip'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartExport}
                className="flex items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover whitespace-nowrap shrink-0"
              >
                <Film className="h-4 w-4" />
                {selectedPart === 'all' ? `Render ${resolution} MP4` : 'Render Selected Clip'}
              </button>
            )}
          </div>

          {/* Optional Single-Scene Test / Split Parts Toggle */}
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowSplitParts((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-800"
            >
              {showSplitParts ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              {selectedPart === 'all'
                ? 'Optional: Export Scene 1 Test or Split Chapters'
                : 'Change Export Scope (Currently Partial)'}
            </button>

            {showSplitParts && (
              <div className="mt-2.5 flex flex-wrap gap-2 rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3">
                <button
                  type="button"
                  disabled={Boolean(progress)}
                  onClick={() => setSelectedPart('all')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedPart === 'all'
                      ? 'border-accent bg-selected text-accent'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100'
                  }`}
                >
                  Full Video ({project.scenes.length} Scenes)
                </button>

                <button
                  type="button"
                  disabled={Boolean(progress)}
                  onClick={() => setSelectedPart('test1')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedPart === 'test1'
                      ? 'border-accent bg-selected text-accent'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100'
                  }`}
                >
                  Quick Test (Scene 1)
                </button>

                {chapterParts.length > 1 &&
                  chapterParts.map((part, idx) => (
                    <button
                      key={part.label}
                      type="button"
                      disabled={Boolean(progress)}
                      onClick={() => setSelectedPart(idx)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        selectedPart === idx
                          ? 'border-accent bg-selected text-accent'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100'
                      }`}
                    >
                      {part.label}
                    </button>
                  ))}
              </div>
            )}
          </div>

          {outdatedVoiceScenes.length > 0 && !progress && (
            <p
              role="status"
              className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium leading-relaxed text-amber-800"
            >
              AI voice is outdated for scene{outdatedVoiceScenes.length > 1 ? 's' : ''}{' '}
              {outdatedVoiceScenes.map((o) => o.number).join(', ')}: the narration text changed after the
              voice was made. Rendering now will use the old voice. Open Studio and tap “Update Voice” first
              if you want them to match.
            </p>
          )}

          {progress && (
            <div className="mt-4 rounded-lg border border-zinc-200 bg-white p-4">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-zinc-800">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                  <span>
                    {progress.detail
                      ? progress.detail
                      : progress.phase === 'preparing'
                        ? 'Preparing scene media...'
                        : progress.phase === 'mixing_audio'
                          ? 'Mastering Voice, SFX & Ambient BGM...'
                          : progress.phase === 'uploading'
                            ? 'Sending compressed audio to cloud renderer...'
                            : progress.phase === 'finalizing'
                              ? 'Finalizing FastStart MP4...'
                              : `Rendering ${resolution} Frame ${progress.currentFrame} of ${progress.totalFrames}`}
                    {typeof progress.etaSec === 'number' && progress.etaSec > 0
                      ? ` · ~${progress.etaSec}s left`
                      : ''}
                  </span>
                </span>
                <span className="font-mono-nums shrink-0 font-semibold text-accent">
                  {progress.percent}%
                </span>
              </div>
              <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full bg-accent transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}

          {exportError && (
            <p className="mt-3 text-xs font-medium text-red-600">{exportError}</p>
          )}

          {downloadResult && (
            <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex items-start gap-2 text-xs font-semibold text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <span className="min-w-0 break-words">
                  Ready: <span className="break-all">{downloadResult.filename}</span> ·{' '}
                  {downloadResult.resolutionLabel} (
                  {downloadResult.sizeMb === 'Ready' ? 'MP4 Ready' : `${downloadResult.sizeMb} MB`})
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveVideoFile}
                  className="flex items-center gap-1.5 rounded-lg btn-action px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  Save Video
                </button>

                {downloadResult.blob &&
                  typeof navigator !== 'undefined' &&
                  typeof navigator.share === 'function' && (
                    <button
                      type="button"
                      onClick={handleShareToPhone}
                      className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 whitespace-nowrap shrink-0"
                    >
                      <Share2 className="h-3.5 w-3.5 text-emerald-700" />
                      Share / Save to Phone
                    </button>
                  )}

                {downloadResult.serverDownloadUrl && (
                  <a
                    href={downloadResult.serverDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-zinc-600" />
                    Open Direct Link
                  </a>
                )}

                {downloadResult.serverDownloadUrl && (
                  <button
                    type="button"
                    onClick={handleCopyDownloadLink}
                    className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
                  >
                    {linkCopied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-zinc-600" />
                    )}
                    {linkCopied ? 'Copied' : 'Copy Link'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowVideoPreview((v) => !v)}
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
                >
                  {showVideoPreview ? 'Hide Player' : 'Preview File'}
                </button>
              </div>

              {saveNotice && (
                <p className="mt-2.5 break-all text-[11px] font-medium leading-relaxed text-emerald-900">
                  {saveNotice}
                </p>
              )}

              {showVideoPreview && (
                <video
                  src={downloadResult.previewUrl}
                  controls
                  playsInline
                  className="mt-3 max-h-[300px] w-full rounded-lg bg-black"
                />
              )}
            </div>
          )}
        </div>

        {/* 3 Viral Hooks Switcher */}
        <div className="rounded-xl border border-zinc-200/90 bg-white p-6">
          <div className="flex items-center gap-2 border-b border-zinc-200/70 pb-3">
            <Sparkles className="h-4 w-4 text-accent" />
            <h3 className="text-sm font-semibold text-zinc-900">
              High-Retention Opening Hooks (First 5 Seconds)
            </h3>
          </div>
          <div className="mt-4 flex flex-col gap-3">
            {project.viralHooks.map((hook, i) => (
              <div
                key={hook.angle}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200/80 bg-panel p-3.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-accent">{hook.angle}</p>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-800">{hook.text}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onApplyHookToSceneOne(hook.text);
                    setAppliedHookIdx(i);
                  }}
                  className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
                >
                  {appliedHookIdx === i ? 'Applied to Scene 1' : 'Use in Scene 1'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right: Downloadable Thumbnail Studio & YouTube Policy Checklist */}
      <div className="flex flex-col gap-5 lg:col-span-5">
        <div className="rounded-xl border border-zinc-200/90 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-zinc-500">CTR & Packaging</p>
              <h3 className="font-editorial mt-0.5 text-xl font-semibold text-zinc-900">
                Thumbnail Studio
              </h3>
            </div>
            <button
              type="button"
              onClick={handleDownloadThumbnailPng}
              className="flex items-center gap-1.5 rounded-lg btn-action px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Save PNG
            </button>
          </div>

          <div
            className="relative mt-4 flex aspect-video flex-col justify-between overflow-hidden rounded-xl bg-[#13161C] p-5 text-white"
            style={
              project.thumbnail.imageDataUrl
                ? {
                    backgroundImage: `linear-gradient(to right, rgba(15,17,23,0.92), rgba(15,17,23,0.45)), url(${project.thumbnail.imageDataUrl})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }
                : undefined
            }
          >
            <span className="font-mono-nums text-[11px] text-amber-400">
              {project.thumbnail.subText}
            </span>
            <p className="font-editorial text-2xl leading-tight font-bold tracking-tight sm:text-3xl">
              {project.thumbnail.headlineText}
            </p>
            <span className="text-[11px] text-zinc-300">
              {project.niche === 'political' ? 'Neutral Fact Breakdown' : 'Concept Simplified'}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={thumbBusy}
              onClick={handleGenerateCloudflareThumb}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-panel px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50"
            >
              {thumbBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5 text-accent" />
              )}
              Cloudflare AI Background
            </button>

            <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 bg-panel px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100">
              <ImagePlus className="h-3.5 w-3.5 text-accent" />
              Upload BG
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === 'string') {
                      onUpdateThumbnailImage(reader.result);
                    }
                  };
                  reader.readAsDataURL(file);
                }}
              />
            </label>
          </div>

          {thumbError && (
            <p className="mt-2 text-xs font-medium text-red-600">{thumbError}</p>
          )}

          <dl className="mt-4 flex flex-col gap-3 text-xs">
            <div className="border-b border-zinc-200/70 pb-2.5">
              <dt className="font-semibold text-zinc-800">Visual Composition</dt>
              <dd className="mt-1 leading-relaxed text-zinc-600">
                {project.thumbnail.visualConcept}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-zinc-800">Color & Contrast Tip</dt>
              <dd className="mt-1 leading-relaxed text-zinc-600">
                {project.thumbnail.colorTip}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-xl border border-zinc-200/90 bg-white p-6">
          <div className="flex items-center gap-2 border-b border-zinc-200/70 pb-3">
            <ShieldCheck className="h-4 w-4 text-accent" />
            <h3 className="text-sm font-semibold text-zinc-900">
              YouTube Policy & Monetization Check
            </h3>
          </div>

          <dl className="mt-4 flex flex-col gap-3 text-xs">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200/60 pb-2">
              <dt className="text-zinc-600">Recommended Category</dt>
              <dd className="font-semibold text-zinc-900">
                {project.policyGuide.recommendedCategory}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200/60 pb-2">
              <dt className="text-zinc-600">Altered / Synthetic Label</dt>
              <dd className="font-semibold text-zinc-900">
                {project.policyGuide.disclosureRecommended
                  ? 'Tick Disclosure in Studio'
                  : 'Not Required (2D Graphics)'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200/60 pb-2">
              <dt className="text-zinc-600">Visual Variety (Anti-Template)</dt>
              <dd className="font-mono-nums font-semibold text-zinc-900">
                {diversityMetrics.uniqueLayouts} layouts · {diversityMetrics.photoBackedCount} real photos
              </dd>
            </div>
          </dl>

          {diversityMetrics.hasConsecutiveRepeat && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
              Tip: Two back-to-back scenes share the same layout. Switch one in Studio → Visual for higher retention & template safety.
            </p>
          )}

          <ul className="mt-4 flex flex-col gap-2.5 text-xs leading-relaxed text-zinc-600">
            {project.policyGuide.monetizationSafetyNotes.map((note, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>

        {photoCredits.length > 0 && (
          <div className="rounded-xl border border-zinc-200/90 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zinc-900">
                Photo credits for your description
              </h3>
              <button
                type="button"
                onClick={copyCredits}
                className="flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
              >
                <Copy className="h-3 w-3" />
                {creditsCopied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-zinc-500">
              Wikimedia Commons & Openverse CC photos need credit. Paste this in your video description.
            </p>
            <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-panel p-3 text-[11px] leading-relaxed text-zinc-700">
              {creditsText}
            </pre>
          </div>
        )}
        {project.researchBrief && (
          <div className="rounded-xl border border-zinc-200/90 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zinc-900">
                Live Research Brief {project.researchBrief.sources.length > 0 ? `(${project.researchBrief.sources.length} Sources)` : ''}
              </h3>
              {project.researchBrief.researchedAt && (
                <span className="font-mono-nums text-[11px] text-zinc-500">
                  {project.researchBrief.researchedAt.slice(0, 10)}
                </span>
              )}
            </div>
            {project.researchBrief.sources.length > 0 ? (
              <>
                <p className="mt-1 text-[11px] text-zinc-500">
                  Facts grounded from live news, Wikipedia & web search before scripting.
                </p>
                <ul className="mt-3 flex flex-col gap-2 text-xs text-zinc-700">
                  {project.researchBrief.sources.map((src, i) => (
                    <li key={i} className="rounded-lg bg-panel px-3 py-2">
                      <span className="font-semibold text-accent">{src.source}: </span>
                      <span>{src.title}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
                Live news and Wikipedia returned 0 direct matches for “{project.researchBrief.query}”. Verify recent dates manually before publishing.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

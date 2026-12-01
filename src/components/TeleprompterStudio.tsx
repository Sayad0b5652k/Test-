import { saveCustomBgm } from '../audio/audioStore';
import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Play,
  Sliders,
  Square,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import {
  SceneAudioAsset,
  StoryboardProject,
  StudioAudioSettings,
} from '../types/studio';
import {
  ActiveMicSession,
  decodeBlobAudio,
  getSharedAudioContext,
  processVoiceBuffer,
  startMicRecording,
} from '../audio/voiceStudio';

interface TeleprompterStudioProps {
  project: StoryboardProject;
  selectedSceneIndex: number;
  onSelectSceneIndex: (idx: number) => void;
  audioAssets: Record<string, SceneAudioAsset>;
  onSaveAudioAsset: (sceneId: string, asset: SceneAudioAsset) => void;
  settings: StudioAudioSettings;
  onUpdateSettings: (patch: Partial<StudioAudioSettings>) => void;
  onReprocessAllVoices: (nextSettings: StudioAudioSettings) => Promise<void>;
}

export const TeleprompterStudio: React.FC<TeleprompterStudioProps> = ({
  project,
  selectedSceneIndex,
  onSelectSceneIndex,
  audioAssets,
  onSaveAudioAsset,
  settings,
  onUpdateSettings,
  onReprocessAllVoices,
}) => {
  const scene = project.scenes[selectedSceneIndex] || project.scenes[0];
  const [isRecording, setIsRecording] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [recSeconds, setRecSeconds] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [playRawCompare, setPlayRawCompare] = useState(false);

  const micSessionRef = useRef<ActiveMicSession | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const playbackNodeRef = useRef<AudioBufferSourceNode | null>(null);

  useEffect(() => {
    return () => {
      if (meterTimerRef.current) window.clearInterval(meterTimerRef.current);
      micSessionRef.current?.cancel();
      try {
        playbackNodeRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  if (!scene) return null;
  const currentAsset = audioAssets[scene.id];

  const handleToggleRecord = async () => {
    setErrorMsg(null);
    if (!isRecording) {
      try {
        const session = await startMicRecording();
        micSessionRef.current = session;
        setIsRecording(true);
        setRecSeconds(0);
        const startTs = performance.now();

        meterTimerRef.current = window.setInterval(() => {
          setMicLevel(session.getLevel());
          setRecSeconds((performance.now() - startTs) / 1000);
        }, 60);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Microphone permission denied. Please allow mic access in browser settings.'
        );
      }
    } else {
      if (meterTimerRef.current) {
        window.clearInterval(meterTimerRef.current);
        meterTimerRef.current = null;
      }
      setIsRecording(false);
      setMicLevel(0);
      if (!micSessionRef.current) return;

      setProcessing(true);
      try {
        const blob = await micSessionRef.current.stop();
        micSessionRef.current = null;
        const rawBuf = await decodeBlobAudio(blob);
        const enhancedBuf = await processVoiceBuffer(rawBuf, {
          enhanceEnabled: settings.voiceEnhanceEnabled,
          trimSilence: settings.trimSilence,
          pace: settings.speechPace,
        });

        onSaveAudioAsset(scene.id, {
          sceneId: scene.id,
          source: 'mic_recorded',
          rawBuffer: rawBuf,
          enhancedBuffer: enhancedBuf,
          durationSec: enhancedBuf.duration,
          enhancedApplied: settings.voiceEnhanceEnabled,
          sourceBlob: blob,
          narrationAtGeneration: scene.narration,
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to process recorded voice.');
      } finally {
        setProcessing(false);
      }
    }
  };

  const handleUploadSceneAudio = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setProcessing(true);
    try {
      const rawBuf = await decodeBlobAudio(file);
      const enhancedBuf = await processVoiceBuffer(rawBuf, {
        enhanceEnabled: settings.voiceEnhanceEnabled,
        trimSilence: settings.trimSilence,
        pace: settings.speechPace,
      });
      onSaveAudioAsset(scene.id, {
        sceneId: scene.id,
        source: 'uploaded',
        rawBuffer: rawBuf,
        enhancedBuffer: enhancedBuf,
        durationSec: enhancedBuf.duration,
        enhancedApplied: settings.voiceEnhanceEnabled,
        sourceBlob: file,
        narrationAtGeneration: scene.narration,
      });
    } catch {
      setErrorMsg('Could not decode this audio file. Try MP3, WAV, or M4A.');
    } finally {
      setProcessing(false);
    }
  };

  const playTestAudio = async (useRaw: boolean) => {
    if (!currentAsset) return;
    const buf = useRaw
      ? currentAsset.rawBuffer || currentAsset.enhancedBuffer
      : currentAsset.enhancedBuffer || currentAsset.rawBuffer;
    if (!buf) return;

    const ctx = getSharedAudioContext();
    if (ctx.state === 'suspended') await ctx.resume();
    try {
      playbackNodeRef.current?.stop();
    } catch {
      // ignore
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
    playbackNodeRef.current = src;
  };

  const handleSettingAndReprocess = async (patch: Partial<StudioAudioSettings>) => {
    const next = { ...settings, ...patch };
    onUpdateSettings(patch);
    setProcessing(true);
    try {
      await onReprocessAllVoices(next);
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left: Teleprompter Script Deck */}
      <div className="flex flex-col gap-4 lg:col-span-8">
        <div className="rounded-xl border border-zinc-200/90 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/70 pb-4">
            <div>
              <p className="text-xs font-medium text-zinc-500">
                Scene {selectedSceneIndex + 1} of {project.scenes.length} · {scene.chapterTitle}
              </p>
              <h2 className="font-editorial mt-1 text-2xl font-semibold text-zinc-900">
                Teleprompter & Voice Enhancer
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectSceneIndex(Math.max(0, selectedSceneIndex - 1))}
                disabled={selectedSceneIndex === 0 || isRecording}
                className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Prev Scene
              </button>
              <button
                type="button"
                onClick={() =>
                  onSelectSceneIndex(Math.min(project.scenes.length - 1, selectedSceneIndex + 1))
                }
                disabled={selectedSceneIndex >= project.scenes.length - 1 || isRecording}
                className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Next Scene
              </button>
            </div>
          </div>

          {/* Delivery Cue */}
          {scene.deliveryCue && (
            <div className="mt-4 flex items-center gap-2 text-xs text-[#1E3A8A]">
              <Wand2 className="h-3.5 w-3.5 shrink-0" />
              <span>Delivery cue: {scene.deliveryCue}</span>
            </div>
          )}

          {/* Large Readable Teleprompter Script */}
          <div className="mt-4 rounded-xl bg-[#FAF8F5] p-6 sm:p-8">
            <p className="font-editorial text-2xl leading-relaxed font-medium text-zinc-900 sm:text-3xl sm:leading-relaxed">
              {scene.narration}
            </p>
            {scene.onScreenKeywords.length > 0 && (
              <p className="mt-5 text-xs text-zinc-500">
                Screen highlights: {scene.onScreenKeywords.join(' · ')}
              </p>
            )}
          </div>

          {/* Live Mic Meter & Record Controls */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/70 pt-5">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleToggleRecord}
                disabled={processing}
                className={`flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 ${
                  isRecording
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#1E3A8A] hover:bg-[#172E6E]'
                }`}
              >
                {isRecording ? (
                  <>
                    <Square className="h-4 w-4 fill-current" />
                    Stop Recording ({recSeconds.toFixed(1)}s)
                  </>
                ) : (
                  <>
                    <Mic className="h-4 w-4" />
                    {currentAsset ? 'Re-Record Scene' : 'Record This Scene'}
                  </>
                )}
              </button>

              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0">
                <Upload className="h-3.5 w-3.5" />
                Upload Audio
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => handleUploadSceneAudio(e.target.files?.[0])}
                />
              </label>
            </div>

            {/* Audio Level Bar */}
            <div className="flex items-center gap-3">
              <div className="h-2.5 w-32 overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full bg-[#1E3A8A] transition-all duration-75"
                  style={{ width: `${Math.round(micLevel * 100)}%` }}
                />
              </div>
              <span className="font-mono-nums text-xs text-zinc-500">
                {processing ? 'Mastering...' : currentAsset ? `${currentAsset.durationSec.toFixed(1)}s saved` : 'Ready'}
              </span>
            </div>
          </div>

          {errorMsg && (
            <p className="mt-3 text-xs font-medium text-red-600">{errorMsg}</p>
          )}

          {/* Before / After Comparison Player */}
          {currentAsset && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#F2EFE9] px-4 py-3">
              <div className="flex items-center gap-2 text-xs text-zinc-700">
                <Volume2 className="h-4 w-4 text-[#1E3A8A]" />
                <span>
                  Compare voice quality:{' '}
                  <strong className="font-semibold">
                    {playRawCompare ? 'Original Mic' : 'Studio Enhanced'}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPlayRawCompare(true);
                    playTestAudio(true);
                  }}
                  className="flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                >
                  <Play className="h-3 w-3" />
                  Play Raw
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlayRawCompare(false);
                    playTestAudio(false);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                >
                  <Play className="h-3 w-3" />
                  Play Studio Master
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Scene Strip for quick teleprompter navigation */}
        <div className="rounded-xl border border-zinc-200/90 bg-white p-4">
          <p className="mb-3 text-xs font-semibold text-zinc-600">Scene Recording Status</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
            {project.scenes.map((sc, i) => {
              const hasAudio = Boolean(audioAssets[sc.id]);
              const active = i === selectedSceneIndex;
              return (
                <button
                  key={sc.id}
                  type="button"
                  disabled={isRecording}
                  onClick={() => onSelectSceneIndex(i)}
                  className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-[#1E3A8A] bg-[#EEF2FF]'
                      : 'border-zinc-200 bg-[#FAF8F5] hover:bg-zinc-100'
                  }`}
                >
                  <span className="font-mono-nums text-[11px] text-zinc-500">
                    {String(i + 1).padStart(2, '0')} · {hasAudio ? 'Ready' : 'Pending'}
                  </span>
                  <span className="mt-0.5 w-full truncate text-xs font-semibold text-zinc-900">
                    {sc.chapterTitle}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Right: Studio Voice Mastering & BGM Rack */}
      <div className="flex flex-col gap-4 lg:col-span-4">
        <div className="rounded-xl border border-zinc-200/90 bg-white p-5">
          <div className="flex items-center gap-2 border-b border-zinc-200/70 pb-3">
            <Sliders className="h-4 w-4 text-[#1E3A8A]" />
            <h3 className="text-sm font-semibold text-zinc-900">Broadcast Voice Mastering</h3>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-zinc-600">
            Applies noise cut (85 Hz), documentary warmth (+3.5 dB), vocal presence (+4.2 dB), and
            broadcast compression directly in your browser.
          </p>

          <div className="mt-4 flex flex-col gap-4">
            <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-zinc-800">
              <span>Studio Voice Enhancer</span>
              <input
                type="checkbox"
                checked={settings.voiceEnhanceEnabled}
                onChange={(e) =>
                  handleSettingAndReprocess({ voiceEnhanceEnabled: e.target.checked })
                }
                className="h-4 w-4 rounded accent-[#1E3A8A]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-zinc-800">
              <span>Auto-Trim Dead Silence</span>
              <input
                type="checkbox"
                checked={settings.trimSilence}
                onChange={(e) => handleSettingAndReprocess({ trimSilence: e.target.checked })}
                className="h-4 w-4 rounded accent-[#1E3A8A]"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-zinc-800">Delivery Pace</span>
                <span className="font-mono-nums text-zinc-600">
                  {settings.speechPace.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.95}
                max={1.2}
                step={0.02}
                value={settings.speechPace}
                onChange={(e) =>
                  handleSettingAndReprocess({ speechPace: Number(e.target.value) })
                }
                className="studio-slider w-full"
              />
              <span className="text-[11px] text-zinc-500">
                1.05x–1.10x creates crisp YouTube retention pacing.
              </span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200/90 bg-white p-5">
          <h3 className="text-sm font-semibold text-zinc-900">Music & Tactile SFX</h3>
          <div className="mt-3 flex flex-col gap-4">
            <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-zinc-800">
              <span>Ambient Documentary Bed</span>
              <input
                type="checkbox"
                checked={settings.ambientBedEnabled}
                onChange={(e) => onUpdateSettings({ ambientBedEnabled: e.target.checked })}
                className="h-4 w-4 rounded accent-[#1E3A8A]"
              />
            </label>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-700">Music Level (Auto-Ducked)</span>
                <span className="font-mono-nums text-zinc-600">
                  {Math.round(settings.ambientVolume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.35}
                step={0.02}
                value={settings.ambientVolume}
                onChange={(e) => onUpdateSettings({ ambientVolume: Number(e.target.value) })}
                className="studio-slider w-full"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-zinc-800">
              <span>Scene & Marker SFX</span>
              <input
                type="checkbox"
                checked={settings.sfxEnabled}
                onChange={(e) => onUpdateSettings({ sfxEnabled: e.target.checked })}
                className="h-4 w-4 rounded accent-[#1E3A8A]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-300 bg-[#FAF8F5] px-3 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100">
              <Upload className="h-3.5 w-3.5" />
              {settings.customBgmName ? `BGM: ${settings.customBgmName}` : 'Upload Custom BGM (MP3/WAV)'}
              <input
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const buf = await decodeBlobAudio(f);
                    void saveCustomBgm(f, f.name);
                    onUpdateSettings({
                      customBgmBuffer: buf,
                      customBgmName: f.name,
                      ambientBedEnabled: true,
                    });
                  } catch {
                    setErrorMsg('Could not decode uploaded BGM file.');
                  }
                }}
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
};

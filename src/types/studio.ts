export type VisualStyle = 'documentary' | 'whiteboard';
export type VisualThemePreset = 'obsidian' | 'broadsheet' | 'crimson_slate' | 'emerald_ink';
export type SceneBackdropMode = 'default' | 'photo_backdrop';
export type AspectRatio = '16:9' | '9:16';
export type ExportResolution = '720p' | '1080p' | '2160p';
export type VideoLengthPreset = 'short' | 'medium' | 'long';
export type ContentNiche = 'political' | 'study';
export type ScriptLanguage = 'hinglish' | 'hindi' | 'english';
export type InputMode = 'topic' | 'script' | 'architect';

export type SceneVisualType =
  | 'hook_title'
  | 'news_clipping'
  | 'split_dossier'
  | 'highlighter_quote'
  | 'bar_chart'
  | 'timeline'
  | 'comparison'
  | 'india_map'
  | 'flowchart'
  | 'vector_sketch';

export type VectorPresetId =
  | 'parliament'
  | 'scales'
  | 'ballot'
  | 'map_pin'
  | 'atom'
  | 'prism_ray'
  | 'brain'
  | 'chart_trend'
  | 'book'
  | 'globe'
  | 'megaphone'
  | 'shield';

export interface BarChartDatum {
  label: string;
  value: number;
  highlight?: boolean;
}

export interface TimelineEvent {
  year: string;
  label: string;
}

export interface IndiaMapHighlight {
  state: string;
  value?: string;
  color?: 'amber' | 'crimson' | 'blue' | 'emerald';
}

export interface IndiaMapPin {
  label: string;
  lon: number;
  lat: number;
  note?: string;
}

export interface FlowchartStep {
  step: string;
  detail?: string;
  badge?: string;
  tone?: 'neutral' | 'accent' | 'alert';
}

export type MediaSidePlacement = 'left' | 'right' | 'top' | 'bottom';

export interface SceneVisualData {
  // Composition variety (full-bleed backdrop photo behind maps, charts, quotes, comparisons, or cards)
  backdropMode?: SceneBackdropMode;
  backdropQuery?: string;
  backdropOpacity?: number;

  // Spatial photo & subtitle framing controls (-45..45%, 0.65..2.0 zoom, side placement)
  imageOffsetX?: number;
  imageOffsetY?: number;
  imageZoom?: number;
  mediaSide?: MediaSidePlacement;
  captionOffsetY?: number;

  // hook_title
  headline?: string;
  subheadline?: string;
  statNumber?: string;
  statLabel?: string;

  // highlighter_quote & news_clipping
  quote?: string;
  highlightPhrase?: string;
  attribution?: string;
  publicationName?: string;
  publicationDate?: string;

  // split_dossier & dual-image multi-beat points (supported across layouts)
  bulletPoints?: string[];
  imageQuery?: string;
  secondaryImageQuery?: string;

  // bar_chart
  chartTitle?: string;
  unit?: string;
  bars?: BarChartDatum[];

  // timeline
  timelineTitle?: string;
  events?: TimelineEvent[];

  // comparison
  leftTitle?: string;
  leftPoints?: string[];
  rightTitle?: string;
  rightPoints?: string[];
  comparisonVerdict?: string;

  // india_map
  mapTitle?: string;
  mapFocusRegion?: 'all' | 'north' | 'south' | 'west' | 'east' | 'northeast';
  highlightedStates?: IndiaMapHighlight[];
  mapPins?: IndiaMapPin[];

  // flowchart
  flowTitle?: string;
  flowSteps?: FlowchartStep[];

  // vector_sketch
  sketchTitle?: string;
  conceptTag?: string;
  vectorPreset?: VectorPresetId;
  customSvgPaths?: string[];
}

export interface StoryboardScene {
  id: string;
  sceneNumber: number;
  chapterTitle: string;
  durationSec: number;
  narration: string;
  deliveryCue?: string;
  onScreenKeywords: string[];
  sourceCitation?: string;
  visualType: SceneVisualType;
  visualData: SceneVisualData;
  /** Primary focal image (foreground card / primary photo / left comparison photo / map inset photo) */
  imageDataUrl?: string;
  imageCredit?: string;
  /** Page where the photo came from (Wikimedia Commons / Openverse / Pexels source link), for credits */
  imageSourceUrl?: string;
  /** Dedicated atmospheric backdrop image rendered subtly behind maps, charts, comparisons, quotes, or dossiers */
  backdropImageDataUrl?: string;
  backdropImageCredit?: string;
  backdropImageSourceUrl?: string;
  /** Optional second foreground image (e.g. comparison right-side subject or dual B-roll panel) */
  secondaryImageDataUrl?: string;
  secondaryImageCredit?: string;
  secondaryImageSourceUrl?: string;
}

export interface ViralHookOption {
  angle: string;
  text: string;
}

export interface ThumbnailBlueprint {
  headlineText: string;
  subText: string;
  visualConcept: string;
  colorTip: string;
  imageDataUrl?: string;
}

export interface PolicyComplianceGuide {
  disclosureRecommended: boolean;
  recommendedCategory: string;
  monetizationSafetyNotes: string[];
}

export interface StoryboardProject {
  id: string;
  title: string;
  topic: string;
  niche: ContentNiche;
  visualStyle: VisualStyle;
  visualTheme?: VisualThemePreset;
  aspectRatio: AspectRatio;
  language: ScriptLanguage;
  recommendedVoice?: TtsVoiceName;
  viralHooks: ViralHookOption[];
  thumbnail: ThumbnailBlueprint;
  policyGuide: PolicyComplianceGuide;
  scenes: StoryboardScene[];
  researchBrief?: {
    query: string;
    researchedAt?: string;
    status?: 'grounded' | 'no_hits';
    sources: { title: string; source: string }[];
  };
  createdAt: string;
}

export type TtsVoiceName =
  | 'hi-IN-MadhurNeural'
  | 'hi-IN-SwaraNeural'
  | 'en-IN-PrabhatNeural'
  | 'en-IN-NeerjaNeural'
  | 'Kore'
  | 'Charon'
  | 'Fenrir'
  | 'Puck'
  | 'Zephyr';

export interface SceneAudioAsset {
  sceneId: string;
  source: 'ai_tts' | 'mic_recorded' | 'uploaded';
  rawBuffer?: AudioBuffer;
  enhancedBuffer?: AudioBuffer;
  durationSec: number;
  voiceName?: TtsVoiceName;
  enhancedApplied: boolean;
  /** Original encoded audio (mp3/wav/webm). Kept so the voice can be saved and restored after a page reload. */
  sourceBlob?: Blob;
  /** Narration text this voice was made for. Used to detect an outdated AI voice after the text is edited. */
  narrationAtGeneration?: string;
}

export interface StudioAudioSettings {
  voiceEnhanceEnabled: boolean;
  trimSilence: boolean;
  speechPace: number; // 0.95 to 1.2
  ambientBedEnabled: boolean;
  ambientVolume: number; // 0 to 0.35
  sfxEnabled: boolean;
  sfxVolume: number; // 0 to 0.6
  showCaptions: boolean;
  showSourceTags: boolean;
  showHandInWhiteboard: boolean;
  customBgmBuffer?: AudioBuffer | null;
  customBgmName?: string;
}

export interface AiDirectorOperation {
  op: 'update_scene' | 'add_scene' | 'delete_scene' | 'update_project_style';
  sceneIndex?: number;
  summary?: string;
  fetchNewPhoto?: boolean;
  fetchBackdropPhoto?: boolean;
  fetchSecondaryPhoto?: boolean;
  generateAiImagePrompt?: string;
  generateBackdropAiPrompt?: string;
  generateSecondaryAiPrompt?: string;
  normalizedScene?: StoryboardScene;
  visualTheme?: VisualThemePreset;
  visualStyle?: VisualStyle;
  aspectRatio?: AspectRatio;
}

export interface AiDirectorChatResponse {
  assistantReply: string;
  operations: AiDirectorOperation[];
  researchedSources: { title: string; source: string }[];
}

export interface AiDirectorChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  summaries?: string[];
  sourcesCount?: number;
  editedSceneIds?: string[];
  error?: boolean;
}

export interface ScriptBlueprintScene {
  sceneNumber: number;
  chapterTitle: string;
  visualType: SceneVisualType;
  narration: string;
  bulletPoints: string[];
  imageQuery: string;
  backdropQuery?: string;
  secondaryImageQuery?: string;
  sourceCitation?: string;
}

export interface ScriptBlueprint {
  title: string;
  topic: string;
  recommendedVoice?: TtsVoiceName;
  scenes: ScriptBlueprintScene[];
}

export interface ArchitectChatResponse {
  assistantReply: string;
  blueprint: ScriptBlueprint | null;
  readyToBuild: boolean;
  shouldFinalizeBuild?: boolean;
  finalProject?: StoryboardProject;
  researchedSources: { title: string; source: string }[];
}

export interface AutoProduceOutlineScene {
  sceneNumber: number;
  chapterTitle: string;
  purpose: string;
  visualType: SceneVisualType;
  keyFactsToCover: string[];
  backdropQuery?: string;
  imageQuery: string;
  secondaryImageQuery?: string;
}

export interface AutoProduceSceneAudioPayload {
  audioBase64: string;
  mimeType: string;
  voiceName: TtsVoiceName;
}

export type AutoProduceStreamEvent =
  | {
      type: 'status';
      stage: 'research' | 'outline' | 'scene' | 'done';
      message: string;
      percent: number;
    }
  | {
      type: 'research_complete';
      sources: { title: string; source: string }[];
      summaryPreview: string;
    }
  | {
      type: 'outline_complete';
      projectShell: Omit<StoryboardProject, 'scenes'> & { totalScenes: number };
      outlineScenes: AutoProduceOutlineScene[];
    }
  | {
      type: 'scene_complete';
      sceneIndex: number;
      totalScenes: number;
      scene: StoryboardScene;
      audio?: AutoProduceSceneAudioPayload;
      percent: number;
    }
  | {
      type: 'complete';
      project: StoryboardProject;
    }
  | {
      type: 'error';
      error: string;
    };

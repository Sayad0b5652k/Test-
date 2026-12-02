export type VisualStyle = 'documentary' | 'whiteboard';
export type AspectRatio = '16:9' | '9:16';
export type VideoLengthPreset = 'short' | 'medium' | 'long';
export type ContentNiche = 'political' | 'study';
export type ScriptLanguage = 'hinglish' | 'hindi' | 'english';
export type InputMode = 'topic' | 'script';

export type SceneVisualType =
  | 'hook_title'
  | 'news_clipping'
  | 'split_dossier'
  | 'highlighter_quote'
  | 'bar_chart'
  | 'timeline'
  | 'comparison'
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

export interface SceneVisualData {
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

  // split_dossier & multi-beat points (supported across layouts)
  bulletPoints?: string[];
  imageQuery?: string;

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
  /** Same-origin base64 data URL (uploaded news clipping, Wikimedia photo, or Cloudflare AI image) */
  imageDataUrl?: string;
  imageCredit?: string;
  /** Page where the photo came from (Wikimedia Commons file page), for the credits list */
  imageSourceUrl?: string;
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
  aspectRatio: AspectRatio;
  language: ScriptLanguage;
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

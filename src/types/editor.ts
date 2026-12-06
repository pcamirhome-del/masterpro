export type AspectRatioMode = 'original' | '9:16' | '16:9' | '1:1';

export type CaptionLanguage = 'ar' | 'en' | 'es';

export type CaptionTemplate = 'karaoke' | 'neon-box' | 'classic-pill' | 'bold-stroke';

export type CaptionPosition = 'bottom' | 'middle' | 'top';

export type ExportResolution = '360p' | '480p' | '720p' | '1080p' | '1440p' | '2160p';

export type ExportFps = 24 | 30 | 60;

export interface VideoClip {
  id: string;
  /** Source media start time in seconds */
  sourceStart: number;
  /** Source media end time in seconds */
  sourceEnd: number;
  /** Playback speed multiplier (0.5x to 4x) */
  speed: number;
  /** Clip volume (0 to 2) */
  volume: number;
  muted: boolean;
}

export interface SilenceSegment {
  start: number;
  end: number;
  avgDb: number;
}

export interface CaptionWord {
  text: string;
  start: number; // source-timeline seconds
  end: number;   // source-timeline seconds
}

export interface CaptionCue {
  id: string;
  start: number; // source-timeline seconds
  end: number;   // source-timeline seconds
  text: string;
  language: CaptionLanguage;
  words: CaptionWord[];
}

export interface CaptionStyle {
  enabled: boolean;
  template: CaptionTemplate;
  fontSize: number; // 20 - 72 (relative to 1080p height)
  position: CaptionPosition;
  primaryColor: string;
  highlightColor: string;
  backgroundColor: string;
  strokeColor: string;
}

export interface ColorAdjustments {
  brightness: number; // -0.5 to 0.5 (default 0)
  contrast: number;   // 0.5 to 1.8 (default 1)
  saturation: number; // 0 to 2 (default 1)
}

export interface SilenceSettings {
  thresholdDb: number;    // -50 to -15
  minSilenceMs: number;   // 300 to 2000
  paddingMs: number;      // 100 to 250
}

export interface ExportConfig {
  resolution: ExportResolution;
  fps: ExportFps;
  engine: 'auto' | 'webcodecs' | 'ffmpeg';
}

export interface ExportProgress {
  phase: 'preparing' | 'rendering-video' | 'encoding-audio' | 'muxing' | 'done' | 'error';
  percent: number;
  currentFrame: number;
  totalFrames: number;
  etaSeconds: number;
  engineUsed: 'WebCodecs Hardware' | 'FFmpeg WASM';
  message: string;
}

export interface EditorDocumentState {
  clips: VideoClip[];
  captions: CaptionCue[];
  captionStyle: CaptionStyle;
  colorAdjustments: ColorAdjustments;
  aspectRatio: AspectRatioMode;
  silenceSegments: SilenceSegment[];
  silenceSettings: SilenceSettings;
}

export interface ProjectRecord {
  id: string;
  name: string;
  fileName: string;
  opfsFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sourceWidth: number;
  sourceHeight: number;
  sourceDuration: number;
  editedDuration: number;
  thumbnailDataUrl: string; // Compressed WebP <= 100KB
  editorState: EditorDocumentState;
  createdAt: number;
  updatedAt: number;
}

export interface TimelineSegmentMapping {
  clip: VideoClip;
  timelineStart: number;
  timelineEnd: number;
  timelineDuration: number;
}

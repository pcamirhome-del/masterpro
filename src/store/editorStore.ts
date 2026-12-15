import { create } from 'zustand';
import {
  deleteVideoFromOPFS,
  loadVideoFromOPFS,
  removeProjectAndMedia,
  saveProjectRecord,
  saveVideoToOPFS,
} from '../db/localHistory';
import { analyzeVideoAudio, detectSilenceSegments } from '../engines/silenceDetector';
import {
  generateProjectWebPThumbnail,
  generateTimelineFilmstrip,
} from '../engines/thumbnailGenerator';
import {
  AspectRatioMode,
  CaptionCue,
  CaptionLanguage,
  CaptionStyle,
  ColorAdjustments,
  EditorDocumentState,
  ProjectRecord,
  SilenceSettings,
  TimelineSegmentMapping,
  VideoClip,
} from '../types/editor';

export type ActiveToolTab = 'edit' | 'silence' | 'captions' | 'color' | 'export';

const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  enabled: true,
  template: 'karaoke',
  fontSize: 44,
  position: 'bottom',
  primaryColor: '#ffffff',
  highlightColor: '#38bdf8',
  backgroundColor: 'rgba(6, 13, 31, 0.78)',
  strokeColor: '#020617',
};

const DEFAULT_COLOR_ADJUSTMENTS: ColorAdjustments = {
  brightness: 0,
  contrast: 1,
  saturation: 1,
};

const DEFAULT_SILENCE_SETTINGS: SilenceSettings = {
  thresholdDb: -32,
  minSilenceMs: 500,
  paddingMs: 150,
};

function createInitialDoc(duration: number): EditorDocumentState {
  return {
    clips:
      duration > 0
        ? [
            {
              id: crypto.randomUUID(),
              sourceStart: 0,
              sourceEnd: Number(duration.toFixed(3)),
              speed: 1,
              volume: 1,
              muted: false,
            },
          ]
        : [],
    captions: [],
    captionStyle: { ...DEFAULT_CAPTION_STYLE },
    colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
    aspectRatio: 'original',
    silenceSegments: [],
    silenceSettings: { ...DEFAULT_SILENCE_SETTINGS },
  };
}

export function computeTimelineMappings(clips: VideoClip[]): {
  mappings: TimelineSegmentMapping[];
  totalDuration: number;
} {
  const mappings: TimelineSegmentMapping[] = [];
  let cursor = 0;
  for (const clip of clips) {
    const dur = Math.max(0.02, (clip.sourceEnd - clip.sourceStart) / clip.speed);
    mappings.push({
      clip,
      timelineStart: cursor,
      timelineEnd: cursor + dur,
      timelineDuration: dur,
    });
    cursor += dur;
  }
  return { mappings, totalDuration: cursor };
}

export function mapTimelineToSourceTime(
  clips: VideoClip[],
  timelineTime: number
): { clip: VideoClip; sourceTime: number; clipIndex: number } | null {
  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const dur = Math.max(0.02, (clip.sourceEnd - clip.sourceStart) / clip.speed);
    if (timelineTime <= cursor + dur || i === clips.length - 1) {
      const localTl = Math.max(0, Math.min(dur, timelineTime - cursor));
      const sourceTime = Math.min(clip.sourceEnd, clip.sourceStart + localTl * clip.speed);
      return { clip, sourceTime, clipIndex: i };
    }
    cursor += dur;
  }
  return null;
}

interface EditorStoreState {
  projectId: string | null;
  projectName: string;
  opfsFileName: string | null;
  mimeType: string;
  fileSizeBytes: number;
  sourceFile: Blob | null;
  videoBlobUrl: string | null;
  sourceWidth: number;
  sourceHeight: number;
  sourceDuration: number;
  isAudioOnly: boolean;
  thumbnailDataUrl: string;
  createdAt: number;

  // Audio & Filmstrip caches
  waveformPeaks: number[];
  frameDbValues: Float32Array | null;
  frameStepSec: number;
  mono16k: Float32Array | null;
  filmstripFrames: string[];

  // Playback & UI State
  currentTime: number; // Edited timeline seconds
  isPlaying: boolean;
  selectedClipId: string | null;
  selectedCaptionId: string | null;
  activeTab: ActiveToolTab;
  timelineZoom: number; // px per second (24 to 160)
  captionLanguage: CaptionLanguage;

  // Loading / Processing status
  isImporting: boolean;
  importProgress: number;
  importStatusText: string;
  errorBanner: string | null;

  // Document & Undo/Redo stacks
  doc: EditorDocumentState;
  past: EditorDocumentState[];
  future: EditorDocumentState[];

  // Actions
  setCurrentTime: (t: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setSelectedClipId: (id: string | null) => void;
  setSelectedCaptionId: (id: string | null) => void;
  setActiveTab: (tab: ActiveToolTab) => void;
  setTimelineZoom: (z: number) => void;
  setCaptionLanguage: (lang: CaptionLanguage) => void;
  clearError: () => void;

  importVideoFile: (file: File) => Promise<void>;
  openProject: (record: ProjectRecord) => Promise<void>;
  deleteProjectById: (id: string, opfsFileName: string) => Promise<void>;
  closeActiveProject: () => void;

  // Editing operations (with Undo/Redo)
  splitAtPlayhead: () => void;
  deleteClip: (clipId: string) => void;
  trimClip: (clipId: string, newSourceStart: number, newSourceEnd: number) => void;
  cutTimelineRange: (timelineStart: number, timelineEnd: number) => boolean;
  keepTimelineRange: (timelineStart: number, timelineEnd: number) => boolean;
  updateClipProps: (clipId: string, partial: Partial<Pick<VideoClip, 'speed' | 'volume' | 'muted'>>) => void;

  updateSilenceSettings: (partial: Partial<SilenceSettings>) => void;
  applySilenceRemoval: () => number; // returns count of removed silence segments

  setCaptions: (cues: CaptionCue[]) => void;
  updateCaptionCue: (id: string, partial: Partial<Pick<CaptionCue, 'text' | 'start' | 'end'>>) => void;
  deleteCaptionCue: (id: string) => void;
  updateCaptionStyle: (partial: Partial<CaptionStyle>) => void;

  setColorAdjustments: (partial: Partial<ColorAdjustments>) => void;
  setAspectRatio: (ratio: AspectRatioMode) => void;

  undo: () => void;
  redo: () => void;
}

let persistTimer: number | null = null;

function schedulePersist(getState: () => EditorStoreState) {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    const s = getState();
    if (!s.projectId || !s.opfsFileName) return;
    const { totalDuration } = computeTimelineMappings(s.doc.clips);
    const record: ProjectRecord = {
      id: s.projectId,
      name: s.projectName,
      fileName: s.projectName,
      opfsFileName: s.opfsFileName,
      mimeType: s.mimeType,
      fileSizeBytes: s.fileSizeBytes,
      sourceWidth: s.sourceWidth,
      sourceHeight: s.sourceHeight,
      sourceDuration: s.sourceDuration,
      editedDuration: Number(totalDuration.toFixed(2)),
      thumbnailDataUrl: s.thumbnailDataUrl,
      editorState: s.doc,
      createdAt: s.createdAt,
      updatedAt: Date.now(),
    };
    void saveProjectRecord(record);
  }, 350);
}

function commitDoc(
  set: (fn: (state: EditorStoreState) => Partial<EditorStoreState>) => void,
  get: () => EditorStoreState,
  updater: (prev: EditorDocumentState) => EditorDocumentState,
  pushUndo = true
) {
  set((state) => {
    const nextDoc = updater(state.doc);
    if (!pushUndo) {
      return { doc: nextDoc };
    }
    const nextPast = [...state.past.slice(-39), state.doc];
    return {
      doc: nextDoc,
      past: nextPast,
      future: [],
    };
  });
  schedulePersist(get);
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  projectId: null,
  projectName: '',
  opfsFileName: null,
  mimeType: 'video/mp4',
  fileSizeBytes: 0,
  sourceFile: null,
  videoBlobUrl: null,
  sourceWidth: 1280,
  sourceHeight: 720,
  sourceDuration: 0,
  isAudioOnly: false,
  thumbnailDataUrl: '',
  createdAt: Date.now(),

  waveformPeaks: [],
  frameDbValues: null,
  frameStepSec: 0.02,
  mono16k: null,
  filmstripFrames: [],

  currentTime: 0,
  isPlaying: false,
  selectedClipId: null,
  selectedCaptionId: null,
  activeTab: 'edit',
  timelineZoom: 64,
  captionLanguage: 'ar',

  isImporting: false,
  importProgress: 0,
  importStatusText: '',
  errorBanner: null,

  doc: createInitialDoc(0),
  past: [],
  future: [],

  setCurrentTime: (t) => set({ currentTime: Math.max(0, t) }),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setSelectedClipId: (id) => set({ selectedClipId: id }),
  setSelectedCaptionId: (id) => set({ selectedCaptionId: id }),
  setActiveTab: (tab) => set({ activeTab: tab }),
  setTimelineZoom: (z) => set({ timelineZoom: Math.min(180, Math.max(24, z)) }),
  setCaptionLanguage: (lang) => set({ captionLanguage: lang }),
  clearError: () => set({ errorBanner: null }),

  closeActiveProject: () => {
    const prevUrl = get().videoBlobUrl;
    if (prevUrl) URL.revokeObjectURL(prevUrl);
    set({
      projectId: null,
      projectName: '',
      opfsFileName: null,
      sourceFile: null,
      videoBlobUrl: null,
      sourceDuration: 0,
      isAudioOnly: false,
      waveformPeaks: [],
      frameDbValues: null,
      mono16k: null,
      filmstripFrames: [],
      currentTime: 0,
      isPlaying: false,
      selectedClipId: null,
      selectedCaptionId: null,
      doc: createInitialDoc(0),
      past: [],
      future: [],
    });
  },

  importVideoFile: async (file: File) => {
    const prevUrl = get().videoBlobUrl;
    if (prevUrl) URL.revokeObjectURL(prevUrl);

    const id = crypto.randomUUID();
    const opfsFileName = `qascut_${id}.bin`;
    const blobUrl = URL.createObjectURL(file);
    const isAudioFile =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|m4a|ogg|aac)$/i.test(file.name);

    set({
      isImporting: true,
      importProgress: 8,
      importStatusText: isAudioFile
        ? 'قراءة الملف الصوتي وتجهيز الموجة...'
        : 'قراءة أبعاد الفيديو وتوليد الصورة المصغرة...',
      errorBanner: null,
      isPlaying: false,
    });

    try {
      const thumbMeta = isAudioFile
        ? { dataUrl: '', width: 1280, height: 720, duration: 0 }
        : await generateProjectWebPThumbnail(blobUrl, 0.5);

      set({
        importProgress: 28,
        importStatusText: 'حفظ الملف في OPFS المحلي...',
      });
      await saveVideoToOPFS(opfsFileName, file);

      const audioRes = await analyzeVideoAudio(file, (pct, msg) => {
        set({
          importProgress: Math.round(30 + pct * 0.5),
          importStatusText: msg,
        });
      });

      const finalDuration = thumbMeta.duration > 0 ? thumbMeta.duration : audioRes.duration;
      const initialDoc = createInitialDoc(finalDuration);

      // Compute initial silence markers so user sees silence zones immediately
      const silenceRes = detectSilenceSegments(
        audioRes.frameDbValues,
        audioRes.frameStepSec,
        finalDuration,
        initialDoc.silenceSettings.thresholdDb,
        initialDoc.silenceSettings.minSilenceMs,
        initialDoc.silenceSettings.paddingMs
      );
      initialDoc.silenceSegments = silenceRes.silenceSegments;

      set({
        importProgress: 88,
        importStatusText: isAudioFile
          ? 'تجهيز محرر الصوت والتفريغ...'
          : 'استخراج شريط الصور المصغرة للتايم لاين...',
      });
      const filmstrip = isAudioFile
        ? []
        : await generateTimelineFilmstrip(blobUrl, finalDuration, 14).catch(() => []);

      const now = Date.now();
      const record: ProjectRecord = {
        id,
        name: file.name.replace(/\.[^.]+$/, '') || 'مشروع جديد',
        fileName: file.name,
        opfsFileName,
        mimeType: file.type || (isAudioFile ? 'audio/mpeg' : 'video/mp4'),
        fileSizeBytes: file.size,
        sourceWidth: thumbMeta.width,
        sourceHeight: thumbMeta.height,
        sourceDuration: Number(finalDuration.toFixed(2)),
        editedDuration: Number(finalDuration.toFixed(2)),
        thumbnailDataUrl: thumbMeta.dataUrl,
        editorState: initialDoc,
        createdAt: now,
        updatedAt: now,
      };
      await saveProjectRecord(record);

      set({
        projectId: id,
        projectName: record.name,
        opfsFileName,
        mimeType: record.mimeType,
        fileSizeBytes: record.fileSizeBytes,
        sourceFile: file,
        videoBlobUrl: blobUrl,
        sourceWidth: thumbMeta.width,
        sourceHeight: thumbMeta.height,
        sourceDuration: finalDuration,
        isAudioOnly: isAudioFile,
        thumbnailDataUrl: thumbMeta.dataUrl,
        createdAt: now,
        waveformPeaks: audioRes.waveformPeaks,
        frameDbValues: audioRes.frameDbValues,
        frameStepSec: audioRes.frameStepSec,
        mono16k: audioRes.mono16k,
        filmstripFrames: filmstrip,
        currentTime: 0,
        selectedClipId: initialDoc.clips[0]?.id ?? null,
        selectedCaptionId: null,
        activeTab: isAudioFile ? 'captions' : get().activeTab,
        doc: initialDoc,
        past: [],
        future: [],
        isImporting: false,
        importProgress: 100,
        importStatusText: '',
      });
    } catch (err) {
      URL.revokeObjectURL(blobUrl);
      await deleteVideoFromOPFS(opfsFileName).catch(() => undefined);
      set({
        isImporting: false,
        importProgress: 0,
        importStatusText: '',
        errorBanner:
          err instanceof Error
            ? err.message
            : 'تعذر استيراد الملف — تأكد من أن الصيغة مدعومة (MP4 / WebM / MOV / MP3 / WAV)',
      });
    }
  },

  openProject: async (record: ProjectRecord) => {
    const prevUrl = get().videoBlobUrl;
    if (prevUrl) URL.revokeObjectURL(prevUrl);

    set({
      isImporting: true,
      importProgress: 15,
      importStatusText: 'استعادة الفيديو من التخزين المحلي OPFS...',
      errorBanner: null,
      isPlaying: false,
    });

    try {
      const blob = await loadVideoFromOPFS(record.opfsFileName);
      if (!blob) {
        throw new Error('لم يتم العثور على ملف الفيديو في الذاكرة المحلية (OPFS)');
      }

      const blobUrl = URL.createObjectURL(blob);
      const audioRes = await analyzeVideoAudio(blob, (pct, msg) => {
        set({
          importProgress: Math.round(20 + pct * 0.65),
          importStatusText: msg,
        });
      });

      const isAudioFile = record.mimeType.startsWith('audio/');
      const filmstrip = isAudioFile
        ? []
        : await generateTimelineFilmstrip(
            blobUrl,
            record.sourceDuration || audioRes.duration,
            14
          ).catch(() => []);

      set({
        projectId: record.id,
        projectName: record.name,
        opfsFileName: record.opfsFileName,
        mimeType: record.mimeType,
        fileSizeBytes: record.fileSizeBytes,
        sourceFile: blob,
        videoBlobUrl: blobUrl,
        sourceWidth: record.sourceWidth,
        sourceHeight: record.sourceHeight,
        sourceDuration: record.sourceDuration || audioRes.duration,
        isAudioOnly: isAudioFile,
        thumbnailDataUrl: record.thumbnailDataUrl,
        createdAt: record.createdAt,
        waveformPeaks: audioRes.waveformPeaks,
        frameDbValues: audioRes.frameDbValues,
        frameStepSec: audioRes.frameStepSec,
        mono16k: audioRes.mono16k,
        filmstripFrames: filmstrip,
        currentTime: 0,
        selectedClipId: record.editorState.clips[0]?.id ?? null,
        selectedCaptionId: null,
        doc: record.editorState,
        past: [],
        future: [],
        isImporting: false,
        importProgress: 100,
        importStatusText: '',
      });
    } catch (err) {
      set({
        isImporting: false,
        importProgress: 0,
        importStatusText: '',
        errorBanner: err instanceof Error ? err.message : 'فشل فتح المشروع المحفوظ',
      });
    }
  },

  deleteProjectById: async (id: string, opfsFileName: string) => {
    const isCurrent = get().projectId === id;
    await removeProjectAndMedia(id, opfsFileName);
    if (isCurrent) {
      get().closeActiveProject();
    }
  },

  splitAtPlayhead: () => {
    const state = get();
    const mapped = mapTimelineToSourceTime(state.doc.clips, state.currentTime);
    if (!mapped) return;

    const { clip, sourceTime, clipIndex } = mapped;
    // Prevent ultra-tiny < 0.1s fragments
    if (sourceTime - clip.sourceStart < 0.1 || clip.sourceEnd - sourceTime < 0.1) {
      return;
    }

    const leftClip: VideoClip = {
      ...clip,
      sourceEnd: Number(sourceTime.toFixed(3)),
    };
    const rightClip: VideoClip = {
      ...clip,
      id: crypto.randomUUID(),
      sourceStart: Number(sourceTime.toFixed(3)),
    };

    commitDoc(set, get, (prev) => {
      const nextClips = [...prev.clips];
      nextClips.splice(clipIndex, 1, leftClip, rightClip);
      return { ...prev, clips: nextClips };
    });
    set({ selectedClipId: rightClip.id });
  },

  deleteClip: (clipId: string) => {
    const state = get();
    if (state.doc.clips.length <= 1) return; // Always keep at least 1 clip
    const idx = state.doc.clips.findIndex((c) => c.id === clipId);
    if (idx === -1) return;

    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: prev.clips.filter((c) => c.id !== clipId),
    }));

    const remaining = get().doc.clips;
    const nextSelected = remaining[Math.min(idx, remaining.length - 1)]?.id ?? null;
    const { totalDuration } = computeTimelineMappings(remaining);
    set({
      selectedClipId: nextSelected,
      currentTime: Math.min(state.currentTime, Math.max(0, totalDuration - 0.02)),
    });
  },

  trimClip: (clipId: string, newSourceStart: number, newSourceEnd: number) => {
    const maxDur = get().sourceDuration || 99999;
    const clampedStart = Math.max(0, Math.min(newSourceStart, newSourceEnd - 0.15));
    const clampedEnd = Math.min(maxDur, Math.max(clampedStart + 0.15, newSourceEnd));

    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: prev.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              sourceStart: Number(clampedStart.toFixed(3)),
              sourceEnd: Number(clampedEnd.toFixed(3)),
            }
          : c
      ),
    }));
  },

  cutTimelineRange: (timelineStart: number, timelineEnd: number) => {
    const state = get();
    const { mappings, totalDuration } = computeTimelineMappings(state.doc.clips);
    const cutS = Math.max(0, Math.min(timelineStart, timelineEnd));
    const cutE = Math.min(totalDuration, Math.max(timelineStart, timelineEnd));
    if (cutE - cutS < 0.05) return false;

    const nextClips: VideoClip[] = [];
    for (const m of mappings) {
      // Clip entirely before or after cut range
      if (m.timelineEnd <= cutS || m.timelineStart >= cutE) {
        nextClips.push(m.clip);
        continue;
      }
      // Keep left portion before cutS
      if (m.timelineStart < cutS - 0.03) {
        const leftEndSrc = m.clip.sourceStart + (cutS - m.timelineStart) * m.clip.speed;
        if (leftEndSrc - m.clip.sourceStart >= 0.05) {
          nextClips.push({
            ...m.clip,
            id: crypto.randomUUID(),
            sourceEnd: Number(leftEndSrc.toFixed(3)),
          });
        }
      }
      // Keep right portion after cutE
      if (m.timelineEnd > cutE + 0.03) {
        const rightStartSrc = m.clip.sourceStart + (cutE - m.timelineStart) * m.clip.speed;
        if (m.clip.sourceEnd - rightStartSrc >= 0.05) {
          nextClips.push({
            ...m.clip,
            id: crypto.randomUUID(),
            sourceStart: Number(rightStartSrc.toFixed(3)),
          });
        }
      }
    }

    if (nextClips.length === 0) return false;

    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: nextClips,
    }));

    const { totalDuration: nextDur } = computeTimelineMappings(nextClips);
    set({
      selectedClipId: nextClips[0]?.id ?? null,
      currentTime: Math.min(cutS, Math.max(0, nextDur - 0.02)),
      isPlaying: false,
    });
    return true;
  },

  keepTimelineRange: (timelineStart: number, timelineEnd: number) => {
    const state = get();
    const { mappings, totalDuration } = computeTimelineMappings(state.doc.clips);
    const keepS = Math.max(0, Math.min(timelineStart, timelineEnd));
    const keepE = Math.min(totalDuration, Math.max(timelineStart, timelineEnd));
    if (keepE - keepS < 0.08) return false;

    const nextClips: VideoClip[] = [];
    for (const m of mappings) {
      const ovS = Math.max(m.timelineStart, keepS);
      const ovE = Math.min(m.timelineEnd, keepE);
      if (ovE - ovS > 0.04) {
        const srcS = m.clip.sourceStart + (ovS - m.timelineStart) * m.clip.speed;
        const srcE = m.clip.sourceStart + (ovE - m.timelineStart) * m.clip.speed;
        nextClips.push({
          ...m.clip,
          id: crypto.randomUUID(),
          sourceStart: Number(srcS.toFixed(3)),
          sourceEnd: Number(srcE.toFixed(3)),
        });
      }
    }

    if (nextClips.length === 0) return false;

    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: nextClips,
    }));

    set({
      selectedClipId: nextClips[0]?.id ?? null,
      currentTime: 0,
      isPlaying: false,
    });
    return true;
  },

  updateClipProps: (clipId, partial) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...partial } : c)),
    }));
  },

  updateSilenceSettings: (partial) => {
    const state = get();
    const nextSettings = { ...state.doc.silenceSettings, ...partial };
    let nextSilence = state.doc.silenceSegments;

    if (state.frameDbValues && state.sourceDuration > 0) {
      const res = detectSilenceSegments(
        state.frameDbValues,
        state.frameStepSec,
        state.sourceDuration,
        nextSettings.thresholdDb,
        nextSettings.minSilenceMs,
        nextSettings.paddingMs
      );
      nextSilence = res.silenceSegments;
    }

    commitDoc(
      set,
      get,
      (prev) => ({
        ...prev,
        silenceSettings: nextSettings,
        silenceSegments: nextSilence,
      }),
      false
    );
  },

  applySilenceRemoval: () => {
    const state = get();
    if (!state.frameDbValues || state.sourceDuration <= 0) return 0;

    const { thresholdDb, minSilenceMs, paddingMs } = state.doc.silenceSettings;
    const { silenceSegments, keepClips } = detectSilenceSegments(
      state.frameDbValues,
      state.frameStepSec,
      state.sourceDuration,
      thresholdDb,
      minSilenceMs,
      paddingMs
    );

    if (silenceSegments.length === 0) return 0;

    commitDoc(set, get, (prev) => ({
      ...prev,
      clips: keepClips,
      silenceSegments,
    }));

    set({
      currentTime: 0,
      selectedClipId: keepClips[0]?.id ?? null,
    });

    return silenceSegments.length;
  },

  setCaptions: (cues) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      captions: cues,
    }));
  },

  updateCaptionCue: (id, partial) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      captions: prev.captions.map((c) => {
        if (c.id !== id) return c;
        const nextText = partial.text !== undefined ? partial.text : c.text;
        const nextStart = partial.start !== undefined ? partial.start : c.start;
        const nextEnd = partial.end !== undefined ? Math.max(nextStart + 0.2, partial.end) : c.end;

        // Re-distribute word timestamps cleanly if text or range changed
        const wordsArr = nextText.trim().split(/\s+/).filter(Boolean);
        const step = (nextEnd - nextStart) / Math.max(1, wordsArr.length);
        const words = wordsArr.map((w, idx) => ({
          text: w,
          start: Number((nextStart + idx * step).toFixed(2)),
          end: Number((nextStart + (idx + 1) * step).toFixed(2)),
        }));

        return {
          ...c,
          text: nextText,
          start: Number(nextStart.toFixed(2)),
          end: Number(nextEnd.toFixed(2)),
          words,
        };
      }),
    }));
  },

  deleteCaptionCue: (id) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      captions: prev.captions.filter((c) => c.id !== id),
    }));
  },

  updateCaptionStyle: (partial) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      captionStyle: { ...prev.captionStyle, ...partial },
    }));
  },

  setColorAdjustments: (partial) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      colorAdjustments: { ...prev.colorAdjustments, ...partial },
    }));
  },

  setAspectRatio: (ratio) => {
    commitDoc(set, get, (prev) => ({
      ...prev,
      aspectRatio: ratio,
    }));
  },

  undo: () => {
    const state = get();
    if (state.past.length === 0) return;
    const previous = state.past[state.past.length - 1];
    const nextPast = state.past.slice(0, -1);
    set({
      doc: previous,
      past: nextPast,
      future: [state.doc, ...state.future.slice(0, 39)],
      selectedClipId: previous.clips[0]?.id ?? null,
    });
    schedulePersist(get);
  },

  redo: () => {
    const state = get();
    if (state.future.length === 0) return;
    const next = state.future[0];
    const nextFuture = state.future.slice(1);
    set({
      doc: next,
      past: [...state.past.slice(-39), state.doc],
      future: nextFuture,
      selectedClipId: next.clips[0]?.id ?? null,
    });
    schedulePersist(get);
  },
}));

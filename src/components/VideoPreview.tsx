import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { ensureArabicFontsReady, findActiveCaption, renderCaptionOnCanvas } from '../engines/captionRenderer';
import {
  computeTimelineMappings,
  mapTimelineToSourceTime,
  useEditorStore,
} from '../store/editorStore';

export function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  const tenths = Math.floor((sec * 10) % 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export const VideoPreview: React.FC = () => {
  const videoBlobUrl = useEditorStore((s) => s.videoBlobUrl);
  const sourceWidth = useEditorStore((s) => s.sourceWidth);
  const sourceHeight = useEditorStore((s) => s.sourceHeight);
  const isAudioOnly = useEditorStore((s) => s.isAudioOnly);
  const doc = useEditorStore((s) => s.doc);
  const currentTime = useEditorStore((s) => s.currentTime);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const setCurrentTime = useEditorStore((s) => s.setCurrentTime);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const handleVideoMetadataLoaded = useEditorStore((s) => s.handleVideoMetadataLoaded);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const [fontsReady, setFontsReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    void ensureArabicFontsReady().then(() => {
      if (mounted) setFontsReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const { mappings, totalDuration } = useMemo(
    () => computeTimelineMappings(doc.clips),
    [doc.clips]
  );

  // Determine preview container aspect ratio
  const aspectStyle = useMemo(() => {
    if (doc.aspectRatio === '9:16') return { aspectRatio: '9 / 16' };
    if (doc.aspectRatio === '16:9') return { aspectRatio: '16 / 9' };
    if (doc.aspectRatio === '1:1') return { aspectRatio: '1 / 1' };
    return { aspectRatio: `${sourceWidth || 16} / ${sourceHeight || 9}` };
  }, [doc.aspectRatio, sourceWidth, sourceHeight]);

  // Live CSS filter matching export filter
  const videoFilterStyle = useMemo(() => {
    const b = Math.round((1 + doc.colorAdjustments.brightness) * 100);
    const c = Math.round(doc.colorAdjustments.contrast * 100);
    const s = Math.round(doc.colorAdjustments.saturation * 100);
    return `brightness(${b}%) contrast(${c}%) saturate(${s}%)`;
  }, [doc.colorAdjustments]);

  // Draw live RTL captions onto overlay canvas whenever time/style/captions change
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;

    // Match logical resolution matching chosen aspect ratio so font scaling equals exported video
    let cw = 1280;
    let ch = 720;
    if (doc.aspectRatio === '9:16') {
      cw = 720;
      ch = 1280;
    } else if (doc.aspectRatio === '1:1') {
      cw = 1080;
      ch = 1080;
    } else if (doc.aspectRatio === 'original' && sourceWidth && sourceHeight) {
      const scale = 1080 / Math.max(sourceWidth, sourceHeight);
      cw = Math.round(sourceWidth * scale);
      ch = Math.round(sourceHeight * scale);
    }

    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    if (!doc.captionStyle.enabled || doc.captions.length === 0) return;
    const mapped = mapTimelineToSourceTime(doc.clips, currentTime);
    if (!mapped) return;

    const cue = findActiveCaption(doc.captions, mapped.sourceTime);
    if (cue) {
      renderCaptionOnCanvas(ctx, cw, ch, cue, mapped.sourceTime, doc.captionStyle);
    }
  }, [
    currentTime,
    doc.captions,
    doc.captionStyle,
    doc.clips,
    doc.aspectRatio,
    sourceWidth,
    sourceHeight,
    fontsReady,
  ]);

  // Sync HTML5 video element to currentTime when paused or scrubbing
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoBlobUrl || isPlaying) return;
    const mapped = mapTimelineToSourceTime(doc.clips, currentTime);
    if (!mapped) return;

    if (Math.abs(video.currentTime - mapped.sourceTime) > 0.04) {
      video.currentTime = mapped.sourceTime;
    }
    video.playbackRate = mapped.clip.speed;
    video.muted = mapped.clip.muted;
    video.volume = Math.min(1, Math.max(0, mapped.clip.volume));
  }, [currentTime, doc.clips, isPlaying, videoBlobUrl]);

  // Master playback loop across cut clips & silence removals
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoBlobUrl || !isPlaying) {
      if (video && !video.paused) video.pause();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      return;
    }

    let active = true;
    const mappedStart = mapTimelineToSourceTime(doc.clips, currentTime);
    if (mappedStart) {
      if (Math.abs(video.currentTime - mappedStart.sourceTime) > 0.08) {
        video.currentTime = mappedStart.sourceTime;
      }
      video.playbackRate = mappedStart.clip.speed;
      video.muted = mappedStart.clip.muted;
      video.volume = Math.min(1, Math.max(0, mappedStart.clip.volume));
    }

    void video.play().catch(() => {
      if (active) setIsPlaying(false);
    });

    lastFrameTsRef.current = performance.now();

    const tick = (now: number) => {
      if (!active) return;
      const dt = Math.min(0.1, (now - lastFrameTsRef.current) / 1000);
      lastFrameTsRef.current = now;

      const storeState = useEditorStore.getState();
      const nextTlTime = storeState.currentTime + dt;
      const { totalDuration: totalDur } = computeTimelineMappings(storeState.doc.clips);

      if (nextTlTime >= totalDur) {
        setCurrentTime(0);
        setIsPlaying(false);
        video.pause();
        return;
      }

      const mapped = mapTimelineToSourceTime(storeState.doc.clips, nextTlTime);
      if (mapped) {
        if (video.playbackRate !== mapped.clip.speed) {
          video.playbackRate = mapped.clip.speed;
        }
        const desiredMuted = mapped.clip.muted;
        if (video.muted !== desiredMuted) {
          video.muted = desiredMuted;
        }
        const desiredVol = Math.min(1, Math.max(0, mapped.clip.volume));
        if (Math.abs(video.volume - desiredVol) > 0.02) {
          video.volume = desiredVol;
        }
        // Jump seamlessly over deleted / silence-cut gaps
        if (Math.abs(video.currentTime - mapped.sourceTime) > 0.22) {
          video.currentTime = mapped.sourceTime;
        }
      }

      setCurrentTime(nextTlTime);
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      active = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (!video.paused) video.pause();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, videoBlobUrl]);

  const togglePlay = () => {
    if (!videoBlobUrl || mappings.length === 0) return;
    if (currentTime >= totalDuration - 0.05) {
      setCurrentTime(0);
    }
    setIsPlaying(!isPlaying);
  };

  return (
    <div className="fluent-glass rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2">
      {/* Stage Viewport */}
      <div className="relative w-full h-[210px] sm:h-[290px] lg:h-[340px] flex items-center justify-center rounded-xl bg-black/85 overflow-hidden border border-sky-400/15">
        {videoBlobUrl ? (
          <div
            style={aspectStyle}
            className="relative max-h-full max-w-full h-full w-auto overflow-hidden bg-black flex items-center justify-center shadow-2xl"
          >
            <video
              ref={videoRef}
              src={videoBlobUrl}
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                handleVideoMetadataLoaded(v.videoWidth, v.videoHeight, v.duration);
              }}
              onClick={togglePlay}
              style={{ filter: videoFilterStyle }}
              className={`h-full w-full object-cover cursor-pointer ${isAudioOnly ? 'opacity-0' : ''}`}
            />
            {isAudioOnly && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-[#071128] to-[#040917]">
                <AudioLines className="h-12 w-12 text-sky-400/75" />
                <span className="text-xs text-slate-400">ملف صوتي — التفريغ والمعاينة المباشرة</span>
              </div>
            )}
            <canvas
              ref={overlayCanvasRef}
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            />
          </div>
        ) : (
          <p className="text-sm text-slate-400">لا يوجد فيديو محمّل للمعاينة</p>
        )}
      </div>

      {/* Transport Controls */}
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="font-mono-tech text-xs sm:text-sm text-sky-300 tabular-nums" dir="ltr">
          <span>{formatTimecode(currentTime)}</span>
          <span className="text-slate-500 mx-1">/</span>
          <span className="text-slate-300">{formatTimecode(totalDuration)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setCurrentTime(Math.max(0, currentTime - 3));
            }}
            aria-label="رجوع 3 ثوان"
            className="fluent-reveal-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-200"
          >
            <SkipForward className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
            className="inline-flex min-h-[44px] min-w-[52px] items-center justify-center rounded-xl bg-sky-500 text-slate-950 font-bold shadow-md hover:bg-sky-400 active:scale-95 transition"
          >
            {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setCurrentTime(Math.min(totalDuration, currentTime + 3));
            }}
            aria-label="تقديم 3 ثوان"
            className="fluent-reveal-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-200"
          >
            <SkipBack className="h-4 w-4" />
          </button>
        </div>

        <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-400 font-mono-tech" dir="ltr">
          <span>{doc.aspectRatio === 'original' ? `${sourceWidth}×${sourceHeight}` : doc.aspectRatio}</span>
          <span>·</span>
          <span>{doc.clips.length} clips</span>
        </div>
      </div>
    </div>
  );
};

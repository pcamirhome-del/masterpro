import React, { useEffect, useMemo, useRef } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { computeTimelineMappings, useEditorStore } from '../../store/editorStore';
import { ExtractMp3Button } from '../ExtractMp3Button';
import { formatTimecode } from '../VideoPreview';

export const MultiTrackTimeline: React.FC = () => {
  const doc = useEditorStore((s) => s.doc);
  const currentTime = useEditorStore((s) => s.currentTime);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const selectedCaptionId = useEditorStore((s) => s.selectedCaptionId);
  const timelineZoom = useEditorStore((s) => s.timelineZoom);
  const waveformPeaks = useEditorStore((s) => s.waveformPeaks);
  const filmstripFrames = useEditorStore((s) => s.filmstripFrames);
  const sourceDuration = useEditorStore((s) => s.sourceDuration);
  const isAnalyzingAudio = useEditorStore((s) => s.isAnalyzingAudio);
  const audioAnalysisProgress = useEditorStore((s) => s.audioAnalysisProgress);

  const setCurrentTime = useEditorStore((s) => s.setCurrentTime);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const setSelectedCaptionId = useEditorStore((s) => s.setSelectedCaptionId);
  const setTimelineZoom = useEditorStore((s) => s.setTimelineZoom);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const trimClip = useEditorStore((s) => s.trimClip);
  const ensureAudioAnalyzed = useEditorStore((s) => s.ensureAudioAnalyzed);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const { mappings, totalDuration } = useMemo(
    () => computeTimelineMappings(doc.clips),
    [doc.clips]
  );

  const trackWidthPx = Math.max(320, Math.round(Math.max(1, totalDuration) * timelineZoom));

  // Map source-timeline captions into edited-timeline coordinates for visual track
  const mappedCaptions = useMemo(() => {
    const list: Array<{ id: string; text: string; tlStart: number; tlEnd: number }> = [];
    for (const m of mappings) {
      for (const cue of doc.captions) {
        const overlapS = Math.max(m.clip.sourceStart, cue.start);
        const overlapE = Math.min(m.clip.sourceEnd, cue.end);
        if (overlapE - overlapS > 0.04) {
          list.push({
            id: cue.id,
            text: cue.text,
            tlStart: m.timelineStart + (overlapS - m.clip.sourceStart) / m.clip.speed,
            tlEnd: m.timelineStart + (overlapE - m.clip.sourceStart) / m.clip.speed,
          });
        }
      }
    }
    return list;
  }, [mappings, doc.captions]);

  // Draw real Web Audio API waveform peaks + silence zones across active clips
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    canvas.width = trackWidthPx;
    canvas.height = 44;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (waveformPeaks.length === 0 || sourceDuration <= 0) return;

    const midY = canvas.height / 2;

    for (const m of mappings) {
      const clipX = m.timelineStart * timelineZoom;
      const clipW = m.timelineDuration * timelineZoom;

      // Draw silence highlight zones inside this clip
      for (const sil of doc.silenceSegments) {
        const ovS = Math.max(m.clip.sourceStart, sil.start);
        const ovE = Math.min(m.clip.sourceEnd, sil.end);
        if (ovE - ovS > 0.03) {
          const sx =
            m.timelineStart * timelineZoom +
            ((ovS - m.clip.sourceStart) / m.clip.speed) * timelineZoom;
          const sw = ((ovE - ovS) / m.clip.speed) * timelineZoom;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.28)';
          ctx.fillRect(sx, 0, Math.max(2, sw), canvas.height);
        }
      }

      // Draw waveform bars sampled directly from real PCM peaks
      const barStep = 3;
      const barCount = Math.max(1, Math.floor(clipW / barStep));
      ctx.fillStyle = m.clip.muted ? 'rgba(148, 163, 184, 0.35)' : 'rgba(56, 189, 248, 0.85)';

      for (let b = 0; b < barCount; b++) {
        const tlFrac = b / barCount;
        const srcTime = m.clip.sourceStart + tlFrac * (m.clip.sourceEnd - m.clip.sourceStart);
        const peakIdx = Math.min(
          waveformPeaks.length - 1,
          Math.max(0, Math.floor((srcTime / sourceDuration) * waveformPeaks.length))
        );
        const amp = waveformPeaks[peakIdx] ?? 0.1;
        const barH = Math.max(3, amp * (canvas.height - 8));
        ctx.fillRect(clipX + b * barStep, midY - barH / 2, 2, barH);
      }
    }
  }, [trackWidthPx, mappings, waveformPeaks, sourceDuration, timelineZoom, doc.silenceSegments]);

  const handleScrub = (clientX: number) => {
    const el = scrollContainerRef.current;
    if (!el || totalDuration <= 0) return;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft;
    const targetSec = Math.max(0, Math.min(totalDuration, x / timelineZoom));
    setIsPlaying(false);
    setCurrentTime(targetSec);
  };

  // Drag-trim handles for clip start/end
  const startClipTrimDrag = (
    e: React.PointerEvent,
    clipId: string,
    edge: 'start' | 'end',
    origStart: number,
    origEnd: number,
    speed: number
  ) => {
    e.stopPropagation();
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    setIsPlaying(false);
    setSelectedClipId(clipId);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const deltaSrcSec = (dx / timelineZoom) * speed;
      if (edge === 'start') {
        const nextS = Math.max(0, Math.min(origEnd - 0.15, origStart + deltaSrcSec));
        trimClip(clipId, nextS, origEnd);
      } else {
        const maxDur = sourceDuration || origEnd + 10;
        const nextE = Math.min(maxDur, Math.max(origStart + 0.15, origEnd + deltaSrcSec));
        trimClip(clipId, origStart, nextE);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    dragCleanupRef.current = onUp;
  };

  // Ruler tick interval based on zoom
  const tickStepSec = timelineZoom >= 90 ? 1 : timelineZoom >= 45 ? 2 : 5;
  const ticks: number[] = [];
  for (let t = 0; t <= Math.ceil(totalDuration); t += tickStepSec) {
    ticks.push(t);
  }

  return (
    <div className="fluent-glass rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2">
      {/* Timeline Header Controls */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-300">
          التايم لاين متعدد المسارات
        </span>

        <div className="flex items-center gap-1.5">
          <ExtractMp3Button compact />

          <button
            type="button"
            onClick={() => setTimelineZoom(timelineZoom - 16)}
            aria-label="تصغير التايم لاين"
            className="fluent-reveal-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-200"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="font-mono-tech text-[11px] text-sky-300 w-10 text-center tabular-nums" dir="ltr">
            {Math.round((timelineZoom / 64) * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setTimelineZoom(timelineZoom + 16)}
            aria-label="تكبير التايم لاين"
            className="fluent-reveal-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-200"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable LTR Timeline Canvas (Video time always flows Left -> Right universally) */}
      <div
        ref={scrollContainerRef}
        dir="ltr"
        className="editor-scroll relative w-full overflow-x-auto rounded-xl bg-[#050b1a]/90 border border-sky-400/15 select-none touch-pan-x"
      >
        <div
          style={{ width: `${trackWidthPx}px` }}
          className="relative flex flex-col gap-1.5 pb-2 pt-1"
        >
          {/* Time Ruler (clickable to scrub) */}
          <div
            onPointerDown={(e) => handleScrub(e.clientX)}
            onPointerMove={(e) => {
              if (e.buttons === 1) handleScrub(e.clientX);
            }}
            className="relative h-7 border-b border-sky-400/15 cursor-ew-resize"
          >
            {ticks.map((t) => (
              <div
                key={t}
                style={{ left: `${t * timelineZoom}px` }}
                className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
              >
                <span className="font-mono-tech text-[10px] text-slate-400 pl-1 tabular-nums">
                  {formatTimecode(t).replace('.0', '')}
                </span>
                <span className="h-2 w-px bg-sky-400/35" />
              </div>
            ))}
          </div>

          {/* Track 1: Video Clips with Real Filmstrip Thumbnails & Drag Trim Handles */}
          <div className="relative h-14 bg-slate-900/60">
            {mappings.map((m) => {
              const left = m.timelineStart * timelineZoom;
              const width = Math.max(24, m.timelineDuration * timelineZoom);
              const isSelected = m.clip.id === selectedClipId;
              const thumbSrc =
                filmstripFrames.length > 0 && sourceDuration > 0
                  ? filmstripFrames[
                      Math.min(
                        filmstripFrames.length - 1,
                        Math.floor((m.clip.sourceStart / sourceDuration) * filmstripFrames.length)
                      )
                    ]
                  : '';

              return (
                <div
                  key={m.clip.id}
                  onClick={() => {
                    setSelectedClipId(m.clip.id);
                    setIsPlaying(false);
                    setCurrentTime(m.timelineStart);
                  }}
                  style={{ left: `${left}px`, width: `${width}px` }}
                  className={`absolute top-0.5 bottom-0.5 overflow-hidden rounded-lg border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-sky-400 ring-2 ring-sky-400/40 z-10'
                      : 'border-sky-300/25 hover:border-sky-300/60'
                  }`}
                >
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover opacity-65 pointer-events-none"
                    />
                  ) : (
                    <div className="h-full w-full bg-sky-950/70" />
                  )}

                  {/* Left Drag Handle */}
                  {isSelected && (
                    <div
                      role="slider"
                      aria-label="سحب بداية المقطع"
                      aria-valuenow={m.clip.sourceStart}
                      onPointerDown={(e) =>
                        startClipTrimDrag(
                          e,
                          m.clip.id,
                          'start',
                          m.clip.sourceStart,
                          m.clip.sourceEnd,
                          m.clip.speed
                        )
                      }
                      className="absolute left-0 top-0 bottom-0 w-3.5 bg-sky-400/90 hover:bg-sky-300 cursor-ew-resize flex items-center justify-center z-20 touch-none"
                    >
                      <span className="h-5 w-0.5 rounded-full bg-slate-950" />
                    </div>
                  )}

                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/30 px-2.5 py-0.5 flex items-end justify-between pointer-events-none">
                    <span className="font-mono-tech text-[10px] text-white tabular-nums truncate">
                      {m.timelineDuration.toFixed(1)}s
                      {m.clip.speed !== 1 ? ` · ${m.clip.speed}x` : ''}
                    </span>
                  </div>

                  {/* Right Drag Handle */}
                  {isSelected && (
                    <div
                      role="slider"
                      aria-label="سحب نهاية المقطع"
                      aria-valuenow={m.clip.sourceEnd}
                      onPointerDown={(e) =>
                        startClipTrimDrag(
                          e,
                          m.clip.id,
                          'end',
                          m.clip.sourceStart,
                          m.clip.sourceEnd,
                          m.clip.speed
                        )
                      }
                      className="absolute right-0 top-0 bottom-0 w-3.5 bg-sky-400/90 hover:bg-sky-300 cursor-ew-resize flex items-center justify-center z-20 touch-none"
                    >
                      <span className="h-5 w-0.5 rounded-full bg-slate-950" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Track 2: Real PCM Audio Waveform + Silence Indicators */}
          <div
            onClick={(e) => handleScrub(e.clientX)}
            className="relative h-11 bg-[#071128] cursor-pointer"
          >
            <canvas ref={waveformCanvasRef} className="block h-full w-full" />
            {waveformPeaks.length === 0 ? (
              <div className="absolute inset-0 flex items-center justify-start px-2" dir="rtl">
                {isAnalyzingAudio ? (
                  <span className="text-[11px] text-sky-300 font-medium">
                    جاري تحليل الموجة الصوتية ({audioAnalysisProgress}%)...
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void ensureAudioAnalyzed();
                    }}
                    className="rounded-md border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition"
                  >
                    عرض الموجة الصوتية (عند الطلب)
                  </button>
                )}
              </div>
            ) : (
              <span className="pointer-events-none absolute top-0.5 left-1.5 text-[10px] font-mono-tech text-sky-300/70">
                Audio Track · MP3 Ready
              </span>
            )}
          </div>

          {/* Track 3: Captions Track */}
          <div className="relative h-9 bg-slate-900/45">
            {mappedCaptions.length === 0 ? (
              <span className="absolute inset-y-0 left-2 flex items-center text-[11px] text-slate-500 pointer-events-none">
                مسار النصوص التلقائية (Captions)
              </span>
            ) : (
              mappedCaptions.map((c) => {
                const left = c.tlStart * timelineZoom;
                const width = Math.max(22, (c.tlEnd - c.tlStart) * timelineZoom);
                const isSel = c.id === selectedCaptionId;
                return (
                  <button
                    key={`${c.id}-${c.tlStart}`}
                    type="button"
                    onClick={() => {
                      setSelectedCaptionId(c.id);
                      setCurrentTime(c.tlStart + 0.02);
                      setActiveTab('captions');
                    }}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className={`absolute top-1 bottom-1 rounded-md px-1.5 text-[10px] font-medium truncate border transition ${
                      isSel
                        ? 'bg-sky-500 text-slate-950 border-white'
                        : 'bg-sky-500/25 text-sky-100 border-sky-400/40 hover:bg-sky-500/40'
                    }`}
                    dir="auto"
                  >
                    {c.text}
                  </button>
                );
              })
            )}
          </div>

          {/* Global Playhead Needle */}
          <div
            style={{ left: `${currentTime * timelineZoom}px` }}
            className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.9)]"
          >
            <div className="-ml-1.5 h-3 w-3.5 rounded-b-sm bg-sky-400" />
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Crop, RotateCcw, Scissors, Trash2, Volume2, VolumeX } from 'lucide-react';
import { computeTimelineMappings, useEditorStore } from '../../store/editorStore';
import { AspectRatioMode } from '../../types/editor';
import { ExtractMp3Button } from '../ExtractMp3Button';

function secondsToMmSsMs(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const wholeSecs = Math.floor(rem);
  const ms = Math.round((rem - wholeSecs) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function parseMmSsMs(input: string): number | null {
  const cleaned = input.trim();
  // Support MM:SS.ms or MM:SS or pure seconds
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    const val = parseFloat(cleaned);
    return Number.isFinite(val) ? val : null;
  }
  const match = /^(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(cleaned);
  if (!match) return null;
  const mins = parseInt(match[1], 10);
  const secs = parseInt(match[2], 10);
  const msStr = match[3] ? match[3].padEnd(3, '0') : '000';
  const ms = parseInt(msStr, 10);
  if (secs >= 60) return null;
  return mins * 60 + secs + ms / 1000;
}

export const EditColorPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.doc);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const sourceDuration = useEditorStore((s) => s.sourceDuration);
  const currentTime = useEditorStore((s) => s.currentTime);

  const setAspectRatio = useEditorStore((s) => s.setAspectRatio);
  const setColorAdjustments = useEditorStore((s) => s.setColorAdjustments);
  const updateClipProps = useEditorStore((s) => s.updateClipProps);
  const trimClip = useEditorStore((s) => s.trimClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const cutTimelineRange = useEditorStore((s) => s.cutTimelineRange);
  const keepTimelineRange = useEditorStore((s) => s.keepTimelineRange);

  const { totalDuration } = useMemo(
    () => computeTimelineMappings(doc.clips),
    [doc.clips]
  );

  const selectedClip = useMemo(
    () => doc.clips.find((c) => c.id === selectedClipId) ?? doc.clips[0] ?? null,
    [doc.clips, selectedClipId]
  );

  const [rangeStartText, setRangeStartText] = useState('00:00.000');
  const [rangeEndText, setRangeEndText] = useState(secondsToMmSsMs(totalDuration));
  const [cutFeedback, setCutFeedback] = useState<string | null>(null);

  useEffect(() => {
    setRangeEndText(secondsToMmSsMs(totalDuration));
  }, [totalDuration]);

  const handleExactCut = (mode: 'cut' | 'keep') => {
    const startSec = parseMmSsMs(rangeStartText);
    const endSec = parseMmSsMs(rangeEndText);
    if (startSec === null || endSec === null || Math.abs(endSec - startSec) < 0.05) {
      setCutFeedback('أدخل توقيتاً صحيحاً بصيغة MM:SS.ms');
      return;
    }

    const ok =
      mode === 'cut'
        ? cutTimelineRange(startSec, endSec)
        : keepTimelineRange(startSec, endSec);

    if (ok) {
      setCutFeedback(
        mode === 'cut'
          ? 'تم حذف الجزء المحدد وضم المقاطع المتبقية تلقائياً'
          : 'تم الإبقاء على النطاق المحدد فقط'
      );
    } else {
      setCutFeedback('لا يمكن حذف كامل الفيديو — يجب بقاء جزء واحد على الأقل');
    }
  };

  const ratios: Array<{ id: AspectRatioMode; label: string }> = [
    { id: 'original', label: 'الأصلي' },
    { id: '9:16', label: '9:16 ريلز' },
    { id: '16:9', label: '16:9 يوتيوب' },
    { id: '1:1', label: '1:1 مربع' },
  ];

  const speeds = [0.5, 1, 1.5, 2];

  return (
    <div className="space-y-4">
      {/* Exact Time Cut Panel (MM:SS.ms) + Manual Split & Ripple Delete */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-slate-200">
            التقطيع الدقيق بالوقت (MM:SS.ms)
          </h3>
          <span className="font-mono-tech text-[11px] text-sky-300 tabular-nums" dir="ltr">
            المؤشر: {secondsToMmSsMs(currentTime)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2" dir="ltr">
          <div>
            <label className="block text-[11px] text-slate-300 mb-1 text-right" dir="rtl">
              وقت البداية (MM:SS.ms)
            </label>
            <input
              type="text"
              value={rangeStartText}
              onChange={(e) => setRangeStartText(e.target.value)}
              placeholder="00:00.000"
              className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base font-mono-tech text-white tabular-nums focus:border-sky-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setRangeStartText(secondsToMmSsMs(currentTime))}
              className="mt-1 w-full min-h-[44px] rounded-lg border border-sky-400/20 bg-sky-500/10 px-2 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/20"
              dir="rtl"
            >
              تعيين البداية من المؤشر
            </button>
          </div>

          <div>
            <label className="block text-[11px] text-slate-300 mb-1 text-right" dir="rtl">
              وقت النهاية (MM:SS.ms)
            </label>
            <input
              type="text"
              value={rangeEndText}
              onChange={(e) => setRangeEndText(e.target.value)}
              placeholder="00:10.000"
              className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base font-mono-tech text-white tabular-nums focus:border-sky-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setRangeEndText(secondsToMmSsMs(currentTime))}
              className="mt-1 w-full min-h-[44px] rounded-lg border border-sky-400/20 bg-sky-500/10 px-2 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/20"
              dir="rtl"
            >
              تعيين النهاية من المؤشر
            </button>
          </div>
        </div>

        {/* Strictly 4 buttons in one row for manual split & exact cut actions */}
        <div className="grid grid-cols-4 gap-1.5">
          <button
            type="button"
            onClick={splitAtPlayhead}
            className="fluent-reveal-btn min-h-[44px] rounded-xl px-1.5 py-1 text-[11px] sm:text-xs font-semibold text-sky-100 break-words leading-tight flex flex-col items-center justify-center gap-0.5"
          >
            <Scissors className="h-3.5 w-3.5 text-sky-400" />
            <span>قص عند المؤشر</span>
          </button>

          <button
            type="button"
            onClick={() => handleExactCut('cut')}
            className="min-h-[44px] rounded-xl border border-rose-400/40 bg-rose-500/20 px-1.5 py-1 text-[11px] sm:text-xs font-semibold text-rose-100 break-words leading-tight hover:bg-rose-500/30 flex flex-col items-center justify-center gap-0.5"
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-300" />
            <span>حذف النطاق</span>
          </button>

          <button
            type="button"
            onClick={() => handleExactCut('keep')}
            className="fluent-reveal-btn min-h-[44px] rounded-xl px-1.5 py-1 text-[11px] sm:text-xs font-semibold text-sky-100 break-words leading-tight flex flex-col items-center justify-center gap-0.5"
          >
            <Crop className="h-3.5 w-3.5 text-sky-400" />
            <span>إبقاء النطاق</span>
          </button>

          <button
            type="button"
            disabled={doc.clips.length <= 1 || !selectedClip}
            onClick={() => selectedClip && deleteClip(selectedClip.id)}
            className="min-h-[44px] rounded-xl border border-rose-500/35 bg-rose-950/50 px-1.5 py-1 text-[11px] sm:text-xs font-semibold text-rose-200 break-words leading-tight disabled:opacity-35 flex flex-col items-center justify-center gap-0.5"
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-400" />
            <span>حذف الجزء</span>
          </button>
        </div>

        {cutFeedback && (
          <div className="flex items-center gap-2 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
            <CheckCircle2 className="h-4 w-4 text-sky-400 shrink-0" />
            <span>{cutFeedback}</span>
          </div>
        )}
      </div>

      {/* Extract MP3 Audio Button */}
      <div className="border-t border-sky-400/15 pt-3">
        <ExtractMp3Button />
      </div>

      {/* Aspect Ratio Selection (Strictly 4 buttons per row) */}
      <div className="border-t border-sky-400/15 pt-3">
        <h3 className="text-xs font-bold text-slate-200 mb-2">أبعاد العرض (Aspect Ratio)</h3>
        <div className="grid grid-cols-4 gap-1.5">
          {ratios.map((r) => {
            const active = doc.aspectRatio === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => setAspectRatio(r.id)}
                className={`min-h-[44px] rounded-xl px-1.5 py-1.5 text-[11px] sm:text-xs font-semibold break-words leading-tight transition ${
                  active
                    ? 'bg-sky-500 text-slate-950 shadow-sm'
                    : 'fluent-reveal-btn text-slate-200'
                }`}
              >
                {r.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Clip Controls: Speed, Trim, Volume */}
      {selectedClip && (
        <div className="border-t border-sky-400/15 pt-3 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-200">ضبط المقطع المحدد</h3>
            <span className="font-mono-tech text-[11px] text-sky-300 tabular-nums" dir="ltr">
              {selectedClip.sourceStart.toFixed(1)}s → {selectedClip.sourceEnd.toFixed(1)}s
            </span>
          </div>

          {/* 4 Speed presets in one row */}
          <div className="grid grid-cols-4 gap-1.5">
            {speeds.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => updateClipProps(selectedClip.id, { speed: sp })}
                className={`min-h-[44px] rounded-xl px-1.5 py-1.5 text-[11px] sm:text-xs font-mono-tech font-bold break-words leading-tight transition ${
                  Math.abs(selectedClip.speed - sp) < 0.05
                    ? 'bg-sky-500 text-slate-950'
                    : 'fluent-reveal-btn text-slate-200'
                }`}
              >
                {sp}x
              </button>
            ))}
          </div>

          {/* Fine Speed Slider up to 4x */}
          <div className="flex items-center gap-3">
            <label className="text-xs text-slate-300 w-24 shrink-0">السرعة (0.5x–4x)</label>
            <input
              type="range"
              min={0.5}
              max={4}
              step={0.1}
              value={selectedClip.speed}
              onChange={(e) =>
                updateClipProps(selectedClip.id, { speed: parseFloat(e.target.value) })
              }
              className="w-full accent-sky-400 h-6"
            />
            <span className="font-mono-tech text-xs text-sky-300 w-12 text-left tabular-nums" dir="ltr">
              {selectedClip.speed.toFixed(1)}x
            </span>
          </div>

          {/* Trim In / Out Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-300 w-16 shrink-0">بداية القص</label>
              <input
                type="range"
                min={0}
                max={Math.max(0.2, selectedClip.sourceEnd - 0.2)}
                step={0.05}
                value={selectedClip.sourceStart}
                onChange={(e) =>
                  trimClip(selectedClip.id, parseFloat(e.target.value), selectedClip.sourceEnd)
                }
                className="w-full accent-sky-400 h-6"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-300 w-16 shrink-0">نهاية القص</label>
              <input
                type="range"
                min={Math.min(sourceDuration, selectedClip.sourceStart + 0.2)}
                max={Math.max(0.5, sourceDuration)}
                step={0.05}
                value={selectedClip.sourceEnd}
                onChange={(e) =>
                  trimClip(selectedClip.id, selectedClip.sourceStart, parseFloat(e.target.value))
                }
                className="w-full accent-sky-400 h-6"
              />
            </div>
          </div>

          {/* Volume & Mute */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => updateClipProps(selectedClip.id, { muted: !selectedClip.muted })}
              aria-label={selectedClip.muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
              className={`fluent-reveal-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl px-3 text-xs font-semibold ${
                selectedClip.muted ? 'text-rose-300 border-rose-500/40' : 'text-sky-200'
              }`}
            >
              {selectedClip.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              disabled={selectedClip.muted}
              value={selectedClip.volume}
              onChange={(e) =>
                updateClipProps(selectedClip.id, { volume: parseFloat(e.target.value) })
              }
              className="w-full accent-sky-400 h-6 disabled:opacity-40"
            />
            <span className="font-mono-tech text-xs text-sky-300 w-12 text-left tabular-nums" dir="ltr">
              {selectedClip.muted ? '0%' : `${Math.round(selectedClip.volume * 100)}%`}
            </span>
          </div>
        </div>
      )}

      {/* Color Adjustments */}
      <div className="border-t border-sky-400/15 pt-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold text-slate-200">تعديل الألوان والفلاتر</h3>
          <button
            type="button"
            onClick={() =>
              setColorAdjustments({ brightness: 0, contrast: 1, saturation: 1 })
            }
            className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 text-xs text-sky-300 hover:bg-sky-500/10"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>إعادة ضبط</span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          <label className="text-xs text-slate-300 w-20 shrink-0">السطوع</label>
          <input
            type="range"
            min={-0.4}
            max={0.4}
            step={0.02}
            value={doc.colorAdjustments.brightness}
            onChange={(e) => setColorAdjustments({ brightness: parseFloat(e.target.value) })}
            className="w-full accent-sky-400 h-6"
          />
          <span className="font-mono-tech text-xs text-sky-300 w-12 text-left tabular-nums" dir="ltr">
            {Math.round(doc.colorAdjustments.brightness * 100)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <label className="text-xs text-slate-300 w-20 shrink-0">التباين</label>
          <input
            type="range"
            min={0.6}
            max={1.6}
            step={0.02}
            value={doc.colorAdjustments.contrast}
            onChange={(e) => setColorAdjustments({ contrast: parseFloat(e.target.value) })}
            className="w-full accent-sky-400 h-6"
          />
          <span className="font-mono-tech text-xs text-sky-300 w-12 text-left tabular-nums" dir="ltr">
            {Math.round(doc.colorAdjustments.contrast * 100)}%
          </span>
        </div>

        <div className="flex items-center gap-3">
          <label className="text-xs text-slate-300 w-20 shrink-0">التشبع</label>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={doc.colorAdjustments.saturation}
            onChange={(e) => setColorAdjustments({ saturation: parseFloat(e.target.value) })}
            className="w-full accent-sky-400 h-6"
          />
          <span className="font-mono-tech text-xs text-sky-300 w-12 text-left tabular-nums" dir="ltr">
            {Math.round(doc.colorAdjustments.saturation * 100)}%
          </span>
        </div>
      </div>
    </div>
  );
};

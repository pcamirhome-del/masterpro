import React, { useEffect, useState } from 'react';
import { Scissors, CheckCircle2 } from 'lucide-react';
import { useEditorStore } from '../../store/editorStore';

export const SilenceCutterPanel: React.FC = () => {
  const doc = useEditorStore((s) => s.doc);
  const frameDbValues = useEditorStore((s) => s.frameDbValues);
  const isAnalyzingAudio = useEditorStore((s) => s.isAnalyzingAudio);
  const audioAnalysisProgress = useEditorStore((s) => s.audioAnalysisProgress);
  const audioAnalysisStatusText = useEditorStore((s) => s.audioAnalysisStatusText);
  const updateSilenceSettings = useEditorStore((s) => s.updateSilenceSettings);
  const applySilenceRemoval = useEditorStore((s) => s.applySilenceRemoval);
  const ensureAudioAnalyzed = useEditorStore((s) => s.ensureAudioAnalyzed);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Run audio decoding on demand when user opens the Silence Cutter tab
  useEffect(() => {
    if (!frameDbValues && !isAnalyzingAudio) {
      void ensureAudioAnalyzed();
    }
  }, [frameDbValues, isAnalyzingAudio, ensureAudioAnalyzed]);

  const totalSilenceSec = doc.silenceSegments.reduce((sum, s) => sum + (s.end - s.start), 0);

  const handleApply = () => {
    const removed = applySilenceRemoval();
    if (removed > 0) {
      setFeedback(`تم حذف ${removed} فاصل صامت وتوفير ${totalSilenceSec.toFixed(1)} ثانية`);
    } else {
      setFeedback('لم يتم العثور على فترات صمت مطابقة للإعدادات الحالية');
    }
  };

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-white">تقطيع الفواصل الصامتة التلقائي</h3>
          <p className="text-xs text-slate-400">
            تحليل حقيقي لمستوى الصوت (Web Audio RMS / dBFS)
          </p>
        </div>
        <div className="text-left font-mono-tech tabular-nums" dir="ltr">
          <div className="text-xs font-bold text-rose-300">
            {doc.silenceSegments.length} pauses
          </div>
          <div className="text-[11px] text-slate-400">
            -{totalSilenceSec.toFixed(1)}s
          </div>
        </div>
      </div>

      {isAnalyzingAudio && (
        <div className="rounded-xl border border-sky-400/25 bg-[#071128] p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="text-sky-100 truncate">
              {audioAnalysisStatusText || 'جاري تحليل الصوت لاكتشاف الصمت...'}
            </span>
            <span className="font-mono-tech text-sky-300 tabular-nums shrink-0" dir="ltr">
              {audioAnalysisProgress}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              style={{ width: `${audioAnalysisProgress}%` }}
              className="h-full bg-sky-400 transition-all duration-150"
            />
          </div>
        </div>
      )}

      {/* Threshold Slider */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-200">عتبة الصمت (Silence Threshold)</span>
          <span className="font-mono-tech text-sky-300 tabular-nums" dir="ltr">
            {doc.silenceSettings.thresholdDb} dB
          </span>
        </div>
        <input
          type="range"
          min={-50}
          max={-15}
          step={1}
          value={doc.silenceSettings.thresholdDb}
          onChange={(e) =>
            updateSilenceSettings({ thresholdDb: parseInt(e.target.value, 10) })
          }
          className="w-full accent-sky-400 h-6"
        />
      </div>

      {/* Min Silence Duration */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-200">الحد الأدنى لمدة الصمت</span>
          <span className="font-mono-tech text-sky-300 tabular-nums" dir="ltr">
            {doc.silenceSettings.minSilenceMs} ms
          </span>
        </div>
        <input
          type="range"
          min={300}
          max={2000}
          step={50}
          value={doc.silenceSettings.minSilenceMs}
          onChange={(e) =>
            updateSilenceSettings({ minSilenceMs: parseInt(e.target.value, 10) })
          }
          className="w-full accent-sky-400 h-6"
        />
      </div>

      {/* Safety Padding */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-200">هامش الأمان حول الكلام (Padding)</span>
          <span className="font-mono-tech text-sky-300 tabular-nums" dir="ltr">
            {doc.silenceSettings.paddingMs} ms
          </span>
        </div>
        <input
          type="range"
          min={100}
          max={250}
          step={10}
          value={doc.silenceSettings.paddingMs}
          onChange={(e) =>
            updateSilenceSettings({ paddingMs: parseInt(e.target.value, 10) })
          }
          className="w-full accent-sky-400 h-6"
        />
      </div>

      <button
        type="button"
        disabled={isAnalyzingAudio || !frameDbValues || doc.silenceSegments.length === 0}
        onClick={handleApply}
        className="w-full min-h-[48px] rounded-xl bg-sky-500 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 hover:bg-sky-400 active:scale-[0.99] transition disabled:opacity-45 disabled:cursor-not-allowed"
      >
        <Scissors className="h-4 w-4" />
        <span>
          {isAnalyzingAudio
            ? 'جاري تحليل الصوت...'
            : `حذف جميع الفواصل الصامتة (${doc.silenceSegments.length})`}
        </span>
      </button>

      {feedback && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}
    </div>
  );
};

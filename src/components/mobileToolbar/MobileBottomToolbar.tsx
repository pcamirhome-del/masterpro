import React from 'react';
import {
  Scissors,
  Undo2,
  Redo2,
  Trash2,
  SlidersHorizontal,
  AudioLines,
  Captions,
  Download,
} from 'lucide-react';
import { ActiveToolTab, useEditorStore } from '../../store/editorStore';

export const MobileBottomToolbar: React.FC = () => {
  const activeTab = useEditorStore((s) => s.activeTab);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const doc = useEditorStore((s) => s.doc);
  const past = useEditorStore((s) => s.past);
  const future = useEditorStore((s) => s.future);

  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);

  const tabs: Array<{ id: ActiveToolTab; label: string; icon: React.ReactNode }> = [
    { id: 'edit', label: 'التحرير والألوان', icon: <SlidersHorizontal className="h-4 w-4" /> },
    { id: 'silence', label: 'تقطيع الصمت', icon: <AudioLines className="h-4 w-4" /> },
    { id: 'captions', label: 'كتابة الكلام', icon: <Captions className="h-4 w-4" /> },
    { id: 'export', label: 'تصدير 4K', icon: <Download className="h-4 w-4" /> },
  ];

  return (
    <div className="fluent-glass-elevated rounded-2xl p-2 space-y-1.5">
      {/* Row 1: Strictly 4 quick edit buttons per row */}
      <div className="grid grid-cols-4 gap-1.5">
        <button
          type="button"
          onClick={splitAtPlayhead}
          className="fluent-reveal-btn flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] sm:text-xs font-semibold text-slate-100 break-words leading-tight text-center"
        >
          <Scissors className="h-4 w-4 text-sky-400 shrink-0" />
          <span>تقسيم</span>
        </button>

        <button
          type="button"
          disabled={past.length === 0}
          onClick={undo}
          className="fluent-reveal-btn flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] sm:text-xs font-semibold text-slate-100 break-words leading-tight text-center disabled:opacity-35"
        >
          <Undo2 className="h-4 w-4 text-sky-300 shrink-0" />
          <span>تراجع</span>
        </button>

        <button
          type="button"
          disabled={future.length === 0}
          onClick={redo}
          className="fluent-reveal-btn flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] sm:text-xs font-semibold text-slate-100 break-words leading-tight text-center disabled:opacity-35"
        >
          <Redo2 className="h-4 w-4 text-sky-300 shrink-0" />
          <span>إعادة</span>
        </button>

        <button
          type="button"
          disabled={doc.clips.length <= 1 || !selectedClipId}
          onClick={() => selectedClipId && deleteClip(selectedClipId)}
          className="fluent-reveal-btn flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] sm:text-xs font-semibold text-rose-200 break-words leading-tight text-center disabled:opacity-35"
        >
          <Trash2 className="h-4 w-4 text-rose-400 shrink-0" />
          <span>حذف الجزء</span>
        </button>
      </div>

      {/* Row 2: Strictly 4 tool mode tabs per row */}
      <div className="grid grid-cols-4 gap-1.5">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] sm:text-xs font-bold break-words leading-tight text-center transition ${
                active
                  ? 'bg-sky-500 text-slate-950 shadow-md'
                  : 'fluent-reveal-btn text-slate-200'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

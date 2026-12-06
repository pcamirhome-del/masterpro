import React, { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FolderOpen, Trash2, X, Film } from 'lucide-react';
import { db, subscribeProjectSync } from '../db/localHistory';
import { useEditorStore } from '../store/editorStore';
import { ProjectRecord } from '../types/editor';
import { formatTimecode } from './VideoPreview';

interface LocalHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const LocalHistoryDrawer: React.FC<LocalHistoryDrawerProps> = ({ open, onClose }) => {
  const activeProjectId = useEditorStore((s) => s.projectId);
  const openProject = useEditorStore((s) => s.openProject);
  const deleteProjectById = useEditorStore((s) => s.deleteProjectById);

  // Live reactive IndexedDB query (zero manual reload!)
  const projects = useLiveQuery(
    () => db.projects.orderBy('updatedAt').reverse().toArray(),
    []
  );

  // Subscribe to BroadcastChannel for instant multi-tab sync
  useEffect(() => {
    const unsubscribe = subscribeProjectSync(() => {
      // Dexie useLiveQuery automatically reacts to IndexedDB writes;
      // keeping subscription ensures instant cross-tab awareness.
    });
    return unsubscribe;
  }, []);

  if (!open) return null;

  const handleOpen = async (p: ProjectRecord) => {
    await openProject(p);
    onClose();
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm">
      <div className="fluent-glass-elevated flex h-full w-full max-w-md flex-col p-4">
        <div className="flex items-center justify-between border-b border-sky-400/15 pb-3">
          <div>
            <h2 className="text-base font-bold text-white">السجل المحلي (OPFS + IndexedDB)</h2>
            <p className="text-xs text-slate-400">
              المشاريع محفوظة على جهازك وتعمل بدون إنترنت
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق السجل"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="editor-scroll mt-3 flex-1 space-y-2.5 overflow-y-auto pl-1">
          {!projects || projects.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-slate-400">
              <Film className="h-10 w-10 text-sky-400/50 mb-2" />
              <p className="text-sm font-medium text-slate-200">لا توجد مشاريع محفوظة بعد</p>
              <p className="text-xs text-slate-400 mt-1">
                استورد أي فيديو وسيتم حفظه محلياً تلقائياً
              </p>
            </div>
          ) : (
            projects.map((p) => {
              const isCurrent = p.id === activeProjectId;
              return (
                <div
                  key={p.id}
                  className={`flex items-center gap-3 rounded-xl border p-2.5 transition ${
                    isCurrent
                      ? 'border-sky-400/60 bg-sky-500/15'
                      : 'border-sky-400/15 bg-[#071128]/70'
                  }`}
                >
                  {p.thumbnailDataUrl ? (
                    <img
                      src={p.thumbnailDataUrl}
                      alt={p.name}
                      loading="lazy"
                      className="h-16 w-24 shrink-0 rounded-lg object-cover bg-black"
                    />
                  ) : (
                    <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg bg-slate-900">
                      <Film className="h-6 w-6 text-slate-500" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white">{p.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 font-mono-tech tabular-nums" dir="ltr">
                      <span>{formatTimecode(p.editedDuration)}</span>
                      <span>·</span>
                      <span>{p.sourceWidth}×{p.sourceHeight}</span>
                      <span>·</span>
                      <span>{formatBytes(p.fileSizeBytes)}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {new Date(p.updatedAt).toLocaleDateString('ar-EG', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </p>
                  </div>

                  <div className="flex flex-col gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpen(p)}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-lg bg-sky-500 px-3 text-xs font-bold text-slate-950 hover:bg-sky-400"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>فتح</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteProjectById(p.id, p.opfsFileName)}
                      aria-label={`حذف ${p.name}`}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

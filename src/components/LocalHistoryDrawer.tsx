import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AudioLines,
  Download,
  Film,
  FolderOpen,
  Music,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { db, loadVideoFromOPFS, subscribeProjectSync } from '../db/localHistory';
import { useEditorStore } from '../store/editorStore';
import { ProjectRecord } from '../types/editor';
import { formatTimecode } from './VideoPreview';

interface LocalHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
}

type HistoryFilter = 'all' | 'video' | 'mp3';

function isAudioRecord(p: ProjectRecord): boolean {
  return (
    p.mimeType.startsWith('audio/') ||
    /\.(mp3|wav|m4a|ogg|aac)$/i.test(p.fileName || p.name)
  );
}

export const LocalHistoryDrawer: React.FC<LocalHistoryDrawerProps> = ({ open, onClose }) => {
  const activeProjectId = useEditorStore((s) => s.projectId);
  const openProject = useEditorStore((s) => s.openProject);
  const deleteProjectById = useEditorStore((s) => s.deleteProjectById);

  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [syncTick, setSyncTick] = useState(0);
  const [previewProject, setPreviewProject] = useState<ProjectRecord | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewTokenRef = useRef(0);

  // Live reactive IndexedDB query + instant cross-tab BroadcastChannel sync (zero reload!)
  const projects = useLiveQuery(
    () => db.projects.orderBy('updatedAt').reverse().toArray(),
    [syncTick]
  );

  // Subscribe to BroadcastChannel for instant multi-tab sync with proper cleanup on unmount
  useEffect(() => {
    const unsubscribe = subscribeProjectSync(() => {
      setSyncTick((n) => n + 1);
    });
    return unsubscribe;
  }, []);

  const closeEmbeddedPlayer = () => {
    previewTokenRef.current++;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setPreviewProject(null);
    setPreviewError(null);
    setIsLoadingPreview(false);
  };

  // Cleanup embedded player URL when drawer closes or unmounts
  useEffect(() => {
    if (!open) {
      closeEmbeddedPlayer();
    }
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, [open]);

  const counts = useMemo(() => {
    const list = projects ?? [];
    let audio = 0;
    for (const p of list) {
      if (isAudioRecord(p)) audio++;
    }
    return {
      all: list.length,
      video: list.length - audio,
      mp3: audio,
    };
  }, [projects]);

  const filteredProjects = useMemo(() => {
    const list = projects ?? [];
    if (filter === 'mp3') return list.filter((p) => isAudioRecord(p));
    if (filter === 'video') return list.filter((p) => !isAudioRecord(p));
    return list;
  }, [projects, filter]);

  if (!open) return null;

  const handleOpenInEditor = async (p: ProjectRecord) => {
    closeEmbeddedPlayer();
    await openProject(p);
    onClose();
  };

  const handlePlayEmbedded = async (p: ProjectRecord) => {
    const token = ++previewTokenRef.current;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewProject(p);
    setPreviewUrl(null);
    setPreviewError(null);
    setIsLoadingPreview(true);

    try {
      const blob = await loadVideoFromOPFS(p.opfsFileName);
      if (token !== previewTokenRef.current) return;
      if (!blob) {
        setPreviewError('لم يتم العثور على الملف في التخزين المحلي (OPFS)');
        setIsLoadingPreview(false);
        return;
      }
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      setPreviewUrl(url);
      setIsLoadingPreview(false);
    } catch {
      if (token !== previewTokenRef.current) return;
      setPreviewError('تعذر تشغيل الملف محلياً');
      setIsLoadingPreview(false);
    }
  };

  const handleDownloadPreview = () => {
    if (!previewUrl || !previewProject) return;
    const isAudio = isAudioRecord(previewProject);
    const defaultExt = isAudio ? '.mp3' : '.mp4';
    const rawName = previewProject.fileName || previewProject.name || 'qascut_media';
    const downloadName = /\.[a-z0-9]{2,5}$/i.test(rawName) ? rawName : `${rawName}${defaultExt}`;
    const link = document.createElement('a');
    link.href = previewUrl;
    link.download = downloadName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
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
              اضغط على أي فيديو أو ملف MP3 لتشغيله في شاشة مدمجة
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

        {/* Media Filter Tabs (All / Videos / MP3 Audio) */}
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`min-h-[44px] rounded-xl px-2 text-xs font-bold transition ${
              filter === 'all'
                ? 'bg-sky-500 text-slate-950'
                : 'fluent-reveal-btn text-slate-200'
            }`}
          >
            الكل ({counts.all})
          </button>
          <button
            type="button"
            onClick={() => setFilter('video')}
            className={`min-h-[44px] rounded-xl px-2 text-xs font-bold flex items-center justify-center gap-1 transition ${
              filter === 'video'
                ? 'bg-sky-500 text-slate-950'
                : 'fluent-reveal-btn text-slate-200'
            }`}
          >
            <Film className="h-3.5 w-3.5 shrink-0" />
            <span>فيديو ({counts.video})</span>
          </button>
          <button
            type="button"
            onClick={() => setFilter('mp3')}
            className={`min-h-[44px] rounded-xl px-2 text-xs font-bold flex items-center justify-center gap-1 transition ${
              filter === 'mp3'
                ? 'bg-sky-500 text-slate-950'
                : 'fluent-reveal-btn text-slate-200'
            }`}
          >
            <Music className="h-3.5 w-3.5 shrink-0" />
            <span>صوتيات MP3 ({counts.mp3})</span>
          </button>
        </div>

        <div className="editor-scroll mt-3 flex-1 space-y-2.5 overflow-y-auto pl-1">
          {filteredProjects.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-slate-400">
              {filter === 'mp3' ? (
                <>
                  <Music className="h-10 w-10 text-sky-400/50 mb-2" />
                  <p className="text-sm font-medium text-slate-200">لا توجد صوتيات MP3 محفوظة بعد</p>
                  <p className="text-xs text-slate-400 mt-1">
                    استورد ملف صوتي أو اضغط &quot;حفظ الصوت MP3&quot; من أي فيديو وسيظهر هنا
                  </p>
                </>
              ) : (
                <>
                  <Film className="h-10 w-10 text-sky-400/50 mb-2" />
                  <p className="text-sm font-medium text-slate-200">لا توجد مشاريع محفوظة بعد</p>
                  <p className="text-xs text-slate-400 mt-1">
                    استورد أي فيديو وسيتم حفظه محلياً تلقائياً
                  </p>
                </>
              )}
            </div>
          ) : (
            filteredProjects.map((p) => {
              const isCurrent = p.id === activeProjectId;
              const isAudio = isAudioRecord(p);
              return (
                <div
                  key={p.id}
                  onClick={() => void handlePlayEmbedded(p)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void handlePlayEmbedded(p);
                    }
                  }}
                  className={`flex items-center gap-3 rounded-xl border p-2.5 transition cursor-pointer hover:border-sky-400/50 ${
                    isCurrent
                      ? 'border-sky-400/60 bg-sky-500/15'
                      : 'border-sky-400/15 bg-[#071128]/70'
                  }`}
                >
                  <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-slate-900 flex items-center justify-center">
                    {isAudio ? (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-sky-950 to-slate-950">
                        <Music className="h-5 w-5 text-sky-400" />
                        <span className="font-mono-tech text-[10px] font-bold text-sky-300">MP3</span>
                      </div>
                    ) : p.thumbnailDataUrl ? (
                      <img
                        src={p.thumbnailDataUrl}
                        alt={p.name}
                        loading="lazy"
                        className="h-full w-full object-cover bg-black"
                      />
                    ) : (
                      <Film className="h-6 w-6 text-slate-500" />
                    )}
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-85 hover:bg-black/45 transition"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-500/90 text-slate-950 shadow">
                        <Play className="h-4 w-4 fill-current" />
                      </span>
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white">{p.name}</p>
                    <div
                      className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 font-mono-tech tabular-nums"
                      dir="ltr"
                    >
                      <span>{formatTimecode(p.editedDuration || p.sourceDuration)}</span>
                      <span>·</span>
                      <span>{isAudio ? 'MP3' : `${p.sourceWidth}×${p.sourceHeight}`}</span>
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

                  <div
                    className="flex flex-col gap-1.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenInEditor(p)}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-lg bg-sky-500 px-3 text-xs font-bold text-slate-950 hover:bg-sky-400"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>فتح</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (previewProject?.id === p.id) closeEmbeddedPlayer();
                        void deleteProjectById(p.id, p.opfsFileName);
                      }}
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

      {/* Embedded In-App Media Player Modal */}
      {previewProject && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-3 sm:p-6 backdrop-blur-md"
          onClick={closeEmbeddedPlayer}
        >
          <div
            className="fluent-glass-elevated flex w-full max-w-3xl flex-col gap-3 rounded-2xl p-3.5 sm:p-5 border border-sky-400/25 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Player Header */}
            <div className="flex items-center justify-between gap-3 border-b border-sky-400/15 pb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                {isAudioRecord(previewProject) ? (
                  <Music className="h-5 w-5 text-sky-400 shrink-0" />
                ) : (
                  <Film className="h-5 w-5 text-sky-400 shrink-0" />
                )}
                <div className="min-w-0">
                  <h3 className="truncate text-sm sm:text-base font-bold text-white">
                    {previewProject.name}
                  </h3>
                  <p className="text-[11px] text-slate-400 font-mono-tech tabular-nums" dir="ltr">
                    {isAudioRecord(previewProject)
                      ? 'Audio MP3'
                      : `${previewProject.sourceWidth}×${previewProject.sourceHeight}`}{' '}
                    · {formatBytes(previewProject.fileSizeBytes)}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={closeEmbeddedPlayer}
                aria-label="إغلاق المشغل المدمج"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 hover:bg-white/10 shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Player Body */}
            <div className="relative flex min-h-[200px] items-center justify-center overflow-hidden rounded-xl bg-black/90 border border-sky-400/15">
              {isLoadingPreview ? (
                <div className="py-12 text-center text-xs text-sky-300">
                  جاري تحميل الملف من التخزين المحلي...
                </div>
              ) : previewError ? (
                <div className="py-12 px-4 text-center text-xs text-rose-300">
                  {previewError}
                </div>
              ) : previewUrl ? (
                isAudioRecord(previewProject) ? (
                  <div className="flex w-full flex-col items-center gap-4 p-6 bg-gradient-to-b from-[#071128] to-[#040917]">
                    <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-500/15 border border-sky-400/30">
                      <AudioLines className="h-8 w-8 text-sky-400" />
                    </div>
                    <audio
                      src={previewUrl}
                      controls
                      autoPlay
                      className="w-full max-w-md"
                    />
                  </div>
                ) : (
                  <video
                    src={previewUrl}
                    controls
                    playsInline
                    autoPlay
                    className="max-h-[62vh] w-full bg-black object-contain"
                  />
                )
              ) : null}
            </div>

            {/* Player Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleOpenInEditor(previewProject)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-bold text-slate-950 hover:bg-sky-400 transition"
                >
                  <FolderOpen className="h-4 w-4" />
                  <span>فتح في المحرر</span>
                </button>

                {previewUrl && (
                  <button
                    type="button"
                    onClick={handleDownloadPreview}
                    className="fluent-reveal-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-sky-100"
                  >
                    <Download className="h-4 w-4 text-sky-400" />
                    <span>تنزيل</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={closeEmbeddedPlayer}
                className="fluent-reveal-btn inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 text-xs font-semibold text-slate-200"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

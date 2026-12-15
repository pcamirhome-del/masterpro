import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AudioLines,
  Captions,
  Film,
  FolderClock,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import { LocalHistoryDrawer } from './components/LocalHistoryDrawer';
import { MobileBottomToolbar } from './components/mobileToolbar/MobileBottomToolbar';
import { CaptionsPanel } from './components/panels/CaptionsPanel';
import { EditColorPanel } from './components/panels/EditColorPanel';
import { ExportPanel } from './components/panels/ExportPanel';
import { SilenceCutterPanel } from './components/panels/SilenceCutterPanel';
import { OfflineIndicator, PWAInstallButton, PWAUpdateToast } from './components/PWAControls';
import { MultiTrackTimeline } from './components/timeline/MultiTrackTimeline';
import { formatTimecode, VideoPreview } from './components/VideoPreview';
import { db, subscribeProjectSync } from './db/localHistory';
import { useEditorStore } from './store/editorStore';

export default function App() {
  const videoBlobUrl = useEditorStore((s) => s.videoBlobUrl);
  const projectName = useEditorStore((s) => s.projectName);
  const isImporting = useEditorStore((s) => s.isImporting);
  const importProgress = useEditorStore((s) => s.importProgress);
  const importStatusText = useEditorStore((s) => s.importStatusText);
  const errorBanner = useEditorStore((s) => s.errorBanner);
  const activeTab = useEditorStore((s) => s.activeTab);

  const importVideoFile = useEditorStore((s) => s.importVideoFile);
  const openProject = useEditorStore((s) => s.openProject);
  const closeActiveProject = useEditorStore((s) => s.closeActiveProject);
  const clearError = useEditorStore((s) => s.clearError);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [syncTick, setSyncTick] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeProjectSync(() => {
      setSyncTick((n) => n + 1);
    });
    return unsubscribe;
  }, []);

  const savedProjects = useLiveQuery(
    () => db.projects.orderBy('updatedAt').reverse().toArray(),
    [syncTick]
  );

  // Ensure any Blob URL is revoked if app unmounts
  useEffect(() => {
    return () => {
      closeActiveProject();
    };
  }, [closeActiveProject]);

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    await importVideoFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (
      file &&
      (file.type.startsWith('video/') ||
        file.type.startsWith('audio/') ||
        /\.(mp3|wav|m4a|ogg|aac|webm)$/i.test(file.name))
    ) {
      void handleFileSelected(file);
    }
  };

  return (
    <div className="min-h-screen flex flex-col overflow-x-hidden text-slate-100">
      {/* Hidden Universal Video & Audio Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,audio/*,.mp3,.wav,.m4a,.ogg,.aac,.webm"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handleFileSelected(f);
        }}
      />

      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-30 fluent-glass border-x-0 border-t-0 px-3 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt="QasCut Studio"
            className="h-8 w-8 rounded-lg shrink-0"
          />
          <span className="text-base sm:text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0">
            QasCut Studio
          </span>
          {videoBlobUrl && projectName && (
            <span className="hidden md:inline-block truncate max-w-[200px] text-xs text-slate-400">
              · {projectName}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="fluent-reveal-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs font-semibold text-slate-100 whitespace-nowrap"
          >
            <FolderClock className="h-4 w-4 text-sky-400 shrink-0" />
            <span>السجل ({savedProjects?.length ?? 0})</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-500 px-3 text-xs font-bold text-slate-950 hover:bg-sky-400 active:scale-95 transition whitespace-nowrap"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>فيديو جديد</span>
          </button>

          <PWAInstallButton />
        </div>
      </header>

      {/* Error Alert */}
      {errorBanner && (
        <div className="mx-auto mt-3 w-full max-w-5xl px-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/75 px-4 py-2.5 text-xs text-rose-100">
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={clearError}
              aria-label="إغلاق التنبيه"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg hover:bg-white/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-2.5 sm:px-5 py-3 flex flex-col gap-3">
        {isImporting ? (
          <div className="fluent-glass mx-auto my-auto w-full max-w-md rounded-2xl p-6 text-center space-y-4">
            <Film className="mx-auto h-10 w-10 text-sky-400 animate-pulse" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-white">جاري تجهيز الفيديو محلياً</h2>
              <p className="text-xs text-slate-300">{importStatusText}</p>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                style={{ width: `${importProgress}%` }}
                className="h-full bg-sky-400 transition-all duration-150"
              />
            </div>
            <p className="font-mono-tech text-xs text-sky-300 tabular-nums" dir="ltr">
              {importProgress}%
            </p>
          </div>
        ) : !videoBlobUrl ? (
          /* Welcome / Dropzone Workspace */
          <div className="mx-auto my-auto w-full max-w-4xl space-y-5 py-4">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`fluent-glass rounded-3xl p-6 sm:p-10 text-center transition ${
                isDragging ? 'border-sky-400 bg-sky-500/15' : ''
              }`}
            >
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-500/15 border border-sky-400/30">
                <Upload className="h-8 w-8 text-sky-400" />
              </div>

              <h1 className="text-xl sm:text-3xl font-extrabold text-white text-balance">
                مونتاج فيديو احترافي محلي بالكامل — بدون رفع للسحابة
              </h1>
              <p className="mx-auto mt-2.5 max-w-2xl text-sm text-slate-300 leading-relaxed">
                قص الفواصل الصامتة تلقائياً، استخرج الكلام المنطوق بالعربية والإنجليزية والإسبانية
                عبر Whisper AI، وصدّر فيديوهاتك بدقة تصل إلى 4K UHD داخل متصفحك مجاناً.
              </p>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-sky-500 px-6 text-sm font-bold text-slate-950 shadow-lg hover:bg-sky-400 active:scale-95 transition"
                >
                  <Upload className="h-4 w-4" />
                  <span>اختر فيديو أو صوتاً من جهازك (MP4 / MOV / MP3 / WAV)</span>
                </button>
              </div>

              {/* Real Engine Capabilities Summary */}
              <div className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-3 text-right">
                <div className="rounded-2xl border border-sky-400/15 bg-[#071128]/70 p-4">
                  <AudioLines className="h-5 w-5 text-sky-400 mb-2" />
                  <h2 className="text-sm font-bold text-white">تقطيع الصمت الذكي</h2>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    تحليل حقيقي لمستوى dBFS عبر Web Audio API مع تحكم بالعتبة والهامش.
                  </p>
                </div>
                <div className="rounded-2xl border border-sky-400/15 bg-[#071128]/70 p-4">
                  <Captions className="h-5 w-5 text-sky-400 mb-2" />
                  <h2 className="text-sm font-bold text-white">كتابة الكلام (AR / EN / ES)</h2>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    تشغيل Whisper ONNX محلياً ورسم الحروف العربية متصلة عبر Canvas RTL.
                  </p>
                </div>
                <div className="rounded-2xl border border-sky-400/15 bg-[#071128]/70 p-4">
                  <Film className="h-5 w-5 text-sky-400 mb-2" />
                  <h2 className="text-sm font-bold text-white">تصدير حقيقي حتى 4K</h2>
                  <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                    محرك هجين WebCodecs Hardware + FFmpeg.wasm لإخراج MP4 فعلي.
                  </p>
                </div>
              </div>
            </div>

            {/* Quick Resume Recent Local Projects */}
            {savedProjects && savedProjects.length > 0 && (
              <div className="fluent-glass rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-white">المشاريع المحفوظة محلياً</h2>
                  <button
                    type="button"
                    onClick={() => setHistoryOpen(true)}
                    className="min-h-[44px] px-2 text-xs font-semibold text-sky-300 hover:underline"
                  >
                    عرض الكل ({savedProjects.length})
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {savedProjects.slice(0, 3).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void openProject(p)}
                      className="fluent-reveal-btn flex items-center gap-3 rounded-xl p-2 text-right"
                    >
                      {p.thumbnailDataUrl ? (
                        <img
                          src={p.thumbnailDataUrl}
                          alt={p.name}
                          loading="lazy"
                          className="h-14 w-20 rounded-lg object-cover bg-black shrink-0"
                        />
                      ) : (
                        <div className="flex h-14 w-20 items-center justify-center rounded-lg bg-slate-900 shrink-0">
                          <Film className="h-5 w-5 text-slate-500" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-white">{p.name}</p>
                        <p className="mt-1 font-mono-tech text-[11px] text-sky-300 tabular-nums" dir="ltr">
                          {formatTimecode(p.editedDuration)} · {p.sourceWidth}×{p.sourceHeight}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Active Multi-Track Pro Editor */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
            {/* Stage + Timeline + Mobile Bottom Action Bar */}
            <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-2.5">
              <VideoPreview />
              <MultiTrackTimeline />
              <MobileBottomToolbar />
            </div>

            {/* Contextual Tool Inspector */}
            <div className="lg:col-span-5 xl:col-span-4 fluent-glass rounded-2xl p-3.5 sm:p-4">
              {activeTab === 'edit' && <EditColorPanel />}
              {activeTab === 'silence' && <SilenceCutterPanel />}
              {activeTab === 'captions' && <CaptionsPanel />}
              {activeTab === 'export' && <ExportPanel />}
            </div>
          </div>
        )}
      </main>

      {/* Fixed/Bottom Attribution Footer */}
      <footer className="mt-auto border-t border-sky-400/15 bg-[#050b1a]/80 px-4 py-3 text-center pb-safe">
        <p className="font-mono-tech text-xs text-slate-400" dir="ltr">
          Developed by Amir Lamay | Offline Media Engine
        </p>
      </footer>

      <LocalHistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <OfflineIndicator />
      <PWAUpdateToast />
    </div>
  );
}

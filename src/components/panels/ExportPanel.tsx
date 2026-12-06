import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Film, StopCircle } from 'lucide-react';
import { resolveOutputDimensions } from '../../engines/ffmpegEngine';
import { exportProjectToMp4 } from '../../engines/webcodecsExporter';
import { computeTimelineMappings, useEditorStore } from '../../store/editorStore';
import { ExportConfig, ExportFps, ExportProgress, ExportResolution } from '../../types/editor';

export const ExportPanel: React.FC = () => {
  const sourceFile = useEditorStore((s) => s.sourceFile);
  const projectName = useEditorStore((s) => s.projectName);
  const sourceWidth = useEditorStore((s) => s.sourceWidth);
  const sourceHeight = useEditorStore((s) => s.sourceHeight);
  const doc = useEditorStore((s) => s.doc);

  const [resolution, setResolution] = useState<ExportResolution>('1080p');
  const [fps, setFps] = useState<ExportFps>(30);
  const [engine, setEngine] = useState<ExportConfig['engine']>('auto');

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportedUrl, setExportedUrl] = useState<string | null>(null);
  const [exportedSizeMb, setExportedSizeMb] = useState<number>(0);

  const abortRef = useRef<AbortController | null>(null);

  // Strict Blob URL cleanup on change or unmount
  useEffect(() => {
    return () => {
      if (exportedUrl) URL.revokeObjectURL(exportedUrl);
    };
  }, [exportedUrl]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const { totalDuration } = useMemo(() => computeTimelineMappings(doc.clips), [doc.clips]);

  const dimInfo = useMemo(
    () => resolveOutputDimensions(resolution, doc.aspectRatio, sourceWidth, sourceHeight),
    [resolution, doc.aspectRatio, sourceWidth, sourceHeight]
  );

  // Estimated output size in MB = ((videoBitrate + 128kbps audio) * duration) / 8 / 1024^2
  const estimatedMb = useMemo(() => {
    const totalBitsPerSec = dimInfo.bitrate + 128_000;
    return (totalBitsPerSec * totalDuration) / 8 / (1024 * 1024);
  }, [dimInfo.bitrate, totalDuration]);

  const handleStartExport = async () => {
    if (!sourceFile || isExporting) return;

    if (exportedUrl) {
      URL.revokeObjectURL(exportedUrl);
      setExportedUrl(null);
    }

    setErrorMsg(null);
    setIsExporting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const mp4Blob = await exportProjectToMp4({
        sourceFile,
        clips: doc.clips,
        captions: doc.captions,
        captionStyle: doc.captionStyle,
        colorAdjustments: doc.colorAdjustments,
        aspectRatio: doc.aspectRatio,
        sourceWidth,
        sourceHeight,
        config: { resolution, fps, engine },
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });

      const outUrl = URL.createObjectURL(mp4Blob);
      setExportedUrl(outUrl);
      setExportedSizeMb(mp4Blob.size / (1024 * 1024));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل تصدير الفيديو';
      setErrorMsg(msg);
    } finally {
      setIsExporting(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const safeFileName = `${(projectName || 'qascut_video').replace(/[^a-zA-Z0-9\u0600-\u06FF_-]/g, '_')}_${resolution}.mp4`;

  return (
    <div className="space-y-3.5">
      <div>
        <h3 className="text-sm font-bold text-white">تصدير MP4 حقيقي (360p حتى 4K)</h3>
        <p className="text-xs text-slate-400">
          ترميز فعلي داخل المتصفح عبر WebCodecs Hardware أو FFmpeg.wasm
        </p>
      </div>

      {/* Strict Mobile Select Rule: Max 2 selects side-by-side, 3rd select col-span-2 full width */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs text-slate-300 mb-1">الدقة (Resolution)</label>
          <select
            value={resolution}
            disabled={isExporting}
            onChange={(e) => setResolution(e.target.value as ExportResolution)}
            className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base text-white"
          >
            <option value="360p">360p (1 Mbps)</option>
            <option value="480p">480p (2.5 Mbps)</option>
            <option value="720p">720p HD (5 Mbps)</option>
            <option value="1080p">1080p FHD (10 Mbps)</option>
            <option value="1440p">2K / 1440p (18 Mbps)</option>
            <option value="2160p">4K UHD (38 Mbps)</option>
          </select>
        </div>

        <div>
          <label className="block text-xs text-slate-300 mb-1">معدل الإطارات (FPS)</label>
          <select
            value={fps}
            disabled={isExporting}
            onChange={(e) => setFps(parseInt(e.target.value, 10) as ExportFps)}
            className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base text-white"
          >
            <option value={24}>24 FPS</option>
            <option value={30}>30 FPS</option>
            <option value={60}>60 FPS</option>
          </select>
        </div>

        <div className="col-span-2 w-full">
          <label className="block text-xs text-slate-300 mb-1">محرك المعالجة</label>
          <select
            value={engine}
            disabled={isExporting}
            onChange={(e) => setEngine(e.target.value as ExportConfig['engine'])}
            className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-3 text-base text-white"
          >
            <option value="auto">تلقائي (WebCodecs Hardware ثم FFmpeg)</option>
            <option value="webcodecs">WebCodecs Hardware فقط</option>
            <option value="ffmpeg">FFmpeg.wasm (WASM)</option>
          </select>
        </div>
      </div>

      {/* Real Output Specs Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/15 bg-[#071128]/70 px-3 py-2 text-xs text-slate-300 font-mono-tech tabular-nums" dir="ltr">
        <span>{dimInfo.width}×{dimInfo.height}</span>
        <span>·</span>
        <span>{(dimInfo.bitrate / 1_000_000).toFixed(1)} Mbps</span>
        <span>·</span>
        <span>~{estimatedMb.toFixed(1)} MB est.</span>
      </div>

      {/* Export / Cancel CTA */}
      {!isExporting ? (
        <button
          type="button"
          disabled={!sourceFile || doc.clips.length === 0}
          onClick={() => void handleStartExport()}
          className="w-full min-h-[48px] rounded-xl bg-sky-500 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 hover:bg-sky-400 active:scale-[0.99] transition disabled:opacity-45"
        >
          <Film className="h-4 w-4" />
          <span>بدء التصدير الحقيقي ({resolution})</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleCancel}
          className="w-full min-h-[48px] rounded-xl border border-rose-400/50 bg-rose-500/20 text-rose-100 font-bold text-sm flex items-center justify-center gap-2 hover:bg-rose-500/30"
        >
          <StopCircle className="h-4 w-4" />
          <span>إيقاف التصدير</span>
        </button>
      )}

      {/* Real Progress Telemetry */}
      {progress && (isExporting || progress.phase === 'done') && (
        <div className="rounded-xl border border-sky-400/25 bg-[#071128] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-sky-100 truncate">{progress.message}</span>
            <span className="font-mono-tech text-sky-300 tabular-nums shrink-0" dir="ltr">
              {progress.percent}%
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              style={{ width: `${progress.percent}%` }}
              className="h-full bg-sky-400 transition-all duration-150"
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono-tech tabular-nums" dir="ltr">
            <span>{progress.engineUsed}</span>
            <span>
              Frame {progress.currentFrame}/{progress.totalFrames}
            </span>
            <span>ETA: {progress.etaSeconds}s</span>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Download Ready Card */}
      {exportedUrl && (
        <div className="rounded-xl border border-emerald-400/40 bg-emerald-500/10 p-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-emerald-200">
            <span className="font-bold">ملف الفيديو جاهز للتنزيل</span>
            <span className="font-mono-tech tabular-nums" dir="ltr">
              {exportedSizeMb.toFixed(2)} MB · MP4
            </span>
          </div>
          <a
            href={exportedUrl}
            download={safeFileName}
            className="w-full min-h-[48px] rounded-xl bg-emerald-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 hover:bg-emerald-300 transition"
          >
            <Download className="h-4 w-4" />
            <span>تنزيل الفيديو ({safeFileName})</span>
          </a>
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { Music } from 'lucide-react';
import { extractAudioToMp3 } from '../engines/ffmpegEngine';
import { useEditorStore } from '../store/editorStore';

interface ExtractMp3ButtonProps {
  compact?: boolean;
}

export const ExtractMp3Button: React.FC<ExtractMp3ButtonProps> = ({ compact = false }) => {
  const sourceFile = useEditorStore((s) => s.sourceFile);
  const projectName = useEditorStore((s) => s.projectName);

  const [isExtracting, setIsExtracting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleExtractMp3 = async () => {
    if (!sourceFile || isExtracting) return;
    setErrorMsg(null);
    setIsExtracting(true);
    setProgress(5);
    setStatusMsg('جاري استخراج الصوت...');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const mp3Blob = await extractAudioToMp3(
        sourceFile,
        (pct, msg) => {
          setProgress(pct);
          setStatusMsg(msg);
        },
        controller.signal
      );

      const url = URL.createObjectURL(mp3Blob);
      const safeName = (projectName || 'qascut_audio').replace(
        /[^a-zA-Z0-9\u0600-\u06FF_-]/g,
        '_'
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeName}.mp3`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'فشل استخراج ملف MP3');
    } finally {
      setIsExtracting(false);
      abortRef.current = null;
    }
  };

  return (
    <div className={compact ? 'inline-flex flex-col items-end gap-1' : 'space-y-2'}>
      <button
        type="button"
        disabled={!sourceFile || isExtracting}
        onClick={() => void handleExtractMp3()}
        className={`fluent-reveal-btn inline-flex items-center justify-center gap-1.5 rounded-xl font-semibold text-sky-100 disabled:opacity-45 ${
          compact
            ? 'min-h-[44px] px-2.5 text-[11px] sm:text-xs whitespace-nowrap'
            : 'w-full min-h-[44px] px-3 text-xs sm:text-sm'
        }`}
      >
        <Music className="h-4 w-4 text-sky-400 shrink-0" />
        <span>
          {isExtracting ? `MP3 ${progress}%` : 'حفظ الصوت MP3'}
        </span>
      </button>

      {!compact && isExtracting && (
        <div className="rounded-xl border border-sky-400/20 bg-[#071128] p-2.5 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-sky-200">
            <span className="truncate">{statusMsg}</span>
            <span className="font-mono-tech tabular-nums" dir="ltr">{progress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div style={{ width: `${progress}%` }} className="h-full bg-sky-400 transition-all" />
          </div>
        </div>
      )}

      {!compact && errorMsg && (
        <p className="text-xs text-rose-300">{errorMsg}</p>
      )}
    </div>
  );
};

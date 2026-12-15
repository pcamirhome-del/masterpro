import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudDownload, Eye, EyeOff, FileAudio, FileText, Sparkles, Trash2 } from 'lucide-react';
import { analyzeVideoAudio } from '../../engines/silenceDetector';
import { WhisperClient, WhisperModelOption } from '../../engines/whisperClient';
import { useEditorStore } from '../../store/editorStore';
import { CaptionLanguage, CaptionPosition, CaptionTemplate } from '../../types/editor';
import { formatTimecode } from '../VideoPreview';

export const CaptionsPanel: React.FC = () => {
  const sourceFile = useEditorStore((s) => s.sourceFile);
  const mono16k = useEditorStore((s) => s.mono16k);
  const sourceDuration = useEditorStore((s) => s.sourceDuration);
  const projectName = useEditorStore((s) => s.projectName);
  const captionLanguage = useEditorStore((s) => s.captionLanguage);
  const isAnalyzingAudio = useEditorStore((s) => s.isAnalyzingAudio);
  const doc = useEditorStore((s) => s.doc);

  const ensureAudioAnalyzed = useEditorStore((s) => s.ensureAudioAnalyzed);
  const setCaptionLanguage = useEditorStore((s) => s.setCaptionLanguage);
  const setCaptions = useEditorStore((s) => s.setCaptions);
  const updateCaptionCue = useEditorStore((s) => s.updateCaptionCue);
  const deleteCaptionCue = useEditorStore((s) => s.deleteCaptionCue);
  const updateCaptionStyle = useEditorStore((s) => s.updateCaptionStyle);
  const setCurrentTime = useEditorStore((s) => s.setCurrentTime);

  const clientRef = useRef<WhisperClient | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);

  const [modelChoice, setModelChoice] = useState<WhisperModelOption>('auto');
  const [includeTimestampsInTxt, setIncludeTimestampsInTxt] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressMsg, setProgressMsg] = useState('');
  const [isDownloadingModel, setIsDownloadingModel] = useState(false);
  const [isModelCachedLocally, setIsModelCachedLocally] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modelStatusInfo, setModelStatusInfo] = useState<string | null>(null);
  const [standaloneAudioName, setStandaloneAudioName] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      clientRef.current?.terminate();
    };
  }, []);

  const runTranscription = async (pcm16k: Float32Array, durationSec: number) => {
    setErrorMsg(null);
    setIsProcessing(true);
    setIsDownloadingModel(false);
    setProgressPct(5);
    setProgressMsg('تشغيل محرك Whisper المحسّن متعدد اللغات...');

    const client = new WhisperClient();
    clientRef.current = client;

    try {
      const res = await client.transcribe(
        pcm16k,
        durationSec,
        captionLanguage,
        (p) => {
          setProgressPct(p.percent);
          setProgressMsg(p.message);
          if (p.isDownloadingModel !== undefined) {
            setIsDownloadingModel(p.isDownloadingModel);
          }
          if (p.cachedLocally) {
            setIsModelCachedLocally(true);
          }
        },
        modelChoice
      );
      setCaptions(res.cues);
      setIsModelCachedLocally(res.cachedLocally);
      setModelStatusInfo(`${res.modelId.split('/')[1]} (${res.backend.toUpperCase()})`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'تعذر استخراج الكلام — تأكد من الاتصال في المرة الأولى لتخزين النموذج محلياً'
      );
    } finally {
      setIsProcessing(false);
      setIsDownloadingModel(false);
    }
  };

  const handleTranscribeCurrent = async () => {
    if (!sourceFile || isProcessing) return;
    setStandaloneAudioName(null);
    setErrorMsg(null);

    let pcm = mono16k;
    let dur = sourceDuration;

    if (!pcm) {
      setIsProcessing(true);
      setProgressPct(6);
      setProgressMsg('استخراج وتجهيز الصوت (16kHz Mono)...');
      const ok = await ensureAudioAnalyzed();
      const latest = useEditorStore.getState();
      if (!ok || !latest.mono16k) {
        setIsProcessing(false);
        setErrorMsg('تعذر تجهيز المسار الصوتي من هذا الملف');
        return;
      }
      pcm = latest.mono16k;
      dur = latest.sourceDuration;
    }

    if (pcm.length === 0) {
      setIsProcessing(false);
      setErrorMsg('هذا الفيديو لا يحتوي على مسار صوتي للتفريغ');
      return;
    }

    await runTranscription(pcm, dur);
  };

  const handleStandaloneAudioFile = async (file: File | undefined) => {
    if (!file || isProcessing) return;
    setErrorMsg(null);
    setIsProcessing(true);
    setStandaloneAudioName(file.name);
    setProgressPct(5);
    setProgressMsg(`تحليل الملف الصوتي (${file.name}) وتحويله إلى 16kHz Mono...`);

    try {
      const audioRes = await analyzeVideoAudio(file, (pct, msg) => {
        setProgressPct(Math.round(pct * 0.25));
        setProgressMsg(msg);
      });
      await runTranscription(audioRes.mono16k, audioRes.duration);
    } catch (err) {
      setIsProcessing(false);
      setErrorMsg(
        err instanceof Error ? err.message : 'تعذر قراءة الملف الصوتي المختار'
      );
    }
  };

  const handleExportTxt = () => {
    if (doc.captions.length === 0) return;

    const lines = doc.captions.map((cue) => {
      if (includeTimestampsInTxt) {
        return `[${formatTimecode(cue.start)} -> ${formatTimecode(cue.end)}] ${cue.text}`;
      }
      return cue.text;
    });

    const content = lines.join('\n');
    // UTF-8 BOM (\uFEFF) ensures proper Arabic rendering in Windows Notepad and mobile viewers
    const blob = new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const baseName = (standaloneAudioName || projectName || 'qascut_transcript').replace(
      /\.[^.]+$/,
      ''
    );

    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}_transcript.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  };

  const templates: Array<{ id: CaptionTemplate; label: string }> = [
    { id: 'karaoke', label: 'كاريوكي' },
    { id: 'neon-box', label: 'نيون أزرق' },
    { id: 'classic-pill', label: 'كلاسيكي' },
    { id: 'bold-stroke', label: 'حدود عريضة' },
  ];

  const highlightColors = ['#38bdf8', '#facc15', '#34d399', '#fb7185'];

  return (
    <div className="space-y-3.5">
      {/* Hidden standalone audio picker */}
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,.ogg,.aac,.webm,audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handleStandaloneAudioFile(f);
        }}
      />

      {/* Language & Model Select (Max 2 selects side-by-side) */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs text-slate-300 mb-1">لغة الكلام</label>
          <select
            value={captionLanguage}
            disabled={isProcessing}
            onChange={(e) => setCaptionLanguage(e.target.value as CaptionLanguage)}
            className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="ar">العربية (AR)</option>
            <option value="en">الإنجليزية (EN)</option>
            <option value="es">الإسبانية (ES)</option>
          </select>
        </div>

        <div>
          <label className="block text-xs text-slate-300 mb-1">نموذج Whisper</label>
          <select
            value={modelChoice}
            disabled={isProcessing}
            onChange={(e) => setModelChoice(e.target.value as WhisperModelOption)}
            className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-2.5 text-base text-white focus:border-sky-400 focus:outline-none"
          >
            <option value="auto">تلقائي (Turbo WebGPU / Small WASM)</option>
            <option value="large-v3-turbo">Large v3 Turbo (WebGPU)</option>
            <option value="small">Whisper Small q8 (WASM)</option>
          </select>
        </div>
      </div>

      {/* Transcribe Current Media OR Standalone Audio File */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!sourceFile || isProcessing || isAnalyzingAudio}
          onClick={() => void handleTranscribeCurrent()}
          className="w-full min-h-[44px] rounded-xl bg-sky-500 px-3 text-xs sm:text-sm font-bold text-slate-950 flex items-center justify-center gap-2 hover:bg-sky-400 active:scale-[0.99] transition disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4 shrink-0" />
          <span>{isProcessing || isAnalyzingAudio ? 'جاري التجهيز...' : 'استخراج الكلام (16kHz)'}</span>
        </button>

        <button
          type="button"
          disabled={isProcessing}
          onClick={() => audioInputRef.current?.click()}
          className="fluent-reveal-btn w-full min-h-[44px] rounded-xl px-3 text-xs font-semibold text-sky-100 flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <FileAudio className="h-4 w-4 text-sky-400 shrink-0" />
          <span>تفريغ ملف صوتي مستقل</span>
        </button>
      </div>

      {/* Real Progress Bar + First-Time Model Download / Local Cache Status Indicator */}
      {isProcessing && (
        <div className="rounded-xl border border-sky-400/25 bg-[#071128] p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="flex items-center gap-1.5 text-sky-100 truncate">
              {isDownloadingModel && <CloudDownload className="h-3.5 w-3.5 text-sky-400 shrink-0 animate-pulse" />}
              <span className="truncate">{progressMsg}</span>
            </span>
            <span className="font-mono-tech text-sky-300 tabular-nums shrink-0" dir="ltr">
              {progressPct}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              style={{ width: `${progressPct}%` }}
              className="h-full bg-sky-400 transition-all duration-150"
            />
          </div>
          {isDownloadingModel && (
            <p className="text-[11px] text-slate-400">
              يُحمَّل النموذج المحسّن لأول مرة فقط ثم يُحفظ محلياً في الكاش للعمل بدون إنترنت لاحقاً.
            </p>
          )}
        </div>
      )}

      {!isProcessing && isModelCachedLocally && modelStatusInfo && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>
            النموذج المحسّن محفوظ محلياً في الكاش ({modelStatusInfo})
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {modelStatusInfo && doc.captions.length > 0 && (
        <p className="text-[11px] text-slate-400 font-mono-tech" dir="ltr">
          {modelStatusInfo} · {doc.captions.length} segments
          {standaloneAudioName ? ` · ${standaloneAudioName}` : ''}
        </p>
      )}

      {/* Export .txt with UTF-8 BOM */}
      {doc.captions.length > 0 && (
        <div className="rounded-xl border border-sky-400/20 bg-[#071128]/75 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={includeTimestampsInTxt}
                onChange={(e) => setIncludeTimestampsInTxt(e.target.checked)}
                className="h-4 w-4 accent-sky-400 rounded"
              />
              <span>تضمين التوقيت في ملف النص</span>
            </label>

            <button
              type="button"
              onClick={handleExportTxt}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-emerald-400 px-3 text-xs font-bold text-slate-950 hover:bg-emerald-300 transition shrink-0"
            >
              <FileText className="h-4 w-4 shrink-0" />
              <span>تصدير النص (.txt)</span>
            </button>
          </div>
        </div>
      )}

      {/* Template Style Grid (Strictly 4 buttons per row) */}
      <div className="space-y-2 border-t border-sky-400/15 pt-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-200">ستايل الترجمة (RTL Canvas)</span>
          <button
            type="button"
            onClick={() => updateCaptionStyle({ enabled: !doc.captionStyle.enabled })}
            className="fluent-reveal-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-sky-200"
          >
            {doc.captionStyle.enabled ? (
              <>
                <Eye className="h-4 w-4 text-sky-400" />
                <span>ظاهر</span>
              </>
            ) : (
              <>
                <EyeOff className="h-4 w-4 text-slate-400" />
                <span>مخفي</span>
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => updateCaptionStyle({ template: tpl.id })}
              className={`min-h-[44px] rounded-xl px-1.5 py-1.5 text-[11px] sm:text-xs font-semibold break-words leading-tight transition ${
                doc.captionStyle.template === tpl.id
                  ? 'bg-sky-500 text-slate-950'
                  : 'fluent-reveal-btn text-slate-200'
              }`}
            >
              {tpl.label}
            </button>
          ))}
        </div>

        {/* Highlight Color Row (4 buttons) */}
        <div className="grid grid-cols-4 gap-1.5">
          {highlightColors.map((clr) => (
            <button
              key={clr}
              type="button"
              onClick={() => updateCaptionStyle({ highlightColor: clr })}
              aria-label={`لون التمييز ${clr}`}
              className={`min-h-[44px] rounded-xl border flex items-center justify-center ${
                doc.captionStyle.highlightColor === clr
                  ? 'border-white ring-2 ring-sky-400'
                  : 'border-sky-400/20'
              }`}
              style={{ backgroundColor: clr }}
            >
              <span className="text-[11px] font-bold text-slate-950">لون</span>
            </button>
          ))}
        </div>

        {/* Position & Font Size */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-300 mb-1">الموضع</label>
            <select
              value={doc.captionStyle.position}
              onChange={(e) =>
                updateCaptionStyle({ position: e.target.value as CaptionPosition })
              }
              className="w-full min-h-[44px] rounded-xl border border-sky-400/25 bg-[#07132e] px-3 text-base text-white"
            >
              <option value="bottom">أسفل الشاشة</option>
              <option value="middle">المنتصف</option>
              <option value="top">أعلى الشاشة</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              حجم الخط ({doc.captionStyle.fontSize}px)
            </label>
            <input
              type="range"
              min={24}
              max={68}
              step={2}
              value={doc.captionStyle.fontSize}
              onChange={(e) =>
                updateCaptionStyle({ fontSize: parseInt(e.target.value, 10) })
              }
              className="w-full accent-sky-400 h-[44px]"
            />
          </div>
        </div>
      </div>

      {/* Inline Caption Text & Start/End Timing Editor */}
      {doc.captions.length > 0 && (
        <div className="border-t border-sky-400/15 pt-3 space-y-2 max-h-64 overflow-y-auto editor-scroll pl-1">
          <h4 className="text-xs font-bold text-slate-200">
            تحرير النصوص والتوقيت الفوري ({doc.captions.length})
          </h4>
          {doc.captions.map((cue) => (
            <div
              key={cue.id}
              className="rounded-xl border border-sky-400/15 bg-[#071128]/80 p-2 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentTime(cue.start)}
                  className="font-mono-tech text-[11px] text-sky-300 hover:underline tabular-nums min-h-[44px] px-1 shrink-0"
                  dir="ltr"
                >
                  {formatTimecode(cue.start)}
                </button>

                <div className="flex items-center gap-1 flex-1 min-w-0" dir="ltr">
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    aria-label="وقت البداية بالثواني"
                    value={cue.start}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (Number.isFinite(val)) {
                        updateCaptionCue(cue.id, { start: Math.max(0, val) });
                      }
                    }}
                    className="w-full min-h-[44px] rounded-lg border border-sky-400/20 bg-[#050b1a] px-2 text-base font-mono-tech text-sky-200 tabular-nums"
                  />
                  <span className="text-slate-500 text-xs">→</span>
                  <input
                    type="number"
                    step={0.1}
                    min={0.2}
                    aria-label="وقت النهاية بالثواني"
                    value={cue.end}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (Number.isFinite(val)) {
                        updateCaptionCue(cue.id, { end: Math.max(cue.start + 0.1, val) });
                      }
                    }}
                    className="w-full min-h-[44px] rounded-lg border border-sky-400/20 bg-[#050b1a] px-2 text-base font-mono-tech text-sky-200 tabular-nums"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => deleteCaptionCue(cue.id)}
                  aria-label="حذف النص"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-rose-300 hover:bg-rose-500/15 shrink-0"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>

              <input
                type="text"
                dir={cue.language === 'ar' ? 'rtl' : 'ltr'}
                lang={cue.language}
                style={{ unicodeBidi: 'plaintext' }}
                value={cue.text}
                onChange={(e) => updateCaptionCue(cue.id, { text: e.target.value })}
                className="w-full min-h-[44px] rounded-lg border border-sky-400/20 bg-[#050b1a] px-3 text-base text-white focus:border-sky-400 focus:outline-none"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

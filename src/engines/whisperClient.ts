import { CaptionCue, CaptionLanguage, CaptionWord } from '../types/editor';

export interface WhisperTranscribeProgress {
  percent: number;
  message: string;
  isDownloadingModel?: boolean;
  cachedLocally?: boolean;
  modelId?: string;
  backend?: 'webgpu' | 'wasm';
}

interface RawChunk {
  text: string;
  timestamp: [number, number | null];
}

function cleanUtf8Sentence(raw: string): string {
  return raw.replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Splits clean decoded UTF-8 text into words and distributes timestamps proportionally
 * to each word's character length so Arabic words stay 100% intact (zero BPE char splits).
 */
function distributeWordTimingsByLength(
  words: string[],
  startSec: number,
  endSec: number
): CaptionWord[] {
  const safeWords = words.filter(Boolean);
  if (safeWords.length === 0) return [];

  const totalDur = Math.max(0.25, endSec - startSec);
  // Weight each word by its Unicode code-point count (+1 base weight for short particles)
  const weights = safeWords.map((w) => Array.from(w).length + 1);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  let cursor = startSec;
  return safeWords.map((word, idx) => {
    const share = (weights[idx] / Math.max(1, totalWeight)) * totalDur;
    const wStart = cursor;
    const wEnd = idx === safeWords.length - 1 ? startSec + totalDur : cursor + share;
    cursor = wEnd;
    return {
      text: word,
      start: Number(wStart.toFixed(2)),
      end: Number(Math.max(wStart + 0.06, wEnd).toFixed(2)),
    };
  });
}

/**
 * Groups sentence-level Whisper outputs into balanced CapCut-style caption cues
 * (up to 6 words per cue) with character-proportional word timings for Karaoke highlighting.
 */
function buildCaptionCues(
  chunks: RawChunk[],
  fallbackText: string,
  language: CaptionLanguage,
  audioDuration: number
): CaptionCue[] {
  const cleaned = chunks
    .map((c) => {
      const start = typeof c.timestamp?.[0] === 'number' ? Math.max(0, c.timestamp[0]) : 0;
      const end =
        typeof c.timestamp?.[1] === 'number'
          ? Math.max(start + 0.25, c.timestamp[1])
          : start + 1.5;
      return {
        text: cleanUtf8Sentence(c.text || ''),
        start,
        end,
      };
    })
    .filter((c) => c.text.length > 0);

  const sourceChunks =
    cleaned.length > 0
      ? cleaned
      : cleanUtf8Sentence(fallbackText)
        ? [
            {
              text: cleanUtf8Sentence(fallbackText),
              start: 0,
              end: Math.max(1, audioDuration),
            },
          ]
        : [];

  const cues: CaptionCue[] = [];
  const maxWordsPerCue = 6;

  for (const chunk of sourceChunks) {
    const words = chunk.text.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    const timedWords = distributeWordTimingsByLength(words, chunk.start, chunk.end);

    if (timedWords.length <= maxWordsPerCue) {
      cues.push({
        id: crypto.randomUUID(),
        start: timedWords[0].start,
        end: timedWords[timedWords.length - 1].end,
        text: timedWords.map((w) => w.text).join(' '),
        language,
        words: timedWords,
      });
    } else {
      for (let i = 0; i < timedWords.length; i += maxWordsPerCue) {
        const subWords = timedWords.slice(i, i + maxWordsPerCue);
        cues.push({
          id: crypto.randomUUID(),
          start: subWords[0].start,
          end: subWords[subWords.length - 1].end,
          text: subWords.map((w) => w.text).join(' '),
          language,
          words: subWords,
        });
      }
    }
  }

  return cues;
}

export type WhisperModelOption = 'auto' | 'large-v3-turbo' | 'small';

export class WhisperClient {
  private worker: Worker | null = null;

  public transcribe(
    audio16k: Float32Array,
    audioDuration: number,
    language: CaptionLanguage,
    onProgress: (p: WhisperTranscribeProgress) => void,
    modelChoice: WhisperModelOption = 'auto'
  ): Promise<{
    cues: CaptionCue[];
    backend: 'webgpu' | 'wasm';
    modelId: string;
    cachedLocally: boolean;
  }> {
    this.terminate();

    const worker = new Worker(new URL('./whisperWorker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker = worker;

    return new Promise((resolve, reject) => {
      worker.onmessage = (e: MessageEvent) => {
        const data = e.data;
        if (data.type === 'progress') {
          const pct = typeof data.progress === 'number' ? data.progress : 25;
          onProgress({
            percent: Math.min(99, Math.max(5, pct)),
            message: data.message,
            isDownloadingModel: Boolean(data.isDownloadingModel),
            cachedLocally: Boolean(data.cachedLocally),
            modelId: data.modelId,
            backend: data.backend,
          });
        } else if (data.type === 'result') {
          const cues = buildCaptionCues(data.chunks, data.text, language, audioDuration);
          onProgress({
            percent: 100,
            message: 'اكتمل التفريغ الصوتي بدقة عالية',
            isDownloadingModel: false,
            cachedLocally: true,
            modelId: data.modelId,
            backend: data.backend,
          });
          this.terminate();
          resolve({
            cues,
            backend: data.backend,
            modelId: data.modelId || 'onnx-community/whisper-small',
            cachedLocally: Boolean(data.cachedLocally),
          });
        } else if (data.type === 'error') {
          this.terminate();
          reject(new Error(data.message || 'خطأ في معالجة Whisper'));
        }
      };

      worker.onerror = (err) => {
        this.terminate();
        reject(new Error(err.message || 'تعذر تشغيل Whisper Worker'));
      };

      // Clone array to transfer cleanly without detaching cached audio buffer
      const copy = audio16k.slice();
      worker.postMessage({ audio16k: copy, language, modelChoice }, [copy.buffer]);
    });
  }

  public terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

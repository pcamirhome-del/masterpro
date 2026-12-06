import { CaptionCue, CaptionLanguage, CaptionWord } from '../types/editor';

export interface WhisperTranscribeProgress {
  percent: number;
  message: string;
}

interface RawChunk {
  text: string;
  timestamp: [number, number | null];
}

/**
 * Groups word-level or chunk-level Whisper outputs into concise CapCut-style
 * caption cues (4-6 words per cue) with word timings preserved for Karaoke highlighting.
 */
function buildCaptionCues(
  chunks: RawChunk[],
  fallbackText: string,
  language: CaptionLanguage,
  audioDuration: number
): CaptionCue[] {
  const cleaned = chunks
    .map((c) => ({
      text: (c.text || '').trim(),
      start: typeof c.timestamp?.[0] === 'number' ? Math.max(0, c.timestamp[0]) : 0,
      end:
        typeof c.timestamp?.[1] === 'number'
          ? Math.max(0, c.timestamp[1])
          : typeof c.timestamp?.[0] === 'number'
            ? c.timestamp[0] + 0.45
            : 0.45,
    }))
    .filter((c) => c.text.length > 0);

  if (cleaned.length === 0 && fallbackText.trim()) {
    const wordsRaw = fallbackText.trim().split(/\s+/);
    const cues: CaptionCue[] = [];
    const perWord = Math.max(0.25, audioDuration / Math.max(1, wordsRaw.length));
    for (let i = 0; i < wordsRaw.length; i += 5) {
      const slice = wordsRaw.slice(i, i + 5);
      const start = i * perWord;
      const end = Math.min(audioDuration, (i + slice.length) * perWord);
      cues.push({
        id: crypto.randomUUID(),
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text: slice.join(' '),
        language,
        words: slice.map((w, idx) => ({
          text: w,
          start: Number((start + idx * perWord).toFixed(2)),
          end: Number((start + (idx + 1) * perWord).toFixed(2)),
        })),
      });
    }
    return cues;
  }

  // Detect whether chunks are single words or full phrases
  const avgWordsPerChunk =
    cleaned.reduce((acc, c) => acc + c.text.split(/\s+/).length, 0) / Math.max(1, cleaned.length);

  if (avgWordsPerChunk <= 1.6) {
    // Group word-level tokens into 4-5 word cues or break on pauses > 0.6s
    const cues: CaptionCue[] = [];
    let buffer: CaptionWord[] = [];

    const flush = () => {
      if (buffer.length === 0) return;
      const start = buffer[0].start;
      const end = Math.max(start + 0.25, buffer[buffer.length - 1].end);
      cues.push({
        id: crypto.randomUUID(),
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text: buffer.map((w) => w.text).join(' '),
        language,
        words: buffer,
      });
      buffer = [];
    };

    for (let i = 0; i < cleaned.length; i++) {
      const token = cleaned[i];
      const prev = buffer[buffer.length - 1];
      if (prev && (token.start - prev.end > 0.65 || buffer.length >= 5)) {
        flush();
      }
      buffer.push({
        text: token.text,
        start: Number(token.start.toFixed(2)),
        end: Number(Math.max(token.start + 0.12, token.end).toFixed(2)),
      });
    }
    flush();
    return cues;
  }

  // Chunk-level output: split long chunks into balanced sub-cues with estimated word timings
  const cues: CaptionCue[] = [];
  for (const chunk of cleaned) {
    const words = chunk.text.split(/\s+/).filter(Boolean);
    const totalDur = Math.max(0.4, chunk.end - chunk.start);
    const maxWords = 6;
    if (words.length <= maxWords) {
      const step = totalDur / Math.max(1, words.length);
      cues.push({
        id: crypto.randomUUID(),
        start: Number(chunk.start.toFixed(2)),
        end: Number(chunk.end.toFixed(2)),
        text: chunk.text,
        language,
        words: words.map((w, idx) => ({
          text: w,
          start: Number((chunk.start + idx * step).toFixed(2)),
          end: Number((chunk.start + (idx + 1) * step).toFixed(2)),
        })),
      });
    } else {
      const perWord = totalDur / words.length;
      for (let i = 0; i < words.length; i += maxWords) {
        const sub = words.slice(i, i + maxWords);
        const s = chunk.start + i * perWord;
        const e = chunk.start + (i + sub.length) * perWord;
        cues.push({
          id: crypto.randomUUID(),
          start: Number(s.toFixed(2)),
          end: Number(e.toFixed(2)),
          text: sub.join(' '),
          language,
          words: sub.map((w, idx) => ({
            text: w,
            start: Number((s + idx * perWord).toFixed(2)),
            end: Number((s + (idx + 1) * perWord).toFixed(2)),
          })),
        });
      }
    }
  }
  return cues;
}

export type WhisperModelOption = 'small' | 'large-v3-turbo';

export class WhisperClient {
  private worker: Worker | null = null;

  public transcribe(
    audio16k: Float32Array,
    audioDuration: number,
    language: CaptionLanguage,
    onProgress: (p: WhisperTranscribeProgress) => void,
    modelChoice: WhisperModelOption = 'small'
  ): Promise<{ cues: CaptionCue[]; backend: 'webgpu' | 'wasm'; modelId: string }> {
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
          });
        } else if (data.type === 'result') {
          const cues = buildCaptionCues(data.chunks, data.text, language, audioDuration);
          onProgress({ percent: 100, message: 'اكتمل التفريغ الصوتي بدقة' });
          this.terminate();
          resolve({ cues, backend: data.backend, modelId: data.modelId || 'whisper-small' });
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

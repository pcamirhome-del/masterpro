import { env, pipeline } from '@huggingface/transformers';

// Ensure models load from remote HuggingFace Hub on first use and persist in browser Cache Storage
env.allowLocalModels = false;
env.useBrowserCache = true;

export type WhisperModelChoice = 'auto' | 'large-v3-turbo' | 'small';

type ProgressPayload = {
  type: 'progress';
  status: string;
  file?: string;
  progress?: number;
  message: string;
  isDownloadingModel?: boolean;
  cachedLocally?: boolean;
  modelId?: string;
  backend?: 'webgpu' | 'wasm';
};

type ResultPayload = {
  type: 'result';
  chunks: Array<{
    text: string;
    timestamp: [number, number | null];
  }>;
  text: string;
  backend: 'webgpu' | 'wasm';
  modelId: string;
  cachedLocally: boolean;
};

type ErrorPayload = {
  type: 'error';
  message: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedPipeline: any = null;
let cachedModelKey = '';
let cachedBackend: 'webgpu' | 'wasm' = 'wasm';
let cachedModelId = '';

const SAMPLE_RATE = 16000;

async function detectWebGpuSupport(): Promise<{ hasWebGpu: boolean; supportsF16: boolean }> {
  try {
    const nav = navigator as Navigator & {
      gpu?: {
        requestAdapter: () => Promise<{ features?: { has: (f: string) => boolean } } | null>;
      };
    };
    if (nav.gpu) {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        const supportsF16 = Boolean(adapter.features?.has('shader-f16'));
        return { hasWebGpu: true, supportsF16 };
      }
    }
  } catch {
    // Fallback to WASM
  }
  return { hasWebGpu: false, supportsF16: false };
}

/**
 * Pre-ASR Silence Filtering:
 * Detects silence spans below -40 dBFS lasting > 800 ms and extracts only active speech
 * regions (with 250 ms safety padding) while preserving exact original video timestamps.
 * Prevents Whisper from hallucinating repeated Arabic phrases during long pauses.
 */
interface SpeechRegion {
  startSample: number;
  endSample: number;
  startSec: number;
  endSec: number;
}

function extractSpeechRegions(audio16k: Float32Array): SpeechRegion[] {
  const totalSamples = audio16k.length;
  if (totalSamples === 0) return [];

  const totalSec = totalSamples / SAMPLE_RATE;
  const frameStepSec = 0.02; // 20ms analysis window
  const frameSamples = Math.round(SAMPLE_RATE * frameStepSec);
  const numFrames = Math.ceil(totalSamples / frameSamples);

  const silenceThresholdDb = -40;
  const minSilenceFrames = Math.ceil(0.8 / frameStepSec); // 800ms
  const padSec = 0.25;

  const isSilentFrame = new Uint8Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const s = f * frameSamples;
    const e = Math.min(totalSamples, s + frameSamples);
    let sumSq = 0;
    for (let i = s; i < e; i++) {
      const v = audio16k[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, e - s));
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -96;
    isSilentFrame[f] = db < silenceThresholdDb ? 1 : 0;
  }

  // Locate long silence spans (> 800ms)
  const longSilences: Array<{ startSec: number; endSec: number }> = [];
  let silStart = -1;
  for (let f = 0; f < numFrames; f++) {
    if (isSilentFrame[f] === 1) {
      if (silStart === -1) silStart = f;
    } else if (silStart !== -1) {
      if (f - silStart >= minSilenceFrames) {
        longSilences.push({
          startSec: silStart * frameStepSec,
          endSec: Math.min(totalSec, f * frameStepSec),
        });
      }
      silStart = -1;
    }
  }
  if (silStart !== -1 && numFrames - silStart >= minSilenceFrames) {
    longSilences.push({
      startSec: silStart * frameStepSec,
      endSec: totalSec,
    });
  }

  // If no long silence found, transcribe the whole signal directly
  if (longSilences.length === 0) {
    return [{ startSample: 0, endSample: totalSamples, startSec: 0, endSec: totalSec }];
  }

  // Invert long silences into padded speech regions
  const rawRegions: SpeechRegion[] = [];
  let cursorSec = 0;
  for (const sil of longSilences) {
    const regionEnd = Math.min(totalSec, sil.startSec + padSec);
    const regionStart = Math.max(0, cursorSec - padSec);
    if (regionEnd - regionStart > 0.2) {
      rawRegions.push({
        startSec: regionStart,
        endSec: regionEnd,
        startSample: Math.floor(regionStart * SAMPLE_RATE),
        endSample: Math.min(totalSamples, Math.ceil(regionEnd * SAMPLE_RATE)),
      });
    }
    cursorSec = Math.max(cursorSec, sil.endSec);
  }

  if (totalSec - cursorSec > 0.2) {
    const regionStart = Math.max(0, cursorSec - padSec);
    rawRegions.push({
      startSec: regionStart,
      endSec: totalSec,
      startSample: Math.floor(regionStart * SAMPLE_RATE),
      endSample: totalSamples,
    });
  }

  // Merge adjacent/overlapping regions within 0.35s so speech remains natural
  const merged: SpeechRegion[] = [];
  for (const reg of rawRegions) {
    const last = merged[merged.length - 1];
    if (last && reg.startSec - last.endSec <= 0.35) {
      last.endSec = Math.max(last.endSec, reg.endSec);
      last.endSample = Math.max(last.endSample, reg.endSample);
    } else {
      merged.push({ ...reg });
    }
  }

  // If entire clip was extremely quiet (below -40dB), fall back to full normalized audio
  if (merged.length === 0) {
    return [{ startSample: 0, endSample: totalSamples, startSec: 0, endSec: totalSec }];
  }

  return merged;
}

async function getWhisperPipeline(requestedModel: WhisperModelChoice) {
  const { hasWebGpu, supportsF16 } = await detectWebGpuSupport();
  // Prefer whisper-large-v3-turbo automatically when WebGPU is available; whisper-small (q8) on WASM
  const useLargeTurbo =
    hasWebGpu && (requestedModel === 'auto' || requestedModel === 'large-v3-turbo');
  const targetDevice: 'webgpu' | 'wasm' = useLargeTurbo ? 'webgpu' : 'wasm';
  const targetModelId = useLargeTurbo
    ? 'onnx-community/whisper-large-v3-turbo'
    : 'onnx-community/whisper-small';
  const cacheKey = `${targetModelId}::${targetDevice}`;

  if (cachedPipeline && cachedModelKey === cacheKey) {
    self.postMessage({
      type: 'progress',
      status: 'ready',
      progress: 40,
      message: `النموذج المحسّن (${cachedModelId.split('/')[1]}) محمّل من الكاش المحلي`,
      isDownloadingModel: false,
      cachedLocally: true,
      modelId: cachedModelId,
      backend: cachedBackend,
    } satisfies ProgressPayload);
    return { asr: cachedPipeline, backend: cachedBackend, modelId: cachedModelId };
  }

  if (cachedPipeline && typeof cachedPipeline.dispose === 'function') {
    await cachedPipeline.dispose().catch(() => undefined);
  }
  cachedPipeline = null;

  const makeProgressCallback = (activeModelLabel: string, activeModelId: string, activeBackend: 'webgpu' | 'wasm') => {
    let sawNetworkDownload = false;
    return (info: { status?: string; file?: string; progress?: number }) => {
      const pct = typeof info.progress === 'number' ? Math.round(info.progress) : undefined;
      if (info.status === 'download' || info.status === 'progress') {
        sawNetworkDownload = true;
      }
      let msg = `جاري تجهيز نموذج ${activeModelLabel}...`;
      if (info.status === 'initiate' || info.status === 'download') {
        msg = `تنزيل النموذج المحسّن لأول مرة (${info.file ?? activeModelLabel}) وحفظه في الكاش المحلي...`;
      } else if (info.status === 'progress' && pct !== undefined) {
        msg = `تحميل النموذج المحسّن وحفظه محلياً: ${pct}%`;
      } else if (info.status === 'ready') {
        msg = sawNetworkDownload
          ? `تم حفظ نموذج ${activeModelLabel} محلياً في الكاش بنجاح`
          : `النموذج المحسّن (${activeModelLabel}) جاهز من الكاش المحلي`;
      }
      self.postMessage({
        type: 'progress',
        status: info.status ?? 'loading',
        file: info.file,
        progress: pct !== undefined ? Math.round(8 + pct * 0.42) : undefined,
        message: msg,
        isDownloadingModel: info.status === 'download' || info.status === 'progress',
        cachedLocally: info.status === 'ready',
        modelId: activeModelId,
        backend: activeBackend,
      } satisfies ProgressPayload);
    };
  };

  if (useLargeTurbo) {
    const label = 'Whisper Large v3 Turbo';
    const dtypesToTry: Array<'q4f16' | 'q4'> = supportsF16 ? ['q4f16', 'q4'] : ['q4'];
    for (const dtype of dtypesToTry) {
      try {
        cachedBackend = 'webgpu';
        cachedModelId = targetModelId;
        cachedPipeline = await pipeline('automatic-speech-recognition', targetModelId, {
          device: 'webgpu',
          dtype,
          progress_callback: makeProgressCallback(label, targetModelId, 'webgpu'),
        });
        cachedModelKey = cacheKey;
        return { asr: cachedPipeline, backend: 'webgpu' as const, modelId: targetModelId };
      } catch {
        cachedPipeline = null;
      }
    }
  }

  // Reliable WASM q8 fallback: onnx-community/whisper-small
  const fallbackModel = 'onnx-community/whisper-small';
  const fallbackLabel = 'Whisper Small (q8)';
  cachedBackend = 'wasm';
  cachedModelId = fallbackModel;
  cachedPipeline = await pipeline('automatic-speech-recognition', fallbackModel, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: makeProgressCallback(fallbackLabel, fallbackModel, 'wasm'),
  });
  cachedModelKey = `${fallbackModel}::wasm`;
  return { asr: cachedPipeline, backend: 'wasm' as const, modelId: fallbackModel };
}

function sanitizeUtf8Text(raw: string): string {
  // Strip any replacement character U+FFFD while preserving full UTF-8 Arabic & diacritics
  return raw.replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim();
}

self.addEventListener('message', async (event: MessageEvent) => {
  const { audio16k, language, modelChoice } = event.data as {
    audio16k: Float32Array;
    language: 'ar' | 'en' | 'es';
    modelChoice?: WhisperModelChoice;
  };

  try {
    self.postMessage({
      type: 'progress',
      status: 'init',
      progress: 5,
      message: 'تهيئة محرك Whisper المحسّن للعربية (16kHz Mono)...',
    } satisfies ProgressPayload);

    const { asr, backend, modelId } = await getWhisperPipeline(modelChoice ?? 'auto');

    // Pre-ASR silence filtering (ignores silence < -40dB lasting > 800ms)
    const speechRegions = extractSpeechRegions(audio16k);
    const allChunks: Array<{ text: string; timestamp: [number, number | null] }> = [];
    const textParts: string[] = [];

    for (let rIdx = 0; rIdx < speechRegions.length; rIdx++) {
      const region = speechRegions[rIdx];
      const slice = audio16k.subarray(region.startSample, region.endSample);
      const regionPct = Math.round(52 + (rIdx / Math.max(1, speechRegions.length)) * 44);

      self.postMessage({
        type: 'progress',
        status: 'transcribing',
        progress: regionPct,
        message: `تفريغ المقطع الصوتي ${rIdx + 1} من ${speechRegions.length} (${modelId.split('/')[1]} · ${backend.toUpperCase()})...`,
        isDownloadingModel: false,
        cachedLocally: true,
        modelId,
        backend,
      } satisfies ProgressPayload);

      // Strict anti-hallucination & sentence-level timestamps (NEVER 'word' to prevent broken Arabic BPE bytes)
      const strictParams = {
        language, // 'ar' | 'en' | 'es'
        task: 'transcribe' as const,
        return_timestamps: true as const,
        temperature: 0,
        condition_on_prev_tokens: false,
        no_repeat_ngram_size: 3,
        chunk_length_s: 25,
        stride_length_s: 4,
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let output: any;
      try {
        output = await asr(slice, strictParams);
      } catch {
        // Fallback if specific model generation config rejects optional kwargs
        output = await asr(slice, {
          language,
          task: 'transcribe',
          return_timestamps: true,
          chunk_length_s: 25,
          stride_length_s: 4,
        });
      }

      const rawChunks = Array.isArray(output?.chunks) ? output.chunks : [];
      const regionText = typeof output?.text === 'string' ? sanitizeUtf8Text(output.text) : '';

      if (rawChunks.length > 0) {
        for (const ch of rawChunks) {
          const clean = sanitizeUtf8Text(String(ch?.text ?? ''));
          if (!clean) continue;
          const localStart = typeof ch?.timestamp?.[0] === 'number' ? Math.max(0, ch.timestamp[0]) : 0;
          const localEnd =
            typeof ch?.timestamp?.[1] === 'number'
              ? Math.max(localStart + 0.2, ch.timestamp[1])
              : Math.min(region.endSec - region.startSec, localStart + 2.0);
          allChunks.push({
            text: clean,
            timestamp: [
              Number((region.startSec + localStart).toFixed(2)),
              Number(Math.min(region.endSec + 0.15, region.startSec + localEnd).toFixed(2)),
            ],
          });
        }
      } else if (regionText) {
        allChunks.push({
          text: regionText,
          timestamp: [Number(region.startSec.toFixed(2)), Number(region.endSec.toFixed(2))],
        });
      }

      if (regionText) {
        textParts.push(regionText);
      }
    }

    self.postMessage({
      type: 'result',
      chunks: allChunks,
      text: textParts.join(' '),
      backend,
      modelId,
      cachedLocally: true,
    } satisfies ResultPayload);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'فشل تشغيل محرك التفريغ الصوتي المحلي';
    self.postMessage({
      type: 'error',
      message,
    } satisfies ErrorPayload);
  }
});

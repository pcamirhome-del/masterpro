import { env, pipeline } from '@huggingface/transformers';

// Ensure models load from remote HuggingFace Hub on first use and persist in Cache Storage
env.allowLocalModels = false;
env.useBrowserCache = true;

export type WhisperModelChoice = 'small' | 'large-v3-turbo';

type ProgressPayload = {
  type: 'progress';
  status: string;
  file?: string;
  progress?: number;
  message: string;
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
};

type ErrorPayload = {
  type: 'error';
  message: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedPipeline: any = null;
let cachedModelKey = '';
let cachedBackend: 'webgpu' | 'wasm' = 'wasm';

async function detectDevice(): Promise<'webgpu' | 'wasm'> {
  try {
    const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } };
    if (nav.gpu) {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) return 'webgpu';
    }
  } catch {
    // Fallback to WASM
  }
  return 'wasm';
}

async function getWhisperPipeline(requestedModel: WhisperModelChoice) {
  const device = await detectDevice();
  const useLargeTurbo = requestedModel === 'large-v3-turbo' && device === 'webgpu';
  const modelId = useLargeTurbo
    ? 'onnx-community/whisper-large-v3-turbo'
    : 'onnx-community/whisper-small';
  const cacheKey = `${modelId}::${device}`;

  if (cachedPipeline && cachedModelKey === cacheKey) {
    return { asr: cachedPipeline, backend: cachedBackend, modelId };
  }

  // Dispose old pipeline if switching models
  if (cachedPipeline && typeof cachedPipeline.dispose === 'function') {
    await cachedPipeline.dispose().catch(() => undefined);
  }
  cachedPipeline = null;

  const progressCallback = (info: { status?: string; file?: string; progress?: number }) => {
    const pct = typeof info.progress === 'number' ? Math.round(info.progress) : undefined;
    let msg = `جاري تجهيز نموذج ${useLargeTurbo ? 'Whisper Large v3 Turbo' : 'Whisper Small'}...`;
    if (info.status === 'initiate' || info.status === 'download') {
      msg = `تنزيل ملفات النموذج (${info.file ?? ''})...`;
    } else if (info.status === 'progress' && pct !== undefined) {
      msg = `تحميل النموذج المحلي: ${pct}%`;
    } else if (info.status === 'ready') {
      msg = 'النموذج جاهز للعمل محلياً بدون إنترنت';
    }
    self.postMessage({
      type: 'progress',
      status: info.status ?? 'loading',
      file: info.file,
      progress: pct,
      message: msg,
    } satisfies ProgressPayload);
  };

  try {
    cachedBackend = device;
    cachedPipeline = await pipeline('automatic-speech-recognition', modelId, {
      device,
      dtype: device === 'webgpu' ? 'q4' : 'q8',
      progress_callback: progressCallback,
    });
    cachedModelKey = cacheKey;
    return { asr: cachedPipeline, backend: cachedBackend, modelId };
  } catch (err) {
    // Automatic fallback to onnx-community/whisper-small on WASM (q8) if WebGPU or large model fails
    const fallbackModel = 'onnx-community/whisper-small';
    if (device === 'webgpu' || modelId !== fallbackModel) {
      cachedBackend = 'wasm';
      cachedPipeline = await pipeline('automatic-speech-recognition', fallbackModel, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: progressCallback,
      });
      cachedModelKey = `${fallbackModel}::wasm`;
      return { asr: cachedPipeline, backend: 'wasm' as const, modelId: fallbackModel };
    }
    throw err;
  }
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
      message: 'تهيئة محرك Whisper متعدد اللغات داخل المتصفح...',
    } satisfies ProgressPayload);

    const { asr, backend, modelId } = await getWhisperPipeline(modelChoice ?? 'small');

    self.postMessage({
      type: 'progress',
      status: 'transcribing',
      progress: 55,
      message: `جاري تفريغ الكلام (${language.toUpperCase()}) عبر ${modelId.split('/')[1]} (${backend.toUpperCase()})...`,
    } satisfies ProgressPayload);

    const whisperLang = language === 'ar' ? 'arabic' : language === 'es' ? 'spanish' : 'english';

    let output;
    try {
      output = await asr(audio16k, {
        language: whisperLang,
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
        no_repeat_ngram_size: 3,
        repetition_penalty: 1.1,
      });
    } catch {
      // Safe fallback without generation repetition kwargs if model config restricts them
      output = await asr(audio16k, {
        language: whisperLang,
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
      });
    }

    const chunks = Array.isArray(output?.chunks) ? output.chunks : [];
    const text = typeof output?.text === 'string' ? output.text : '';

    self.postMessage({
      type: 'result',
      chunks,
      text,
      backend,
      modelId,
    } satisfies ResultPayload);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'فشل تشغيل محرك التفريغ الصوتي المحلي';
    self.postMessage({
      type: 'error',
      message,
    } satisfies ErrorPayload);
  }
});

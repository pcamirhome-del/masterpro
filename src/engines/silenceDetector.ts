import { SilenceSegment, VideoClip } from '../types/editor';
import { extractPcm16kFromMedia } from './ffmpegEngine';

export interface AudioAnalysisResult {
  duration: number;
  sampleRate: number;
  waveformPeaks: number[]; // Normalized 0..1 peaks across timeline
  mono16k: Float32Array;   // Resampled 16kHz mono PCM for Whisper AI
  frameDbValues: Float32Array; // dBFS per 20ms frame for instant threshold re-evaluation
  frameStepSec: number;
  hasAudio?: boolean;
}

const FRAME_STEP_SEC = 0.02; // 20ms windows for accurate speech/silence boundaries
const MAX_DIRECT_WEBAUDIO_BYTES = 110 * 1024 * 1024; // Above 110MB use FFmpeg audio-only extractor directly

async function readBlobWithProgress(
  blob: Blob,
  onProgress?: (percent: number, label: string) => void
): Promise<ArrayBuffer> {
  if (typeof blob.stream !== 'function' || blob.size <= 0) {
    return blob.arrayBuffer();
  }

  const reader = blob.stream().getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastPct = 10;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const pct = Math.min(24, Math.round(10 + (loaded / blob.size) * 14));
        if (pct > lastPct) {
          lastPct = pct;
          onProgress?.(pct, 'قراءة بيانات الصوت من ملف الفيديو...');
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

function buildMetricsFromMonoPcm(
  pcm: Float32Array,
  sampleRate: number,
  onProgress?: (percent: number, label: string) => void
): { frameDbValues: Float32Array; waveformPeaks: number[] } {
  const totalSamples = pcm.length;
  const duration = totalSamples / Math.max(1, sampleRate);

  onProgress?.(82, 'تحليل مستويات الطاقة الصوتية (RMS / dBFS)...');
  const frameSampleCount = Math.max(1, Math.floor(sampleRate * FRAME_STEP_SEC));
  const numFrames = Math.max(1, Math.ceil(totalSamples / frameSampleCount));
  const frameDbValues = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameSampleCount;
    const end = Math.min(totalSamples, start + frameSampleCount);
    const count = end - start;
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = pcm[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, count));
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -96;
    frameDbValues[f] = Math.max(-96, Math.min(0, db));
  }

  onProgress?.(90, 'رسم الموجة الصوتية الحقيقية...');
  const peakBins = Math.min(480, Math.max(120, Math.round(duration * 12)));
  const samplesPerBin = Math.max(1, Math.floor(totalSamples / peakBins));
  const waveformPeaks: number[] = new Array(peakBins);
  let maxPeak = 0.001;

  for (let b = 0; b < peakBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(totalSamples, start + samplesPerBin);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 256));
    for (let i = start; i < end; i += stride) {
      const val = Math.abs(pcm[i]);
      if (val > peak) peak = val;
    }
    waveformPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  for (let b = 0; b < peakBins; b++) {
    waveformPeaks[b] = Math.min(1, waveformPeaks[b] / maxPeak);
  }

  return { frameDbValues, waveformPeaks };
}

function normalizeMono16k(mono16k: Float32Array): Float32Array {
  const len = mono16k.length;
  if (len === 0) return mono16k;

  // 1. Remove DC offset and sanitize non-finite samples so Whisper sees a clean zero-centered signal
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const v = mono16k[i];
    if (Number.isFinite(v)) {
      sum += v;
    } else {
      mono16k[i] = 0;
    }
  }
  const dcOffset = sum / len;

  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    const centered = mono16k[i] - dcOffset;
    mono16k[i] = centered;
    const abs = Math.abs(centered);
    if (abs > maxAbs) maxAbs = abs;
  }

  // 2. Peak-normalize cleanly into [-0.95, 0.95] (strictly clamped to [-1.0, 1.0])
  if (maxAbs > 0.0005) {
    const gain = maxAbs < 0.92 || maxAbs > 1.0 ? 0.95 / maxAbs : 1;
    if (gain !== 1) {
      for (let i = 0; i < len; i++) {
        mono16k[i] = Math.max(-1, Math.min(1, mono16k[i] * gain));
      }
    }
  }
  return mono16k;
}

/**
 * Decodes real PCM audio from a video File/Blob using Web Audio API with automatic
 * FFmpeg.wasm fallback when decodeAudioData fails ("decoding failed"), times out,
 * or on large mobile files — and handles silent videos gracefully without crashing.
 */
export async function analyzeVideoAudio(
  file: Blob,
  onProgress?: (percent: number, label: string) => void,
  knownDurationSec = 0
): Promise<AudioAnalysisResult> {
  onProgress?.(10, 'قراءة بيانات الصوت من ملف الفيديو...');

  let audioBuffer: AudioBuffer | null = null;

  if (file.size <= MAX_DIRECT_WEBAUDIO_BYTES) {
    try {
      const arrayBuffer = await readBlobWithProgress(file, onProgress);

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();

      try {
        onProgress?.(28, 'فك ترميز المسار الصوتي (Web Audio API)...');
        // Race decodeAudioData against a 15s timeout so malformed containers never stall indefinitely
        audioBuffer = await Promise.race<AudioBuffer>([
          audioCtx.decodeAudioData(arrayBuffer.slice(0)),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('decodeAudioData timeout')), 15000)
          ),
        ]);
      } finally {
        await audioCtx.close().catch(() => undefined);
      }
    } catch {
      // Fallback to FFmpeg.wasm audio extraction below (prevents "decoding failed" crashes)
      audioBuffer = null;
    }
  }

  // Fallback path: FFmpeg.wasm extracts 16kHz mono PCM directly from any container/codec
  if (!audioBuffer) {
    const fallback = await extractPcm16kFromMedia(file, onProgress);

    if (!fallback.hasAudio || fallback.mono16k.length === 0) {
      // Silent video (no audio track) — return valid empty analysis instead of throwing decoding failed
      const safeDur = knownDurationSec > 0 ? knownDurationSec : 1;
      const numFrames = Math.max(1, Math.ceil(safeDur / FRAME_STEP_SEC));
      const frameDbValues = new Float32Array(numFrames);
      frameDbValues.fill(-96);
      onProgress?.(100, 'لا يوجد مسار صوتي في هذا الفيديو');
      return {
        duration: safeDur,
        sampleRate: 16000,
        waveformPeaks: new Array(120).fill(0.03),
        mono16k: new Float32Array(0),
        frameDbValues,
        frameStepSec: FRAME_STEP_SEC,
        hasAudio: false,
      };
    }

    const { frameDbValues, waveformPeaks } = buildMetricsFromMonoPcm(
      fallback.mono16k,
      16000,
      onProgress
    );
    const normalized16k = normalizeMono16k(fallback.mono16k);
    onProgress?.(100, 'اكتمل تحليل الصوت');

    return {
      duration: fallback.duration > 0 ? fallback.duration : knownDurationSec,
      sampleRate: 16000,
      waveformPeaks,
      mono16k: normalized16k,
      frameDbValues,
      frameStepSec: FRAME_STEP_SEC,
      hasAudio: true,
    };
  }

  const duration = audioBuffer.duration;
  const sampleRate = audioBuffer.sampleRate;
  const channels = audioBuffer.numberOfChannels;
  const totalSamples = audioBuffer.length;

  // Mix down all channels for RMS / dBFS calculation
  onProgress?.(45, 'تحليل مستويات الطاقة الصوتية (RMS / dBFS)...');
  const frameSampleCount = Math.max(1, Math.floor(sampleRate * FRAME_STEP_SEC));
  const numFrames = Math.max(1, Math.ceil(totalSamples / frameSampleCount));
  const frameDbValues = new Float32Array(numFrames);

  const channelData: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    channelData.push(audioBuffer.getChannelData(c));
  }

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameSampleCount;
    const end = Math.min(totalSamples, start + frameSampleCount);
    const count = end - start;
    let sumSq = 0;

    for (let i = start; i < end; i++) {
      let sample = 0;
      for (let c = 0; c < channels; c++) {
        sample += channelData[c][i];
      }
      sample /= channels;
      sumSq += sample * sample;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, count));
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -96;
    frameDbValues[f] = Math.max(-96, Math.min(0, db));
  }

  // Generate waveform peaks for sharp timeline display
  onProgress?.(65, 'رسم الموجة الصوتية الحقيقية...');
  const peakBins = Math.min(480, Math.max(120, Math.round(duration * 12)));
  const samplesPerBin = Math.max(1, Math.floor(totalSamples / peakBins));
  const waveformPeaks: number[] = new Array(peakBins);
  let maxPeak = 0.001;

  for (let b = 0; b < peakBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(totalSamples, start + samplesPerBin);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 256));
    for (let i = start; i < end; i += stride) {
      let val = 0;
      for (let c = 0; c < channels; c++) {
        val += Math.abs(channelData[c][i]);
      }
      val /= channels;
      if (val > peak) peak = val;
    }
    waveformPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  for (let b = 0; b < peakBins; b++) {
    waveformPeaks[b] = Math.min(1, waveformPeaks[b] / maxPeak);
  }

  // Manual mono channel mixdown before resampling to 16kHz Mono for Whisper ONNX
  onProgress?.(82, 'دمج القنوات وإعادة التشكيل إلى 16kHz Mono مع إزالة DC Offset...');
  const targetSampleRate = 16000;
  const targetLength = Math.max(1, Math.ceil(duration * targetSampleRate));
  const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);

  // Build explicit 1-channel mono AudioBuffer so multi-channel mixdown is 100% deterministic
  const monoSourceBuffer = offlineCtx.createBuffer(1, totalSamples, sampleRate);
  const monoOut = monoSourceBuffer.getChannelData(0);
  if (channels === 1) {
    monoOut.set(channelData[0]);
  } else {
    const invCh = 1 / channels;
    for (let i = 0; i < totalSamples; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) {
        s += channelData[c][i];
      }
      monoOut[i] = s * invCh;
    }
  }

  const src = offlineCtx.createBufferSource();
  src.buffer = monoSourceBuffer;
  src.connect(offlineCtx.destination);
  src.start(0);
  const rendered16k = await offlineCtx.startRendering();
  const mono16k = normalizeMono16k(rendered16k.getChannelData(0).slice());

  onProgress?.(100, 'اكتمل تحليل الصوت');

  return {
    duration,
    sampleRate,
    waveformPeaks,
    mono16k,
    frameDbValues,
    frameStepSec: FRAME_STEP_SEC,
    hasAudio: true,
  };
}

/**
 * Pure deterministic silence detector from real dBFS frames.
 * Re-runs instantaneously when user moves Threshold, Min Silence, or Padding sliders.
 */
export function detectSilenceSegments(
  frameDbValues: Float32Array,
  frameStepSec: number,
  totalDuration: number,
  thresholdDb: number,
  minSilenceMs: number,
  paddingMs: number
): { silenceSegments: SilenceSegment[]; keepClips: VideoClip[] } {
  const minSilenceSec = minSilenceMs / 1000;
  const paddingSec = paddingMs / 1000;
  const rawSilences: SilenceSegment[] = [];

  let inSilence = false;
  let silenceStart = 0;
  let dbSum = 0;
  let dbCount = 0;

  for (let i = 0; i < frameDbValues.length; i++) {
    const db = frameDbValues[i];
    const t = i * frameStepSec;

    if (db < thresholdDb) {
      if (!inSilence) {
        inSilence = true;
        silenceStart = t;
        dbSum = db;
        dbCount = 1;
      } else {
        dbSum += db;
        dbCount++;
      }
    } else if (inSilence) {
      const silenceEnd = Math.min(totalDuration, t);
      const dur = silenceEnd - silenceStart;
      if (dur >= minSilenceSec) {
        rawSilences.push({
          start: silenceStart,
          end: silenceEnd,
          avgDb: dbSum / Math.max(1, dbCount),
        });
      }
      inSilence = false;
    }
  }

  if (inSilence) {
    const silenceEnd = totalDuration;
    if (silenceEnd - silenceStart >= minSilenceSec) {
      rawSilences.push({
        start: silenceStart,
        end: silenceEnd,
        avgDb: dbSum / Math.max(1, dbCount),
      });
    }
  }

  // Apply safety padding around speech so letters are never clipped
  const paddedSilences: SilenceSegment[] = [];
  for (const s of rawSilences) {
    const adjStart = s.start === 0 ? 0 : s.start + paddingSec;
    const adjEnd = s.end >= totalDuration - 0.02 ? totalDuration : s.end - paddingSec;
    if (adjEnd - adjStart >= 0.08) {
      paddedSilences.push({
        start: Math.max(0, adjStart),
        end: Math.min(totalDuration, adjEnd),
        avgDb: s.avgDb,
      });
    }
  }

  // Invert silences into keepClips
  const keepClips: VideoClip[] = [];
  let cursor = 0;

  for (const s of paddedSilences) {
    if (s.start - cursor > 0.05) {
      keepClips.push({
        id: crypto.randomUUID(),
        sourceStart: Number(cursor.toFixed(3)),
        sourceEnd: Number(s.start.toFixed(3)),
        speed: 1,
        volume: 1,
        muted: false,
      });
    }
    cursor = Math.max(cursor, s.end);
  }

  if (totalDuration - cursor > 0.05) {
    keepClips.push({
      id: crypto.randomUUID(),
      sourceStart: Number(cursor.toFixed(3)),
      sourceEnd: Number(totalDuration.toFixed(3)),
      speed: 1,
      volume: 1,
      muted: false,
    });
  }

  // Fallback: if entire clip was detected as silence at an extreme threshold, keep at least original
  if (keepClips.length === 0 && totalDuration > 0) {
    keepClips.push({
      id: crypto.randomUUID(),
      sourceStart: 0,
      sourceEnd: Number(totalDuration.toFixed(3)),
      speed: 1,
      volume: 1,
      muted: false,
    });
  }

  return {
    silenceSegments: paddedSilences,
    keepClips,
  };
}

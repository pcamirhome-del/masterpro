import { SilenceSegment, VideoClip } from '../types/editor';

export interface AudioAnalysisResult {
  duration: number;
  sampleRate: number;
  waveformPeaks: number[]; // Normalized 0..1 peaks across timeline
  mono16k: Float32Array;   // Resampled 16kHz mono PCM for Whisper AI
  frameDbValues: Float32Array; // dBFS per 20ms frame for instant threshold re-evaluation
  frameStepSec: number;
}

const FRAME_STEP_SEC = 0.02; // 20ms windows for accurate speech/silence boundaries

/**
 * Decodes real PCM audio from a video File/Blob using Web Audio API,
 * computes real RMS/dBFS energy frames, normalized waveform peaks,
 * and resamples a 16kHz mono Float32Array for local Whisper speech recognition.
 */
export async function analyzeVideoAudio(
  file: Blob,
  onProgress?: (percent: number, label: string) => void
): Promise<AudioAnalysisResult> {
  onProgress?.(10, 'قراءة بيانات الصوت من ملف الفيديو...');
  const arrayBuffer = await file.arrayBuffer();

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();

  let audioBuffer: AudioBuffer;
  try {
    onProgress?.(25, 'فك ترميز المسار الصوتي (Web Audio API)...');
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    await audioCtx.close().catch(() => undefined);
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

  // Generate 320 waveform peaks for sharp timeline display
  onProgress?.(65, 'رسم الموجة الصوتية الحقيقية...');
  const peakBins = Math.min(480, Math.max(120, Math.round(duration * 12)));
  const samplesPerBin = Math.max(1, Math.floor(totalSamples / peakBins));
  const waveformPeaks: number[] = new Array(peakBins);
  let maxPeak = 0.001;

  for (let b = 0; b < peakBins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(totalSamples, start + samplesPerBin);
    let peak = 0;
    // Stride for fast high-precision peak detection on long videos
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

  // Resample to 16kHz Mono for Whisper ONNX
  onProgress?.(82, 'تهيئة الصوت بمعدل 16kHz وتطبيع المستوى (Normalize)...');
  const targetSampleRate = 16000;
  const targetLength = Math.max(1, Math.ceil(duration * targetSampleRate));
  const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);
  const src = offlineCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offlineCtx.destination);
  src.start(0);
  const rendered16k = await offlineCtx.startRendering();
  const mono16k = rendered16k.getChannelData(0).slice();

  // Peak-normalize 16kHz mono PCM to [-0.95, 0.95] so quiet Arabic speech is clearly detected
  let maxAbs = 0;
  for (let i = 0; i < mono16k.length; i++) {
    const abs = Math.abs(mono16k[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs > 0.0005 && maxAbs < 0.92) {
    const gain = 0.95 / maxAbs;
    for (let i = 0; i < mono16k.length; i++) {
      mono16k[i] *= gain;
    }
  }

  onProgress?.(100, 'اكتمل تحليل الصوت');

  return {
    duration,
    sampleRate,
    waveformPeaks,
    mono16k,
    frameDbValues,
    frameStepSec: FRAME_STEP_SEC,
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

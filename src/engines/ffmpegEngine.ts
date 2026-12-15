import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import {
  AspectRatioMode,
  CaptionCue,
  CaptionStyle,
  ColorAdjustments,
  ExportConfig,
  ExportProgress,
  VideoClip,
} from '../types/editor';
import { ensureArabicFontsReady, findActiveCaption, renderCaptionOnCanvas } from './captionRenderer';

let ffmpegInstance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;

export function resolveOutputDimensions(
  resolution: ExportConfig['resolution'],
  aspectRatio: AspectRatioMode,
  sourceW: number,
  sourceH: number
): { width: number; height: number; bitrate: number } {
  const baseMap: Record<ExportConfig['resolution'], { base: number; bitrate: number }> = {
    '360p': { base: 360, bitrate: 1_000_000 },
    '480p': { base: 480, bitrate: 2_500_000 },
    '720p': { base: 720, bitrate: 5_000_000 },
    '1080p': { base: 1080, bitrate: 10_000_000 },
    '1440p': { base: 1440, bitrate: 18_000_000 },
    '2160p': { base: 2160, bitrate: 38_000_000 },
  };

  const { base, bitrate } = baseMap[resolution];
  const roundEven = (v: number) => Math.max(2, Math.round(v / 2) * 2);

  if (aspectRatio === '9:16') {
    return { width: roundEven(base), height: roundEven((base * 16) / 9), bitrate };
  }
  if (aspectRatio === '1:1') {
    return { width: roundEven(base), height: roundEven(base), bitrate };
  }
  if (aspectRatio === '16:9') {
    return { width: roundEven((base * 16) / 9), height: roundEven(base), bitrate };
  }

  // Original ratio scaled to base on shortest dimension
  const safeW = sourceW || 1280;
  const safeH = sourceH || 720;
  if (safeW >= safeH) {
    return {
      width: roundEven((safeW / safeH) * base),
      height: roundEven(base),
      bitrate,
    };
  }
  return {
    width: roundEven(base),
    height: roundEven((safeH / safeW) * base),
    bitrate,
  };
}

export async function getFFmpeg(onLog?: (msg: string) => void): Promise<FFmpeg> {
  if (ffmpegInstance && ffmpegInstance.loaded) return ffmpegInstance;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const ffmpeg = new FFmpeg();
    if (onLog) {
      ffmpeg.on('log', ({ message }) => onLog(message));
    }

    // Use unpkg single-thread core by default for maximum compatibility across mobile browsers
    // and multi-thread when crossOriginIsolated is available
    const useMT = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
    const baseURL = useMT
      ? 'https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm'
      : 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm';

    try {
      await ffmpeg.load({
        coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
        ...(useMT
          ? {
              workerURL: await toBlobURL(`${baseURL}/ffmpeg-core.worker.js`, 'text/javascript'),
            }
          : {}),
      });
    } catch {
      // Fallback to single-thread core if MT fails
      const stBase = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm';
      await ffmpeg.load({
        coreURL: await toBlobURL(`${stBase}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${stBase}/ffmpeg-core.wasm`, 'application/wasm'),
      });
    }

    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw err;
  }
}

/**
 * Generates an overlay PNG sequence or per-cue transparent PNG overlays
 * so FFmpeg burns Arabic RTL captions with 100% connected native glyphs.
 */
async function renderCuePng(
  cue: CaptionCue,
  width: number,
  height: number,
  style: CaptionStyle
): Promise<Uint8Array> {
  await ensureArabicFontsReady();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, width, height);
  // Render cue at its midpoint so highlights/layout render crisply
  renderCaptionOnCanvas(ctx, width, height, cue, (cue.start + cue.end) / 2, style);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Full real FFmpeg.wasm export pipeline:
 * - Cuts & concatenates VideoClips with per-clip speed, volume, and mute
 * - Applies real brightness / contrast / saturation color filters
 * - Scales & crops to selected Aspect Ratio and Resolution (360p -> 4K)
 * - Overlays RTL Arabic / EN / ES Canvas-rendered caption PNGs at exact timeline timestamps
 */
export async function exportWithFFmpeg(params: {
  sourceFile: Blob;
  clips: VideoClip[];
  captions: CaptionCue[];
  captionStyle: CaptionStyle;
  colorAdjustments: ColorAdjustments;
  aspectRatio: AspectRatioMode;
  sourceWidth: number;
  sourceHeight: number;
  config: ExportConfig;
  signal?: AbortSignal;
  onProgress: (p: ExportProgress) => void;
}): Promise<Blob> {
  const {
    sourceFile,
    clips,
    captions,
    captionStyle,
    colorAdjustments,
    aspectRatio,
    sourceWidth,
    sourceHeight,
    config,
    signal,
    onProgress,
  } = params;

  const { width, height, bitrate } = resolveOutputDimensions(
    config.resolution,
    aspectRatio,
    sourceWidth,
    sourceHeight
  );

  const totalEditedDuration = clips.reduce(
    (sum, c) => sum + (c.sourceEnd - c.sourceStart) / c.speed,
    0
  );
  const totalFrames = Math.max(1, Math.round(totalEditedDuration * config.fps));

  onProgress({
    phase: 'preparing',
    percent: 4,
    currentFrame: 0,
    totalFrames,
    etaSeconds: 0,
    engineUsed: 'FFmpeg WASM',
    message: 'تحميل نواة FFmpeg.wasm محلياً...',
  });

  const ffmpeg = await getFFmpeg();
  if (signal?.aborted) throw new Error('تم إلغاء التصدير');

  const inputName = 'input_source.mp4';
  const outputName = 'qascut_output.mp4';
  await ffmpeg.writeFile(inputName, await fetchFile(sourceFile));

  // Build mapped caption cues in edited-timeline coordinates
  const activeCues: Array<{ cue: CaptionCue; timelineStart: number; timelineEnd: number }> = [];
  if (captionStyle.enabled && captions.length > 0) {
    let tlCursor = 0;
    for (const clip of clips) {
      const clipTlDur = (clip.sourceEnd - clip.sourceStart) / clip.speed;
      for (const cue of captions) {
        const overlapStart = Math.max(clip.sourceStart, cue.start);
        const overlapEnd = Math.min(clip.sourceEnd, cue.end);
        if (overlapEnd - overlapStart > 0.05) {
          const tlS = tlCursor + (overlapStart - clip.sourceStart) / clip.speed;
          const tlE = tlCursor + (overlapEnd - clip.sourceStart) / clip.speed;
          activeCues.push({ cue, timelineStart: tlS, timelineEnd: tlE });
        }
      }
      tlCursor += clipTlDur;
    }
  }

  // Write caption PNG overlays (capped safely to avoid virtual FS bloat if hundreds)
  const limitedCues = activeCues.slice(0, 60);
  const overlayFileNames: string[] = [];
  for (let i = 0; i < limitedCues.length; i++) {
    const pngName = `cap_${i}.png`;
    const pngBytes = await renderCuePng(limitedCues[i].cue, width, height, captionStyle);
    await ffmpeg.writeFile(pngName, pngBytes);
    overlayFileNames.push(pngName);
  }

  // Build filter_complex for clips + color grading + scaling + overlays
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  const eqBrightness = Math.max(-1, Math.min(1, colorAdjustments.brightness)).toFixed(2);
  const eqContrast = Math.max(0.5, Math.min(2, colorAdjustments.contrast)).toFixed(2);
  const eqSat = Math.max(0, Math.min(2, colorAdjustments.saturation)).toFixed(2);

  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const ptsFactor = (1 / c.speed).toFixed(4);
    filterParts.push(
      `[0:v]trim=start=${c.sourceStart.toFixed(3)}:end=${c.sourceEnd.toFixed(3)},setpts=${ptsFactor}*(PTS-STARTPTS)[v${i}]`
    );

    // Handle audio speed & volume (atempo supports 0.5..2.0, chain for 4x)
    const vol = c.muted ? 0 : c.volume;
    let atempoFilter = `atempo=${Math.min(2, Math.max(0.5, c.speed)).toFixed(3)}`;
    if (c.speed > 2) {
      atempoFilter = `atempo=2.0,atempo=${(c.speed / 2).toFixed(3)}`;
    }
    filterParts.push(
      `[0:a]atrim=start=${c.sourceStart.toFixed(3)}:end=${c.sourceEnd.toFixed(3)},asetpts=PTS-STARTPTS,${atempoFilter},volume=${vol.toFixed(2)}[a${i}]`
    );
    concatInputs.push(`[v${i}][a${i}]`);
  }

  filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1[vcat][acat]`);
  filterParts.push(
    `[vcat]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},eq=brightness=${eqBrightness}:contrast=${eqContrast}:saturation=${eqSat},fps=${config.fps},format=yuv420p[vgraded]`
  );

  let lastVideoPad = 'vgraded';
  for (let i = 0; i < limitedCues.length; i++) {
    const inputIdx = i + 1;
    const nextPad = `vov${i}`;
    const st = limitedCues[i].timelineStart.toFixed(3);
    const en = limitedCues[i].timelineEnd.toFixed(3);
    filterParts.push(
      `[${lastVideoPad}][${inputIdx}:v]overlay=0:0:enable='between(t,${st},${en})'[${nextPad}]`
    );
    lastVideoPad = nextPad;
  }

  const startedAt = performance.now();
  const progressHandler = ({ progress }: { progress: number }) => {
    const clamped = Math.max(0, Math.min(0.99, progress || 0));
    const pct = Math.round(10 + clamped * 86);
    const elapsedSec = (performance.now() - startedAt) / 1000;
    const eta = clamped > 0.03 ? Math.max(0, Math.round((elapsedSec / clamped) * (1 - clamped))) : 0;
    onProgress({
      phase: 'rendering-video',
      percent: pct,
      currentFrame: Math.round(clamped * totalFrames),
      totalFrames,
      etaSeconds: eta,
      engineUsed: 'FFmpeg WASM',
      message: `معالجة وتجميع الفيديو عبر FFmpeg (${pct}%)...`,
    });
  };

  ffmpeg.on('progress', progressHandler);

  try {
    const args: string[] = ['-i', inputName];
    for (const png of overlayFileNames) {
      args.push('-i', png);
    }
    args.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      `[${lastVideoPad}]`,
      '-map',
      '[acat]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      `${Math.round(bitrate / 1000)}k`,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      outputName
    );

    const exitCode = await ffmpeg.exec(args, undefined, { signal });
    if (exitCode !== 0) {
      throw new Error(`انتهت عملية FFmpeg برمز خطأ (${exitCode})`);
    }

    onProgress({
      phase: 'muxing',
      percent: 98,
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed: 'FFmpeg WASM',
      message: 'حفظ ملف MP4 النهائي...',
    });

    const data = await ffmpeg.readFile(outputName);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    const outBlob = new Blob([bytes], { type: 'video/mp4' });

    onProgress({
      phase: 'done',
      percent: 100,
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed: 'FFmpeg WASM',
      message: 'اكتمل التصدير بنجاح!',
    });

    return outBlob;
  } finally {
    ffmpeg.off('progress', progressHandler);
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile(outputName).catch(() => undefined);
    for (const png of overlayFileNames) {
      await ffmpeg.deleteFile(png).catch(() => undefined);
    }
  }
}

/**
 * Extracts and encodes the audio track from any video/media file into a real MP3 file
 * locally via FFmpeg.wasm (-vn -c:a libmp3lame -b:a 192k).
 */
export async function extractAudioToMp3(
  sourceFile: Blob,
  onProgress: (percent: number, message: string) => void,
  signal?: AbortSignal
): Promise<Blob> {
  onProgress(5, 'تحميل نواة FFmpeg.wasm لاستخراج الصوت...');
  const ffmpeg = await getFFmpeg();
  if (signal?.aborted) throw new Error('تم إلغاء استخراج الصوت');

  const inputName = 'audio_src_input.bin';
  const outputName = 'extracted_audio.mp3';

  await ffmpeg.writeFile(inputName, await fetchFile(sourceFile));

  const progressHandler = ({ progress }: { progress: number }) => {
    const clamped = Math.max(0, Math.min(0.99, progress || 0));
    const pct = Math.round(15 + clamped * 80);
    onProgress(pct, `تحويل المسار الصوتي إلى MP3 (${pct}%)...`);
  };

  ffmpeg.on('progress', progressHandler);

  try {
    onProgress(15, 'جاري ترميز الصوت بصيغة MP3 (192kbps)...');
    const exitCode = await ffmpeg.exec(
      ['-i', inputName, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', outputName],
      undefined,
      { signal }
    );
    if (exitCode !== 0) {
      throw new Error(`فشل استخراج MP3 برمز خطأ (${exitCode})`);
    }

    const data = await ffmpeg.readFile(outputName);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
    onProgress(100, 'تم استخراج ملف MP3 بنجاح');
    return new Blob([bytes], { type: 'audio/mpeg' });
  } finally {
    ffmpeg.off('progress', progressHandler);
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile(outputName).catch(() => undefined);
  }
}

/**
 * Extracts real 16kHz Mono Float32 PCM audio from any video/audio container via FFmpeg.wasm.
 * Serves as an automatic fallback when Web Audio decodeAudioData fails ("decoding failed")
 * or on very large mobile video files.
 */
export async function extractPcm16kFromMedia(
  sourceFile: Blob,
  onProgress?: (percent: number, message: string) => void
): Promise<{ mono16k: Float32Array; duration: number; hasAudio: boolean }> {
  onProgress?.(22, 'تشغيل محرك FFmpeg لاستخراج صوت 16kHz Mono نظيف...');
  const ffmpeg = await getFFmpeg();

  const uid = Math.random().toString(36).slice(2, 8);
  const inputName = `pcm_in_${uid}.bin`;
  const outputName = `pcm_out_${uid}.pcm`;

  let progressHandler: ((ev: { progress: number }) => void) | null = null;
  try {
    onProgress?.(32, 'تجهيز المسار الصوتي داخل المحرك المحلي...');
    await ffmpeg.writeFile(inputName, await fetchFile(sourceFile));

    progressHandler = ({ progress }: { progress: number }) => {
      const clamped = Math.max(0, Math.min(0.99, progress || 0));
      const pct = Math.round(35 + clamped * 45);
      onProgress?.(pct, `فك ترميز الصوت 16kHz Mono عبر FFmpeg (${pct}%)...`);
    };
    ffmpeg.on('progress', progressHandler);

    // Extract strict 16,000 Hz Mono signed 16-bit PCM (-vn -ac 1 -ar 16000 -c:a pcm_s16le)
    const exitCode = await ffmpeg.exec([
      '-i',
      inputName,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      '-f',
      's16le',
      outputName,
    ]);

    if (exitCode !== 0) {
      return { mono16k: new Float32Array(0), duration: 0, hasAudio: false };
    }

    const raw = await ffmpeg.readFile(outputName);
    const bytes =
      typeof raw === 'string'
        ? new TextEncoder().encode(raw)
        : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);

    if (bytes.byteLength < 8) {
      return { mono16k: new Float32Array(0), duration: 0, hasAudio: false };
    }

    const sampleCount = Math.floor(bytes.byteLength / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    const mono16k = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const s16 = view.getInt16(i * 2, true);
      mono16k[i] = Math.max(-1, Math.min(1, s16 / 32768));
    }
    const duration = mono16k.length / 16000;

    return { mono16k, duration, hasAudio: true };
  } catch {
    return { mono16k: new Float32Array(0), duration: 0, hasAudio: false };
  } finally {
    if (progressHandler) ffmpeg.off('progress', progressHandler);
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile(outputName).catch(() => undefined);
  }
}

export { findActiveCaption };

import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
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
import { exportWithFFmpeg, resolveOutputDimensions } from './ffmpegEngine';

/**
 * Checks if WebCodecs VideoEncoder + AudioEncoder support H.264 + AAC on this device.
 */
async function selectSupportedVideoCodec(
  width: number,
  height: number,
  bitrate: number,
  fps: number
): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return null;
  }

  // H.264 profiles from High L5.1 (4K) down to Baseline L3.1
  const candidates =
    width * height > 2000 * 1200
      ? ['avc1.640033', 'avc1.4d0033', 'avc1.640032', 'avc1.4d002a']
      : width * height > 1280 * 720
        ? ['avc1.64002a', 'avc1.4d002a', 'avc1.42002a', 'avc1.64001f']
        : ['avc1.4d001f', 'avc1.42001f', 'avc1.64001f'];

  for (const codec of candidates) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
      });
      if (support.supported) return codec;
    } catch {
      // Try next profile
    }
  }
  return null;
}

async function isAacEncoderSupported(sampleRate: number, numberOfChannels: number): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined') return false;
  try {
    const res = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels,
      bitrate: 128_000,
    });
    return Boolean(res.supported);
  } catch {
    return false;
  }
}

/**
 * Maps an edited-timeline timestamp (seconds) to the source clip & source video timestamp.
 */
function mapTimelineTimeToSource(
  clips: VideoClip[],
  timelineSec: number
): { clip: VideoClip; sourceTime: number } | null {
  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const clipTlDur = (clip.sourceEnd - clip.sourceStart) / clip.speed;
    if (timelineSec <= cursor + clipTlDur || i === clips.length - 1) {
      const localTl = Math.max(0, Math.min(clipTlDur, timelineSec - cursor));
      const sourceTime = Math.min(clip.sourceEnd, clip.sourceStart + localTl * clip.speed);
      return { clip, sourceTime };
    }
    cursor += clipTlDur;
  }
  return null;
}

/**
 * Builds a stitched stereo AudioBuffer matching all edited clips (cuts, speeds, volumes, mutes).
 */
async function buildEditedAudioBuffer(
  sourceFile: Blob,
  clips: VideoClip[],
  targetSampleRate = 48000
): Promise<AudioBuffer | null> {
  const arrayBuffer = await sourceFile.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const tempCtx = new AudioCtx();

  let decoded: AudioBuffer;
  try {
    decoded = await tempCtx.decodeAudioData(arrayBuffer);
  } catch {
    return null;
  } finally {
    await tempCtx.close().catch(() => undefined);
  }

  const totalEditedDur = clips.reduce(
    (sum, c) => sum + Math.max(0, (c.sourceEnd - c.sourceStart) / c.speed),
    0
  );
  const totalOutSamples = Math.max(1, Math.round(totalEditedDur * targetSampleRate));
  const outChannels = Math.min(2, Math.max(1, decoded.numberOfChannels));
  const offline = new OfflineAudioContext(outChannels, totalOutSamples, targetSampleRate);

  let timelineOffset = 0;
  for (const clip of clips) {
    const srcDur = Math.max(0, clip.sourceEnd - clip.sourceStart);
    const tlDur = srcDur / clip.speed;
    if (srcDur > 0.005) {
      const sourceNode = offline.createBufferSource();
      sourceNode.buffer = decoded;
      sourceNode.playbackRate.value = clip.speed;

      const gainNode = offline.createGain();
      gainNode.gain.value = clip.muted ? 0 : clip.volume;

      sourceNode.connect(gainNode);
      gainNode.connect(offline.destination);
      sourceNode.start(timelineOffset, clip.sourceStart, srcDur);
    }
    timelineOffset += tlDur;
  }

  return offline.startRendering();
}

/**
 * Primary Export Entry:
 * Uses WebCodecs (VideoEncoder + AudioEncoder) + mp4-muxer for hardware-accelerated
 * 360p -> 4K MP4 export with RTL Canvas captions and color grading.
 * Automatically delegates to FFmpeg.wasm if WebCodecs H.264/AAC is unavailable or requested.
 */
export async function exportProjectToMp4(params: {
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

  if (clips.length === 0) {
    throw new Error('لا توجد مقاطع في التايم لاين للتصدير');
  }

  if (config.engine === 'ffmpeg') {
    return exportWithFFmpeg(params);
  }

  const { width, height, bitrate } = resolveOutputDimensions(
    config.resolution,
    aspectRatio,
    sourceWidth,
    sourceHeight
  );

  const videoCodec = await selectSupportedVideoCodec(width, height, bitrate, config.fps);
  const aacSupported = await isAacEncoderSupported(48000, 2);

  if (!videoCodec || !aacSupported) {
    if (config.engine === 'webcodecs') {
      throw new Error('متصفحك لا يدعم ترميز WebCodecs H.264/AAC بهذه الدقة — اختر المحرك التلقائي أو FFmpeg');
    }
    return exportWithFFmpeg(params);
  }

  const totalEditedDuration = clips.reduce(
    (sum, c) => sum + Math.max(0, (c.sourceEnd - c.sourceStart) / c.speed),
    0
  );
  const totalFrames = Math.max(1, Math.round(totalEditedDuration * config.fps));

  onProgress({
    phase: 'preparing',
    percent: 2,
    currentFrame: 0,
    totalFrames,
    etaSeconds: 0,
    engineUsed: 'WebCodecs Hardware',
    message: 'تهيئة مسرّع العتاد WebCodecs ومزج الصوت...',
  });

  // 1. Prepare edited audio track
  const editedAudio = await buildEditedAudioBuffer(sourceFile, clips, 48000);
  if (signal?.aborted) throw new Error('تم إلغاء التصدير');

  const hasAudio = editedAudio !== null;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: config.fps,
    },
    ...(hasAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: editedAudio.numberOfChannels,
            sampleRate: editedAudio.sampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  let encoderError: Error | null = null;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  videoEncoder.configure({
    codec: videoCodec,
    width,
    height,
    bitrate,
    framerate: config.fps,
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'quality',
  });

  let audioEncoder: AudioEncoder | null = null;
  if (hasAudio && editedAudio) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: editedAudio.sampleRate,
      numberOfChannels: editedAudio.numberOfChannels,
      bitrate: 128_000,
    });
  }

  // 2. Prepare off-DOM video decoder element + rendering canvas
  const videoUrl = URL.createObjectURL(sourceFile);
  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';
  videoEl.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => {
        videoEl.removeEventListener('loadeddata', onLoaded);
        videoEl.removeEventListener('error', onErr);
        resolve();
      };
      const onErr = () => {
        videoEl.removeEventListener('loadeddata', onLoaded);
        videoEl.removeEventListener('error', onErr);
        reject(new Error('تعذر فك ترميز إطارات الفيديو'));
      };
      videoEl.addEventListener('loadeddata', onLoaded);
      videoEl.addEventListener('error', onErr);
    });

    if (captionStyle.enabled && captions.length > 0) {
      await ensureArabicFontsReady();
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false })!;

    const srcW = videoEl.videoWidth || sourceWidth || width;
    const srcH = videoEl.videoHeight || sourceHeight || height;

    // Cover crop calculation matching preview
    const scale = Math.max(width / srcW, height / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const drawX = (width - drawW) / 2;
    const drawY = (height - drawH) / 2;

    const brightnessPct = Math.round((1 + colorAdjustments.brightness) * 100);
    const contrastPct = Math.round(colorAdjustments.contrast * 100);
    const saturatePct = Math.round(colorAdjustments.saturation * 100);
    const cssFilter = `brightness(${brightnessPct}%) contrast(${contrastPct}%) saturate(${saturatePct}%)`;

    const frameDurationUs = Math.round(1_000_000 / config.fps);
    const startedAt = performance.now();

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) throw new Error('تم إلغاء التصدير');
      if (encoderError) throw encoderError;

      const tlTime = frameIdx / config.fps;
      const mapped = mapTimelineTimeToSource(clips, tlTime);
      const sourceTime = mapped ? mapped.sourceTime : 0;

      // Seek video precisely to sourceTime
      if (Math.abs(videoEl.currentTime - sourceTime) > 0.004) {
        await new Promise<void>((resolve) => {
          const guard = window.setTimeout(resolve, 600);
          const onSeeked = () => {
            window.clearTimeout(guard);
            videoEl.removeEventListener('seeked', onSeeked);
            resolve();
          };
          videoEl.addEventListener('seeked', onSeeked);
          videoEl.currentTime = sourceTime;
        });
      }

      // Draw graded video frame
      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
      ctx.filter = cssFilter;
      ctx.drawImage(videoEl, drawX, drawY, drawW, drawH);
      ctx.restore();

      // Composite RTL Arabic / EN / ES caption directly on frame
      if (captionStyle.enabled && captions.length > 0) {
        const activeCue = findActiveCaption(captions, sourceTime);
        if (activeCue) {
          renderCaptionOnCanvas(ctx, width, height, activeCue, sourceTime, captionStyle);
        }
      }

      // Backpressure wait if encoder queue grows
      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 4));
      }

      const timestampUs = frameIdx * frameDurationUs;
      const vFrame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      const isKeyFrame = frameIdx % (config.fps * 2) === 0;
      videoEncoder.encode(vFrame, { keyFrame: isKeyFrame });
      vFrame.close();

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const ratio = (frameIdx + 1) / totalFrames;
        const elapsedSec = (performance.now() - startedAt) / 1000;
        const eta = ratio > 0.02 ? Math.max(0, Math.round((elapsedSec / ratio) * (1 - ratio))) : 0;
        onProgress({
          phase: 'rendering-video',
          percent: Math.round(5 + ratio * 80),
          currentFrame: frameIdx + 1,
          totalFrames,
          etaSeconds: eta,
          engineUsed: 'WebCodecs Hardware',
          message: `ترميز الإطار ${frameIdx + 1} من ${totalFrames} (${config.resolution})`,
        });
        // Yield to UI thread so progress bar renders smoothly
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    // 3. Encode Audio chunks in 1024-sample AAC frames
    if (audioEncoder && editedAudio) {
      onProgress({
        phase: 'encoding-audio',
        percent: 88,
        currentFrame: totalFrames,
        totalFrames,
        etaSeconds: 1,
        engineUsed: 'WebCodecs Hardware',
        message: 'ترميز المسار الصوتي AAC...',
      });

      const chCount = editedAudio.numberOfChannels;
      const sr = editedAudio.sampleRate;
      const totalSamples = editedAudio.length;
      const chunkSamples = 2048;

      for (let offset = 0; offset < totalSamples; offset += chunkSamples) {
        if (signal?.aborted) throw new Error('تم إلغاء التصدير');
        const frames = Math.min(chunkSamples, totalSamples - offset);
        const planar = new Float32Array(frames * chCount);
        for (let c = 0; c < chCount; c++) {
          const chSlice = editedAudio.getChannelData(c).subarray(offset, offset + frames);
          planar.set(chSlice, c * frames);
        }

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: sr,
          numberOfFrames: frames,
          numberOfChannels: chCount,
          timestamp: Math.round((offset / sr) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
      }
    }

    onProgress({
      phase: 'muxing',
      percent: 95,
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed: 'WebCodecs Hardware',
      message: 'تغليف حاوية MP4 وتضمين البيانات...',
    });

    await videoEncoder.flush();
    videoEncoder.close();
    if (audioEncoder) {
      await audioEncoder.flush();
      audioEncoder.close();
    }

    if (encoderError) throw encoderError;

    muxer.finalize();
    const outBlob = new Blob([target.buffer], { type: 'video/mp4' });

    onProgress({
      phase: 'done',
      percent: 100,
      currentFrame: totalFrames,
      totalFrames,
      etaSeconds: 0,
      engineUsed: 'WebCodecs Hardware',
      message: 'تم تصدير الفيديو الحقيقي بنجاح!',
    });

    return outBlob;
  } finally {
    videoEl.src = '';
    URL.revokeObjectURL(videoUrl);
  }
}

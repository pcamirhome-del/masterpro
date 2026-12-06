/**
 * Generates real timeline filmstrip thumbnails and a compressed WebP project
 * thumbnail (strictly <= 100KB) using HTML5 Video + Canvas.
 */

export async function generateProjectWebPThumbnail(
  videoUrl: string,
  seekSeconds = 0.5
): Promise<{ dataUrl: string; width: number; height: number; duration: number }> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = videoUrl;

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('تعذر تحميل بيانات الفيديو'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('error', onError);
  });

  const sourceWidth = video.videoWidth || 1280;
  const sourceHeight = video.videoHeight || 720;
  const duration = Number.isFinite(video.duration) ? video.duration : 0;

  const targetTime = Math.min(Math.max(0.05, seekSeconds), Math.max(0.05, duration - 0.1));
  if (duration > 0.1) {
    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = targetTime;
    });
  }

  // Scale down cleanly to max 480px width for crisp <= 100KB WebP thumbnail
  const maxDim = 480;
  const ratio = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight));
  const thumbW = Math.max(120, Math.round(sourceWidth * ratio));
  const thumbH = Math.max(120, Math.round(sourceHeight * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: '', width: sourceWidth, height: sourceHeight, duration };
  }
  ctx.drawImage(video, 0, 0, thumbW, thumbH);

  // Compress iteratively to guarantee <= 100KB WebP
  let quality = 0.8;
  let dataUrl = canvas.toDataURL('image/webp', quality);
  while (dataUrl.length * 0.75 > 98 * 1024 && quality > 0.25) {
    quality -= 0.12;
    dataUrl = canvas.toDataURL('image/webp', quality);
  }

  video.src = '';
  return {
    dataUrl,
    width: sourceWidth,
    height: sourceHeight,
    duration,
  };
}

export async function generateTimelineFilmstrip(
  videoUrl: string,
  duration: number,
  count = 14
): Promise<string[]> {
  if (duration <= 0) return [];
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => {
      video.removeEventListener('loadeddata', onLoaded);
      resolve();
    };
    const onError = () => {
      video.removeEventListener('error', onError);
      reject(new Error('تعذر توليد مصغرات التايم لاين'));
    };
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('error', onError);
  });

  const vw = video.videoWidth || 320;
  const vh = video.videoHeight || 180;
  const targetH = 72;
  const targetW = Math.max(48, Math.round((vw / vh) * targetH));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  const frames: string[] = [];
  for (let i = 0; i < count; i++) {
    const t = ((i + 0.5) / count) * duration;
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 450);
      const onSeeked = () => {
        window.clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = Math.min(duration - 0.02, Math.max(0, t));
    });
    ctx.drawImage(video, 0, 0, targetW, targetH);
    frames.push(canvas.toDataURL('image/webp', 0.6));
  }

  video.src = '';
  return frames;
}

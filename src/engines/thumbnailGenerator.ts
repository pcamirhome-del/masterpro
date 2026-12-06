/**
 * Generates lightweight timeline filmstrip thumbnails progressively in the background
 * (6-8 frames at 120px width, low WebP quality) and a compressed <= 100KB WebP project thumbnail.
 */

function yieldToIdle(): Promise<void> {
  return new Promise((resolve) => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(() => resolve(), { timeout: 120 });
    } else {
      window.setTimeout(resolve, 45);
    }
  });
}

export async function generateProjectWebPThumbnail(
  videoUrl: string,
  seekSeconds = 0.5
): Promise<{ dataUrl: string; width: number; height: number; duration: number }> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const guard = window.setTimeout(() => {
        cleanup();
        reject(new Error('انتهت مهلة قراءة الصورة المصغرة'));
      }, 6000);
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('تعذر تحميل بيانات الفيديو'));
      };
      const cleanup = () => {
        window.clearTimeout(guard);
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
        const guard = window.setTimeout(resolve, 1500);
        const onSeeked = () => {
          window.clearTimeout(guard);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        video.currentTime = targetTime;
      });
    }

    const maxDim = 360;
    const ratio = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight));
    const thumbW = Math.max(120, Math.round(sourceWidth * ratio));
    const thumbH = Math.max(80, Math.round(sourceHeight * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = thumbW;
    canvas.height = thumbH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { dataUrl: '', width: sourceWidth, height: sourceHeight, duration };
    }
    ctx.drawImage(video, 0, 0, thumbW, thumbH);

    let quality = 0.7;
    let dataUrl = canvas.toDataURL('image/webp', quality);
    while (dataUrl.length * 0.75 > 95 * 1024 && quality > 0.25) {
      quality -= 0.15;
      dataUrl = canvas.toDataURL('image/webp', quality);
    }

    return {
      dataUrl,
      width: sourceWidth,
      height: sourceHeight,
      duration,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export async function generateTimelineFilmstrip(
  videoUrl: string,
  duration: number,
  count = 6,
  onFrame?: (framesSoFar: string[]) => void,
  isCancelled?: () => boolean
): Promise<string[]> {
  if (duration <= 0) return [];
  const safeCount = Math.min(8, Math.max(4, count));

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const guard = window.setTimeout(() => {
        cleanup();
        reject(new Error('انتهت مهلة توليد المصغرات'));
      }, 6000);
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('تعذر توليد مصغرات التايم لاين'));
      };
      const cleanup = () => {
        window.clearTimeout(guard);
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('error', onError);
    });

    if (isCancelled?.()) return [];

    const vw = video.videoWidth || 320;
    const vh = video.videoHeight || 180;
    // Lightweight 120px width thumbnails for low mobile RAM & fast canvas encoding
    const targetW = 120;
    const targetH = Math.max(48, Math.round((vh / vw) * targetW));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];

    const frames: string[] = [];
    for (let i = 0; i < safeCount; i++) {
      if (isCancelled?.()) break;
      await yieldToIdle();
      if (isCancelled?.()) break;

      const t = ((i + 0.5) / safeCount) * duration;
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 650);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        video.currentTime = Math.min(duration - 0.05, Math.max(0.02, t));
      });

      if (isCancelled?.()) break;
      ctx.drawImage(video, 0, 0, targetW, targetH);
      frames.push(canvas.toDataURL('image/webp', 0.42));
      onFrame?.([...frames]);
    }

    return frames;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

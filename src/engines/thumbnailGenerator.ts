/**
 * Generates real timeline filmstrip thumbnails and a compressed WebP project
 * thumbnail (strictly <= 100KB) using HTML5 Video + Canvas.
 */

function yieldToIdle(): Promise<void> {
  return new Promise((resolve) => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(() => resolve(), { timeout: 120 });
    } else {
      window.setTimeout(resolve, 16);
    }
  });
}

function cleanupHiddenVideo(video: HTMLVideoElement): void {
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore cleanup errors
  }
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
      const timer = window.setTimeout(() => {
        cleanup();
        resolve();
      }, 4500);
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('تعذر تحميل بيانات الفيديو'));
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('error', onError);
    });

    const sourceWidth = video.videoWidth || 1280;
    const sourceHeight = video.videoHeight || 720;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;

    const targetTime = Math.min(Math.max(0.05, seekSeconds), Math.max(0.05, duration - 0.1));
    if (duration > 0.1) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }, 1200);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        try {
          video.currentTime = targetTime;
        } catch {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }
      });
    }

    const maxDim = 360;
    const ratio = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight));
    const thumbW = Math.max(120, Math.round(sourceWidth * ratio));
    const thumbH = Math.max(90, Math.round(sourceHeight * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = thumbW;
    canvas.height = thumbH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { dataUrl: '', width: sourceWidth, height: sourceHeight, duration };
    }
    ctx.drawImage(video, 0, 0, thumbW, thumbH);

    let quality = 0.72;
    let dataUrl = canvas.toDataURL('image/webp', quality);
    while (dataUrl.length * 0.75 > 95 * 1024 && quality > 0.25) {
      quality -= 0.12;
      dataUrl = canvas.toDataURL('image/webp', quality);
    }

    return {
      dataUrl,
      width: sourceWidth,
      height: sourceHeight,
      duration,
    };
  } finally {
    cleanupHiddenVideo(video);
  }
}

export async function generateTimelineFilmstrip(
  videoUrl: string,
  duration: number,
  count = 8,
  onFrame?: (frames: string[]) => void,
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
      const timer = window.setTimeout(() => {
        cleanup();
        resolve();
      }, 4000);
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('تعذر توليد مصغرات التايم لاين'));
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('loadeddata', onLoaded);
      video.addEventListener('error', onError);
    });

    if (isCancelled?.()) return [];

    const vw = video.videoWidth || 320;
    const vh = video.videoHeight || 180;
    const targetW = 120;
    const targetH = Math.max(44, Math.round((vh / vw) * targetW));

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
        const timer = window.setTimeout(() => {
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }, 450);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        try {
          video.currentTime = Math.min(Math.max(0, duration - 0.02), Math.max(0, t));
        } catch {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        }
      });

      if (isCancelled?.()) break;
      try {
        ctx.drawImage(video, 0, 0, targetW, targetH);
        frames.push(canvas.toDataURL('image/webp', 0.42));
        onFrame?.([...frames]);
      } catch {
        // Skip frame if browser is still decoding
      }
    }

    return frames;
  } finally {
    cleanupHiddenVideo(video);
  }
}

import { CaptionCue, CaptionStyle } from '../types/editor';

type CanvasContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const ARABIC_FONT_STACK = '"Cairo", "Tajawal", "Noto Sans Arabic", system-ui, sans-serif';
let fontsReadyPromise: Promise<void> | null = null;

/**
 * Waits for Arabic web fonts (Cairo / Tajawal / Noto Sans Arabic) to finish loading
 * before drawing captions onto HTML5 Canvas or OffscreenCanvas so connected glyphs
 * and diacritics render crisply in both live preview and exported video.
 */
export function ensureArabicFontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) {
    return Promise.resolve();
  }
  if (!fontsReadyPromise) {
    fontsReadyPromise = (async () => {
      try {
        await Promise.allSettled([
          document.fonts.ready,
          document.fonts.load('800 44px "Cairo"'),
          document.fonts.load('700 44px "Tajawal"'),
        ]);
      } catch {
        // Proceed with system Arabic fallback font if offline before first font load
      }
    })();
  }
  return fontsReadyPromise;
}

function roundRectPath(
  ctx: CanvasContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Finds the active caption cue for a given source-video timestamp.
 */
export function findActiveCaption(captions: CaptionCue[], sourceTime: number): CaptionCue | null {
  for (let i = 0; i < captions.length; i++) {
    const c = captions[i];
    if (sourceTime >= c.start && sourceTime <= c.end) {
      return c;
    }
  }
  return null;
}

/**
 * Renders RTL Arabic, English, or Spanish captions directly onto an HTML5 Canvas
 * or OffscreenCanvas using native browser HarfBuzz/text-shaping so Arabic glyphs
 * remain 100% connected and properly ordered during both live preview and export.
 */
export function renderCaptionOnCanvas(
  ctx: CanvasContext2D,
  width: number,
  height: number,
  cue: CaptionCue | null,
  sourceTime: number,
  style: CaptionStyle
): void {
  if (!style.enabled || !cue || !cue.text.trim()) return;

  const cleanCueText = cue.text.replace(/\uFFFD/g, '').trim();
  if (!cleanCueText) return;

  const scaleFactor = height / 1080;
  const fontSizePx = Math.max(14, Math.round(style.fontSize * scaleFactor));
  const lineHeight = Math.round(fontSizePx * 1.44);
  const maxTextWidth = width * 0.84;

  const isArabic =
    cue.language === 'ar' || /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(cleanCueText);

  ctx.save();
  ctx.font = `800 ${fontSizePx}px ${ARABIC_FONT_STACK}`;
  ctx.textBaseline = 'middle';
  ctx.direction = isArabic ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';

  // Build word tokens with character-proportional timing if words are not already present
  const tokens =
    cue.words && cue.words.length > 0
      ? cue.words
          .map((w) => ({ ...w, text: w.text.replace(/\uFFFD/g, '').trim() }))
          .filter((w) => w.text.length > 0)
      : (() => {
          const words = cleanCueText.split(/\s+/).filter(Boolean);
          const weights = words.map((w) => Array.from(w).length + 1);
          const totalW = weights.reduce((s, v) => s + v, 0);
          const dur = Math.max(0.25, cue.end - cue.start);
          let cur = cue.start;
          return words.map((word, idx) => {
            const share = (weights[idx] / Math.max(1, totalW)) * dur;
            const s = cur;
            const e = idx === words.length - 1 ? cue.end : cur + share;
            cur = e;
            return { text: word, start: s, end: e };
          });
        })();

  if (tokens.length === 0) {
    ctx.restore();
    return;
  }

  // Wrap tokens into visual lines fitting maxTextWidth
  const spaceWidth = ctx.measureText(' ').width;
  interface MeasuredLine {
    tokens: typeof tokens;
    lineText: string;
    totalWidth: number;
  }
  const lines: MeasuredLine[] = [];
  let currentLine: typeof tokens = [];
  let currentWidth = 0;

  for (const tok of tokens) {
    const w = ctx.measureText(tok.text).width;
    const needed = currentLine.length === 0 ? w : currentWidth + spaceWidth + w;
    if (needed > maxTextWidth && currentLine.length > 0) {
      const lineText = currentLine.map((t) => t.text).join(' ');
      lines.push({
        tokens: currentLine,
        lineText,
        totalWidth: ctx.measureText(lineText).width,
      });
      currentLine = [tok];
      currentWidth = w;
    } else {
      currentLine.push(tok);
      currentWidth = needed;
    }
  }
  if (currentLine.length > 0) {
    const lineText = currentLine.map((t) => t.text).join(' ');
    lines.push({
      tokens: currentLine,
      lineText,
      totalWidth: ctx.measureText(lineText).width,
    });
  }

  // Compute Y position
  const totalBlockHeight = lines.length * lineHeight;
  let anchorY: number;
  if (style.position === 'top') {
    anchorY = height * 0.14 + totalBlockHeight / 2;
  } else if (style.position === 'middle') {
    anchorY = height * 0.5;
  } else {
    anchorY = height * 0.84 - totalBlockHeight / 2;
  }

  const startY = anchorY - ((lines.length - 1) * lineHeight) / 2;
  const padX = Math.round(20 * scaleFactor);
  const padY = Math.round(10 * scaleFactor);

  // Backdrop for classic-pill or neon-box templates
  if (style.template === 'classic-pill' || style.template === 'neon-box') {
    const widest = Math.max(...lines.map((l) => l.totalWidth));
    const boxW = Math.min(width * 0.92, widest + padX * 2);
    const boxH = totalBlockHeight + padY * 1.4;
    const boxX = (width - boxW) / 2;
    const boxY = anchorY - boxH / 2;

    ctx.save();
    roundRectPath(ctx, boxX, boxY, boxW, boxH, Math.round(16 * scaleFactor));
    ctx.fillStyle =
      style.template === 'neon-box' ? 'rgba(6, 15, 38, 0.84)' : style.backgroundColor;
    ctx.fill();

    if (style.template === 'neon-box') {
      ctx.lineWidth = Math.max(1.5, 2.5 * scaleFactor);
      ctx.strokeStyle = style.highlightColor;
      ctx.shadowColor = style.highlightColor;
      ctx.shadowBlur = 14 * scaleFactor;
      ctx.stroke();
    }
    ctx.restore();
  }

  // For non-karaoke templates, render full connected RTL lines centered via native HarfBuzz shaping
  if (style.template !== 'karaoke') {
    ctx.direction = isArabic ? 'rtl' : 'ltr';
    ctx.textAlign = 'center';
    const centerX = width / 2;

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      const y = startY + lineIdx * lineHeight;

      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 8 * scaleFactor;
      ctx.shadowOffsetY = 2 * scaleFactor;

      if (style.template === 'bold-stroke') {
        ctx.lineWidth = Math.max(2, 6 * scaleFactor);
        ctx.strokeStyle = style.strokeColor;
        ctx.strokeText(line.lineText, centerX, y);
      }

      ctx.fillStyle = style.primaryColor;
      ctx.fillText(line.lineText, centerX, y);
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  // Karaoke template: connected Arabic words with per-word active highlight pill in strict RTL order
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const y = startY + lineIdx * lineHeight;
    const centerX = width / 2;

    const tokenWidths = line.tokens.map((t) => ctx.measureText(t.text).width);
    const measuredSum =
      tokenWidths.reduce((sum, w) => sum + w, 0) +
      Math.max(0, line.tokens.length - 1) * spaceWidth;

    let cursorX = isArabic
      ? centerX + measuredSum / 2
      : centerX - measuredSum / 2;

    ctx.direction = isArabic ? 'rtl' : 'ltr';
    ctx.textAlign = 'center';

    for (let tIdx = 0; tIdx < line.tokens.length; tIdx++) {
      const tok = line.tokens[tIdx];
      const tokWidth = tokenWidths[tIdx];
      const wordCenterX = isArabic ? cursorX - tokWidth / 2 : cursorX + tokWidth / 2;
      const isActive = sourceTime >= tok.start && sourceTime <= tok.end;

      if (isActive) {
        const pillPadX = Math.round(8 * scaleFactor);
        const pillH = Math.round(fontSizePx * 1.18);
        ctx.save();
        roundRectPath(
          ctx,
          wordCenterX - tokWidth / 2 - pillPadX,
          y - pillH / 2,
          tokWidth + pillPadX * 2,
          pillH,
          Math.round(10 * scaleFactor)
        );
        ctx.fillStyle = style.highlightColor;
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 8 * scaleFactor;
      ctx.shadowOffsetY = 2 * scaleFactor;

      ctx.lineWidth = Math.max(2, 4.5 * scaleFactor);
      ctx.strokeStyle = style.strokeColor;
      ctx.strokeText(tok.text, wordCenterX, y);

      ctx.fillStyle = isActive ? '#061026' : style.primaryColor;
      ctx.fillText(tok.text, wordCenterX, y);
      ctx.restore();

      const step = tokWidth + spaceWidth;
      cursorX = isArabic ? cursorX - step : cursorX + step;
    }
  }

  ctx.restore();
}

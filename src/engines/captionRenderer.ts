import { CaptionCue, CaptionStyle } from '../types/editor';

type CanvasContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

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

  const scaleFactor = height / 1080;
  const fontSizePx = Math.max(14, Math.round(style.fontSize * scaleFactor));
  const lineHeight = Math.round(fontSizePx * 1.42);
  const maxTextWidth = width * 0.84;

  const isArabic =
    cue.language === 'ar' || /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(cue.text);

  ctx.save();
  ctx.font = `800 ${fontSizePx}px "Cairo", "Tajawal", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.direction = isArabic ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';

  // Build word tokens with timing so Karaoke highlight works per-word
  const tokens =
    cue.words && cue.words.length > 0
      ? cue.words
      : cue.text
          .trim()
          .split(/\s+/)
          .map((word, idx, arr) => {
            const segDur = (cue.end - cue.start) / Math.max(1, arr.length);
            return {
              text: word,
              start: cue.start + idx * segDur,
              end: cue.start + (idx + 1) * segDur,
            };
          });

  // Wrap tokens into visual lines fitting maxTextWidth
  const spaceWidth = ctx.measureText(' ').width;
  interface MeasuredLine {
    tokens: typeof tokens;
    totalWidth: number;
  }
  const lines: MeasuredLine[] = [];
  let currentLine: typeof tokens = [];
  let currentWidth = 0;

  for (const tok of tokens) {
    const w = ctx.measureText(tok.text).width;
    const needed = currentLine.length === 0 ? w : currentWidth + spaceWidth + w;
    if (needed > maxTextWidth && currentLine.length > 0) {
      lines.push({ tokens: currentLine, totalWidth: currentWidth });
      currentLine = [tok];
      currentWidth = w;
    } else {
      currentLine.push(tok);
      currentWidth = needed;
    }
  }
  if (currentLine.length > 0) {
    lines.push({ tokens: currentLine, totalWidth: currentWidth });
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
  const padX = Math.round(18 * scaleFactor);
  const padY = Math.round(10 * scaleFactor);

  // For classic-pill or neon-box, draw backdrop per block or per line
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

  // Draw each line word-by-word respecting RTL vs LTR order
  // Note: When drawing connected Arabic words individually, we preserve full-line contextual shaping
  // if needed or draw word-by-word with native RTL cursor stepping. Since Arabic words are separated
  // by spaces, word-level connected glyphs inside each word stay 100% connected!
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const y = startY + lineIdx * lineHeight;
    const centerX = width / 2;

    // For RTL: first word starts on the RIGHT edge of the centered line and advances leftward.
    // For LTR: first word starts on the LEFT edge of the centered line and advances rightward.
    let cursorX = isArabic
      ? centerX + line.totalWidth / 2
      : centerX - line.totalWidth / 2;

    ctx.textAlign = isArabic ? 'right' : 'left';

    for (let tIdx = 0; tIdx < line.tokens.length; tIdx++) {
      const tok = line.tokens[tIdx];
      const tokWidth = ctx.measureText(tok.text).width;
      const isActive = sourceTime >= tok.start && sourceTime <= tok.end;

      // Active word highlight pill in Karaoke template
      if (style.template === 'karaoke' && isActive) {
        const pillPadX = Math.round(8 * scaleFactor);
        const pillH = Math.round(fontSizePx * 1.18);
        const pillX = isArabic
          ? cursorX - tokWidth - pillPadX
          : cursorX - pillPadX;
        ctx.save();
        roundRectPath(
          ctx,
          pillX,
          y - pillH / 2,
          tokWidth + pillPadX * 2,
          pillH,
          Math.round(10 * scaleFactor)
        );
        ctx.fillStyle = style.highlightColor;
        ctx.fill();
        ctx.restore();
      }

      // Stroke & Shadow
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 8 * scaleFactor;
      ctx.shadowOffsetY = 2 * scaleFactor;

      if (style.template === 'bold-stroke' || style.template === 'karaoke') {
        ctx.lineWidth = Math.max(2, (style.template === 'bold-stroke' ? 6 : 4.5) * scaleFactor);
        ctx.strokeStyle = style.strokeColor;
        ctx.strokeText(tok.text, cursorX, y);
      }

      if (style.template === 'karaoke') {
        ctx.fillStyle = isActive ? '#061026' : style.primaryColor;
      } else if (style.template === 'neon-box' || style.template === 'classic-pill' || style.template === 'bold-stroke') {
        ctx.fillStyle = isActive ? style.highlightColor : style.primaryColor;
      }

      ctx.fillText(tok.text, cursorX, y);
      ctx.restore();

      const step = tokWidth + spaceWidth;
      cursorX = isArabic ? cursorX - step : cursorX + step;
    }
  }

  ctx.restore();
}

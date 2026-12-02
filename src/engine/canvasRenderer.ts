import rough from 'roughjs';
import type { RoughCanvas } from 'roughjs/bin/canvas';
import {
  AspectRatio,
  StoryboardScene,
  VisualStyle,
} from '../types/studio';
import { getSampledStrokes, SampledStroke } from './vectorLibrary';

export interface RenderFrameOptions {
  scene: StoryboardScene;
  sceneIndex: number;
  totalScenes: number;
  /** Progress inside this scene: 0..1 */
  progress: number;
  visualStyle: VisualStyle;
  aspectRatio: AspectRatio;
  showCaptions: boolean;
  showSourceTags: boolean;
  showHandInWhiteboard: boolean;
  projectTitle: string;
}

const decodedImageCache = new Map<string, HTMLImageElement>();

export function getCachedImage(dataUrl?: string): HTMLImageElement | null {
  if (!dataUrl) return null;
  const cached = decodedImageCache.get(dataUrl);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    return cached;
  }
  if (!cached && typeof Image !== 'undefined') {
    const img = new Image();
    img.src = dataUrl;
    decodedImageCache.set(dataUrl, img);
  }
  return null;
}

export async function preloadSceneImages(scenes: StoryboardScene[]): Promise<void> {
  const urls = Array.from(
    new Set(scenes.map((s) => s.imageDataUrl).filter((u): u is string => Boolean(u)))
  );
  await Promise.all(
    urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          const existing = decodedImageCache.get(url);
          if (existing && existing.complete && existing.naturalWidth > 0) {
            resolve();
            return;
          }
          const img = new Image();
          img.onload = () => {
            decodedImageCache.set(url, img);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = url;
        })
    )
  );
}

const roughCanvasCache = new WeakMap<HTMLCanvasElement, RoughCanvas>();

function getRoughCanvas(ctx: CanvasRenderingContext2D): RoughCanvas {
  let rc = roughCanvasCache.get(ctx.canvas);
  if (!rc) {
    rc = rough.canvas(ctx.canvas);
    roughCanvasCache.set(ctx.canvas, rc);
  }
  return rc;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeOutExpo(t: number): number {
  const x = clamp01(t);
  return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

function easeOutBack(t: number, overshoot = 1.35): number {
  const x = clamp01(t);
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const test = `${current} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  zoomProgress = 0
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.clip();

  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const boxRatio = w / Math.max(1, h);
  let drawW = w;
  let drawH = h;
  if (imgRatio > boxRatio) {
    drawH = h;
    drawW = h * imgRatio;
  } else {
    drawW = w;
    drawH = w / imgRatio;
  }
  const zoom = 1 + easeInOutQuad(zoomProgress) * 0.08;
  drawW *= zoom;
  drawH *= zoom;
  const panShift = (easeInOutQuad(zoomProgress) - 0.5) * Math.min(18, w * 0.03);
  const dx = x + (w - drawW) / 2 + panShift;
  const dy = y + (h - drawH) / 2;

  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();
}

function drawPenHand(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  alpha = 1
) {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(tipX, tipY);

  ctx.fillStyle = 'rgba(0,0,0,0.14)';
  ctx.beginPath();
  ctx.ellipse(18, 22, 28, 12, -0.45, 0, Math.PI * 2);
  ctx.fill();

  ctx.rotate(-0.55);
  ctx.fillStyle = '#1E3A8A';
  drawRoundedRect(ctx, 10, -7, 94, 14, 5);
  ctx.fill();

  ctx.fillStyle = '#E4E4E7';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(14, -6);
  ctx.lineTo(14, 6);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#18181B';
  ctx.beginPath();
  ctx.arc(1.5, 0, 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#F3D2B8';
  ctx.strokeStyle = '#B88B6A';
  ctx.lineWidth = 1.6;
  drawRoundedRect(ctx, 26, -12, 46, 30, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#EAC3A4';
  drawRoundedRect(ctx, 22, -16, 30, 14, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#27272A';
  drawRoundedRect(ctx, 64, -18, 48, 42, 8);
  ctx.fill();

  ctx.restore();
}

function drawStaggeredBullets(
  ctx: CanvasRenderingContext2D,
  bullets: string[],
  x: number,
  startY: number,
  maxWidth: number,
  maxBottomY: number,
  progress: number,
  isDoc: boolean,
  inkPrimary: string,
  accentColor: string,
  fontSize = 18,
  rc?: RoughCanvas,
  seedBase = 100
) {
  const items = bullets.filter(Boolean).slice(0, 4);
  if (items.length === 0) return;

  const activeStep = Math.min(
    items.length - 1,
    Math.floor(clamp01((progress - 0.08) / 0.76) * items.length)
  );

  let cy = startY;
  items.forEach((pt, idx) => {
    if (cy > maxBottomY - 26) return;
    const appearStart = 0.07 + idx * 0.15;
    const alpha = easeOutCubic((progress - appearStart) / 0.15);
    if (alpha <= 0.02) return;

    ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    const lines = wrapTextLines(ctx, pt, maxWidth - 54).slice(0, 2);
    const lineH = fontSize + 6;
    const blockH = lines.length * lineH + 14;
    if (cy - fontSize + blockH > maxBottomY + 8) return;

    const isFocused = idx === activeStep && progress > 0.08;
    const slideX = (1 - easeOutExpo((progress - appearStart) / 0.18)) * 16;
    ctx.save();
    ctx.globalAlpha = alpha * (isFocused ? 1 : 0.88);
    ctx.translate(slideX, 0);

    const cardTop = cy - fontSize - 5;
    if (!isDoc && rc) {
      rc.rectangle(x, cardTop, maxWidth, blockH, {
        seed: seedBase + idx * 17,
        roughness: isFocused ? 1.15 : 0.85,
        bowing: 1.0,
        stroke: isFocused ? accentColor : 'rgba(24, 24, 27, 0.28)',
        strokeWidth: isFocused ? 1.8 : 1.0,
        fill: isFocused ? 'rgba(29, 78, 216, 0.06)' : 'rgba(255, 255, 255, 0.85)',
        fillStyle: isFocused ? 'hachure' : 'solid',
        hachureGap: 10,
        hachureAngle: -42,
      });
      rc.circle(x + 20, cy - 6, 14, {
        seed: seedBase + idx * 17 + 5,
        roughness: 1.1,
        stroke: accentColor,
        strokeWidth: 1.8,
        fill: isFocused ? accentColor : 'transparent',
        fillStyle: 'solid',
      });
      if (!isFocused) {
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(x + 20, cy - 6, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = isDoc
        ? isFocused
          ? 'rgba(255, 255, 255, 0.06)'
          : 'rgba(255, 255, 255, 0.025)'
        : isFocused
          ? 'rgba(29, 78, 216, 0.05)'
          : 'rgba(24, 24, 27, 0.025)';
      ctx.strokeStyle = isFocused
        ? accentColor
        : isDoc
          ? 'rgba(255, 255, 255, 0.09)'
          : 'rgba(24, 24, 27, 0.1)';
      ctx.lineWidth = isFocused ? 1.8 : 1;
      drawRoundedRect(ctx, x, cardTop, maxWidth, blockH, 8);
      ctx.fill();
      if (isDoc && isFocused) {
        ctx.shadowColor = accentColor;
        ctx.shadowBlur = 16;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      if (isDoc) {
        ctx.globalAlpha *= isFocused ? 1 : 0.8;
        ctx.fillStyle = accentColor;
        drawRoundedRect(ctx, x + 10, cy - fontSize + 3, 22, 22, 5);
        ctx.fill();
        ctx.font = `700 12px "JetBrains Mono", monospace`;
        ctx.fillStyle = '#13161C';
        ctx.textAlign = 'center';
        ctx.fillText(String(idx + 1), x + 21, cy - 1);
        ctx.textAlign = 'left';
      } else {
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x + 20, cy - 6, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(x + 20, cy - 6, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.font = `${isFocused ? 600 : 500} ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = inkPrimary;
    lines.forEach((line, li) => {
      if (cy + li * lineH <= maxBottomY) {
        ctx.fillText(line, x + 42, cy + li * lineH);
      }
    });

    cy += blockH + 10;
    ctx.restore();
  });
}

/** Documentary: every scene gets its own colour mood (accent, partner, glow rgb). */
const DOC_PALETTES = [
  { a: '#F59E0B', b: '#38BDF8', glow: '37, 70, 160' },
  { a: '#38BDF8', b: '#FBBF24', glow: '14, 96, 150' },
  { a: '#34D399', b: '#F472B6', glow: '10, 110, 82' },
  { a: '#FB7185', b: '#FBBF24', glow: '150, 40, 60' },
  { a: '#A78BFA', b: '#34D399', glow: '92, 50, 170' },
];

/** Deterministic floating dust/particles (no Math.random, so export frames match preview). */
function drawDocParticles(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  progress: number,
  sceneIndex: number,
  color: string
) {
  const count = 26;
  ctx.save();
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const r1 = Math.abs(Math.sin((i + 1) * 12.9898 + sceneIndex * 78.233)) ;
    const r2 = Math.abs(Math.sin((i + 1) * 4.1414 + sceneIndex * 11.17));
    const r3 = Math.abs(Math.sin((i + 1) * 7.77 + sceneIndex * 3.3));
    const speed = 0.12 + r3 * 0.22;
    const x = r1 * width + Math.sin(progress * 6 + i) * 10;
    const y = (((r2 - progress * speed) % 1) + 1) % 1 * height;
    ctx.globalAlpha = 0.1 + r3 * 0.22;
    ctx.beginPath();
    ctx.arc(x, y, 1 + r3 * 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function getCanvasDimensions(
  aspectRatio: AspectRatio,
  compact = false
): { width: number; height: number } {
  if (compact) {
    return aspectRatio === '9:16'
      ? { width: 540, height: 960 }
      : { width: 960, height: 540 };
  }
  return aspectRatio === '9:16'
    ? { width: 720, height: 1280 }
    : { width: 1280, height: 720 };
}

/**
 * Renders the scene onto the target canvas at a normalized logical coordinate system
 * (1280x720 for 16:9, 720x1280 for 9:16) scaled cleanly to actual canvas size.
 */
export function renderSceneFrame(
  ctx: CanvasRenderingContext2D,
  opts: RenderFrameOptions
): void {
  const actualW = ctx.canvas.width;
  const actualH = ctx.canvas.height;
  const isVertical = actualH > actualW;

  const logicalW = isVertical ? 720 : 1280;
  const logicalH = isVertical ? 1280 : 720;
  const scale = actualW / logicalW;

  const {
    scene,
    sceneIndex,
    totalScenes,
    progress,
    visualStyle,
    showCaptions,
    showSourceTags,
    showHandInWhiteboard,
    projectTitle,
  } = opts;

  const isDoc = visualStyle === 'documentary';

  const bg = isDoc ? '#13161C' : '#FDFBF7';
  const gridColor = isDoc ? 'rgba(255, 255, 255, 0.04)' : 'rgba(24, 24, 27, 0.06)';
  const inkPrimary = isDoc ? '#F8FAFC' : '#18181B';
  const inkMuted = isDoc ? '#94A3B8' : '#52525B';
  const docPal = DOC_PALETTES[sceneIndex % DOC_PALETTES.length];
  const accentColor = isDoc ? docPal.a : '#1D4ED8';
  const secondaryColor = isDoc ? docPal.b : '#DC2626';
  const cardBg = isDoc ? '#F9F7F2' : '#FFFFFF';
  const cardInk = '#18181B';

  ctx.save();
  ctx.clearRect(0, 0, actualW, actualH);
  ctx.scale(scale, scale);

  const width = logicalW;
  const height = logicalH;

  // 1. Background
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const driftScale = isDoc ? 1 + progress * 0.024 : 1;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(driftScale, driftScale);
  ctx.translate(-width / 2, -height / 2);

  if (isDoc) {
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    const grad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.45,
      width * 0.14,
      width * 0.5,
      height * 0.5,
      width * 0.8
    );
    grad.addColorStop(0, `rgba(${docPal.glow}, 0.26)`);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    drawDocParticles(ctx, width, height, progress, sceneIndex, accentColor);
  } else {
    // Whiteboard 2.0 Notebook Paper Grid + Subtle Margin Rule
    ctx.fillStyle = gridColor;
    for (let x = 24; x < width; x += 34) {
      for (let y = 24; y < height; y += 34) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
    ctx.strokeStyle = 'rgba(220, 38, 38, 0.14)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(isVertical ? 24 : 42, 0);
    ctx.lineTo(isVertical ? 24 : 42, height);
    ctx.stroke();
  }
  ctx.restore();

  // Safe Margins — locked geometry guarantees zero text/image/caption overlap
  const padX = isVertical ? 44 : 72;
  const topY = isVertical ? 84 : 52;
  const contentWidth = width - padX * 2;
  const captionReservedBottom = showCaptions ? (isVertical ? 230 : 128) : 64;

  // 2. Top Editorial Header Bar
  const headerAlpha = easeOutCubic(progress / 0.14);
  ctx.save();
  ctx.globalAlpha = headerAlpha;
  ctx.font = `600 ${isVertical ? 17 : 15}px "JetBrains Mono", monospace`;
  ctx.fillStyle = accentColor;
  const chapterLabel = `${String(sceneIndex + 1).padStart(2, '0')} / ${String(totalScenes).padStart(2, '0')}  ·  ${scene.chapterTitle.toUpperCase()}`;
  ctx.fillText(chapterLabel, padX, topY);

  ctx.fillStyle = isDoc ? 'rgba(255,255,255,0.12)' : 'rgba(24,24,27,0.1)';
  ctx.fillRect(padX, topY + 14, contentWidth, 2);
  ctx.fillStyle = accentColor;
  ctx.fillRect(padX, topY + 14, contentWidth * ((sceneIndex + progress) / Math.max(1, totalScenes)), 2);

  if (!isVertical && projectTitle) {
    ctx.font = `500 14px "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = inkMuted;
    ctx.textAlign = 'right';
    const clippedTitle = projectTitle.length > 42 ? `${projectTitle.slice(0, 40)}...` : projectTitle;
    ctx.fillText(clippedTitle, width - padX, topY);
    ctx.textAlign = 'left';
  }
  ctx.restore();

  const stageTop = topY + 42;
  const stageBottom = height - captionReservedBottom - 40;
  const stageHeight = Math.max(240, stageBottom - stageTop);

  const rc = !isDoc ? getRoughCanvas(ctx) : undefined;
  const sceneSeed = 1000 + sceneIndex * 97;

  // Shotcraft/Hyperframes deterministic stage enter & exit envelope
  const stageEnterT = easeOutExpo(progress / 0.07);
  const stageExitT = progress > 0.94 ? 1 - easeInOutQuad((progress - 0.94) / 0.06) * 0.22 : 1;
  ctx.save();
  ctx.globalAlpha = Math.max(0.15, stageEnterT * stageExitT);
  ctx.translate(0, (1 - stageEnterT) * 14);

  let activePenTip: { x: number; y: number } | null = null;
  const drawPhase = clamp01((progress - 0.08) / 0.62);

  const vType = scene.visualType || 'hook_title';
  const vData = scene.visualData || {};
  const bullets = vData.bulletPoints || [];
  const attachedImg = getCachedImage(scene.imageDataUrl);

  // 3. Visual Layout Renderers (Non-Overlapping Locked Zones)
  if (vType === 'news_clipping') {
    const pubName = vData.publicationName || 'EDITORIAL ARCHIVE · FACT CHECK';
    const pubDate = vData.publicationDate || 'DOCUMENTARY BRIEF';
    const quote = vData.quote || scene.narration.slice(0, 140);
    const highlightPhrase = (vData.highlightPhrase || '').trim();
    const attribution = vData.attribution || scene.sourceCitation || '';

    const hasBullets = bullets.length > 0;
    const enter = easeOutCubic(progress / 0.22);

    // Split newspaper clipping + right/bottom dossier points when bullets exist
    const cardW = isVertical ? contentWidth : hasBullets ? contentWidth * 0.54 : Math.min(920, contentWidth * 0.9);
    const cardX = isVertical ? padX : hasBullets ? padX : (width - cardW) / 2;
    const newsFont = isDoc ? (isVertical ? 34 : hasBullets ? 28 : 34) : isVertical ? 25 : hasBullets ? 24 : 29;
    const newsLH = isDoc ? Math.round(newsFont * 1.38) : isVertical ? 34 : hasBullets ? 33 : 40;
    ctx.font = `600 ${newsFont}px "Fraunces", Georgia, serif`;
    const newsLines = wrapTextLines(ctx, `“${quote}”`, cardW - 56).slice(0, 5);
    const newsImgH = attachedImg ? Math.min(isDoc ? 190 : 130, stageHeight * 0.26) : 0;
    const newsNeeded = 96 + (attachedImg ? newsImgH + 34 - 20 : 0) + newsLines.length * newsLH + (attribution ? 62 : 36);
    const newsMaxH = isVertical ? (hasBullets ? stageHeight * 0.52 : stageHeight * 0.72) : stageHeight - 24;
    const cardH = isDoc ? Math.min(newsMaxH, Math.max(isVertical ? 300 : 260, newsNeeded)) : newsMaxH;
    const cardY = isDoc && !isVertical ? stageTop + Math.max(6, (stageHeight - cardH) * 0.4) : stageTop + 6;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(cardX + cardW / 2, cardY + cardH / 2);
    ctx.rotate(isDoc ? -0.012 * enter : 0);
    ctx.translate(-(cardX + cardW / 2), -(cardY + cardH / 2));

    if (!isDoc && rc) {
      rc.rectangle(cardX, cardY, cardW, cardH, {
        seed: sceneSeed + 1,
        roughness: 1.2,
        bowing: 1.1,
        stroke: '#18181B',
        strokeWidth: 2,
        fill: cardBg,
        fillStyle: 'solid',
      });
      rc.line(cardX + 28, cardY + 25, cardX + cardW - 28, cardY + 25, {
        seed: sceneSeed + 2,
        roughness: 0.9,
        stroke: '#1E3A8A',
        strokeWidth: 2,
      });
      ctx.font = `700 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#57534E';
      ctx.fillText(pubName.slice(0, 38), cardX + 28, cardY + 44);
      ctx.textAlign = 'right';
      ctx.fillText(pubDate.slice(0, 20), cardX + cardW - 28, cardY + 44);
      ctx.textAlign = 'left';
      rc.line(cardX + 28, cardY + 54, cardX + cardW - 28, cardY + 54, {
        seed: sceneSeed + 3,
        roughness: 0.8,
        stroke: '#A1A1AA',
        strokeWidth: 1,
      });
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      drawRoundedRect(ctx, cardX + 6, cardY + 10, cardW, cardH, 8);
      ctx.fill();

      ctx.fillStyle = cardBg;
      ctx.strokeStyle = isDoc ? 'rgba(0,0,0,0.1)' : '#18181B';
      ctx.lineWidth = isDoc ? 1.5 : 2;
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 8);
      ctx.fill();
      ctx.stroke();

      // Masthead inside clipping
      ctx.fillStyle = isDoc ? '#18181B' : '#1E3A8A';
      ctx.fillRect(cardX + 28, cardY + 24, cardW - 56, 2);
      ctx.font = `700 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#57534E';
      ctx.fillText(pubName.slice(0, 38), cardX + 28, cardY + 44);
      ctx.textAlign = 'right';
      ctx.fillText(pubDate.slice(0, 20), cardX + cardW - 28, cardY + 44);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#D6D3D1';
      ctx.fillRect(cardX + 28, cardY + 54, cardW - 56, 1);
    }

    let textStartY = cardY + 90;
    if (attachedImg) {
      const imgH = isDoc ? newsImgH : Math.min(130, cardH * 0.34);
      drawCoverImage(ctx, attachedImg, cardX + 28, cardY + 68, cardW - 56, imgH, 6, progress);
      textStartY = cardY + 68 + imgH + 34;
    }

    ctx.font = `600 ${newsFont}px "Fraunces", Georgia, serif`;
    const lines = newsLines;
    const hlProgress = easeInOutQuad((progress - 0.18) / 0.42);
    const lh = newsLH;

    lines.forEach((line, idx) => {
      const ly = textStartY + idx * lh;
      if (ly > cardY + cardH - 42) return;
      const shouldHighlight =
        highlightPhrase.length > 2
          ? line.toLowerCase().includes(highlightPhrase.toLowerCase().split(' ')[0])
          : idx === Math.min(1, lines.length - 1);

      if (shouldHighlight && hlProgress > 0) {
        const lineW = ctx.measureText(line).width;
        const sweepW = lineW * hlProgress;
        ctx.fillStyle = 'rgba(250, 204, 21, 0.56)';
        ctx.fillRect(cardX + 26, ly - newsFont * 0.86, sweepW + 6, newsFont * 1.12);
        if (!isDoc && hlProgress > 0.05 && hlProgress < 0.95) {
          activePenTip = { x: cardX + 28 + sweepW, y: ly - 4 };
        }
      }
      ctx.fillStyle = cardInk;
      ctx.fillText(line, cardX + 28, ly);
    });

    if (attribution) {
      ctx.font = `600 13px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#57534E';
      ctx.fillText(`— ${attribution}`, cardX + 28, cardY + cardH - 22);
    }
    ctx.restore();

    // Right / Bottom Locked Analytical Dossier Zone (Zero overlap!)
    if (hasBullets) {
      const bx = isVertical ? padX : cardX + cardW + 36;
      const by = isVertical ? cardY + cardH + (isDoc ? 56 : 32) : cardY + 22;
      const bw = isVertical ? contentWidth : width - bx - padX;

      ctx.save();
      ctx.globalAlpha = easeOutCubic(progress / 0.2);
      ctx.font = `700 ${isDoc && isVertical ? 30 : 24}px "Fraunces", Georgia, serif`;
      ctx.fillStyle = inkPrimary;
      ctx.fillText('Key Takeaways', bx, by);
      ctx.restore();

      drawStaggeredBullets(
        ctx,
        bullets,
        bx,
        by + 38,
        bw,
        stageBottom - 16,
        progress,
        isDoc,
        inkPrimary,
        accentColor,
        isDoc ? (isVertical ? 24 : 21) : isVertical ? 19 : 18,
        rc,
        sceneSeed + 20
      );
    }
  } else if (vType === 'split_dossier') {
    const headline = vData.headline || scene.chapterTitle;
    const enter = easeOutCubic(progress / 0.2);

    const mediaW = isVertical ? contentWidth : contentWidth * 0.48;
    const mediaH = isVertical ? stageHeight * 0.44 : stageHeight - 28;
    const mediaX = padX;
    const mediaY = stageTop + 8;

    // Left / Top Media Frame
    ctx.save();
    ctx.globalAlpha = enter;
    if (!isDoc && rc) {
      rc.rectangle(mediaX, mediaY, mediaW, mediaH, {
        seed: sceneSeed + 10,
        roughness: 1.15,
        bowing: 1.1,
        stroke: '#18181B',
        strokeWidth: 2,
        fill: '#FFFFFF',
        fillStyle: 'solid',
      });
    } else {
      ctx.fillStyle = isDoc ? '#1C2029' : '#FFFFFF';
      ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.14)' : '#18181B';
      ctx.lineWidth = isDoc ? 1.5 : 2;
      drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 10);
      ctx.fill();
      ctx.stroke();
    }

    if (attachedImg) {
      drawCoverImage(ctx, attachedImg, mediaX + 8, mediaY + 8, mediaW - 16, mediaH - 42, 6, progress);
      ctx.font = `500 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = inkMuted;
      let creditText = scene.imageCredit || vData.imageQuery || 'Editorial Visual';
      const maxCreditW = mediaW - 28;
      if (ctx.measureText(creditText).width > maxCreditW) {
        while (creditText.length > 1 && ctx.measureText(creditText + '…').width > maxCreditW) {
          creditText = creditText.slice(0, -1);
        }
        creditText = creditText.trimEnd() + '…';
      }
      ctx.fillText(creditText, mediaX + 14, mediaY + mediaH - 12);
    } else {
      // Fallback curated vector + clean editorial frame when no photo is attached yet
      const strokes = getSampledStrokes(vData.vectorPreset || 'scales', vData.customSvgPaths);
      const box = Math.min(mediaW - 60, mediaH - 70, 230);
      const sx = mediaX + (mediaW - box) / 2;
      const sy = mediaY + (mediaH - box) / 2 - 8;
      const totalPts = strokes.reduce((a, s) => a + s.points.length, 0);
      const budget = Math.floor(totalPts * easeInOutQuad(clamp01((progress - 0.08) / 0.55)));
      let used = 0;

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3.5;
      for (const s of strokes) {
        if (used >= budget) break;
        const take = Math.min(s.points.length, budget - used);
        used += s.points.length;
        ctx.strokeStyle =
          s.ink === 'crimson' ? secondaryColor : s.ink === 'accent' ? accentColor : inkPrimary;
        ctx.beginPath();
        for (let i = 0; i < take; i++) {
          const px = sx + (s.points[i].x / 200) * box;
          const py = sy + (s.points[i].y / 200) * box;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          if (!isDoc && take < s.points.length && i === take - 1) {
            activePenTip = { x: px, y: py };
          }
        }
        ctx.stroke();
      }
      ctx.font = `500 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = inkMuted;
      ctx.textAlign = 'center';
      ctx.fillText(
        (vData.imageQuery || 'Attach photo or news clipping in Studio').slice(0, 44),
        mediaX + mediaW / 2,
        mediaY + mediaH - 16
      );
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // Right / Bottom Locked Analytical Text Zone
    const textX = isVertical ? padX : mediaX + mediaW + 38;
    const textY = isVertical ? mediaY + mediaH + 34 : stageTop + 24;
    const textW = isVertical ? contentWidth : width - textX - padX;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.font = `700 ${isVertical ? 30 : 32}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const hLines = wrapTextLines(ctx, headline, textW).slice(0, 2);
    hLines.forEach((l, i) => ctx.fillText(l, textX, textY + i * 38));
    ctx.restore();

    const bulletsStartY = textY + hLines.length * 38 + 26;
    drawStaggeredBullets(
      ctx,
      bullets.length > 0 ? bullets : scene.onScreenKeywords,
      textX,
      bulletsStartY,
      textW,
      stageBottom - 16,
      progress,
      isDoc,
      inkPrimary,
      accentColor,
      isVertical ? 19 : 19,
      rc,
      sceneSeed + 30
    );
  } else if (vType === 'hook_title') {
    const headline = vData.headline || scene.chapterTitle;
    const subheadline = vData.subheadline || '';
    const statNumber = vData.statNumber;
    const statLabel = vData.statLabel;

    const enter = easeOutCubic(progress / 0.22);
    const popScale = 0.94 + 0.06 * easeOutBack(progress / 0.28);
    const slideY = (1 - enter) * 20;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(0, slideY);

    if (statNumber) {
      const badgeW = isVertical ? contentWidth : Math.min(isDoc ? 380 : 340, contentWidth * (isDoc ? 0.36 : 0.33));
      const badgeH = isVertical ? (isDoc ? 210 : 130) : isDoc ? 230 : 176;
      const bx = padX;
      const by = stageTop + (isVertical ? (isDoc ? 24 : 8) : stageHeight * (isDoc ? 0.1 : 0.08));

      ctx.save();
      ctx.translate(bx + badgeW / 2, by + badgeH / 2);
      ctx.scale(popScale, popScale);
      ctx.translate(-(bx + badgeW / 2), -(by + badgeH / 2));

      if (!isDoc && rc) {
        rc.rectangle(bx, by, badgeW, badgeH, {
          seed: sceneSeed + 41,
          roughness: 1.25,
          bowing: 1.1,
          stroke: '#1D4ED8',
          strokeWidth: 2,
          fill: '#FFFFFF',
          fillStyle: 'solid',
        });
        rc.rectangle(bx + 6, by + 6, 12, badgeH - 12, {
          seed: sceneSeed + 42,
          roughness: 1.1,
          stroke: 'none',
          fill: 'rgba(29, 78, 216, 0.22)',
          fillStyle: 'hachure',
          hachureGap: 6,
        });
      } else {
        ctx.fillStyle = isDoc ? '#1E2430' : '#FFFFFF';
        ctx.strokeStyle = isDoc ? 'rgba(245, 158, 11, 0.45)' : '#1D4ED8';
        ctx.lineWidth = 2;
        drawRoundedRect(ctx, bx, by, badgeW, badgeH, 12);
        ctx.fill();
        ctx.stroke();
      }

      const statFont = isDoc ? (isVertical ? 96 : 76) : isVertical ? 52 : 60;
      ctx.font = `700 ${statFont}px "Fraunces", Georgia, serif`;
      while (statFont > 30 && ctx.measureText(statNumber).width > badgeW - 56) {
        const cur = parseInt(/(\d+)px/.exec(ctx.font)?.[1] || '0', 10);
        if (cur <= 30) break;
        ctx.font = `700 ${cur - 4}px "Fraunces", Georgia, serif`;
      }
      if (isDoc) {
        ctx.save();
        ctx.shadowColor = accentColor;
        ctx.shadowBlur = 24;
      }
      ctx.fillStyle = accentColor;
      ctx.fillText(statNumber, bx + 28, by + (isVertical ? (isDoc ? 112 : 70) : isDoc ? 118 : 88));
      if (isDoc) ctx.restore();

      if (statLabel) {
        ctx.font = `500 ${isVertical ? (isDoc ? 24 : 19) : isDoc ? 20 : 17}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = inkMuted;
        const lblLines = wrapTextLines(ctx, statLabel, badgeW - 54).slice(0, 2);
        const lblY = by + (isVertical ? (isDoc ? 152 : 100) : isDoc ? 160 : 122);
        lblLines.forEach((line, idx) => {
          ctx.fillText(line, bx + 28, lblY + idx * (isDoc ? 28 : 22));
        });
      }
      ctx.restore();
    }

    let verticalImgBottom = 0;
    if (!statNumber && attachedImg && isVertical) {
      const bannerH = Math.min(210, stageHeight * 0.25);
      drawCoverImage(ctx, attachedImg, padX, stageTop + 6, contentWidth, bannerH, 10, progress);
      verticalImgBottom = stageTop + 6 + bannerH + 22;
    } else if (!statNumber && attachedImg && !isVertical) {
      const imgW = contentWidth * 0.34;
      drawCoverImage(ctx, attachedImg, padX, stageTop + 14, imgW, stageHeight * 0.56, 10, progress);
    }

    const hasLeftCard = Boolean(statNumber) || (Boolean(attachedImg) && !isVertical);
    const textX = hasLeftCard && !isVertical ? padX + contentWidth * 0.34 + 44 : padX;
    const textMaxW = hasLeftCard && !isVertical ? width - textX - padX : contentWidth;
    const textStartY =
      statNumber && isVertical
        ? stageTop + (isDoc ? 310 : 178)
        : verticalImgBottom > 0
          ? verticalImgBottom + 24
          : stageTop + (isVertical ? 32 : 44);

    const hFont = isDoc ? (isVertical ? 58 : 52) : isVertical ? 42 : 46;
    const hLH = isDoc ? (isVertical ? 70 : 64) : isVertical ? 52 : 56;
    ctx.font = `700 ${hFont}px "Fraunces", Georgia, serif`;
    const hLines = wrapTextLines(ctx, headline, textMaxW).slice(0, 3);
    hLines.forEach((line, i) => {
      const lineY = textStartY + i * hLH;
      if (i === 0) {
        const uw = ctx.measureText(line).width * easeOutCubic((progress - 0.15) / 0.35);
        if (!isDoc && rc && uw > 6) {
          rc.line(textX, lineY + 8, textX + uw, lineY + 6, {
            seed: sceneSeed + 45,
            roughness: 1.6,
            bowing: 1.4,
            stroke: '#1D4ED8',
            strokeWidth: 3.5,
          });
        } else {
          ctx.fillStyle = isDoc ? 'rgba(245, 158, 11, 0.28)' : 'rgba(29, 78, 216, 0.16)';
          ctx.fillRect(textX, lineY - 12, uw, 16);
        }
        if (!isDoc && drawPhase > 0.05 && drawPhase < 0.55) {
          activePenTip = { x: textX + uw, y: lineY };
        }
      }
      ctx.fillStyle = inkPrimary;
      ctx.fillText(line, textX, lineY);
    });

    let cursorAfterSub = textStartY + hLines.length * hLH + 12;
    if (subheadline && bullets.length === 0) {
      ctx.font = `400 ${isVertical ? 22 : 20}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = inkMuted;
      const sLines = wrapTextLines(ctx, subheadline, textMaxW).slice(0, 3);
      sLines.forEach((line, i) => {
        ctx.fillText(line, textX, cursorAfterSub + i * 28);
      });
    }

    ctx.restore();

    if (bullets.length > 0) {
      drawStaggeredBullets(
        ctx,
        bullets,
        textX,
        cursorAfterSub + 18,
        textMaxW,
        stageBottom - 16,
        progress,
        isDoc,
        inkPrimary,
        accentColor,
        isDoc ? (isVertical ? 24 : 21) : isVertical ? 19 : 18,
        rc,
        sceneSeed + 50
      );
    }
  } else if (vType === 'highlighter_quote') {
    const quote = vData.quote || scene.narration.slice(0, 140);
    const highlightPhrase = (vData.highlightPhrase || '').trim();
    const attribution = vData.attribution || scene.sourceCitation || '';

    const enter = easeOutCubic(progress / 0.22);
    const hasBullets = bullets.length > 0;
    const cardW = isVertical ? contentWidth : hasBullets ? contentWidth * 0.56 : Math.min(920, contentWidth * 0.92);
    const cardX = isVertical ? padX : hasBullets ? padX : (width - cardW) / 2;
    const cardH = Math.min(stageHeight - 24, isVertical ? (hasBullets ? 360 : 480) : 340);
    const cardY = stageTop + (hasBullets && isVertical ? 8 : (stageHeight - cardH) / 2 - 8);

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(cardX + cardW / 2, cardY + cardH / 2);
    ctx.rotate(isDoc ? -0.014 * enter : 0);
    ctx.translate(-(cardX + cardW / 2), -(cardY + cardH / 2));

    if (!isDoc && rc) {
      rc.rectangle(cardX, cardY, cardW, cardH, {
        seed: sceneSeed + 60,
        roughness: 1.2,
        bowing: 1.1,
        stroke: '#52525B',
        strokeWidth: 1.8,
        fill: cardBg,
        fillStyle: 'solid',
      });
      rc.line(cardX + 32, cardY + 32, cardX + 120, cardY + 32, {
        seed: sceneSeed + 61,
        roughness: 1.0,
        stroke: '#1D4ED8',
        strokeWidth: 3.5,
      });
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      drawRoundedRect(ctx, cardX + 6, cardY + 10, cardW, cardH, 10);
      ctx.fill();

      ctx.fillStyle = cardBg;
      ctx.strokeStyle = isDoc ? 'rgba(0,0,0,0.08)' : '#D4D4D8';
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isDoc ? '#E7E2D8' : '#F4F4F5';
      ctx.fillRect(cardX + 32, cardY + 30, 86, 6);
      ctx.fillRect(cardX + 128, cardY + 30, 44, 6);
    }

    ctx.font = `600 ${isVertical ? 26 : hasBullets ? 24 : 30}px "Fraunces", Georgia, serif`;
    const innerW = cardW - 72;
    const lines = wrapTextLines(ctx, `“${quote}”`, innerW).slice(0, 5);
    const hlProgress = easeInOutQuad((progress - 0.2) / 0.45);
    const lineHeight = isVertical ? 36 : hasBullets ? 34 : 42;
    const textOriginY = cardY + 86;

    lines.forEach((line, idx) => {
      const ly = textOriginY + idx * lineHeight;
      const shouldHighlight =
        highlightPhrase.length > 2
          ? line.toLowerCase().includes(highlightPhrase.toLowerCase().split(' ')[0])
          : idx === Math.min(1, lines.length - 1);

      if (shouldHighlight && hlProgress > 0) {
        const lineW = ctx.measureText(line).width;
        const sweepW = lineW * hlProgress;
        ctx.fillStyle = 'rgba(250, 204, 21, 0.52)';
        ctx.fillRect(cardX + 34, ly - 24, sweepW + 6, 30);
        if (!isDoc && hlProgress > 0.05 && hlProgress < 0.96) {
          activePenTip = { x: cardX + 36 + sweepW, y: ly - 6 };
        }
      }

      ctx.fillStyle = cardInk;
      ctx.fillText(line, cardX + 36, ly);
    });

    if (attribution) {
      ctx.font = `600 14px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#57534E';
      ctx.fillText(`— ${attribution}`, cardX + 36, cardY + cardH - 30);
    }
    ctx.restore();

    if (hasBullets) {
      const bx = isVertical ? padX : cardX + cardW + 36;
      const by = isVertical ? cardY + cardH + 34 : stageTop + 36;
      const bw = isVertical ? contentWidth : width - bx - padX;
      drawStaggeredBullets(
        ctx,
        bullets,
        bx,
        by,
        bw,
        stageBottom - 16,
        progress,
        isDoc,
        inkPrimary,
        accentColor,
        isVertical ? 19 : 18,
        rc,
        sceneSeed + 70
      );
    }
  } else if (vType === 'bar_chart') {
    const chartTitle = vData.chartTitle || scene.chapterTitle;
    const unit = vData.unit || '';
    const bars =
      vData.bars && vData.bars.length > 0
        ? vData.bars.slice(0, 5)
        : [
            { label: 'Option A', value: 42, highlight: false },
            { label: 'Option B', value: 78, highlight: true },
            { label: 'Option C', value: 56, highlight: false },
          ];

    const maxVal = Math.max(1, ...bars.map((b) => Number(b.value) || 0));
    const barReveal = easeOutCubic((progress - 0.1) / 0.45);
    const hasSideNotes = bullets.length > 0 && !isVertical;

    ctx.save();
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const chartTitleLines = wrapTextLines(ctx, chartTitle, contentWidth).slice(0, 2);
    chartTitleLines.forEach((line, li) => {
      ctx.fillText(line, padX, stageTop + 26 + li * 34);
    });

    const titleExtraOffset = chartTitleLines.length > 1 ? 28 : 0;
    const chartTop = stageTop + 68 + titleExtraOffset;
    const chartH =
      (isVertical && bullets.length > 0 ? stageHeight * (isDoc ? 0.46 : 0.42) : stageHeight - 130) - titleExtraOffset;
    const chartW = hasSideNotes ? contentWidth * 0.56 : contentWidth;

    if (isDoc) {
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1;
      for (let g = 1; g <= 3; g++) {
        const gy = chartTop + chartH - ((chartH - 42) * g) / 3;
        ctx.beginPath();
        ctx.setLineDash([6, 8]);
        ctx.moveTo(padX, gy);
        ctx.lineTo(padX + chartW, gy);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    if (!isDoc && rc) {
      rc.line(padX, chartTop + chartH, padX + chartW, chartTop + chartH, {
        seed: sceneSeed + 80,
        roughness: 1.0,
        stroke: '#18181B',
        strokeWidth: 2,
      });
    } else {
      ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.18)' : 'rgba(24,24,27,0.2)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(padX, chartTop + chartH);
      ctx.lineTo(padX + chartW, chartTop + chartH);
      ctx.stroke();
    }

    const gap = isVertical ? 18 : 28;
    const barW = Math.min(isDoc ? 150 : 110, (chartW - gap * (bars.length + 1)) / bars.length);
    const totalBarsW = bars.length * barW + (bars.length - 1) * gap;
    const startX = padX + (chartW - totalBarsW) / 2;

    bars.forEach((bar, i) => {
      const stagger = clamp01((barReveal - i * 0.08) / 0.72);
      const val = Number(bar.value) || 0;
      const fullH = Math.max(12, (val / maxVal) * (chartH - 42));
      const curH = fullH * stagger;
      const bx = startX + i * (barW + gap);
      const by = chartTop + chartH - curH;

      if (!isDoc && rc && curH > 4) {
        rc.rectangle(bx, by, barW, curH, {
          seed: sceneSeed + 82 + i * 7,
          roughness: 1.1,
          bowing: 0.9,
          stroke: '#18181B',
          strokeWidth: 1.8,
          fill: bar.highlight ? '#1D4ED8' : '#64748B',
          fillStyle: 'hachure',
          fillWeight: bar.highlight ? 2.2 : 1.3,
          hachureAngle: i % 2 === 0 ? -41 : 45,
          hachureGap: bar.highlight ? 6 : 8,
        });
      } else {
        if (isDoc && curH > 2) {
          const bg2 = ctx.createLinearGradient(0, by, 0, by + curH);
          if (bar.highlight) {
            bg2.addColorStop(0, accentColor);
            bg2.addColorStop(1, 'rgba(0,0,0,0.35)');
            ctx.shadowColor = accentColor;
            ctx.shadowBlur = 22;
          } else {
            bg2.addColorStop(0, '#64748B');
            bg2.addColorStop(1, '#1E293B');
          }
          ctx.fillStyle = bg2;
        } else {
          ctx.fillStyle = bar.highlight ? accentColor : isDoc ? '#334155' : '#CBD5E1';
        }
        drawRoundedRect(ctx, bx, by, barW, curH, 6);
        ctx.fill();
        ctx.shadowBlur = 0;

        if (!isDoc) {
          ctx.strokeStyle = '#18181B';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }

      const displayedNum = Math.round(val * stagger);
      ctx.font = `700 ${isDoc ? (isVertical ? 28 : 24) : isVertical ? 20 : 18}px "JetBrains Mono", monospace`;
      ctx.fillStyle = bar.highlight ? accentColor : inkPrimary;
      ctx.textAlign = 'center';
      ctx.fillText(`${displayedNum}${unit}`, bx + barW / 2, by - 10);

      ctx.font = `600 ${isDoc ? 17 : 14}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = inkMuted;
      const lblLines = wrapTextLines(ctx, bar.label, Math.max(barW + 12, 86)).slice(0, 2);
      lblLines.forEach((lblLine, lIdx) => {
        ctx.fillText(lblLine, bx + barW / 2, chartTop + chartH + 22 + lIdx * 17);
      });
      ctx.textAlign = 'left';

      if (!isDoc && stagger > 0.05 && stagger < 0.95) {
        activePenTip = { x: bx + barW / 2, y: by };
      }
    });
    ctx.restore();

    if (bullets.length > 0) {
      const bx = isVertical ? padX : padX + chartW + 38;
      const by = isVertical ? chartTop + chartH + (isDoc ? 92 : 66) : chartTop + 20;
      const bw = isVertical ? contentWidth : width - bx - padX;
      drawStaggeredBullets(
        ctx,
        bullets,
        bx,
        by,
        bw,
        stageBottom - 16,
        progress,
        isDoc,
        inkPrimary,
        accentColor,
        isDoc ? (isVertical ? 23 : 20) : 18,
        rc,
        sceneSeed + 95
      );
    }
  } else if (vType === 'timeline') {
    const tlTitle = vData.timelineTitle || scene.chapterTitle;
    const events =
      vData.events && vData.events.length > 0
        ? vData.events.slice(0, 5)
        : [
            { year: '1950', label: 'Constitutional Foundation' },
            { year: '1976', label: 'Major Amendment Milestone' },
            { year: '2026', label: 'Current Policy Shift' },
          ];

    const tlReveal = easeOutCubic((progress - 0.1) / 0.55);

    ctx.save();
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const tlTitleLines = wrapTextLines(ctx, tlTitle, contentWidth).slice(0, 2);
    tlTitleLines.forEach((line, li) => {
      ctx.fillText(line, padX, stageTop + 26 + li * 34);
    });
    const tlExtraOffset = tlTitleLines.length > 1 ? 26 : 0;

    if (isVertical) {
      const spineX = padX + 42;
      const topSpine = stageTop + 78 + tlExtraOffset;
      const botSpine = stageTop + stageHeight - 38;
      const span = botSpine - topSpine;

      if (!isDoc && rc && span * tlReveal > 4) {
        rc.line(spineX, topSpine, spineX, topSpine + span * tlReveal, {
          seed: sceneSeed + 101,
          roughness: 1.1,
          stroke: accentColor,
          strokeWidth: 3.5,
        });
      } else {
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(spineX, topSpine);
        ctx.lineTo(spineX, topSpine + span * tlReveal);
        ctx.stroke();
      }

      if (!isDoc && tlReveal > 0.05 && tlReveal < 0.96) {
        activePenTip = { x: spineX, y: topSpine + span * tlReveal };
      }

      events.forEach((ev, idx) => {
        const threshold = idx / Math.max(1, events.length);
        const nodeAlpha = easeOutCubic((tlReveal - threshold * 0.7) / 0.3);
        const ny = topSpine + (idx / Math.max(1, events.length - 1)) * (span - 40);

        ctx.save();
        ctx.globalAlpha = nodeAlpha;
        if (!isDoc && rc) {
          rc.circle(spineX, ny, 20, {
            seed: sceneSeed + 105 + idx,
            roughness: 1.2,
            stroke: accentColor,
            strokeWidth: 2,
            fill: accentColor,
            fillStyle: 'hachure',
            hachureGap: 4,
          });
        } else {
          ctx.fillStyle = accentColor;
          ctx.beginPath();
          ctx.arc(spineX, ny, 10, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.font = `700 ${isDoc ? 32 : 20}px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.fillText(ev.year, spineX + 28, ny - 4);

        ctx.font = `500 ${isDoc ? 25 : 20}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, ev.label, contentWidth - 106).slice(0, 2);
        lines.forEach((l, li) => ctx.fillText(l, spineX + 28, ny + (isDoc ? 32 : 24) + li * (isDoc ? 32 : 26)));
        ctx.restore();
      });
    } else {
      const lineY = stageTop + stageHeight * 0.48;
      const startX = padX + 36;
      const endX = width - padX - 36;
      const span = endX - startX;

      ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.16)' : 'rgba(24,24,27,0.14)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(startX, lineY);
      ctx.lineTo(endX, lineY);
      ctx.stroke();

      if (!isDoc && rc && span * tlReveal > 4) {
        rc.line(startX, lineY, startX + span * tlReveal, lineY, {
          seed: sceneSeed + 115,
          roughness: 1.0,
          stroke: accentColor,
          strokeWidth: 3.5,
        });
      } else {
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(startX, lineY);
        ctx.lineTo(startX + span * tlReveal, lineY);
        ctx.stroke();
      }

      if (!isDoc && tlReveal > 0.05 && tlReveal < 0.96) {
        activePenTip = { x: startX + span * tlReveal, y: lineY };
      }

      events.forEach((ev, idx) => {
        const ratio = events.length === 1 ? 0.5 : idx / (events.length - 1);
        const nx = startX + ratio * span;
        const nodeAlpha = easeOutCubic((tlReveal - ratio * 0.72) / 0.28);
        const above = idx % 2 === 0;

        ctx.save();
        ctx.globalAlpha = nodeAlpha;
        if (!isDoc && rc) {
          rc.circle(nx, lineY, 22, {
            seed: sceneSeed + 120 + idx,
            roughness: 1.2,
            stroke: accentColor,
            strokeWidth: 2.5,
            fill: bg,
            fillStyle: 'solid',
          });
        } else {
          ctx.fillStyle = bg;
          ctx.strokeStyle = accentColor;
          ctx.lineWidth = 4;
          ctx.beginPath();
          if (isDoc) {
            ctx.shadowColor = accentColor;
            ctx.shadowBlur = 18;
          }
          ctx.arc(nx, lineY, isDoc ? 14 : 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.shadowBlur = 0;
        }

        const yrF = isDoc ? 30 : 20;
        const lbF = isDoc ? 20 : 16;
        const lbLH = isDoc ? 26 : 21;
        if (isDoc) {
          ctx.strokeStyle = accentColor;
          ctx.globalAlpha = nodeAlpha * 0.5;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(nx, lineY + (above ? -14 : 14));
          ctx.lineTo(nx, lineY + (above ? -34 : 34));
          ctx.stroke();
          ctx.globalAlpha = nodeAlpha;
        }
        ctx.font = `700 ${yrF}px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.textAlign = 'center';
        ctx.fillText(ev.year, nx, above ? lineY - (isDoc ? 44 : 26) : lineY + (isDoc ? 62 : 38));

        ctx.font = `500 ${lbF}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, ev.label, isDoc ? 210 : 190).slice(0, 3);
        lines.forEach((l, li) => {
          const ly = above
            ? lineY - (isDoc ? 78 : 54) - (lines.length - 1 - li) * lbLH
            : lineY + (isDoc ? 98 : 64) + li * lbLH;
          ctx.fillText(l, nx, ly);
        });
        ctx.textAlign = 'left';
        ctx.restore();
      });
    }
    ctx.restore();
  } else if (vType === 'comparison') {
    const leftTitle = vData.leftTitle || 'Key Arguments';
    const rightTitle = vData.rightTitle || 'Challenges';
    const leftPts = (vData.leftPoints || []).slice(0, 4);
    const rightPts = (vData.rightPoints || []).slice(0, 4);

    const leftEnter = easeOutCubic((progress - 0.06) / 0.24);
    const rightEnter = easeOutCubic((progress - 0.18) / 0.26);

    const colGap = 24;
    const colW = isVertical ? contentWidth : (contentWidth - colGap) / 2;
    const ptFont = isDoc ? (isVertical ? 26 : 23) : isVertical ? 19 : 18;
    const ptLH = isDoc ? ptFont + 8 : isVertical ? 25 : 24;
    const measureCol = (pts: string[]) => {
      ctx.font = `600 ${ptFont}px "Plus Jakarta Sans", sans-serif`;
      return (
        92 +
        pts.reduce((h, pt) => h + Math.min(2, wrapTextLines(ctx, pt, colW - 68).length) * ptLH + 14, 0) +
        26
      );
    };
    const maxColH = isVertical ? (stageHeight - 40) / 2 : stageHeight - 28;
    const colH = isDoc
      ? Math.min(maxColH, Math.max(isVertical ? 240 : 280, measureCol(leftPts), measureCol(rightPts)))
      : maxColH;
    const blockH = isVertical ? colH * 2 + 26 : colH;
    const colTop = isDoc ? stageTop + Math.max(8, (stageHeight - blockH) * 0.42) : stageTop + 8;

    const drawColumn = (
      x: number,
      y: number,
      w: number,
      h: number,
      title: string,
      points: string[],
      accent: string,
      alpha: number,
      colSeed: number
    ) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (!isDoc && rc) {
        rc.rectangle(x, y, w, h, {
          seed: colSeed,
          roughness: 1.15,
          bowing: 1.1,
          stroke: '#18181B',
          strokeWidth: 2,
          fill: '#FFFFFF',
          fillStyle: 'solid',
        });
        rc.rectangle(x + 2, y + 2, w - 4, 8, {
          seed: colSeed + 1,
          roughness: 0.9,
          stroke: 'none',
          fill: accent,
          fillStyle: 'hachure',
          hachureGap: 4,
        });
      } else {
        ctx.fillStyle = isDoc ? '#1C2029' : '#FFFFFF';
        ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.12)' : '#18181B';
        ctx.lineWidth = isDoc ? 1.5 : 2;
        drawRoundedRect(ctx, x, y, w, h, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = accent;
        ctx.fillRect(x, y, w, 4);
      }

      ctx.font = `700 ${isDoc ? (isVertical ? 30 : 28) : isVertical ? 23 : 22}px "Fraunces", Georgia, serif`;
      ctx.fillStyle = accent;
      let colHeader = title;
      const maxHeaderW = w - 48;
      if (ctx.measureText(colHeader).width > maxHeaderW) {
        while (colHeader.length > 2 && ctx.measureText(`${colHeader}…`).width > maxHeaderW) {
          colHeader = colHeader.slice(0, -1);
        }
        colHeader = `${colHeader.trimEnd()}…`;
      }
      ctx.fillText(colHeader, x + 24, y + (isDoc ? 52 : 42));

      let cursorY = y + (isDoc ? 100 : 80);
      points.forEach((pt, pIdx) => {
        const ptAlpha = easeOutCubic((progress - 0.08 - pIdx * 0.11) / 0.16);
        ctx.save();
        ctx.globalAlpha = alpha * ptAlpha;
        ctx.fillStyle = accent;
        ctx.font = `600 ${ptFont}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillText('•', x + 24, cursorY);
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, pt, w - 68).slice(0, 2);
        lines.forEach((l) => {
          ctx.fillText(l, x + 44, cursorY);
          cursorY += ptLH;
        });
        cursorY += 14;
        ctx.restore();
      });
      ctx.restore();
    };

    drawColumn(padX, colTop, colW, colH, leftTitle, leftPts, secondaryColor, leftEnter, sceneSeed + 130);
    if (isVertical) {
      drawColumn(padX, colTop + colH + 26, colW, colH, rightTitle, rightPts, accentColor, rightEnter, sceneSeed + 140);
    } else {
      drawColumn(padX + colW + colGap, colTop, colW, colH, rightTitle, rightPts, accentColor, rightEnter, sceneSeed + 140);
    }

    if (isDoc) {
      // "VS" badge where the two cards meet
      const vsX = isVertical ? width / 2 : padX + colW + colGap / 2;
      const vsY = isVertical ? colTop + colH + 13 : colTop + colH / 2;
      const vsPop = easeOutBack((progress - 0.2) / 0.2);
      if (vsPop > 0.01) {
        ctx.save();
        ctx.translate(vsX, vsY);
        ctx.scale(vsPop, vsPop);
        ctx.shadowColor = accentColor;
        ctx.shadowBlur = 20;
        ctx.fillStyle = '#13161C';
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 30, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.font = `800 22px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.textAlign = 'center';
        ctx.fillText('VS', 0, 8);
        ctx.textAlign = 'left';
        ctx.restore();
      }
    }
  } else {
    // vector_sketch — true stroke-by-stroke vector animation + pen tracking + multi-beat bullets
    const strokes: SampledStroke[] = getSampledStrokes(
      vData.vectorPreset || 'scales',
      vData.customSvgPaths
    );

    const sketchTitle = vData.sketchTitle || scene.chapterTitle;
    const conceptTag = vData.conceptTag || '';

    const boxSize = isVertical ? Math.min(340, contentWidth * 0.78) : Math.min(320, stageHeight * 0.82);
    const boxX = isVertical ? (width - boxSize) / 2 : padX + 20;
    const boxY = isVertical ? stageTop + 34 : stageTop + (stageHeight - boxSize) / 2;

    if (isDoc) {
      ctx.save();
      ctx.fillStyle = '#F9F7F2';
      drawRoundedRect(ctx, boxX - 22, boxY - 22, boxSize + 44, boxSize + 44, 12);
      ctx.fill();
      ctx.restore();
    } else if (rc) {
      rc.rectangle(boxX - 18, boxY - 18, boxSize + 36, boxSize + 36, {
        seed: sceneSeed + 150,
        roughness: 1.15,
        bowing: 1.0,
        stroke: 'rgba(24, 24, 27, 0.26)',
        strokeWidth: 1.6,
        fill: '#FFFFFF',
        fillStyle: 'solid',
      });
    }

    // Subtle blueprint ghost guide so frame is crisp from 0s before ink traces over it
    ctx.save();
    ctx.globalAlpha = 0.09;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = isDoc ? '#18181B' : inkPrimary;
    for (const stroke of strokes) {
      const pts = stroke.points;
      if (pts.length < 2) continue;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const px = boxX + (pts[i].x / 200) * boxSize;
        const py = boxY + (pts[i].y / 200) * boxSize;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.restore();

    const totalPoints = strokes.reduce((acc, s) => acc + s.points.length, 0);
    const drawnBudget = Math.floor(totalPoints * easeInOutQuad(clamp01((progress - 0.04) / 0.5)));
    let consumed = 0;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = isDoc ? 4.2 : 3.8;

    for (const stroke of strokes) {
      if (consumed >= drawnBudget) break;
      const pts = stroke.points;
      if (pts.length < 2) continue;

      const available = Math.min(pts.length, drawnBudget - consumed);
      consumed += pts.length;

      ctx.strokeStyle =
        stroke.ink === 'crimson'
          ? isDoc
            ? '#B91C1C'
            : '#DC2626'
          : stroke.ink === 'accent'
            ? '#1D4ED8'
            : '#18181B';

      ctx.beginPath();
      for (let i = 0; i < available; i++) {
        const px = boxX + (pts[i].x / 200) * boxSize;
        const py = boxY + (pts[i].y / 200) * boxSize;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        if (available < pts.length && i === available - 1) {
          activePenTip = { x: px, y: py };
        }
      }
      ctx.stroke();
    }
    ctx.restore();

    const labelX = isVertical ? padX : boxX + boxSize + 58;
    const labelY = isVertical ? boxY + boxSize + 46 : stageTop + 56;
    const labelMaxW = isVertical ? contentWidth : width - labelX - padX;

    ctx.save();
    ctx.globalAlpha = easeOutCubic(progress / 0.25);
    if (conceptTag) {
      ctx.font = `600 13px "JetBrains Mono", monospace`;
      ctx.fillStyle = accentColor;
      ctx.fillText(conceptTag.toUpperCase(), labelX, labelY - 18);
    }

    ctx.font = `700 ${isVertical ? 32 : 34}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const titleLines = wrapTextLines(ctx, sketchTitle, labelMaxW).slice(0, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, labelX, labelY + 14 + idx * 42);
    });
    ctx.restore();

    const listStartY = labelY + titleLines.length * 42 + 28;
    const displayBullets =
      bullets.length > 0 ? bullets : (scene.onScreenKeywords || []).slice(0, 3);
    drawStaggeredBullets(
      ctx,
      displayBullets,
      labelX,
      listStartY,
      labelMaxW,
      stageBottom - 16,
      progress,
      isDoc,
      inkPrimary,
      accentColor,
      isVertical ? 19 : 18,
      rc,
      sceneSeed + 160
    );
  }

  // Close deterministic stage transition envelope
  ctx.restore();

  // 4 & 5. Footer Strip: Source Citation (Right) + Keyword Strip (Left) with Zero Overlap Guarantee
  let sourceDisplay = showSourceTags && scene.sourceCitation ? scene.sourceCitation.trim() : '';
  let sourceReserve = 0;
  if (sourceDisplay) {
    ctx.save();
    ctx.font = `500 ${isVertical ? 14 : 13}px "JetBrains Mono", monospace`;
    const maxSourceW = contentWidth * (isVertical ? 0.48 : 0.44);
    if (ctx.measureText(sourceDisplay).width > maxSourceW) {
      while (sourceDisplay.length > 4 && ctx.measureText(`${sourceDisplay}…`).width > maxSourceW) {
        sourceDisplay = sourceDisplay.slice(0, -1);
      }
      sourceDisplay = `${sourceDisplay.trimEnd()}…`;
    }
    sourceReserve = ctx.measureText(sourceDisplay).width + 24;
    ctx.globalAlpha = easeOutCubic((progress - 0.12) / 0.2) * 0.85;
    ctx.fillStyle = inkMuted;
    ctx.textAlign = 'right';
    ctx.fillText(sourceDisplay, width - padX, stageBottom + 18);
    ctx.textAlign = 'left';
    ctx.restore();
  }

  if (vType !== 'vector_sketch' && scene.onScreenKeywords && scene.onScreenKeywords.length > 0) {
    const kwY = stageBottom + 18;
    const kwMaxRight = width - padX - sourceReserve;
    ctx.save();
    ctx.font = `600 ${isVertical ? 14 : 14}px "JetBrains Mono", monospace`;
    let cursorX = padX;
    scene.onScreenKeywords.slice(0, 3).forEach((kw, i) => {
      const kwAlpha = easeOutCubic((progress - 0.22 - i * 0.12) / 0.2);
      ctx.globalAlpha = kwAlpha;
      const text = i > 0 ? `· ${kw}` : kw;
      if (cursorX + ctx.measureText(text).width <= kwMaxRight) {
        ctx.fillStyle = i === 0 ? accentColor : inkMuted;
        ctx.fillText(text, cursorX, kwY);
        cursorX += ctx.measureText(text).width + 14;
      }
    });
    ctx.restore();
  }

  // 6. Real Pen-Tracking Hand in Whiteboard Mode
  if (!isDoc && showHandInWhiteboard && activePenTip) {
    drawPenHand(ctx, activePenTip.x, activePenTip.y, 0.95);
  }

  // 7. Word-by-Word Karaoke Kinetic Subtitles Layer (Locked lower-third safe zone)
  if (showCaptions && scene.narration) {
    const words = scene.narration.trim().split(/\s+/).filter(Boolean);
    if (words.length > 0) {
      const chunkSize = isVertical ? 4 : 7;
      const globalWordIdx = Math.min(words.length - 1, Math.floor(progress * words.length));
      const chunkStart = Math.floor(globalWordIdx / chunkSize) * chunkSize;
      const chunkWords = words.slice(chunkStart, chunkStart + chunkSize);
      const localActiveIdx = globalWordIdx - chunkStart;

      ctx.save();
      let fontSize = isVertical ? 26 : 24;
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      const maxCaptionTextW = contentWidth - 52;
      let fullChunk = chunkWords.join(' ');
      while (fontSize > 17 && ctx.measureText(fullChunk).width > maxCaptionTextW) {
        fontSize -= 2;
        ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      }

      const spaceW = ctx.measureText(' ').width;
      const wordWidths = chunkWords.map((w) => ctx.measureText(w).width);
      const totalLineW =
        wordWidths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, chunkWords.length - 1);

      const boxW = Math.min(contentWidth - 16, totalLineW + 46);
      const boxH = isVertical ? 58 : 50;
      const cx = (width - boxW) / 2;
      const cy = height - (isVertical ? 142 : 74);

      ctx.fillStyle = isDoc ? 'rgba(15, 17, 23, 0.90)' : 'rgba(24, 24, 27, 0.92)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.2;
      drawRoundedRect(ctx, cx, cy, boxW, boxH, 10);
      ctx.fill();
      ctx.stroke();

      let wordX = width / 2 - totalLineW / 2;
      const textY = cy + boxH / 2 + 1;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      chunkWords.forEach((w, wi) => {
        const isCurrent = wi === localActiveIdx;
        ctx.font = `${isCurrent ? 700 : 600} ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = isCurrent ? '#F59E0B' : '#FFFFFF';
        ctx.fillText(w, wordX, textY);
        wordX += wordWidths[wi] + spaceW;
      });
      ctx.restore();
    }
  }

  ctx.restore();
}

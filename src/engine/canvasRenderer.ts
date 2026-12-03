import rough from 'roughjs';
import type { RoughCanvas } from 'roughjs/bin/canvas';
import {
  AspectRatio,
  ExportResolution,
  StoryboardScene,
  VisualStyle,
  VisualThemePreset,
} from '../types/studio';
import { getSampledStrokes, SampledStroke } from './vectorLibrary';
import {
  INDIA_BOUNDS,
  INDIA_STATES_GEO,
  findIndiaState,
  projectIndiaLonLat,
} from './indiaMapData';

export interface DecodedRasterImage {
  naturalWidth?: number;
  naturalHeight?: number;
  width: number;
  height: number;
}

export interface RenderFrameOptions {
  scene: StoryboardScene;
  sceneIndex: number;
  totalScenes: number;
  /** Progress inside this scene: 0..1 */
  progress: number;
  visualStyle: VisualStyle;
  visualTheme?: VisualThemePreset;
  aspectRatio: AspectRatio;
  showCaptions: boolean;
  showSourceTags: boolean;
  showHandInWhiteboard: boolean;
  projectTitle: string;
  preloadedImages?: Map<string, DecodedRasterImage>;
}

const decodedImageCache = new Map<string, HTMLImageElement | DecodedRasterImage>();

export function registerDecodedImage(url: string, img: DecodedRasterImage): void {
  if (url) decodedImageCache.set(url, img);
}

export function getCachedImage(
  dataUrl?: string,
  preloaded?: Map<string, DecodedRasterImage>
): (HTMLImageElement | DecodedRasterImage) | null {
  if (!dataUrl) return null;
  const fromMap = preloaded?.get(dataUrl);
  if (fromMap) return fromMap;
  const cached = decodedImageCache.get(dataUrl);
  if (cached) {
    const isDomImg = typeof HTMLImageElement !== 'undefined' && cached instanceof HTMLImageElement;
    if (!isDomImg || (cached.complete && cached.naturalWidth > 0)) {
      return cached;
    }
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
    new Set(
      scenes
        .flatMap((s) => [s.imageDataUrl, s.backdropImageDataUrl, s.secondaryImageDataUrl])
        .filter((u): u is string => Boolean(u))
    )
  );
  await Promise.all(
    urls.map(
      (url) =>
        new Promise<void>((resolve) => {
          const existing = decodedImageCache.get(url);
          if (
            existing &&
            (('complete' in existing && existing.complete && existing.naturalWidth > 0) ||
              (!('complete' in existing) && (existing.naturalWidth || existing.width) > 0))
          ) {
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

interface ImageFramingOptions {
  offsetX?: number;
  offsetY?: number;
  zoom?: number;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | DecodedRasterImage,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  zoomProgress = 0,
  biasTopForPortraits = true,
  framing?: ImageFramingOptions
) {
  ctx.save();
  if (radius > 0) {
    drawRoundedRect(ctx, x, y, w, h, radius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
  }

  const natW = Math.max(1, img.naturalWidth || img.width);
  const natH = Math.max(1, img.naturalHeight || img.height);
  const imgRatio = natW / natH;
  const boxRatio = w / Math.max(1, h);

  const offX = Math.max(-45, Math.min(45, Number(framing?.offsetX) || 0));
  const offY = Math.max(-45, Math.min(45, Number(framing?.offsetY) || 0));
  const userZoom = Math.max(0.65, Math.min(2.0, Number(framing?.zoom) || 1));

  // If a tall portrait sits inside a wider frame, avoid slicing off face/head by using a soft backdrop + clean uncropped contain
  const isPortraitInWideFrame = biasTopForPortraits && imgRatio < boxRatio * 0.78;
  if (isPortraitInWideFrame) {
    ctx.save();
    ctx.globalAlpha *= 0.28;
    const bgH = w / imgRatio;
    ctx.drawImage(img as CanvasImageSource, x, y + (h - bgH) * 0.15, w, bgH);
    ctx.restore();
    ctx.fillStyle = 'rgba(10, 12, 18, 0.45)';
    ctx.fillRect(x, y, w, h);

    const zoom = (1 + easeInOutQuad(zoomProgress) * 0.03) * userZoom;
    const fitH = h * zoom;
    const fitW = fitH * imgRatio;
    const shiftX = (offX / 100) * w * 0.8;
    const shiftY = (offY / 100) * h * 0.8;
    ctx.drawImage(
      img as CanvasImageSource,
      x + (w - fitW) / 2 + shiftX,
      y + (h - fitH) * 0.15 + shiftY,
      fitW,
      fitH
    );
    ctx.restore();
    return;
  }

  // Subtle dark mat when user zooms out or shifts image cleanly inside card
  if (userZoom < 0.99 || offX !== 0 || offY !== 0) {
    ctx.fillStyle = 'rgba(12, 15, 22, 0.55)';
    ctx.fillRect(x, y, w, h);
  }

  let drawW = w;
  let drawH = h;
  if (imgRatio > boxRatio) {
    drawH = h;
    drawW = h * imgRatio;
  } else {
    drawW = w;
    drawH = w / imgRatio;
  }
  const zoomMax = biasTopForPortraits ? 0.035 : 0.07;
  const zoom = (1 + easeInOutQuad(zoomProgress) * zoomMax) * userZoom;
  drawW *= zoom;
  drawH *= zoom;
  const panShift = (easeInOutQuad(zoomProgress) - 0.5) * Math.min(14, w * 0.024);
  const userShiftX = (offX / 100) * w * 0.8;
  const userShiftY = (offY / 100) * h * 0.8;
  const dx = x + (w - drawW) / 2 + panShift + userShiftX;
  // Bias vertical crop near the top (0.08) so portrait heads/turbans never clip
  const verticalFactor = biasTopForPortraits && drawH > h + 2 ? 0.08 : 0.5;
  const dy = y + (h - drawH) * verticalFactor + userShiftY;

  ctx.drawImage(img as CanvasImageSource, dx, dy, drawW, drawH);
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

    ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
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
      ctx.stroke();

      if (isDoc) {
        ctx.fillStyle = isFocused ? accentColor : 'rgba(245, 158, 11, 0.72)';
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

    ctx.font = `${isFocused ? 600 : 500} ${fontSize}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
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

export function getCanvasDimensions(
  aspectRatio: AspectRatio,
  mode: boolean | ExportResolution | '540p' = false
): { width: number; height: number } {
  if (mode === '2160p') {
    return aspectRatio === '9:16'
      ? { width: 2160, height: 3840 }
      : { width: 3840, height: 2160 };
  }
  if (mode === '1080p') {
    return aspectRatio === '9:16'
      ? { width: 1080, height: 1920 }
      : { width: 1920, height: 1080 };
  }
  if (mode === true || mode === '540p') {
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
    visualTheme = 'obsidian',
    showCaptions,
    showSourceTags,
    showHandInWhiteboard,
    projectTitle,
    preloadedImages,
  } = opts;

  const isDoc = visualStyle === 'documentary';
  const vType = scene.visualType || 'hook_title';
  const vData = scene.visualData || {};
  const bullets = vData.bulletPoints || [];
  const attachedImg = getCachedImage(scene.imageDataUrl, preloadedImages);
  const backdropImg = getCachedImage(scene.backdropImageDataUrl, preloadedImages);
  const secondaryImg = getCachedImage(scene.secondaryImageDataUrl, preloadedImages);

  const isLegacyPhotoBackdrop =
    !backdropImg &&
    Boolean(attachedImg) &&
    vData.backdropMode === 'photo_backdrop' &&
    ['hook_title', 'highlighter_quote', 'news_clipping', 'split_dossier'].includes(vType);

  const activeBackdropImg = backdropImg || (isLegacyPhotoBackdrop ? attachedImg : null);
  const hasAnyBackdrop = Boolean(activeBackdropImg);
  // Only hide foreground attachedImg when attachedImg itself IS being used as the legacy full-bleed backdrop
  const hidePrimaryForeground = isLegacyPhotoBackdrop && !backdropImg;

  // Anti-repetitive editorial color themes (each video / style feels distinct while maintaining AAA contrast)
  const themeMap: Record<
    VisualThemePreset,
    {
      docBg: string;
      wbBg: string;
      docAccent: string;
      wbAccent: string;
      docSec: string;
      wbSec: string;
      docGlow: string;
      docPanel: string;
      cardBg: string;
    }
  > = {
    obsidian: {
      docBg: '#13161C',
      wbBg: '#FDFBF7',
      docAccent: '#F59E0B',
      wbAccent: '#1D4ED8',
      docSec: '#38BDF8',
      wbSec: '#DC2626',
      docGlow: 'rgba(30, 58, 138, 0.18)',
      docPanel: '#1C2029',
      cardBg: '#F9F7F2',
    },
    broadsheet: {
      docBg: '#191614',
      wbBg: '#FAF5EC',
      docAccent: '#F59E0B',
      wbAccent: '#9A3412',
      docSec: '#FB7185',
      wbSec: '#1E3A8A',
      docGlow: 'rgba(154, 52, 18, 0.17)',
      docPanel: '#25201D',
      cardBg: '#FFFDF8',
    },
    crimson_slate: {
      docBg: '#0F172A',
      wbBg: '#F8FAFC',
      docAccent: '#F43F5E',
      wbAccent: '#B91C1C',
      docSec: '#38BDF8',
      wbSec: '#1E3A8A',
      docGlow: 'rgba(244, 63, 94, 0.14)',
      docPanel: '#1E293B',
      cardBg: '#FFFFFF',
    },
    emerald_ink: {
      docBg: '#0D1918',
      wbBg: '#F2F7F5',
      docAccent: '#34D399',
      wbAccent: '#0F766E',
      docSec: '#FBBF24',
      wbSec: '#DC2626',
      docGlow: 'rgba(16, 185, 129, 0.14)',
      docPanel: '#152725',
      cardBg: '#FFFFFF',
    },
  };
  const palette = themeMap[visualTheme] || themeMap.obsidian;

  const effectiveDoc = isDoc || hasAnyBackdrop;
  const bg = effectiveDoc ? palette.docBg : palette.wbBg;
  const gridColor = effectiveDoc ? 'rgba(255, 255, 255, 0.045)' : 'rgba(24, 24, 27, 0.06)';
  const inkPrimary = effectiveDoc ? '#F8FAFC' : '#18181B';
  const inkMuted = effectiveDoc ? '#CBD5E1' : '#52525B';
  const accentColor = effectiveDoc ? palette.docAccent : palette.wbAccent;
  const secondaryColor = effectiveDoc ? palette.docSec : palette.wbSec;
  const cardBg = effectiveDoc ? palette.cardBg : '#FFFFFF';
  const docPanelBg = palette.docPanel;
  const cardInk = '#18181B';

  ctx.save();
  ctx.clearRect(0, 0, actualW, actualH);
  ctx.scale(scale, scale);

  const width = logicalW;
  const height = logicalH;

  // 1. Background: Dedicated Multi-Layer Backdrop OR Legacy Full-Bleed Photo OR Varied Editorial Texture
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const imgFraming: ImageFramingOptions = {
    offsetX: vData.imageOffsetX,
    offsetY: vData.imageOffsetY,
    zoom: vData.imageZoom,
  };

  if (activeBackdropImg) {
    drawCoverImage(
      ctx,
      activeBackdropImg,
      0,
      0,
      width,
      height,
      0,
      progress,
      true,
      backdropImg ? undefined : imgFraming
    );
    const isDataHeavyLayout = [
      'india_map',
      'bar_chart',
      'comparison',
      'timeline',
      'flowchart',
      'vector_sketch',
    ].includes(vType);
    const baseVis = Math.max(0.15, Math.min(0.6, Number(vData.backdropOpacity) || (isDataHeavyLayout ? 0.24 : 0.42)));
    const topAlpha = isDataHeavyLayout ? Math.max(0.76, 1 - baseVis * 0.65) : 0.72;
    const midAlpha = isDataHeavyLayout ? Math.max(0.68, 1 - baseVis * 0.8) : Math.max(0.45, 0.88 - baseVis);
    const botAlpha = isDataHeavyLayout ? 0.89 : 0.85;
    const scrimGrad = ctx.createLinearGradient(0, 0, 0, height);
    scrimGrad.addColorStop(0, `rgba(10, 12, 18, ${topAlpha.toFixed(2)})`);
    scrimGrad.addColorStop(0.45, `rgba(10, 12, 18, ${midAlpha.toFixed(2)})`);
    scrimGrad.addColorStop(1, `rgba(10, 12, 18, ${botAlpha.toFixed(2)})`);
    ctx.fillStyle = scrimGrad;
    ctx.fillRect(0, 0, width, height);
  } else {
    const driftScale = isDoc ? 1 + progress * 0.024 : 1;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(driftScale, driftScale);
    ctx.translate(-width / 2, -height / 2);

    if (isDoc) {
      if (visualTheme === 'crimson_slate') {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        for (let x = 28; x < width; x += 36) {
          for (let y = 28; y < height; y += 36) {
            ctx.fillRect(x, y, 2, 2);
          }
        }
      } else if (visualTheme === 'broadsheet') {
        ctx.strokeStyle = 'rgba(255, 248, 235, 0.04)';
        ctx.lineWidth = 1;
        for (let y = 0; y < height; y += 36) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }
      } else {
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
      }
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.45,
        width * 0.14,
        width * 0.5,
        height * 0.5,
        width * 0.8
      );
      grad.addColorStop(0, palette.docGlow);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0.45)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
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
  }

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

  ctx.fillStyle = effectiveDoc ? 'rgba(255,255,255,0.14)' : 'rgba(24,24,27,0.1)';
  ctx.fillRect(padX, topY + 14, contentWidth, 2);
  ctx.fillStyle = accentColor;
  ctx.fillRect(padX, topY + 14, contentWidth * ((sceneIndex + progress) / Math.max(1, totalScenes)), 2);

  if (!isVertical && projectTitle) {
    ctx.font = `500 14px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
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

  const rc = !effectiveDoc ? getRoughCanvas(ctx) : undefined;
  const sceneSeed = 1000 + sceneIndex * 97;

  // Diversified stage entrance transition across scenes (prevents repetitive identical slide-up)
  const stageEnterT = easeOutExpo(progress / 0.08);
  const stageExitT = progress > 0.94 ? 1 - easeInOutQuad((progress - 0.94) / 0.06) * 0.22 : 1;
  const transitionKind = sceneIndex % 4;
  ctx.save();
  ctx.globalAlpha = Math.max(0.15, stageEnterT * stageExitT);
  if (transitionKind === 0) {
    ctx.translate(0, (1 - stageEnterT) * 14);
  } else if (transitionKind === 1) {
    ctx.translate((1 - stageEnterT) * 16, 0);
  } else if (transitionKind === 2) {
    const z = 0.97 + 0.03 * stageEnterT;
    ctx.translate(width / 2, height / 2);
    ctx.scale(z, z);
    ctx.translate(-width / 2, -height / 2);
  } else {
    ctx.translate(-(1 - stageEnterT) * 14, 0);
  }

  let activePenTip: { x: number; y: number } | null = null;
  const drawPhase = clamp01((progress - 0.08) / 0.62);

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
    const cardH = isVertical ? (hasBullets ? stageHeight * 0.52 : stageHeight * 0.72) : stageHeight - 24;
    const cardY = stageTop + 6;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(cardX + cardW / 2, cardY + cardH / 2);
    ctx.rotate(isDoc ? -0.012 * enter : 0);
    ctx.translate(-(cardX + cardW / 2), -(cardY + cardH / 2));

    if (!effectiveDoc && rc) {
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
      ctx.strokeStyle = effectiveDoc ? 'rgba(0,0,0,0.1)' : '#18181B';
      ctx.lineWidth = effectiveDoc ? 1.5 : 2;
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 8);
      ctx.fill();
      ctx.stroke();

      // Masthead inside clipping
      ctx.fillStyle = effectiveDoc ? '#18181B' : '#1E3A8A';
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
    if (attachedImg && !hidePrimaryForeground) {
      const imgH = Math.min(130, cardH * 0.34);
      drawCoverImage(ctx, attachedImg, cardX + 28, cardY + 68, cardW - 56, imgH, 6, progress, true, imgFraming);
      textStartY = cardY + 68 + imgH + 34;
    }

    ctx.font = `600 ${isVertical ? 25 : hasBullets ? 24 : 29}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
    const innerW = cardW - 56;
    const lines = wrapTextLines(ctx, `“${quote}”`, innerW).slice(0, 5);
    const hlProgress = easeInOutQuad((progress - 0.18) / 0.42);
    const lh = isVertical ? 34 : hasBullets ? 33 : 40;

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
        ctx.fillRect(cardX + 26, ly - 23, sweepW + 6, 28);
        if (!effectiveDoc && hlProgress > 0.05 && hlProgress < 0.95) {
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
      const by = isVertical ? cardY + cardH + 32 : stageTop + 24;
      const bw = isVertical ? contentWidth : width - bx - padX;

      ctx.save();
      ctx.globalAlpha = easeOutCubic(progress / 0.2);
      ctx.font = `700 ${isVertical ? 24 : 24}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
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
        effectiveDoc,
        inkPrimary,
        accentColor,
        isVertical ? 19 : 18,
        rc,
        sceneSeed + 20
      );
    }
  } else if (vType === 'split_dossier') {
    const headline = vData.headline || scene.chapterTitle;
    const enter = easeOutCubic(progress / 0.2);

    if (hidePrimaryForeground) {
      // Full-bleed portrait/editorial backdrop mode (Dhruv Rathee / Nitish Rajput style)
      const textX = padX;
      const textY = stageTop + (isVertical ? 56 : 46);
      const hasInsetSecond = Boolean(secondaryImg) && !isVertical;
      const textW = isVertical ? contentWidth : hasInsetSecond ? contentWidth * 0.62 : Math.min(contentWidth * 0.78, 880);

      ctx.save();
      ctx.globalAlpha = enter;
      ctx.font = `700 ${isVertical ? 40 : 44}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
      ctx.fillStyle = inkPrimary;
      const hLines = wrapTextLines(ctx, headline, textW).slice(0, 2);
      hLines.forEach((l, i) => ctx.fillText(l, textX, textY + i * 50));
      ctx.restore();

      drawStaggeredBullets(
        ctx,
        bullets.length > 0 ? bullets : scene.onScreenKeywords,
        textX,
        textY + hLines.length * 50 + 36,
        textW,
        stageBottom - 16,
        progress,
        true,
        inkPrimary,
        accentColor,
        isVertical ? 20 : 20,
        undefined,
        sceneSeed + 30
      );

      if (hasInsetSecond && secondaryImg) {
        const insetW = contentWidth * 0.34;
        const insetH = Math.min(280, stageHeight * 0.62);
        const insetX = width - padX - insetW;
        const insetY = stageTop + 26;
        ctx.save();
        ctx.globalAlpha = enter;
        ctx.fillStyle = 'rgba(15, 18, 26, 0.72)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.lineWidth = 1.5;
        drawRoundedRect(ctx, insetX, insetY, insetW, insetH, 10);
        ctx.fill();
        ctx.stroke();
        drawCoverImage(ctx, secondaryImg, insetX + 6, insetY + 6, insetW - 12, insetH - 34, 6, progress, true);
        ctx.font = `500 11px "JetBrains Mono", monospace`;
        ctx.fillStyle = inkMuted;
        ctx.fillText((scene.secondaryImageCredit || vData.secondaryImageQuery || 'Reference').slice(0, 34), insetX + 10, insetY + insetH - 10);
        ctx.restore();
      }
    } else {
      const offY = Math.max(-45, Math.min(45, Number(vData.imageOffsetY) || 0));
      const mediaOnRight = !isVertical && vData.mediaSide === 'right';
      const mediaOnBottom = isVertical && vData.mediaSide === 'bottom';
      const mediaW = isVertical ? contentWidth : contentWidth * 0.48;
      const shiftSlack = !isVertical && offY > 0 ? Math.min(92, offY * 2.1) : 0;
      const mediaH = isVertical
        ? stageHeight * 0.44
        : Math.max(220, stageHeight - 28 - shiftSlack);
      const mediaX = mediaOnRight ? width - padX - mediaW : padX;
      const mediaY = mediaOnBottom
        ? stageBottom - mediaH - 8
        : stageTop + 8 + shiftSlack;

      // Left / Right / Top / Bottom Media Frame (Supports single OR dual foreground photos!)
      ctx.save();
      ctx.globalAlpha = enter;
      if (!effectiveDoc && rc) {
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
        ctx.fillStyle = effectiveDoc ? docPanelBg : '#FFFFFF';
        ctx.strokeStyle = effectiveDoc ? 'rgba(255,255,255,0.14)' : '#18181B';
        ctx.lineWidth = effectiveDoc ? 1.5 : 2;
        drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 10);
        ctx.fill();
        ctx.stroke();
      }

      if (attachedImg && secondaryImg) {
        // Dual-image split panel inside media slot
        if (isVertical) {
          const gap = 8;
          const halfW = (mediaW - 16 - gap) / 2;
          const imgH = mediaH - 36;
          drawCoverImage(ctx, attachedImg, mediaX + 8, mediaY + 8, halfW, imgH, 6, progress, true, imgFraming);
          drawCoverImage(ctx, secondaryImg, mediaX + 8 + halfW + gap, mediaY + 8, halfW, imgH, 6, progress, true);
        } else {
          const gap = 8;
          const topH = Math.round((mediaH - 42 - gap) * 0.56);
          const botH = Math.max(60, mediaH - 42 - gap - topH);
          drawCoverImage(ctx, attachedImg, mediaX + 8, mediaY + 8, mediaW - 16, topH, 6, progress, true, imgFraming);
          drawCoverImage(ctx, secondaryImg, mediaX + 8, mediaY + 8 + topH + gap, mediaW - 16, botH, 6, progress, true);
        }
        ctx.font = `500 11px "JetBrains Mono", monospace`;
        ctx.fillStyle = inkMuted;
        const dualCredit = `${(vData.imageQuery || 'Visual 1').slice(0, 18)} + ${(vData.secondaryImageQuery || 'Visual 2').slice(0, 18)}`;
        ctx.fillText(dualCredit, mediaX + 12, mediaY + mediaH - 11);
      } else if (attachedImg || secondaryImg) {
        const singleImg = attachedImg || secondaryImg!;
        drawCoverImage(ctx, singleImg, mediaX + 8, mediaY + 8, mediaW - 16, mediaH - 42, 6, progress, true, imgFraming);
        ctx.font = `500 12px "JetBrains Mono", monospace`;
        ctx.fillStyle = inkMuted;
        let creditText = (attachedImg ? scene.imageCredit : scene.secondaryImageCredit) || vData.imageQuery || 'Editorial Visual';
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
            if (!effectiveDoc && take < s.points.length && i === take - 1) {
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

      // Complementary Locked Analytical Text Zone
      const textX = isVertical ? padX : mediaOnRight ? padX : mediaX + mediaW + 38;
      const textY = isVertical
        ? mediaOnBottom
          ? stageTop + 20
          : mediaY + mediaH + 34
        : stageTop + 24;
      const textW = isVertical ? contentWidth : mediaOnRight ? mediaX - padX - 38 : width - textX - padX;
      const textMaxBottom = mediaOnBottom ? mediaY - 18 : stageBottom - 16;

      ctx.save();
      ctx.globalAlpha = enter;
      ctx.font = `700 ${isVertical ? 30 : 32}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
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
        textMaxBottom,
        progress,
        effectiveDoc,
        inkPrimary,
        accentColor,
        isVertical ? 19 : 19,
        rc,
        sceneSeed + 30
      );
    }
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
      const badgeW = isVertical ? contentWidth : Math.min(340, contentWidth * 0.33);
      const badgeH = isVertical ? 130 : 176;
      const bx = padX;
      const by = stageTop + (isVertical ? 8 : stageHeight * 0.08);

      ctx.save();
      ctx.translate(bx + badgeW / 2, by + badgeH / 2);
      ctx.scale(popScale, popScale);
      ctx.translate(-(bx + badgeW / 2), -(by + badgeH / 2));

      if (!effectiveDoc && rc) {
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
        ctx.fillStyle = effectiveDoc ? '#1E2430' : '#FFFFFF';
        ctx.strokeStyle = effectiveDoc ? 'rgba(245, 158, 11, 0.45)' : '#1D4ED8';
        ctx.lineWidth = 2;
        drawRoundedRect(ctx, bx, by, badgeW, badgeH, 12);
        ctx.fill();
        ctx.stroke();
      }

      ctx.font = `700 ${isVertical ? 52 : 60}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
      ctx.fillStyle = accentColor;
      ctx.fillText(statNumber, bx + 28, by + (isVertical ? 70 : 88));

      if (statLabel) {
        ctx.font = `500 ${isVertical ? 19 : 17}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = inkMuted;
        const lblLines = wrapTextLines(ctx, statLabel, badgeW - 54).slice(0, 2);
        lblLines.forEach((line, idx) => {
          ctx.fillText(line, bx + 28, by + (isVertical ? 100 : 122) + idx * 22);
        });
      }
      ctx.restore();
    }

    const hookOffY = Math.max(-45, Math.min(45, Number(vData.imageOffsetY) || 0));
    const hookMediaRight = !isVertical && vData.mediaSide === 'right';
    let verticalImgBottom = 0;
    if (!statNumber && attachedImg && !hidePrimaryForeground && isVertical) {
      const bannerH = Math.min(210, stageHeight * 0.25);
      const bannerY = Math.max(stageTop, stageTop + 6 + (hookOffY / 45) * 40);
      if (secondaryImg) {
        const halfW = (contentWidth - 10) / 2;
        drawCoverImage(ctx, attachedImg, padX, bannerY, halfW, bannerH, 10, progress, true, imgFraming);
        drawCoverImage(ctx, secondaryImg, padX + halfW + 10, bannerY, halfW, bannerH, 10, progress, true);
      } else {
        drawCoverImage(ctx, attachedImg, padX, bannerY, contentWidth, bannerH, 10, progress, true, imgFraming);
      }
      verticalImgBottom = bannerY + bannerH + 22;
    } else if (!statNumber && attachedImg && !hidePrimaryForeground && !isVertical) {
      const imgW = contentWidth * 0.34;
      const imgH = stageHeight * (secondaryImg ? 0.42 : 0.56);
      const slackY = Math.max(0, stageHeight - imgH - 22);
      const imgY = Math.max(
        stageTop + 4,
        Math.min(stageBottom - imgH - 8, stageTop + 14 + (hookOffY / 45) * slackY)
      );
      const imgX = hookMediaRight ? width - padX - imgW : padX;
      drawCoverImage(ctx, attachedImg, imgX, imgY, imgW, imgH, 10, progress, true, imgFraming);
      if (secondaryImg) {
        const secY = imgY + imgH + 12;
        const secH = Math.min(imgH * 0.72, Math.max(80, stageBottom - secY - 12));
        if (secH >= 75) {
          drawCoverImage(ctx, secondaryImg, imgX, secY, imgW, secH, 10, progress, true);
        }
      }
    }

    const hasSideCard = Boolean(statNumber) || (Boolean(attachedImg) && !hidePrimaryForeground && !isVertical);
    const textX = hasSideCard && !isVertical && !hookMediaRight ? padX + contentWidth * 0.34 + 44 : padX;
    const textMaxW = hasSideCard && !isVertical ? contentWidth - contentWidth * 0.34 - 44 : contentWidth;
    const textStartY =
      statNumber && isVertical
        ? stageTop + 178
        : verticalImgBottom > 0
          ? verticalImgBottom + 24
          : stageTop + (isVertical ? 32 : 44);

    ctx.font = `700 ${isVertical ? 42 : 46}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
    const hLines = wrapTextLines(ctx, headline, textMaxW).slice(0, 3);
    hLines.forEach((line, i) => {
      const lineY = textStartY + i * (isVertical ? 52 : 56);
      if (i === 0) {
        const uw = ctx.measureText(line).width * easeOutCubic((progress - 0.15) / 0.35);
        if (!effectiveDoc && rc && uw > 6) {
          rc.line(textX, lineY + 8, textX + uw, lineY + 6, {
            seed: sceneSeed + 45,
            roughness: 1.6,
            bowing: 1.4,
            stroke: '#1D4ED8',
            strokeWidth: 3.5,
          });
        } else {
          ctx.fillStyle = effectiveDoc ? 'rgba(245, 158, 11, 0.28)' : 'rgba(29, 78, 216, 0.16)';
          ctx.fillRect(textX, lineY - 12, uw, 16);
        }
        if (!effectiveDoc && drawPhase > 0.05 && drawPhase < 0.55) {
          activePenTip = { x: textX + uw, y: lineY };
        }
      }
      ctx.fillStyle = inkPrimary;
      ctx.fillText(line, textX, lineY);
    });

    let cursorAfterSub = textStartY + hLines.length * (isVertical ? 52 : 56) + 12;
    if (subheadline && bullets.length === 0) {
      ctx.font = `400 ${isVertical ? 22 : 20}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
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
        effectiveDoc,
        inkPrimary,
        accentColor,
        isVertical ? 19 : 18,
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

    if (!effectiveDoc && rc) {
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
      ctx.strokeStyle = effectiveDoc ? 'rgba(0,0,0,0.08)' : '#D4D4D8';
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = effectiveDoc ? '#E7E2D8' : '#F4F4F5';
      ctx.fillRect(cardX + 32, cardY + 30, 86, 6);
      ctx.fillRect(cardX + 128, cardY + 30, 44, 6);
    }

    ctx.font = `600 ${isVertical ? 26 : hasBullets ? 24 : 30}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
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
        if (!effectiveDoc && hlProgress > 0.05 && hlProgress < 0.96) {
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
        effectiveDoc,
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
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const chartTitleLines = wrapTextLines(ctx, chartTitle, contentWidth).slice(0, 2);
    chartTitleLines.forEach((line, li) => {
      ctx.fillText(line, padX, stageTop + 26 + li * 34);
    });

    const titleExtraOffset = chartTitleLines.length > 1 ? 28 : 0;
    const chartTop = stageTop + 68 + titleExtraOffset;
    const chartH =
      (isVertical && bullets.length > 0 ? stageHeight * 0.42 : stageHeight - 130) - titleExtraOffset;
    const chartW = hasSideNotes ? contentWidth * 0.56 : contentWidth;

    if (!effectiveDoc && rc) {
      rc.line(padX, chartTop + chartH, padX + chartW, chartTop + chartH, {
        seed: sceneSeed + 80,
        roughness: 1.0,
        stroke: '#18181B',
        strokeWidth: 2,
      });
    } else {
      ctx.strokeStyle = effectiveDoc ? 'rgba(255,255,255,0.18)' : 'rgba(24,24,27,0.2)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(padX, chartTop + chartH);
      ctx.lineTo(padX + chartW, chartTop + chartH);
      ctx.stroke();
    }

    const gap = isVertical ? 18 : 28;
    const barW = Math.min(110, (chartW - gap * (bars.length + 1)) / bars.length);
    const totalBarsW = bars.length * barW + (bars.length - 1) * gap;
    const startX = padX + (chartW - totalBarsW) / 2;

    bars.forEach((bar, i) => {
      const stagger = clamp01((barReveal - i * 0.08) / 0.72);
      const val = Number(bar.value) || 0;
      const fullH = Math.max(12, (val / maxVal) * (chartH - 42));
      const curH = fullH * stagger;
      const bx = startX + i * (barW + gap);
      const by = chartTop + chartH - curH;

      if (!effectiveDoc && rc && curH > 4) {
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
        ctx.fillStyle = bar.highlight ? accentColor : effectiveDoc ? '#334155' : '#CBD5E1';
        drawRoundedRect(ctx, bx, by, barW, curH, 6);
        ctx.fill();

        if (!effectiveDoc) {
          ctx.strokeStyle = '#18181B';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }

      const displayedNum = Math.round(val * stagger);
      ctx.font = `700 ${isVertical ? 20 : 18}px "JetBrains Mono", monospace`;
      ctx.fillStyle = bar.highlight ? accentColor : inkPrimary;
      ctx.textAlign = 'center';
      ctx.fillText(`${displayedNum}${unit}`, bx + barW / 2, by - 10);

      ctx.font = `600 ${isVertical ? 14 : 14}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
      ctx.fillStyle = inkMuted;
      const lblLines = wrapTextLines(ctx, bar.label, Math.max(barW + 12, 86)).slice(0, 2);
      lblLines.forEach((lblLine, lIdx) => {
        ctx.fillText(lblLine, bx + barW / 2, chartTop + chartH + 22 + lIdx * 17);
      });
      ctx.textAlign = 'left';

      if (!effectiveDoc && stagger > 0.05 && stagger < 0.95) {
        activePenTip = { x: bx + barW / 2, y: by };
      }
    });
    ctx.restore();

    if (bullets.length > 0) {
      const bx = isVertical ? padX : padX + chartW + 38;
      const by = isVertical ? chartTop + chartH + 66 : chartTop + 20;
      const bw = isVertical ? contentWidth : width - bx - padX;
      drawStaggeredBullets(
        ctx,
        bullets,
        bx,
        by,
        bw,
        stageBottom - 16,
        progress,
        effectiveDoc,
        inkPrimary,
        accentColor,
        isVertical ? 18 : 18,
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
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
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

      if (!effectiveDoc && rc && span * tlReveal > 4) {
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

      if (!effectiveDoc && tlReveal > 0.05 && tlReveal < 0.96) {
        activePenTip = { x: spineX, y: topSpine + span * tlReveal };
      }

      events.forEach((ev, idx) => {
        const threshold = idx / Math.max(1, events.length);
        const nodeAlpha = easeOutCubic((tlReveal - threshold * 0.7) / 0.3);
        const ny = topSpine + (idx / Math.max(1, events.length - 1)) * (span - 40);

        ctx.save();
        ctx.globalAlpha = nodeAlpha;
        if (!effectiveDoc && rc) {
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

        ctx.font = `700 20px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.fillText(ev.year, spineX + 26, ny - 4);

        ctx.font = `500 20px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, ev.label, contentWidth - 106).slice(0, 2);
        lines.forEach((l, li) => ctx.fillText(l, spineX + 26, ny + 24 + li * 26));
        ctx.restore();
      });
    } else {
      const lineY = stageTop + stageHeight * 0.48;
      const startX = padX + 36;
      const endX = width - padX - 36;
      const span = endX - startX;

      ctx.strokeStyle = effectiveDoc ? 'rgba(255,255,255,0.16)' : 'rgba(24,24,27,0.14)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(startX, lineY);
      ctx.lineTo(endX, lineY);
      ctx.stroke();

      if (!effectiveDoc && rc && span * tlReveal > 4) {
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

      if (!effectiveDoc && tlReveal > 0.05 && tlReveal < 0.96) {
        activePenTip = { x: startX + span * tlReveal, y: lineY };
      }

      events.forEach((ev, idx) => {
        const ratio = events.length === 1 ? 0.5 : idx / (events.length - 1);
        const nx = startX + ratio * span;
        const nodeAlpha = easeOutCubic((tlReveal - ratio * 0.72) / 0.28);
        const above = idx % 2 === 0;

        ctx.save();
        ctx.globalAlpha = nodeAlpha;
        if (!effectiveDoc && rc) {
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
          ctx.arc(nx, lineY, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        ctx.font = `700 20px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.textAlign = 'center';
        ctx.fillText(ev.year, nx, above ? lineY - 26 : lineY + 38);

        ctx.font = `500 16px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, ev.label, 190).slice(0, 3);
        lines.forEach((l, li) => {
          const ly = above ? lineY - 54 - (lines.length - 1 - li) * 21 : lineY + 64 + li * 21;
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
    const verdict = (vData.comparisonVerdict || '').trim();

    const leftEnter = easeOutCubic((progress - 0.06) / 0.24);
    const rightEnter = easeOutCubic((progress - 0.16) / 0.26);

    const colGap = 24;
    const colW = isVertical ? contentWidth : (contentWidth - colGap) / 2;
    const footerReserve = verdict ? (isVertical ? 74 : 68) : 12;
    const availH = stageHeight - footerReserve;
    const maxColH = isVertical ? (availH - 22) / 2 : availH - 16;
    const leftImg = attachedImg;
    const rightImg = secondaryImg;
    const headerThumbW = isVertical ? 82 : 104;
    const headerThumbH = isVertical ? 48 : 58;

    // Measure actual bullet content so comparison boxes hug content proportionally instead of leaving 60% empty void
    const measureColumnHeight = (points: string[], widthPx: number, hasColPhoto: boolean) => {
      ctx.save();
      ctx.font = `500 ${isVertical ? 19 : 19}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
      let h = hasColPhoto ? 94 : 84;
      for (const pt of points) {
        const lines = wrapTextLines(ctx, pt, widthPx - 78).slice(0, 3);
        h += Math.max(1, lines.length) * (isVertical ? 25 : 26) + 20;
      }
      ctx.restore();
      return Math.min(maxColH, Math.max(isVertical ? 230 : 280, h + 16));
    };

    const leftNeedH = measureColumnHeight(leftPts, colW, Boolean(leftImg));
    const rightNeedH = measureColumnHeight(rightPts, colW, Boolean(rightImg));
    const unifiedH = isVertical ? undefined : Math.max(leftNeedH, rightNeedH);
    const leftH = isVertical ? leftNeedH : unifiedH!;
    const rightH = isVertical ? rightNeedH : unifiedH!;
    const totalStackH = isVertical ? leftH + 20 + rightH : leftH;
    const startBlockY = stageTop + Math.max(8, (availH - totalStackH) / 2);

    const drawColumn = (
      x: number,
      y: number,
      w: number,
      h: number,
      title: string,
      points: string[],
      accent: string,
      alpha: number,
      colSeed: number,
      colPhoto: (HTMLImageElement | DecodedRasterImage) | null
    ) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (!effectiveDoc && rc) {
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
        ctx.fillStyle = effectiveDoc ? docPanelBg : '#FFFFFF';
        ctx.strokeStyle = effectiveDoc ? 'rgba(255,255,255,0.14)' : '#18181B';
        ctx.lineWidth = effectiveDoc ? 1.5 : 2;
        drawRoundedRect(ctx, x, y, w, h, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = accent;
        ctx.fillRect(x + 14, y, w - 28, 4);
      }

      if (colPhoto) {
        const thumbX = x + w - headerThumbW - 18;
        const thumbY = y + 14;
        drawCoverImage(ctx, colPhoto, thumbX, thumbY, headerThumbW, headerThumbH, 8, progress, true);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        drawRoundedRect(ctx, thumbX, thumbY, headerThumbW, headerThumbH, 8);
        ctx.stroke();
      }

      ctx.font = `700 ${isVertical ? 22 : 23}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
      ctx.fillStyle = accent;
      let colHeader = title;
      const maxHeaderW = colPhoto ? w - headerThumbW - 56 : w - 48;
      if (ctx.measureText(colHeader).width > maxHeaderW) {
        while (colHeader.length > 2 && ctx.measureText(`${colHeader}…`).width > maxHeaderW) {
          colHeader = colHeader.slice(0, -1);
        }
        colHeader = `${colHeader.trimEnd()}…`;
      }
      ctx.fillText(colHeader, x + 24, y + (colPhoto ? 46 : 40));

      let cursorY = y + (colPhoto ? Math.max(88, headerThumbH + 34) : 72);

      const rowStep = (y + h - cursorY - 12) / Math.max(1, points.length);
      points.forEach((pt, pIdx) => {
        const ptAlpha = easeOutCubic((progress - 0.06 - pIdx * 0.1) / 0.16);
        if (cursorY > y + h - 22) return;
        ctx.save();
        ctx.globalAlpha = alpha * ptAlpha;

        ctx.font = `500 ${isVertical ? 19 : 19}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        const lines = wrapTextLines(ctx, pt, w - 78).slice(0, 3);
        const lineH = isVertical ? 25 : 26;
        const rowBoxH = lines.length * lineH + 12;

        ctx.fillStyle = effectiveDoc ? 'rgba(255,255,255,0.035)' : 'rgba(24,24,27,0.03)';
        drawRoundedRect(ctx, x + 16, cursorY - 20, w - 32, rowBoxH, 8);
        ctx.fill();

        ctx.fillStyle = accent;
        drawRoundedRect(ctx, x + 24, cursorY - 14, 20, 20, 5);
        ctx.fill();
        ctx.font = `700 12px "JetBrains Mono", monospace`;
        ctx.fillStyle = effectiveDoc ? '#13161C' : '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.fillText(String(pIdx + 1), x + 34, cursorY);
        ctx.textAlign = 'left';

        ctx.font = `500 ${isVertical ? 19 : 19}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = inkPrimary;
        lines.forEach((l, li) => {
          ctx.fillText(l, x + 54, cursorY + li * lineH);
        });
        cursorY += Math.max(rowBoxH + 8, Math.min(rowStep, rowBoxH + 16));
        ctx.restore();
      });
      ctx.restore();
    };

    drawColumn(padX, startBlockY, colW, leftH, leftTitle, leftPts, secondaryColor, leftEnter, sceneSeed + 130, leftImg);
    if (isVertical) {
      drawColumn(padX, startBlockY + leftH + 20, colW, rightH, rightTitle, rightPts, accentColor, rightEnter, sceneSeed + 140, rightImg);
    } else {
      drawColumn(padX + colW + colGap, startBlockY, colW, rightH, rightTitle, rightPts, accentColor, rightEnter, sceneSeed + 140, rightImg);
    }

    if (verdict) {
      const vy = startBlockY + totalStackH + 16;
      ctx.save();
      ctx.globalAlpha = easeOutCubic((progress - 0.35) / 0.25);
      ctx.font = `600 ${isVertical ? 15 : 16}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
      const vLines = wrapTextLines(ctx, `Key Takeaway: ${verdict}`, contentWidth - 36).slice(0, 2);
      const boxH = vLines.length > 1 ? 56 : 44;
      ctx.fillStyle = effectiveDoc ? 'rgba(245, 158, 11, 0.12)' : 'rgba(29, 78, 216, 0.08)';
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1.4;
      drawRoundedRect(ctx, padX, vy, contentWidth, boxH, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = inkPrimary;
      vLines.forEach((vl, vi) => {
        ctx.fillText(vl, padX + 18, vy + (vLines.length > 1 ? 22 + vi * 20 : 27));
      });
      ctx.restore();
    }
  } else if (vType === 'india_map') {
    const mapTitle = vData.mapTitle || vData.headline || scene.chapterTitle;
    const highlights = (vData.highlightedStates || []).slice(0, 8);
    const pins = (vData.mapPins || []).slice(0, 6);
    const focusRegion = vData.mapFocusRegion || 'all';

    ctx.save();
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const titleLines = wrapTextLines(ctx, mapTitle, contentWidth).slice(0, 2);
    titleLines.forEach((line, li) => {
      ctx.fillText(line, padX, stageTop + 26 + li * 34);
    });
    const extraOffset = titleLines.length > 1 ? 26 : 0;

    const mapX = padX;
    const mapY = stageTop + 54 + extraOffset;
    const hasSideContent = bullets.length > 0 || highlights.length > 0;
    const mapW = isVertical ? contentWidth : hasSideContent ? contentWidth * 0.52 : contentWidth * 0.72;
    const mapH = (isVertical ? stageHeight * 0.50 : stageHeight - 76) - extraOffset;

    // Frame behind authentic India GeoJSON canvas
    ctx.fillStyle = effectiveDoc ? docPanelBg : '#F4EFE6';
    ctx.strokeStyle = effectiveDoc ? 'rgba(255,255,255,0.14)' : '#18181B';
    ctx.lineWidth = effectiveDoc ? 1.5 : 2;
    drawRoundedRect(ctx, mapX, mapY, mapW, mapH, 12);
    ctx.fill();
    ctx.stroke();

    // Smooth Vox camera zoom toward region or highlighted states
    let targetBounds: { minLon: number; maxLon: number; minLat: number; maxLat: number } = { ...INDIA_BOUNDS };
    const matchedEntries = highlights
      .map((h) => ({ item: h, geo: findIndiaState(h.state) }))
      .filter((x): x is { item: typeof highlights[number]; geo: NonNullable<typeof x.geo> } => Boolean(x.geo));

    if (focusRegion !== 'all') {
      if (focusRegion === 'north') targetBounds = { minLon: 72, maxLon: 86, minLat: 23.5, maxLat: 37.2 };
      else if (focusRegion === 'south') targetBounds = { minLon: 73.5, maxLon: 84.5, minLat: 7.5, maxLat: 20.5 };
      else if (focusRegion === 'west') targetBounds = { minLon: 68, maxLon: 81.5, minLat: 15.5, maxLat: 30.2 };
      else if (focusRegion === 'east') targetBounds = { minLon: 81.5, maxLon: 90, minLat: 17.5, maxLat: 28 };
      else if (focusRegion === 'northeast') targetBounds = { minLon: 87.5, maxLon: 97.5, minLat: 21.5, maxLat: 29.8 };
    } else if (matchedEntries.length >= 1 && matchedEntries.length <= 4) {
      let minLon = 999, maxLon = -999, minLat = 999, maxLat = -999;
      for (const m of matchedEntries) {
        minLon = Math.min(minLon, m.geo.bbox[0]);
        minLat = Math.min(minLat, m.geo.bbox[1]);
        maxLon = Math.max(maxLon, m.geo.bbox[2]);
        maxLat = Math.max(maxLat, m.geo.bbox[3]);
      }
      const padLon = Math.max(4.5, (maxLon - minLon) * 0.45);
      const padLat = Math.max(4.5, (maxLat - minLat) * 0.45);
      targetBounds = {
        minLon: Math.max(INDIA_BOUNDS.minLon, minLon - padLon),
        maxLon: Math.min(INDIA_BOUNDS.maxLon, maxLon + padLon),
        minLat: Math.max(INDIA_BOUNDS.minLat, minLat - padLat),
        maxLat: Math.min(INDIA_BOUNDS.maxLat, maxLat + padLat),
      };
    }

    const zoomEase = easeInOutQuad(clamp01((progress - 0.12) / 0.42));
    const activeBounds = {
      minLon: INDIA_BOUNDS.minLon + (targetBounds.minLon - INDIA_BOUNDS.minLon) * zoomEase,
      maxLon: INDIA_BOUNDS.maxLon + (targetBounds.maxLon - INDIA_BOUNDS.maxLon) * zoomEase,
      minLat: INDIA_BOUNDS.minLat + (targetBounds.minLat - INDIA_BOUNDS.minLat) * zoomEase,
      maxLat: INDIA_BOUNDS.maxLat + (targetBounds.maxLat - INDIA_BOUNDS.maxLat) * zoomEase,
    };

    const colorMap: Record<string, string> = {
      amber: '#F59E0B',
      crimson: '#F43F5E',
      blue: '#38BDF8',
      emerald: '#34D399',
    };

    const hlByStateName = new Map(matchedEntries.map((m) => [m.geo.name, m.item]));
    const innerPad = 14;
    ctx.save();
    drawRoundedRect(ctx, mapX + 2, mapY + 2, mapW - 4, mapH - 4, 10);
    ctx.clip();

    // Base polygons for all 35 Indian States/UTs
    for (const st of INDIA_STATES_GEO) {
      const hl = hlByStateName.get(st.name);
      const hlReveal = hl ? easeOutCubic((progress - 0.18) / 0.35) : 0;
      const fillCol = hl
        ? colorMap[hl.color || 'amber'] || accentColor
        : effectiveDoc
          ? 'rgba(255, 255, 255, 0.08)'
          : '#E5DEC9';
      const strokeCol = hl
        ? '#FFFFFF'
        : effectiveDoc
          ? 'rgba(255, 255, 255, 0.25)'
          : 'rgba(24, 24, 27, 0.35)';

      ctx.beginPath();
      for (const ring of st.rings) {
        ring.forEach(([lon, lat], pIdx) => {
          const pt = projectIndiaLonLat(
            lon,
            lat,
            mapX + innerPad,
            mapY + innerPad,
            mapW - innerPad * 2,
            mapH - innerPad * 2,
            activeBounds
          );
          if (pIdx === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });
        ctx.closePath();
      }
      ctx.save();
      if (hl) {
        ctx.globalAlpha = 0.25 + 0.68 * hlReveal;
      }
      ctx.fillStyle = fillCol;
      ctx.fill();
      ctx.lineWidth = hl ? 1.8 : 0.85;
      ctx.strokeStyle = strokeCol;
      ctx.stroke();
      ctx.restore();
    }

    // Floating value badges & geo pins with collision avoidance so labels never overlap
    const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
    const findNonOverlappingPos = (desiredX: number, desiredY: number, bw: number, bh: number) => {
      const minX = mapX + 8;
      const maxX = Math.max(minX, mapX + mapW - bw - 8);
      const minY = mapY + 8;
      const maxY = Math.max(minY, mapY + mapH - bh - 8);
      const offsets = [
        [0, 0],
        [0, -26],
        [0, 26],
        [-36, 0],
        [36, 0],
        [-28, -26],
        [28, 26],
        [0, -50],
        [0, 50],
      ];
      for (const [ox, oy] of offsets) {
        const cx = Math.max(minX, Math.min(maxX, desiredX + ox));
        const cy = Math.max(minY, Math.min(maxY, desiredY + oy));
        const collides = placedBoxes.some(
          (b) => cx < b.x + b.w + 4 && cx + bw + 4 > b.x && cy < b.y + b.h + 3 && cy + bh + 3 > b.y
        );
        if (!collides) return { x: cx, y: cy };
      }
      return {
        x: Math.max(minX, Math.min(maxX, desiredX)),
        y: Math.max(minY, Math.min(maxY, desiredY)),
      };
    };

    matchedEntries.forEach((m, idx) => {
      const badgeReveal = easeOutBack((progress - 0.32 - idx * 0.06) / 0.22);
      if (badgeReveal <= 0.02) return;
      const pt = projectIndiaLonLat(
        m.geo.center[0],
        m.geo.center[1],
        mapX + innerPad,
        mapY + innerPad,
        mapW - innerPad * 2,
        mapH - innerPad * 2,
        activeBounds
      );
      const shortName = m.geo.name.replace(' and ', ' & ').slice(0, 12);
      const label = m.item.value ? `${shortName}: ${m.item.value}` : shortName;
      ctx.save();
      ctx.globalAlpha = clamp01(badgeReveal);
      ctx.font = `700 11px "JetBrains Mono", monospace`;
      const tw = ctx.measureText(label).width;
      const bw = tw + 14;
      const bh = 21;
      const pos = findNonOverlappingPos(pt.x - bw / 2, pt.y - bh / 2, bw, bh);
      placedBoxes.push({ x: pos.x, y: pos.y, w: bw, h: bh });
      ctx.fillStyle = 'rgba(15, 18, 26, 0.90)';
      ctx.strokeStyle = colorMap[m.item.color || 'amber'] || accentColor;
      ctx.lineWidth = 1.4;
      drawRoundedRect(ctx, pos.x, pos.y, bw, bh, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(label, pos.x + 7, pos.y + 14);
      ctx.restore();
    });

    // Optional animated Geo pins
    pins.forEach((pin, pIdx) => {
      const pinPop = easeOutBack((progress - 0.36 - pIdx * 0.08) / 0.22);
      if (pinPop <= 0.02) return;
      const pt = projectIndiaLonLat(
        pin.lon,
        pin.lat,
        mapX + innerPad,
        mapY + innerPad,
        mapW - innerPad * 2,
        mapH - innerPad * 2,
        activeBounds
      );
      ctx.save();
      ctx.globalAlpha = clamp01(pinPop);
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5.5 * clamp01(pinPop), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const pinText = pin.label.slice(0, 18);
      ctx.font = `700 10px "JetBrains Mono", monospace`;
      const pw = ctx.measureText(pinText).width + 12;
      const ph = 18;
      const pinPos = findNonOverlappingPos(pt.x + 9, pt.y - 9, pw, ph);
      placedBoxes.push({ x: pinPos.x, y: pinPos.y, w: pw, h: ph });
      ctx.fillStyle = 'rgba(15, 18, 26, 0.85)';
      drawRoundedRect(ctx, pinPos.x, pinPos.y, pw, ph, 4);
      ctx.fill();
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(pinText, pinPos.x + 6, pinPos.y + 13);
      ctx.restore();
    });

    ctx.restore(); // clip

    // Side / Bottom Data Breakdown Zone (with optional foreground focal photo strip distinct from backdrop)
    const noteX = isVertical ? padX : mapX + mapW + 32;
    let noteY = isVertical ? mapY + mapH + 26 : mapY + 8;
    const noteW = isVertical ? contentWidth : width - noteX - padX;

    if (highlights.length > 0) {
      ctx.font = `600 12px "JetBrains Mono", monospace`;
      let chipX = noteX;
      let chipY = noteY;
      highlights.slice(0, isVertical ? 4 : 6).forEach((hl, idx) => {
        const col = colorMap[hl.color || 'amber'] || accentColor;
        const text = hl.value ? `${hl.state} (${hl.value})` : hl.state;
        const chipW = Math.min(noteW, ctx.measureText(text).width + 26);
        if (chipX + chipW > noteX + noteW) {
          chipX = noteX;
          chipY += 28;
        }
        if (chipY < stageBottom - 36) {
          ctx.fillStyle = effectiveDoc ? 'rgba(255,255,255,0.06)' : 'rgba(24,24,27,0.06)';
          drawRoundedRect(ctx, chipX, chipY, chipW, 22, 6);
          ctx.fill();
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(chipX + 10, chipY + 11, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = inkPrimary;
          ctx.fillText(text, chipX + 20, chipY + 15);
          chipX += chipW + 8;
        }
        void idx;
      });
      noteY = chipY + 34;
    }

    // Compact editorial inset photo(s) beside India Map when attached & space permits
    if (attachedImg && stageBottom - noteY > (isVertical ? 140 : 190)) {
      const stripH = isVertical ? 82 : 104;
      if (secondaryImg) {
        const halfW = (noteW - 10) / 2;
        drawCoverImage(ctx, attachedImg, noteX, noteY, halfW, stripH, 8, progress, true, imgFraming);
        drawCoverImage(ctx, secondaryImg, noteX + halfW + 10, noteY, halfW, stripH, 8, progress, true);
      } else {
        drawCoverImage(ctx, attachedImg, noteX, noteY, noteW, stripH, 8, progress, true, imgFraming);
      }
      noteY += stripH + 22;
    } else {
      noteY += 16;
    }

    if (bullets.length > 0) {
      drawStaggeredBullets(
        ctx,
        bullets,
        noteX,
        noteY,
        noteW,
        stageBottom - 16,
        progress,
        effectiveDoc,
        inkPrimary,
        accentColor,
        isVertical ? 18 : 18,
        rc,
        sceneSeed + 185
      );
    }
    ctx.restore();
  } else if (vType === 'flowchart') {
    const flowTitle = vData.flowTitle || vData.headline || scene.chapterTitle;
    const steps =
      vData.flowSteps && vData.flowSteps.length >= 2
        ? vData.flowSteps.slice(0, 5)
        : (bullets.length > 0 ? bullets : ['Identify Core Cause', 'Policy Shift', 'Real Impact'])
            .slice(0, 4)
            .map((b, i, arr) => ({
              step: b.split(/[:–-]/)[0].trim().slice(0, 36),
              detail: b,
              badge: `Step ${i + 1}`,
              tone: i === arr.length - 1 ? ('accent' as const) : ('neutral' as const),
            }));

    ctx.save();
    ctx.font = `700 ${isVertical ? 28 : 28}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    const fTitleLines = wrapTextLines(ctx, flowTitle, contentWidth).slice(0, 2);
    fTitleLines.forEach((line, li) => {
      ctx.fillText(line, padX, stageTop + 26 + li * 34);
    });
    const titleExtra = fTitleLines.length > 1 ? 26 : 0;

    const flowTop = stageTop + 62 + titleExtra;
    const flowAvailH = stageHeight - 76 - titleExtra;
    const activeNodeIdx = Math.min(
      steps.length - 1,
      Math.floor(clamp01((progress - 0.08) / 0.72) * steps.length)
    );

    const drawArrow = (x1: number, y1: number, x2: number, y2: number, drawT: number) => {
      if (drawT <= 0.02) return;
      const cx = x1 + (x2 - x1) * drawT;
      const cy = y1 + (y2 - y1) * drawT;
      ctx.save();
      ctx.strokeStyle = accentColor;
      ctx.fillStyle = accentColor;
      ctx.lineWidth = 3;
      if (!effectiveDoc && rc) {
        rc.line(x1, y1, cx, cy, { seed: sceneSeed + 201, roughness: 0.9, stroke: accentColor, strokeWidth: 3 });
      } else {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(cx, cy);
        ctx.stroke();
      }
      if (drawT > 0.75) {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = 10;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx - head * Math.cos(ang - 0.45), cy - head * Math.sin(ang - 0.45));
        ctx.lineTo(cx - head * Math.cos(ang + 0.45), cy - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    };

    const drawNodeCard = (
      nx: number,
      ny: number,
      nw: number,
      nh: number,
      st: typeof steps[number],
      idx: number
    ) => {
      const nodeReveal = easeOutBack((progress - 0.06 - idx * 0.14) / 0.2);
      if (nodeReveal <= 0.02) return;
      const isActive = idx === activeNodeIdx;
      const toneColor =
        st.tone === 'alert' ? secondaryColor : st.tone === 'accent' || isActive ? accentColor : inkMuted;

      ctx.save();
      ctx.globalAlpha = clamp01(nodeReveal);
      if (!effectiveDoc && rc) {
        rc.rectangle(nx, ny, nw, nh, {
          seed: sceneSeed + 220 + idx * 11,
          roughness: isActive ? 1.15 : 0.85,
          stroke: isActive ? accentColor : '#18181B',
          strokeWidth: isActive ? 2.4 : 1.7,
          fill: '#FFFFFF',
          fillStyle: 'solid',
        });
      } else {
        ctx.fillStyle = effectiveDoc ? (isActive ? '#242B38' : docPanelBg) : '#FFFFFF';
        ctx.strokeStyle = isActive ? toneColor : effectiveDoc ? 'rgba(255,255,255,0.16)' : '#18181B';
        ctx.lineWidth = isActive ? 2.4 : 1.5;
        drawRoundedRect(ctx, nx, ny, nw, nh, 12);
        ctx.fill();
        ctx.stroke();
      }

      // Badge + Title
      const badgeText = (st.badge || `STEP ${idx + 1}`).toUpperCase();
      ctx.font = `700 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = toneColor;
      ctx.fillText(badgeText, nx + 18, ny + 26);

      ctx.font = `700 ${isVertical ? 21 : 20}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
      ctx.fillStyle = inkPrimary;
      const sLines = wrapTextLines(ctx, st.step, nw - 36).slice(0, 2);
      sLines.forEach((l, li) => ctx.fillText(l, nx + 18, ny + 54 + li * 25));

      if (st.detail && st.detail !== st.step) {
        ctx.font = `400 ${isVertical ? 16 : 15}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = inkMuted;
        const dLines = wrapTextLines(ctx, st.detail, nw - 36).slice(0, 2);
        const dy = ny + 54 + sLines.length * 25 + 6;
        dLines.forEach((l, li) => {
          if (dy + li * 21 < ny + nh - 10) {
            ctx.fillText(l, nx + 18, dy + li * 21);
          }
        });
      }
      ctx.restore();
    };

    if (isVertical) {
      const gapY = 34;
      const nodeH = Math.min(138, (flowAvailH - gapY * (steps.length - 1)) / steps.length);
      const totalH = steps.length * nodeH + (steps.length - 1) * gapY;
      const sy = flowTop + Math.max(0, (flowAvailH - totalH) / 2);

      steps.forEach((st, idx) => {
        const ny = sy + idx * (nodeH + gapY);
        drawNodeCard(padX, ny, contentWidth, nodeH, st, idx);
        if (idx < steps.length - 1) {
          const arrowT = clamp01((progress - 0.14 - idx * 0.15) / 0.14);
          drawArrow(width / 2, ny + nodeH + 3, width / 2, ny + nodeH + gapY - 3, arrowT);
        }
      });
    } else if (steps.length <= 3) {
      const gapX = 40;
      const nodeW = (contentWidth - gapX * (steps.length - 1)) / steps.length;
      const nodeH = Math.min(230, flowAvailH * 0.56);
      const ny = flowTop + 8;

      steps.forEach((st, idx) => {
        const nx = padX + idx * (nodeW + gapX);
        drawNodeCard(nx, ny, nodeW, nodeH, st, idx);
        if (idx < steps.length - 1) {
          const arrowT = clamp01((progress - 0.14 - idx * 0.15) / 0.14);
          drawArrow(nx + nodeW + 4, ny + nodeH / 2, nx + nodeW + gapX - 4, ny + nodeH / 2, arrowT);
        }
      });

      if (bullets.length > 0 && flowAvailH - nodeH > 120) {
        drawStaggeredBullets(
          ctx,
          bullets.slice(0, 2),
          padX,
          ny + nodeH + 46,
          contentWidth,
          stageBottom - 14,
          progress,
          effectiveDoc,
          inkPrimary,
          accentColor,
          17,
          rc,
          sceneSeed + 250
        );
      }
    } else {
      // 4-5 steps: clean 2-row snake grid
      const cols = Math.ceil(steps.length / 2);
      const gapX = 36;
      const gapY = 44;
      const nodeW = (contentWidth - gapX * (cols - 1)) / cols;
      const nodeH = Math.min(186, (flowAvailH - gapY) / 2);
      const sy = flowTop + Math.max(0, (flowAvailH - (nodeH * 2 + gapY)) / 2);

      steps.forEach((st, idx) => {
        const row = idx < cols ? 0 : 1;
        const col = row === 0 ? idx : idx - cols;
        const nx = padX + col * (nodeW + gapX);
        const ny = sy + row * (nodeH + gapY);
        drawNodeCard(nx, ny, nodeW, nodeH, st, idx);

        if (idx < steps.length - 1) {
          const arrowT = clamp01((progress - 0.14 - idx * 0.13) / 0.12);
          if (idx === cols - 1) {
            // Connect end of row 1 down into row 2 start
            drawArrow(nx + nodeW * 0.5, ny + nodeH + 4, padX + nodeW * 0.5, ny + nodeH + gapY - 4, arrowT);
          } else {
            drawArrow(nx + nodeW + 4, ny + nodeH / 2, nx + nodeW + gapX - 4, ny + nodeH / 2, arrowT);
          }
        }
      });
    }
    ctx.restore();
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

    if (effectiveDoc) {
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
    ctx.strokeStyle = effectiveDoc ? '#18181B' : inkPrimary;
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
    ctx.lineWidth = effectiveDoc ? 4.2 : 3.8;

    for (const stroke of strokes) {
      if (consumed >= drawnBudget) break;
      const pts = stroke.points;
      if (pts.length < 2) continue;

      const available = Math.min(pts.length, drawnBudget - consumed);
      consumed += pts.length;

      ctx.strokeStyle =
        stroke.ink === 'crimson'
          ? effectiveDoc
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

    ctx.font = `700 ${isVertical ? 32 : 34}px "Fraunces", "Noto Serif Devanagari", Georgia, serif`;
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
      effectiveDoc,
      inkPrimary,
      accentColor,
      isVertical ? 19 : 18,
      rc,
      sceneSeed + 160
    );
  }

  // Close deterministic stage transition envelope
  ctx.restore();

  // 4 & 5. Footer Strip: Source Citation / Photo Credit (Right) + Keyword Strip (Left) with Zero Overlap Guarantee
  const fallbackPhotoCredit = hasAnyBackdrop ? (scene.backdropImageCredit || scene.imageCredit || '') : '';
  let sourceDisplay = showSourceTags && scene.sourceCitation
    ? scene.sourceCitation.trim()
    : fallbackPhotoCredit;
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
  if (!effectiveDoc && showHandInWhiteboard && activePenTip) {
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
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
      const maxCaptionTextW = contentWidth - 52;
      let fullChunk = chunkWords.join(' ');
      while (fontSize > 17 && ctx.measureText(fullChunk).width > maxCaptionTextW) {
        fontSize -= 2;
        ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
      }

      const spaceW = ctx.measureText(' ').width;
      const wordWidths = chunkWords.map((w) => ctx.measureText(w).width);
      const totalLineW =
        wordWidths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, chunkWords.length - 1);

      const boxW = Math.min(contentWidth - 16, totalLineW + 46);
      const boxH = isVertical ? 58 : 50;
      const cx = (width - boxW) / 2;
      const capOffY = Math.max(-30, Math.min(30, Number(vData.captionOffsetY) || 0));
      const baseCy = height - (isVertical ? 142 : 74);
      const cy = Math.max(
        stageTop + 24,
        Math.min(height - boxH - 12, baseCy + (capOffY / 30) * (isVertical ? 120 : 62))
      );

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
        ctx.font = `${isCurrent ? 700 : 600} ${fontSize}px "Plus Jakarta Sans", "Noto Sans Devanagari", sans-serif`;
        ctx.fillStyle = isCurrent ? '#F59E0B' : '#FFFFFF';
        ctx.fillText(w, wordX, textY);
        wordX += wordWidths[wi] + spaceW;
      });
      ctx.restore();
    }
  }

  ctx.restore();
}

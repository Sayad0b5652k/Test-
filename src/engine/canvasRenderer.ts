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

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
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
  const zoom = 1 + zoomProgress * 0.06;
  drawW *= zoom;
  drawH *= zoom;
  const dx = x + (w - drawW) / 2;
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
  fontSize = 18
) {
  const items = bullets.filter(Boolean).slice(0, 4);
  if (items.length === 0) return;

  let cy = startY;
  items.forEach((pt, idx) => {
    if (cy > maxBottomY - 22) return;
    const appearStart = 0.14 + idx * 0.17;
    const alpha = easeOutCubic((progress - appearStart) / 0.16);
    if (alpha <= 0.02) return;

    const slideX = (1 - alpha) * 14;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(slideX, 0);

    // Numbered / bullet marker
    if (isDoc) {
      ctx.fillStyle = accentColor;
      drawRoundedRect(ctx, x, cy - fontSize + 3, 22, 22, 4);
      ctx.fill();
      ctx.font = `700 12px "JetBrains Mono", monospace`;
      ctx.fillStyle = '#13161C';
      ctx.textAlign = 'center';
      ctx.fillText(String(idx + 1), x + 11, cy - 1);
      ctx.textAlign = 'left';
    } else {
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + 9, cy - 6, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.arc(x + 9, cy - 6, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = inkPrimary;
    const lines = wrapTextLines(ctx, pt, maxWidth - 34).slice(0, 2);
    lines.forEach((line, li) => {
      if (cy + li * (fontSize + 6) <= maxBottomY) {
        ctx.fillText(line, x + 32, cy + li * (fontSize + 6));
      }
    });

    cy += lines.length * (fontSize + 6) + 14;
    ctx.restore();
  });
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
  const accentColor = isDoc ? '#F59E0B' : '#1D4ED8';
  const secondaryColor = isDoc ? '#38BDF8' : '#DC2626';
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
    grad.addColorStop(0, 'rgba(30, 58, 138, 0.16)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = gridColor;
    for (let x = 24; x < width; x += 34) {
      for (let y = 24; y < height; y += 34) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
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
    const cardH = isVertical ? (hasBullets ? stageHeight * 0.52 : stageHeight * 0.72) : stageHeight - 24;
    const cardY = stageTop + 6;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(cardX + cardW / 2, cardY + cardH / 2);
    ctx.rotate(isDoc ? -0.012 * enter : 0);
    ctx.translate(-(cardX + cardW / 2), -(cardY + cardH / 2));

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

    let textStartY = cardY + 90;
    if (attachedImg) {
      const imgH = Math.min(130, cardH * 0.34);
      drawCoverImage(ctx, attachedImg, cardX + 28, cardY + 68, cardW - 56, imgH, 6, progress);
      textStartY = cardY + 68 + imgH + 34;
    }

    ctx.font = `600 ${isVertical ? 25 : hasBullets ? 24 : 29}px "Fraunces", Georgia, serif`;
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
      const by = isVertical ? cardY + cardH + 32 : stageTop + 24;
      const bw = isVertical ? contentWidth : width - bx - padX;

      ctx.save();
      ctx.globalAlpha = easeOutCubic(progress / 0.2);
      ctx.font = `700 ${isVertical ? 24 : 24}px "Fraunces", Georgia, serif`;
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
        isVertical ? 19 : 18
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
    ctx.fillStyle = isDoc ? '#1C2029' : '#FFFFFF';
    ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.14)' : '#18181B';
    ctx.lineWidth = isDoc ? 1.5 : 2;
    drawRoundedRect(ctx, mediaX, mediaY, mediaW, mediaH, 10);
    ctx.fill();
    ctx.stroke();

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
      isVertical ? 19 : 19
    );
  } else if (vType === 'hook_title') {
    const headline = vData.headline || scene.chapterTitle;
    const subheadline = vData.subheadline || '';
    const statNumber = vData.statNumber;
    const statLabel = vData.statLabel;

    const enter = easeOutCubic(progress / 0.25);
    const slideY = (1 - enter) * 22;

    ctx.save();
    ctx.globalAlpha = enter;
    ctx.translate(0, slideY);

    if (statNumber) {
      const badgeW = isVertical ? contentWidth : Math.min(340, contentWidth * 0.33);
      const badgeH = isVertical ? 130 : 176;
      const bx = padX;
      const by = stageTop + (isVertical ? 8 : stageHeight * 0.08);

      ctx.fillStyle = isDoc ? '#1E2430' : '#FFFFFF';
      ctx.strokeStyle = isDoc ? 'rgba(245, 158, 11, 0.45)' : '#1D4ED8';
      ctx.lineWidth = 2;
      drawRoundedRect(ctx, bx, by, badgeW, badgeH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.font = `700 ${isVertical ? 52 : 60}px "Fraunces", Georgia, serif`;
      ctx.fillStyle = accentColor;
      ctx.fillText(statNumber, bx + 26, by + (isVertical ? 70 : 88));

      if (statLabel) {
        ctx.font = `500 ${isVertical ? 19 : 17}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillStyle = inkMuted;
        const lblLines = wrapTextLines(ctx, statLabel, badgeW - 52).slice(0, 2);
        lblLines.forEach((line, idx) => {
          ctx.fillText(line, bx + 26, by + (isVertical ? 100 : 122) + idx * 22);
        });
      }
    } else if (attachedImg && !isVertical) {
      const imgW = contentWidth * 0.34;
      drawCoverImage(ctx, attachedImg, padX, stageTop + 14, imgW, stageHeight * 0.56, 10, progress);
    }

    const hasLeftCard = Boolean(statNumber) || (Boolean(attachedImg) && !isVertical);
    const textX = hasLeftCard && !isVertical ? padX + contentWidth * 0.34 + 44 : padX;
    const textMaxW = hasLeftCard && !isVertical ? width - textX - padX : contentWidth;
    const textStartY =
      statNumber && isVertical ? stageTop + 178 : stageTop + (isVertical ? 32 : 44);

    ctx.font = `700 ${isVertical ? 42 : 46}px "Fraunces", Georgia, serif`;
    const hLines = wrapTextLines(ctx, headline, textMaxW).slice(0, 3);
    hLines.forEach((line, i) => {
      const lineY = textStartY + i * (isVertical ? 52 : 56);
      if (i === 0) {
        const uw = ctx.measureText(line).width * easeOutCubic((progress - 0.15) / 0.35);
        ctx.fillStyle = isDoc ? 'rgba(245, 158, 11, 0.28)' : 'rgba(29, 78, 216, 0.16)';
        ctx.fillRect(textX, lineY - 12, uw, 16);
        if (!isDoc && drawPhase > 0.05 && drawPhase < 0.55) {
          activePenTip = { x: textX + uw, y: lineY };
        }
      }
      ctx.fillStyle = inkPrimary;
      ctx.fillText(line, textX, lineY);
    });

    let cursorAfterSub = textStartY + hLines.length * (isVertical ? 52 : 56) + 12;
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
        isVertical ? 19 : 18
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
        isVertical ? 19 : 18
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
    ctx.font = `700 ${isVertical ? 30 : 28}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    ctx.fillText(chartTitle, padX, stageTop + 26);

    const chartTop = stageTop + 68;
    const chartH = isVertical && bullets.length > 0 ? stageHeight * 0.42 : stageHeight - 130;
    const chartW = hasSideNotes ? contentWidth * 0.56 : contentWidth;

    ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.18)' : 'rgba(24,24,27,0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, chartTop + chartH);
    ctx.lineTo(padX + chartW, chartTop + chartH);
    ctx.stroke();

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

      ctx.fillStyle = bar.highlight ? accentColor : isDoc ? '#334155' : '#CBD5E1';
      drawRoundedRect(ctx, bx, by, barW, curH, 6);
      ctx.fill();

      if (!isDoc) {
        ctx.strokeStyle = '#18181B';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const displayedNum = Math.round(val * stagger);
      ctx.font = `700 ${isVertical ? 20 : 18}px "JetBrains Mono", monospace`;
      ctx.fillStyle = bar.highlight ? accentColor : inkPrimary;
      ctx.textAlign = 'center';
      ctx.fillText(`${displayedNum}${unit}`, bx + barW / 2, by - 10);

      ctx.font = `600 ${isVertical ? 16 : 15}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = inkMuted;
      const lbl = bar.label.length > 13 ? `${bar.label.slice(0, 11)}…` : bar.label;
      ctx.fillText(lbl, bx + barW / 2, chartTop + chartH + 26);
      ctx.textAlign = 'left';

      if (!isDoc && stagger > 0.05 && stagger < 0.95) {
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
        isDoc,
        inkPrimary,
        accentColor,
        isVertical ? 18 : 18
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
    ctx.font = `700 ${isVertical ? 30 : 28}px "Fraunces", Georgia, serif`;
    ctx.fillStyle = inkPrimary;
    ctx.fillText(tlTitle, padX, stageTop + 26);

    if (isVertical) {
      const spineX = padX + 42;
      const topSpine = stageTop + 78;
      const botSpine = stageTop + stageHeight - 38;
      const span = botSpine - topSpine;

      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(spineX, topSpine);
      ctx.lineTo(spineX, topSpine + span * tlReveal);
      ctx.stroke();

      if (!isDoc && tlReveal > 0.05 && tlReveal < 0.96) {
        activePenTip = { x: spineX, y: topSpine + span * tlReveal };
      }

      events.forEach((ev, idx) => {
        const threshold = idx / Math.max(1, events.length);
        const nodeAlpha = easeOutCubic((tlReveal - threshold * 0.7) / 0.3);
        const ny = topSpine + (idx / Math.max(1, events.length - 1)) * (span - 40);

        ctx.save();
        ctx.globalAlpha = nodeAlpha;
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(spineX, ny, 10, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = `700 20px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.fillText(ev.year, spineX + 26, ny - 4);

        ctx.font = `500 20px "Plus Jakarta Sans", sans-serif`;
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

      ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.16)' : 'rgba(24,24,27,0.14)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(startX, lineY);
      ctx.lineTo(endX, lineY);
      ctx.stroke();

      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(startX, lineY);
      ctx.lineTo(startX + span * tlReveal, lineY);
      ctx.stroke();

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
        ctx.fillStyle = bg;
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(nx, lineY, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.font = `700 20px "JetBrains Mono", monospace`;
        ctx.fillStyle = accentColor;
        ctx.textAlign = 'center';
        ctx.fillText(ev.year, nx, above ? lineY - 26 : lineY + 38);

        ctx.font = `500 16px "Plus Jakarta Sans", sans-serif`;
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

    const leftEnter = easeOutCubic((progress - 0.06) / 0.24);
    const rightEnter = easeOutCubic((progress - 0.18) / 0.26);

    const colGap = 24;
    const colW = isVertical ? contentWidth : (contentWidth - colGap) / 2;
    const colH = isVertical ? (stageHeight - 40) / 2 : stageHeight - 28;

    const drawColumn = (
      x: number,
      y: number,
      w: number,
      h: number,
      title: string,
      points: string[],
      accent: string,
      alpha: number
    ) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = isDoc ? '#1C2029' : '#FFFFFF';
      ctx.strokeStyle = isDoc ? 'rgba(255,255,255,0.12)' : '#18181B';
      ctx.lineWidth = isDoc ? 1.5 : 2;
      drawRoundedRect(ctx, x, y, w, h, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.fillRect(x, y, w, 4);

      ctx.font = `700 ${isVertical ? 23 : 22}px "Fraunces", Georgia, serif`;
      ctx.fillStyle = accent;
      ctx.fillText(title, x + 24, y + 42);

      let cursorY = y + 80;
      points.forEach((pt, pIdx) => {
        const ptAlpha = easeOutCubic((progress - 0.18 - pIdx * 0.14) / 0.18);
        ctx.save();
        ctx.globalAlpha = alpha * ptAlpha;
        ctx.fillStyle = accent;
        ctx.font = `600 ${isVertical ? 19 : 18}px "Plus Jakarta Sans", sans-serif`;
        ctx.fillText('•', x + 24, cursorY);
        ctx.fillStyle = inkPrimary;
        const lines = wrapTextLines(ctx, pt, w - 68).slice(0, 2);
        lines.forEach((l) => {
          ctx.fillText(l, x + 44, cursorY);
          cursorY += isVertical ? 25 : 24;
        });
        cursorY += 12;
        ctx.restore();
      });
      ctx.restore();
    };

    drawColumn(padX, stageTop + 8, colW, colH, leftTitle, leftPts, secondaryColor, leftEnter);
    if (isVertical) {
      drawColumn(padX, stageTop + colH + 26, colW, colH, rightTitle, rightPts, accentColor, rightEnter);
    } else {
      drawColumn(padX + colW + colGap, stageTop + 8, colW, colH, rightTitle, rightPts, accentColor, rightEnter);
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
    }

    const totalPoints = strokes.reduce((acc, s) => acc + s.points.length, 0);
    const drawnBudget = Math.floor(totalPoints * easeInOutQuad(clamp01((progress - 0.08) / 0.58)));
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
      isVertical ? 19 : 18
    );
  }

  // 4. Keyword Strip
  if (vType !== 'vector_sketch' && scene.onScreenKeywords && scene.onScreenKeywords.length > 0) {
    const kwY = stageBottom + 16;
    ctx.save();
    ctx.font = `600 ${isVertical ? 15 : 14}px "JetBrains Mono", monospace`;
    let cursorX = padX;
    scene.onScreenKeywords.slice(0, 3).forEach((kw, i) => {
      const kwAlpha = easeOutCubic((progress - 0.25 - i * 0.12) / 0.2);
      ctx.globalAlpha = kwAlpha;
      const text = i > 0 ? `·   ${kw}` : kw;
      if (cursorX + ctx.measureText(text).width < width - padX - 180) {
        ctx.fillStyle = i === 0 ? accentColor : inkMuted;
        ctx.fillText(text, cursorX, kwY);
        cursorX += ctx.measureText(text).width + 18;
      }
    });
    ctx.restore();
  }

  // 5. Source Citation Footer
  if (showSourceTags && scene.sourceCitation) {
    ctx.save();
    ctx.globalAlpha = easeOutCubic((progress - 0.12) / 0.2) * 0.85;
    ctx.font = `500 ${isVertical ? 14 : 13}px "JetBrains Mono", monospace`;
    ctx.fillStyle = inkMuted;
    ctx.textAlign = 'right';
    ctx.fillText(scene.sourceCitation, width - padX, stageBottom + 16);
    ctx.textAlign = 'left';
    ctx.restore();
  }

  // 6. Real Pen-Tracking Hand in Whiteboard Mode
  if (!isDoc && showHandInWhiteboard && activePenTip) {
    drawPenHand(ctx, activePenTip.x, activePenTip.y, 0.95);
  }

  // 7. Kinetic Subtitles Layer (Locked lower-third safe zone — zero overlap with stage)
  if (showCaptions && scene.narration) {
    const words = scene.narration.trim().split(/\s+/).filter(Boolean);
    const chunkSize = isVertical ? 5 : 8;
    const chunks: string[] = [];
    for (let i = 0; i < words.length; i += chunkSize) {
      chunks.push(words.slice(i, i + chunkSize).join(' '));
    }
    if (chunks.length > 0) {
      const activeIdx = Math.min(chunks.length - 1, Math.floor(progress * chunks.length));
      const activeChunk = chunks[activeIdx];

      ctx.save();
      ctx.font = `600 ${isVertical ? 25 : 23}px "Plus Jakarta Sans", sans-serif`;
      const textW = Math.min(contentWidth - 36, ctx.measureText(activeChunk).width);
      const boxW = textW + 44;
      const boxH = isVertical ? 58 : 50;
      const cx = (width - boxW) / 2;
      const cy = height - (isVertical ? 142 : 74);

      ctx.fillStyle = isDoc ? 'rgba(15, 17, 23, 0.88)' : 'rgba(24, 24, 27, 0.92)';
      drawRoundedRect(ctx, cx, cy, boxW, boxH, 8);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(activeChunk, width / 2, cy + boxH / 2 + 1, contentWidth - 48);
      ctx.restore();
    }
  }

  ctx.restore();
}

import { getPaperFiberTile, sampleFiberTile } from '../effects/pigment';
import { applyInkKitToPixels, hexToRgb, relativeLuminance, type InkPaperKit } from './inkKit';

export type MockupScene = 'framed-print' | 'riso-wall' | 'zine-spread' | 'vinyl-sleeve';
export type MockupBackdrop = 'plaster' | 'oak' | 'charcoal' | 'concrete';

export interface MockupRenderOptions {
  scene: MockupScene;
  backdrop: MockupBackdrop;
  title: string;
  subtitle: string;
  kit: InkPaperKit | null; // optional ink & paper overlay + swatch chips
  applyKitToArt: boolean;
  width?: number; // preview ~1100, export 2400
  height?: number; // preview ~780, export 1700
}

export const DEFAULT_PREVIEW_WIDTH = 1100;
export const DEFAULT_PREVIEW_HEIGHT = 780;
export const EXPORT_MOCKUP_WIDTH = 2400;
export const EXPORT_MOCKUP_HEIGHT = 1700;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const FONT_SERIF = "'Fraunces', Georgia, 'Times New Roman', serif";
const FONT_SANS = "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_FIBER_TILE_CACHE = 8;
const fiberTileCache = new Map<string, HTMLCanvasElement>();

function getOrCreateFiberTile(
  alpha: number,
  scale: number,
  warmTint: boolean
): HTMLCanvasElement | null {
  const key = `${Math.round(alpha * 100)}|${Math.round(scale * 100)}|${warmTint ? 1 : 0}`;
  const cached = fiberTileCache.get(key);
  if (cached) {
    return cached;
  }

  const tile = document.createElement('canvas');
  tile.width = 160;
  tile.height = 160;
  const tctx = tile.getContext('2d');
  if (!tctx || typeof tctx.createImageData !== 'function') return null;
  const img = tctx.createImageData(160, 160);
  const fiber = getPaperFiberTile();
  const d = img.data;
  for (let y = 0; y < 160; y++) {
    for (let x = 0; x < 160; x++) {
      const f = sampleFiberTile(fiber, x, y, scale);
      const shade = f >= 0 ? (warmTint ? 248 : 255) : warmTint ? 42 : 24;
      const off = (y * 160 + x) * 4;
      d[off] = shade;
      d[off + 1] = warmTint ? Math.max(0, shade - 6) : shade;
      d[off + 2] = warmTint ? Math.max(0, shade - 16) : shade;
      d[off + 3] = Math.min(255, Math.round(Math.abs(f) * alpha * 255));
    }
  }
  tctx.putImageData(img, 0, 0);

  if (fiberTileCache.size >= MAX_FIBER_TILE_CACHE) {
    const oldestKey = fiberTileCache.keys().next().value;
    if (oldestKey !== undefined) {
      fiberTileCache.delete(oldestKey);
    }
  }
  fiberTileCache.set(key, tile);
  return tile;
}

/** Deterministic fiber tile overlay usable inside browsers and safe inside mocked Canvas2D. */
function drawFiberOverlay(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  alpha: number,
  scale = 1,
  warmTint = false
): void {
  if (alpha <= 0.002) return;
  if (typeof document === 'undefined') return;
  try {
    const tile = getOrCreateFiberTile(alpha, scale, warmTint);
    if (!tile) return;
    const pattern = ctx.createPattern(tile, 'repeat');
    if (!pattern) return;
    ctx.save();
    ctx.fillStyle = pattern;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.restore();
  } catch {
    // Gracefully skip texture overlay in restricted canvas mocks.
  }
}

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  backdrop: MockupBackdrop
): void {
  const grad = ctx.createLinearGradient(0, 0, w * 0.72, h);
  if (backdrop === 'plaster') {
    grad.addColorStop(0, '#ebe6dd');
    grad.addColorStop(0.48, '#ded7ca');
    grad.addColorStop(1, '#cbc2b3');
  } else if (backdrop === 'oak') {
    grad.addColorStop(0, '#d8be9b');
    grad.addColorStop(0.5, '#be9b72');
    grad.addColorStop(1, '#8c6946');
  } else if (backdrop === 'charcoal') {
    grad.addColorStop(0, '#2c2d31');
    grad.addColorStop(0.52, '#1f2023');
    grad.addColorStop(1, '#121316');
  } else {
    grad.addColorStop(0, '#c8cac6');
    grad.addColorStop(0.5, '#b1b4af');
    grad.addColorStop(1, '#8d918c');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Architectural surface details
  const rng = seededRand(backdrop.length * 1337 + 42);
  ctx.save();
  if (backdrop === 'oak') {
    const plankCount = 7;
    const plankH = h / plankCount;
    for (let i = 0; i < plankCount; i++) {
      const py = i * plankH;
      // Subtle board-to-board tone variation
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 240, 214, 0.045)' : 'rgba(65, 42, 18, 0.05)';
      ctx.fillRect(0, py, w, plankH);

      // Organic wood grain ribbons
      const grainLines = 22;
      for (let g = 0; g < grainLines; g++) {
        const baseY = py + (g / grainLines) * plankH + (rng() - 0.5) * 4;
        const amp = 2 + rng() * 5;
        const phase = rng() * Math.PI * 2;
        ctx.strokeStyle = rng() > 0.45 ? 'rgba(72, 46, 20, 0.075)' : 'rgba(255, 232, 198, 0.055)';
        ctx.lineWidth = 0.8 + rng() * 1.8;
        ctx.beginPath();
        for (let x = 0; x <= w; x += Math.max(24, w / 28)) {
          const yOff = Math.sin((x / w) * Math.PI * (1.8 + rng() * 0.4) + phase) * amp;
          if (x === 0) ctx.moveTo(x, baseY + yOff);
          else ctx.lineTo(x, baseY + yOff);
        }
        ctx.stroke();
      }

      // Crisp plank seam shadow
      if (i > 0) {
        ctx.fillStyle = 'rgba(46, 29, 12, 0.16)';
        ctx.fillRect(0, py, w, Math.max(1, h * 0.0014));
        ctx.fillStyle = 'rgba(255, 236, 206, 0.08)';
        ctx.fillRect(0, py + Math.max(1, h * 0.0014), w, Math.max(1, h * 0.001));
      }
    }
  } else if (backdrop === 'concrete') {
    // Board-formed architectural concrete shuttering seams
    const seamY = [h * 0.24, h * 0.5, h * 0.76];
    for (const y of seamY) {
      ctx.fillStyle = 'rgba(30, 32, 30, 0.11)';
      ctx.fillRect(0, y, w, Math.max(1, h * 0.0015));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(0, y + Math.max(1, h * 0.0015), w, Math.max(1, h * 0.0012));
    }
    const seamX = [w * 0.28, w * 0.72];
    for (const x of seamX) {
      ctx.fillStyle = 'rgba(30, 32, 30, 0.065)';
      ctx.fillRect(x, 0, Math.max(1, w * 0.001), h);
    }
    // Subtle tie holes
    const holeR = Math.max(2, Math.min(w, h) * 0.0042);
    for (const x of [w * 0.14, w * 0.5, w * 0.86]) {
      for (const y of [h * 0.12, h * 0.88]) {
        ctx.fillStyle = 'rgba(38, 40, 38, 0.22)';
        ctx.beginPath();
        ctx.arc(x, y, holeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (backdrop === 'plaster') {
    // Soft limewash clouds
    for (let i = 0; i < 6; i++) {
      const cx = rng() * w;
      const cy = rng() * h;
      const r = Math.min(w, h) * (0.35 + rng() * 0.35);
      const wash = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      wash.addColorStop(0, i % 2 === 0 ? 'rgba(255, 252, 245, 0.14)' : 'rgba(138, 126, 108, 0.09)');
      wash.addColorStop(1, 'rgba(220, 212, 198, 0)');
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, w, h);
    }
  } else {
    // Charcoal Venetian slate mottling
    for (let i = 0; i < 5; i++) {
      const cx = rng() * w;
      const cy = rng() * h;
      const r = Math.min(w, h) * (0.3 + rng() * 0.4);
      const wash = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      wash.addColorStop(0, 'rgba(255, 255, 255, 0.032)');
      wash.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, w, h);
    }
  }
  ctx.restore();

  // Soft overhead raking gallery spotlight from top-left
  const raking = ctx.createRadialGradient(
    w * 0.28,
    -h * 0.12,
    h * 0.04,
    w * 0.42,
    h * 0.38,
    Math.max(w, h) * 0.92
  );
  if (backdrop === 'charcoal') {
    raking.addColorStop(0, 'rgba(255, 246, 228, 0.14)');
    raking.addColorStop(0.55, 'rgba(255, 246, 228, 0.03)');
    raking.addColorStop(1, 'rgba(0, 0, 0, 0.38)');
  } else {
    raking.addColorStop(0, 'rgba(255, 252, 242, 0.30)');
    raking.addColorStop(0.52, 'rgba(255, 252, 242, 0.03)');
    raking.addColorStop(1, 'rgba(18, 16, 14, 0.22)');
  }
  ctx.fillStyle = raking;
  ctx.fillRect(0, 0, w, h);

  // Subtle surface micro-grain
  const grainAlpha =
    backdrop === 'concrete'
      ? 0.14
      : backdrop === 'plaster'
        ? 0.09
        : backdrop === 'charcoal'
          ? 0.08
          : 0.05;
  drawFiberOverlay(
    ctx,
    { x: 0, y: 0, w, h },
    grainAlpha,
    1.35,
    backdrop === 'plaster' || backdrop === 'oak'
  );
}

/**
 * Prepare artwork canvas, optionally applying the real Kubelka-Munk ink kit simulation.
 * Downscales working buffer cleanly to <=1400px on the longest side so even 2400px exports stay fast.
 */
function prepareArtworkCanvas(
  artCanvas: HTMLCanvasElement,
  kit: InkPaperKit | null,
  applyKitToArt: boolean
): HTMLCanvasElement | null {
  const srcW = artCanvas?.width ?? 0;
  const srcH = artCanvas?.height ?? 0;
  if (srcW <= 0 || srcH <= 0) return null;
  if (!applyKitToArt || !kit || typeof document === 'undefined') {
    return artCanvas;
  }

  try {
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const tw = Math.max(1, Math.round(srcW * scale));
    const th = Math.max(1, Math.round(srcH * scale));
    const work = document.createElement('canvas');
    work.width = tw;
    work.height = th;
    const wctx = work.getContext('2d');
    if (
      !wctx ||
      typeof wctx.getImageData !== 'function' ||
      typeof wctx.putImageData !== 'function'
    ) {
      return artCanvas;
    }
    wctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in wctx) wctx.imageSmoothingQuality = 'high';
    wctx.drawImage(artCanvas, 0, 0, tw, th);
    const pixels = wctx.getImageData(0, 0, tw, th);
    const processed = applyInkKitToPixels(pixels, kit);
    const imgData =
      typeof ImageData === 'function' && processed instanceof ImageData
        ? processed
        : wctx.createImageData(processed.width, processed.height);
    if (!(typeof ImageData === 'function' && processed instanceof ImageData)) {
      imgData.data.set(processed.data);
    }
    wctx.putImageData(imgData, 0, 0);
    return work;
  } catch {
    return artCanvas;
  }
}

function drawArtworkFit(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement | null,
  rect: Rect,
  mode: 'cover' | 'contain' = 'cover',
  fallbackColor = '#252528'
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();

  if (!art || art.width <= 0 || art.height <= 0) {
    ctx.fillStyle = fallbackColor;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.restore();
    return;
  }

  const artRatio = art.width / art.height;
  const boxRatio = rect.w / rect.h;

  if (mode === 'cover') {
    let sx = 0;
    let sy = 0;
    let sw = art.width;
    let sh = art.height;
    if (artRatio > boxRatio) {
      sw = art.height * boxRatio;
      sx = (art.width - sw) / 2;
    } else {
      sh = art.width / boxRatio;
      sy = (art.height - sh) / 2;
    }
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(art, sx, sy, sw, sh, rect.x, rect.y, rect.w, rect.h);
  } else {
    let dw = rect.w;
    let dh = rect.h;
    if (artRatio > boxRatio) {
      dh = rect.w / artRatio;
    } else {
      dw = rect.h * artRatio;
    }
    const dx = rect.x + (rect.w - dw) / 2;
    const dy = rect.y + (rect.h - dh) / 2;
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(art, dx, dy, dw, dh);
  }
  ctx.restore();
}

function drawSwatchRow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  gap: number,
  colors: readonly string[],
  borderColor: string
): void {
  colors.forEach((hex, i) => {
    const sx = x + i * (size + gap);
    ctx.fillStyle = hex;
    ctx.fillRect(sx, y, size, size);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = Math.max(1, size * 0.06);
    ctx.strokeRect(sx, y, size, size);
  });
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  const clean = text.trim();
  if (!clean) return '';
  if (typeof ctx.measureText !== 'function') return clean;
  if (ctx.measureText(clean).width <= maxW) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxW) {
    out = out.slice(0, -1);
  }
  return out + '…';
}

function wrapTitleLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  fontFamily: string,
  startSize: number,
  minSize: number
): { lines: string[]; fontSize: number } {
  const clean = text.trim() || 'Untitled Plate';
  if (typeof ctx.measureText !== 'function') {
    return { lines: [clean], fontSize: startSize };
  }

  // First try fitting on a single line cleanly by gently stepping down font size.
  for (let size = startSize; size >= Math.round(startSize * 0.72); size -= 2) {
    ctx.font = `italic 400 ${size}px ${fontFamily}`;
    if (ctx.measureText(clean).width <= maxW) {
      return { lines: [clean], fontSize: size };
    }
  }

  // Otherwise wrap onto up to 2 balanced lines with slight auto-fit scaling.
  const words = clean.split(/\s+/);
  for (let size = Math.round(startSize * 0.88); size >= minSize; size -= 2) {
    ctx.font = `italic 400 ${size}px ${fontFamily}`;
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (!current || ctx.measureText(candidate).width <= maxW) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    if (lines.length <= 2 && lines.every(line => ctx.measureText(line).width <= maxW)) {
      return { lines, fontSize: size };
    }
  }

  const fallbackSize = minSize;
  ctx.font = `italic 400 ${fallbackSize}px ${fontFamily}`;
  const mid = Math.max(1, Math.floor(words.length / 2));
  if (words.length >= 2) {
    const first = truncateText(ctx, words.slice(0, mid).join(' '), maxW);
    const second = truncateText(ctx, words.slice(mid).join(' '), maxW);
    return { lines: [first, second], fontSize: fallbackSize };
  }
  return { lines: [truncateText(ctx, clean, maxW)], fontSize: fallbackSize };
}

function paletteFor(kit: InkPaperKit | null) {
  return {
    ink: kit?.inkHex ?? '#18181b',
    accent: kit?.accentHex ?? '#d44225',
    paper: kit?.paperHex ?? '#f5f1e8',
    grain: kit?.paperGrain ?? 34,
  };
}

// ── Scene 1: Framed Museum Print ─────────────────────────────────────────────
function renderFramedPrint(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement | null,
  w: number,
  h: number,
  options: MockupRenderOptions
): void {
  const palette = paletteFor(options.kit);
  const useOakFrame = options.backdrop === 'charcoal' || options.backdrop === 'concrete';
  const artAspect = art && art.width > 0 && art.height > 0 ? art.width / art.height : 4 / 3;
  const clampedAspect = Math.max(0.68, Math.min(1.55, artAspect));

  const maxFrameH = h * 0.8;
  const maxFrameW = w * 0.68;
  const matPad = Math.min(w, h) * 0.068;
  const frameThickness = Math.min(w, h) * 0.028;

  // Solve aperture dimensions preserving artwork proportions cleanly inside frame
  let innerW = maxFrameW - (matPad + frameThickness) * 2;
  let innerH = innerW / clampedAspect;
  if (innerH > maxFrameH - (matPad + frameThickness) * 2 - h * 0.02) {
    innerH = maxFrameH - (matPad + frameThickness) * 2 - h * 0.02;
    innerW = innerH * clampedAspect;
  }

  const matW = innerW + matPad * 2;
  const matH = innerH + matPad * 2.15; // subtly deeper weighted bottom archival mat
  const frameW = matW + frameThickness * 2;
  const frameH = matH + frameThickness * 2;
  const frameX = (w - frameW) / 2;
  const frameY = (h - frameH) / 2 - h * 0.008;

  // Multi-layer architectural cast drop shadow toward bottom-right
  ctx.save();
  ctx.shadowColor =
    options.backdrop === 'charcoal' ? 'rgba(0, 0, 0, 0.72)' : 'rgba(20, 18, 14, 0.34)';
  ctx.shadowBlur = Math.min(w, h) * 0.075;
  ctx.shadowOffsetX = Math.min(w, h) * 0.022;
  ctx.shadowOffsetY = Math.min(w, h) * 0.036;
  ctx.fillStyle = useOakFrame ? '#9b7750' : '#1b1b1d';
  ctx.fillRect(frameX, frameY, frameW, frameH);
  ctx.restore();

  // Secondary crisp contact shadow along bottom-right edge
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
  ctx.fillRect(frameX + Math.min(w, h) * 0.008, frameY + Math.min(w, h) * 0.012, frameW, frameH);
  ctx.restore();

  // Frame base moulding (4 mitered trapezoidal bars with directional gallery lighting)
  const frameColors = useOakFrame
    ? {
        top: '#b89469',
        left: '#a68258',
        right: '#85643f',
        bottom: '#745635',
        hi: 'rgba(255,244,220,0.28)',
      }
    : {
        top: '#2b2b2e',
        left: '#232326',
        right: '#151517',
        bottom: '#111113',
        hi: 'rgba(255,255,255,0.14)',
      };

  const x0 = frameX;
  const y0 = frameY;
  const x1 = frameX + frameW;
  const y1 = frameY + frameH;
  const ix0 = frameX + frameThickness;
  const iy0 = frameY + frameThickness;
  const ix1 = ix0 + matW;
  const iy1 = iy0 + matH;

  // Top bar
  ctx.fillStyle = frameColors.top;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y0);
  ctx.lineTo(ix1, iy0);
  ctx.lineTo(ix0, iy0);
  ctx.closePath();
  ctx.fill();

  // Left bar
  ctx.fillStyle = frameColors.left;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(ix0, iy0);
  ctx.lineTo(ix0, iy1);
  ctx.lineTo(x0, y1);
  ctx.closePath();
  ctx.fill();

  // Right bar
  ctx.fillStyle = frameColors.right;
  ctx.beginPath();
  ctx.moveTo(x1, y0);
  ctx.lineTo(x1, y1);
  ctx.lineTo(ix1, iy1);
  ctx.lineTo(ix1, iy0);
  ctx.closePath();
  ctx.fill();

  // Bottom bar
  ctx.fillStyle = frameColors.bottom;
  ctx.beginPath();
  ctx.moveTo(x0, y1);
  ctx.lineTo(ix0, iy1);
  ctx.lineTo(ix1, iy1);
  ctx.lineTo(x1, y1);
  ctx.closePath();
  ctx.fill();

  // Subtle miter hairline seams
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
  ctx.lineWidth = Math.max(0.8, w * 0.0007);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(ix0, iy0);
  ctx.moveTo(x1, y0);
  ctx.lineTo(ix1, iy0);
  ctx.moveTo(x0, y1);
  ctx.lineTo(ix0, iy1);
  ctx.moveTo(x1, y1);
  ctx.lineTo(ix1, iy1);
  ctx.stroke();

  // Specular outer top-left frame bevel highlight
  ctx.strokeStyle = frameColors.hi;
  ctx.lineWidth = Math.max(1, w * 0.0011);
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, y1);
  ctx.lineTo(x0 + 0.5, y0 + 0.5);
  ctx.lineTo(x1, y0 + 0.5);
  ctx.stroke();

  // Archival cotton mat board (tinted gently toward kit paperHex if light)
  const matColor = relativeLuminance(palette.paper) < 0.25 ? '#1b1b1e' : palette.paper;
  const matGrad = ctx.createLinearGradient(ix0, iy0, ix1, iy1);
  matGrad.addColorStop(0, matColor);
  matGrad.addColorStop(1, relativeLuminance(matColor) < 0.25 ? '#121214' : '#e6dfd1');
  ctx.fillStyle = matGrad;
  ctx.fillRect(ix0, iy0, matW, matH);
  drawFiberOverlay(
    ctx,
    { x: ix0, y: iy0, w: matW, h: matH },
    0.045 + (palette.grain / 100) * 0.06,
    1.5,
    true
  );

  // Inner rabbet shadow cast by frame onto mat board
  const rabbetDepth = frameThickness * 0.52;
  const topRabbet = ctx.createLinearGradient(0, iy0, 0, iy0 + rabbetDepth);
  topRabbet.addColorStop(0, 'rgba(0, 0, 0, 0.30)');
  topRabbet.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topRabbet;
  ctx.fillRect(ix0, iy0, matW, rabbetDepth);

  const leftRabbet = ctx.createLinearGradient(ix0, 0, ix0 + rabbetDepth, 0);
  leftRabbet.addColorStop(0, 'rgba(0, 0, 0, 0.22)');
  leftRabbet.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = leftRabbet;
  ctx.fillRect(ix0, iy0, rabbetDepth, matH);

  // Artwork aperture
  const artX = ix0 + matPad;
  const artY = iy0 + matPad;
  const bevel = Math.max(2, Math.min(w, h) * 0.0055);

  // Crisp 45° beveled inner mat board cut
  const isDarkMat = relativeLuminance(matColor) < 0.25;
  ctx.fillStyle = isDarkMat ? 'rgba(0, 0, 0, 0.45)' : 'rgba(92, 82, 68, 0.24)'; // top bevel shadow
  ctx.beginPath();
  ctx.moveTo(artX - bevel, artY - bevel);
  ctx.lineTo(artX + innerW + bevel, artY - bevel);
  ctx.lineTo(artX + innerW, artY);
  ctx.lineTo(artX, artY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = isDarkMat ? 'rgba(0, 0, 0, 0.32)' : 'rgba(92, 82, 68, 0.16)'; // left bevel
  ctx.beginPath();
  ctx.moveTo(artX - bevel, artY - bevel);
  ctx.lineTo(artX, artY);
  ctx.lineTo(artX, artY + innerH);
  ctx.lineTo(artX - bevel, artY + innerH + bevel);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = isDarkMat ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 254, 248, 0.92)'; // bottom highlight
  ctx.beginPath();
  ctx.moveTo(artX - bevel, artY + innerH + bevel);
  ctx.lineTo(artX, artY + innerH);
  ctx.lineTo(artX + innerW, artY + innerH);
  ctx.lineTo(artX + innerW + bevel, artY + innerH + bevel);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = isDarkMat ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 254, 248, 0.78)'; // right highlight
  ctx.beginPath();
  ctx.moveTo(artX + innerW + bevel, artY - bevel);
  ctx.lineTo(artX + innerW + bevel, artY + innerH + bevel);
  ctx.lineTo(artX + innerW, artY + innerH);
  ctx.lineTo(artX + innerW, artY);
  ctx.closePath();
  ctx.fill();

  // Seated artwork
  drawArtworkFit(ctx, art, { x: artX, y: artY, w: innerW, h: innerH }, 'cover', '#1f1f22');

  // Subtle inner edge shadow where artwork sits recessed behind the bevel
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
  ctx.lineWidth = Math.max(1, w * 0.0009);
  ctx.strokeRect(artX, artY, innerW, innerH);

  // Discreet museum plaque caption in lower mat margin
  if (options.title.trim()) {
    const labelColor = isDarkMat ? 'rgba(238, 234, 224, 0.72)' : 'rgba(32, 30, 26, 0.68)';
    const fontSize = Math.max(9, Math.round(matPad * 0.19));
    ctx.save();
    ctx.font = `500 ${fontSize}px ${FONT_MONO}`;
    ctx.fillStyle = labelColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const captionY = artY + innerH + (iy1 - (artY + innerH)) * 0.56;
    ctx.fillText(truncateText(ctx, options.title.toUpperCase(), innerW * 0.72), artX, captionY);
    if (options.kit) {
      const chip = Math.max(6, fontSize * 0.85);
      drawSwatchRow(
        ctx,
        artX + innerW - chip * 2 - chip * 0.45,
        captionY - chip / 2,
        chip,
        chip * 0.45,
        [options.kit.inkHex, options.kit.accentHex],
        isDarkMat ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.16)'
      );
    }
    ctx.restore();
  }

  // Subtle diagonal glass reflection sheen clipped cleanly inside the frame glazing
  ctx.save();
  ctx.beginPath();
  ctx.rect(ix0, iy0, matW, matH);
  ctx.clip();
  const glare = ctx.createLinearGradient(ix0, iy0, ix0 + matW * 0.85, iy0 + matH * 0.65);
  glare.addColorStop(0, 'rgba(255, 255, 255, 0)');
  glare.addColorStop(0.28, 'rgba(255, 255, 255, 0.08)');
  glare.addColorStop(0.36, 'rgba(255, 255, 255, 0.13)');
  glare.addColorStop(0.45, 'rgba(255, 255, 255, 0.025)');
  glare.addColorStop(0.68, 'rgba(255, 255, 255, 0)');
  glare.addColorStop(0.75, 'rgba(255, 255, 255, 0.045)');
  glare.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glare;
  ctx.fillRect(ix0, iy0, matW, matH);
  ctx.restore();
}

// ── Scene 2: Risograph Cotton Rag Wall Poster ────────────────────────────────
function renderRisoWall(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement | null,
  w: number,
  h: number,
  options: MockupRenderOptions
): void {
  const palette = paletteFor(options.kit);
  const paperIsDark = relativeLuminance(palette.paper) < 0.25;
  const posterH = h * 0.84;
  const posterW = Math.min(w * 0.56, posterH * 0.74);
  const px = (w - posterW) / 2;
  const py = (h - posterH) / 2;
  const marginX = posterW * 0.085;
  const marginTop = posterH * 0.07;
  const footerH = posterH * 0.16;

  // Soft lifted bottom-corner curl shadows behind poster sheet
  ctx.save();
  ctx.fillStyle = options.backdrop === 'charcoal' ? 'rgba(0,0,0,0.62)' : 'rgba(22, 18, 12, 0.24)';
  ctx.shadowColor = options.backdrop === 'charcoal' ? 'rgba(0,0,0,0.68)' : 'rgba(22, 18, 12, 0.28)';
  ctx.shadowBlur = Math.min(w, h) * 0.055;
  ctx.shadowOffsetX = Math.min(w, h) * 0.008;
  ctx.shadowOffsetY = Math.min(w, h) * 0.022;
  ctx.beginPath();
  ctx.moveTo(px + posterW * 0.015, py + posterH * 0.01);
  ctx.lineTo(px + posterW * 0.985, py + posterH * 0.01);
  ctx.lineTo(px + posterW * 0.996, py + posterH * 0.995);
  ctx.quadraticCurveTo(
    px + posterW * 0.5,
    py + posterH * 0.975,
    px + posterW * 0.004,
    py + posterH * 0.995
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Heavyweight cotton rag paper sheet
  const paperGrad = ctx.createLinearGradient(px, py, px + posterW, py + posterH);
  paperGrad.addColorStop(0, palette.paper);
  paperGrad.addColorStop(1, paperIsDark ? '#0e0e10' : rgba(palette.paper, 0.96));
  ctx.fillStyle = paperGrad;
  ctx.fillRect(px, py, posterW, posterH);

  // Subtle top paper sheen and deckle edge definition
  ctx.strokeStyle = paperIsDark ? 'rgba(255,255,255,0.08)' : 'rgba(80, 68, 52, 0.14)';
  ctx.lineWidth = Math.max(1, w * 0.0009);
  ctx.strokeRect(px + 0.5, py + 0.5, posterW - 1, posterH - 1);

  // Printed artwork area
  const artRect: Rect = {
    x: px + marginX,
    y: py + marginTop,
    w: posterW - marginX * 2,
    h: posterH - marginTop - footerH,
  };
  drawArtworkFit(ctx, art, artRect, 'cover', palette.ink);

  // Thin press registration rule framing the image block
  ctx.strokeStyle = paperIsDark ? 'rgba(245,235,212,0.18)' : rgba(palette.ink, 0.14);
  ctx.lineWidth = Math.max(0.75, w * 0.0006);
  ctx.strokeRect(artRect.x, artRect.y, artRect.w, artRect.h);

  // Lower margin colophon: title, subtitle, and crisp ink swatch chips
  const textPrimary = paperIsDark ? palette.accent : palette.ink;
  const textMuted = paperIsDark ? 'rgba(245, 235, 212, 0.62)' : rgba(palette.ink, 0.58);
  const footTop = artRect.y + artRect.h;
  const titleSize = Math.max(12, Math.round(posterW * 0.044));
  const subSize = Math.max(8, Math.round(posterW * 0.022));

  ctx.save();
  ctx.fillStyle = textPrimary;
  ctx.font = `italic 500 ${titleSize}px ${FONT_SERIF}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(
    truncateText(ctx, options.title || 'Untitled Study', artRect.w * 0.66),
    artRect.x,
    footTop + footerH * 0.24
  );

  ctx.fillStyle = textMuted;
  ctx.font = `400 ${subSize}px ${FONT_MONO}`;
  const sub =
    options.subtitle ||
    (options.kit ? `${options.kit.name} · 2-Color Print` : 'Archival Cotton Rag');
  ctx.fillText(
    truncateText(ctx, sub.toUpperCase(), artRect.w * 0.66),
    artRect.x,
    footTop + footerH * 0.58
  );

  // Right-aligned live ink-kit swatches + hex readout
  const chipSize = Math.max(10, posterW * 0.036);
  const chipGap = chipSize * 0.32;
  const swatches = [palette.ink, palette.accent, palette.paper];
  const rowW = swatches.length * chipSize + (swatches.length - 1) * chipGap;
  drawSwatchRow(
    ctx,
    artRect.x + artRect.w - rowW,
    footTop + footerH * 0.28,
    chipSize,
    chipGap,
    swatches,
    paperIsDark ? 'rgba(255,255,255,0.28)' : 'rgba(24,24,26,0.18)'
  );
  ctx.fillStyle = textMuted;
  ctx.textAlign = 'right';
  ctx.font = `400 ${Math.max(7, Math.round(subSize * 0.88))}px ${FONT_MONO}`;
  ctx.fillText(
    `${palette.ink.toUpperCase()} / ${palette.accent.toUpperCase()}`,
    artRect.x + artRect.w,
    footTop + footerH * 0.62
  );
  ctx.restore();

  // Tactile continuous cotton fiber grain overlay across paper + ink
  drawFiberOverlay(
    ctx,
    { x: px, y: py, w: posterW, h: posterH },
    0.06 + (palette.grain / 100) * 0.14,
    1.15,
    !paperIsDark
  );

  // Minimal archival matte-brass gallery push pins along upper margin
  const pinY = py + marginTop * 0.48;
  const pinR = Math.max(3, posterW * 0.011);
  for (const pinX of [px + marginX * 0.58, px + posterW - marginX * 0.58]) {
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.arc(pinX + pinR * 0.45, pinY + pinR * 0.55, pinR, 0, Math.PI * 2);
    ctx.fill();

    const pinGrad = ctx.createRadialGradient(
      pinX - pinR * 0.3,
      pinY - pinR * 0.3,
      pinR * 0.1,
      pinX,
      pinY,
      pinR
    );
    pinGrad.addColorStop(0, '#f3dfa5');
    pinGrad.addColorStop(0.55, '#b89448');
    pinGrad.addColorStop(1, '#5f4820');
    ctx.fillStyle = pinGrad;
    ctx.beginPath();
    ctx.arc(pinX, pinY, pinR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

// ── Scene 3: Open Saddle-Stitched Art Zine Spread ────────────────────────────
function renderZineSpread(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement | null,
  w: number,
  h: number,
  options: MockupRenderOptions
): void {
  const palette = paletteFor(options.kit);
  const paperIsDark = relativeLuminance(palette.paper) < 0.25;
  const spreadH = h * 0.7;
  const spreadW = Math.min(w * 0.84, spreadH * 1.48);
  const pageW = spreadW / 2;
  const sx = (w - spreadW) / 2;
  const sy = (h - spreadH) / 2;
  const stackStep = Math.max(2, spreadW * 0.0045);

  // Tabletop cast shadow
  ctx.save();
  ctx.shadowColor = options.backdrop === 'charcoal' ? 'rgba(0,0,0,0.75)' : 'rgba(20, 16, 12, 0.36)';
  ctx.shadowBlur = Math.min(w, h) * 0.068;
  ctx.shadowOffsetX = Math.min(w, h) * 0.014;
  ctx.shadowOffsetY = Math.min(w, h) * 0.032;
  ctx.fillStyle = palette.paper;
  ctx.fillRect(sx - stackStep * 3, sy, spreadW + stackStep * 6, spreadH + stackStep * 2.2);
  ctx.restore();

  // Multi-page stepped paper stack edges (left & right + bottom lip)
  const sliceColors = paperIsDark
    ? ['#232327', '#1a1a1d', '#141416']
    : ['#dfd8c8', '#eae3d5', '#f3eee2'];
  for (let i = 0; i < 3; i++) {
    const off = (3 - i) * stackStep;
    ctx.fillStyle = sliceColors[i];
    ctx.fillRect(sx - off, sy + off * 0.45, spreadW + off * 2, spreadH + off * 0.65);
    ctx.strokeStyle = 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sx - off, sy + off * 0.45, spreadW + off * 2, spreadH + off * 0.65);
  }

  // Left & Right open pages
  ctx.fillStyle = palette.paper;
  ctx.fillRect(sx, sy, spreadW, spreadH);

  // Left-page Swiss editorial colophon
  const pad = pageW * 0.14;
  const lx = sx + pad;
  const ly = sy + pad;
  const colW = pageW - pad * 2;
  const textPrimary = paperIsDark ? palette.accent : palette.ink;
  const textBody = paperIsDark ? '#ede4d2' : rgba(palette.ink, 0.86);
  const textMuted = paperIsDark ? 'rgba(237, 228, 210, 0.56)' : rgba(palette.ink, 0.54);

  ctx.save();
  // Hairline header & edition mark
  ctx.fillStyle = textMuted;
  ctx.font = `500 ${Math.max(8, Math.round(pageW * 0.024))}px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('EDITION 01 / 50', lx, ly);
  ctx.textAlign = 'right';
  ctx.fillText('IMHAX PRESS', lx + colW, ly);

  const ruleY = ly + Math.max(14, pageW * 0.048);
  ctx.strokeStyle = paperIsDark ? 'rgba(245,235,212,0.2)' : rgba(palette.ink, 0.18);
  ctx.lineWidth = Math.max(1, w * 0.0008);
  ctx.beginPath();
  ctx.moveTo(lx, ruleY);
  ctx.lineTo(lx + colW, ruleY);
  ctx.stroke();

  // Monumental quiet serif title (auto-fit / 2-line wrap so standard titles never clip)
  const baseTitleSize = Math.max(18, Math.round(pageW * 0.088));
  const minTitleSize = Math.max(14, Math.round(pageW * 0.056));
  const { lines: titleLines, fontSize: titleSize } = wrapTitleLines(
    ctx,
    options.title || 'Untitled Plate',
    colW,
    FONT_SERIF,
    baseTitleSize,
    minTitleSize
  );
  const titleTopY = ruleY + pad * 0.56;
  const lineHeight = titleSize * 1.12;
  ctx.fillStyle = textPrimary;
  ctx.font = `italic 400 ${titleSize}px ${FONT_SERIF}`;
  ctx.textAlign = 'left';
  titleLines.forEach((line, idx) => {
    ctx.fillText(line, lx, titleTopY + idx * lineHeight);
  });

  // Subtitle
  const subSize = Math.max(10, Math.round(pageW * 0.032));
  ctx.fillStyle = textBody;
  ctx.font = `400 ${subSize}px ${FONT_SANS}`;
  const subText =
    options.subtitle ||
    (options.kit ? `Printed in ${options.kit.name}` : 'Archival pigment study on cotton stock.');
  ctx.fillText(
    truncateText(ctx, subText, colW),
    lx,
    titleTopY + titleLines.length * lineHeight + titleSize * 0.34
  );

  // Live ink-kit swatch squares near lower left margin
  const swatchSize = Math.max(14, pageW * 0.072);
  const swatchGap = swatchSize * 0.34;
  const swatchY = sy + spreadH - pad - swatchSize - Math.max(20, pageW * 0.068);
  drawSwatchRow(
    ctx,
    lx,
    swatchY,
    swatchSize,
    swatchGap,
    [palette.ink, palette.accent, palette.paper],
    paperIsDark ? 'rgba(255,255,255,0.25)' : 'rgba(20,20,22,0.16)'
  );

  // Spec footer metadata
  const metaSize = Math.max(7, Math.round(pageW * 0.02));
  ctx.fillStyle = textMuted;
  ctx.font = `400 ${metaSize}px ${FONT_MONO}`;
  const kitLabel = options.kit ? options.kit.name.toUpperCase() : 'STUDIO DEFAULT';
  ctx.fillText(
    `${kitLabel}  ·  ${palette.ink.toUpperCase()} / ${palette.accent.toUpperCase()}`,
    lx,
    swatchY + swatchSize + metaSize * 0.9
  );
  ctx.fillText('02', lx, sy + spreadH - pad * 0.58);
  ctx.restore();

  // Right-hand full-bleed / generous framed plate
  const rPad = pageW * 0.068;
  const rightRect: Rect = {
    x: sx + pageW + rPad * 0.65,
    y: sy + rPad,
    w: pageW - rPad * 1.65,
    h: spreadH - rPad * 2,
  };
  drawArtworkFit(ctx, art, rightRect, 'cover', palette.ink);

  // Page number on right bottom corner
  ctx.save();
  ctx.fillStyle = textMuted;
  ctx.font = `400 ${Math.max(7, Math.round(pageW * 0.02))}px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText('03', sx + spreadW - rPad, sy + spreadH - pad * 0.58);
  ctx.restore();

  // Continuous fiber texture across both pages
  drawFiberOverlay(
    ctx,
    { x: sx, y: sy, w: spreadW, h: spreadH },
    0.045 + (palette.grain / 100) * 0.09,
    1.3,
    !paperIsDark
  );

  // Realistic curved center spine gutter crease shadow
  const gutterW = pageW * 0.16;
  const center = sx + pageW;
  const gutter = ctx.createLinearGradient(center - gutterW, 0, center + gutterW, 0);
  gutter.addColorStop(0, 'rgba(0, 0, 0, 0)');
  gutter.addColorStop(0.36, 'rgba(0, 0, 0, 0.08)');
  gutter.addColorStop(0.47, 'rgba(0, 0, 0, 0.28)');
  gutter.addColorStop(0.5, 'rgba(0, 0, 0, 0.42)');
  gutter.addColorStop(0.53, 'rgba(0, 0, 0, 0.24)');
  gutter.addColorStop(0.66, 'rgba(255, 255, 255, 0.09)');
  gutter.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gutter;
  ctx.fillRect(center - gutterW, sy, gutterW * 2, spreadH);

  // Subtle saddle-stitch metal staples at 25% & 75% down the spine
  ctx.fillStyle = 'rgba(210, 212, 216, 0.72)';
  const stapleW = Math.max(2, w * 0.0022);
  const stapleH = Math.max(12, spreadH * 0.036);
  ctx.fillRect(center - stapleW / 2, sy + spreadH * 0.24, stapleW, stapleH);
  ctx.fillRect(center - stapleW / 2, sy + spreadH * 0.72, stapleW, stapleH);
}

// ── Scene 4: 12" Vinyl LP Sleeve & Disc ──────────────────────────────────────
function renderVinylSleeve(
  ctx: CanvasRenderingContext2D,
  art: HTMLCanvasElement | null,
  w: number,
  h: number,
  options: MockupRenderOptions
): void {
  const palette = paletteFor(options.kit);
  const sleeveSize = Math.min(h * 0.76, w * 0.5);
  const vinylRadius = sleeveSize * 0.482;
  const peekRatio = 0.35; // vinyl disc peeks out 35% to the right
  const totalWidth = sleeveSize + vinylRadius * 2 * peekRatio;
  const sleeveX = (w - totalWidth) / 2;
  const sleeveY = (h - sleeveSize) / 2;
  const vinylCx = sleeveX + sleeveSize - vinylRadius * (1 - peekRatio * 2);
  const vinylCy = sleeveY + sleeveSize / 2;

  // Vinyl disc cast shadow on studio surface
  ctx.save();
  ctx.shadowColor = options.backdrop === 'charcoal' ? 'rgba(0,0,0,0.78)' : 'rgba(16, 14, 12, 0.36)';
  ctx.shadowBlur = Math.min(w, h) * 0.06;
  ctx.shadowOffsetX = Math.min(w, h) * 0.02;
  ctx.shadowOffsetY = Math.min(w, h) * 0.03;
  ctx.fillStyle = '#0f0f11';
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Matte black vinyl disc base
  const discGrad = ctx.createRadialGradient(
    vinylCx,
    vinylCy,
    vinylRadius * 0.12,
    vinylCx,
    vinylCy,
    vinylRadius
  );
  discGrad.addColorStop(0, '#18181b');
  discGrad.addColorStop(0.55, '#111114');
  discGrad.addColorStop(0.95, '#0b0b0d');
  discGrad.addColorStop(1, '#2a2a2e');
  ctx.fillStyle = discGrad;
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylRadius, 0, Math.PI * 2);
  ctx.fill();

  // Concentric fine micro-grooves
  ctx.save();
  const grooveStart = vinylRadius * 0.39;
  const grooveEnd = vinylRadius * 0.965;
  const step = Math.max(2, vinylRadius * 0.0115);
  for (let r = grooveStart; r < grooveEnd; r += step) {
    // subtle track gap banding
    const isTrackGap =
      Math.abs(r - vinylRadius * 0.56) < step * 0.8 ||
      Math.abs(r - vinylRadius * 0.77) < step * 0.8;
    ctx.strokeStyle = isTrackGap ? 'rgba(0, 0, 0, 0.65)' : 'rgba(255, 255, 255, 0.065)';
    ctx.lineWidth = isTrackGap ? Math.max(1.5, step * 0.7) : Math.max(0.6, step * 0.25);
    ctx.beginPath();
    ctx.arc(vinylCx, vinylCy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Realistic anisotropic twin radial specular light bows across grooves
  ctx.save();
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylRadius * 0.985, 0, Math.PI * 2);
  ctx.clip();
  for (const angle of [-Math.PI * 0.22, Math.PI * 0.78]) {
    ctx.save();
    ctx.translate(vinylCx, vinylCy);
    ctx.rotate(angle);
    const wedge = ctx.createLinearGradient(
      -vinylRadius * 0.22,
      -vinylRadius,
      vinylRadius * 0.22,
      -vinylRadius
    );
    wedge.addColorStop(0, 'rgba(255, 255, 255, 0)');
    wedge.addColorStop(0.5, 'rgba(255, 255, 255, 0.16)');
    wedge.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = wedge;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, vinylRadius, -Math.PI * 0.64, -Math.PI * 0.36);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // Custom center record label tinted with kit accentHex
  const labelR = vinylRadius * 0.335;
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, labelR, 0, Math.PI * 2);
  ctx.fill();

  const labelInk = relativeLuminance(palette.accent) > 0.45 ? '#18181b' : '#f7f3eb';
  ctx.strokeStyle = labelInk;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = Math.max(1, vinylRadius * 0.004);
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, labelR * 0.88, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Label typography
  const lblTitle = Math.max(8, Math.round(labelR * 0.19));
  ctx.fillStyle = labelInk;
  ctx.font = `italic 500 ${lblTitle}px ${FONT_SERIF}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    truncateText(ctx, options.title || 'Side A', labelR * 1.48),
    vinylCx,
    vinylCy - labelR * 0.34
  );

  const lblMeta = Math.max(6, Math.round(labelR * 0.105));
  ctx.font = `500 ${lblMeta}px ${FONT_MONO}`;
  ctx.globalAlpha = 0.8;
  ctx.fillText('33⅓ RPM · STEREO', vinylCx, vinylCy + labelR * 0.42);
  ctx.globalAlpha = 1;

  // Crisp spindle hole
  ctx.fillStyle = options.backdrop === 'charcoal' ? '#141518' : '#2d2925';
  ctx.beginPath();
  ctx.arc(vinylCx, vinylCy, vinylRadius * 0.025, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // LP Sleeve cast shadow overlapping left half of vinyl
  ctx.save();
  ctx.shadowColor = options.backdrop === 'charcoal' ? 'rgba(0,0,0,0.82)' : 'rgba(12, 10, 8, 0.44)';
  ctx.shadowBlur = Math.min(w, h) * 0.062;
  ctx.shadowOffsetX = Math.min(w, h) * 0.022;
  ctx.shadowOffsetY = Math.min(w, h) * 0.028;
  ctx.fillStyle = '#1d1d20';
  traceRoundRect(ctx, sleeveX, sleeveY, sleeveSize, sleeveSize, sleeveSize * 0.006);
  ctx.fill();
  ctx.restore();

  // Square 12" matte cardboard sleeve cover art
  ctx.save();
  traceRoundRect(ctx, sleeveX, sleeveY, sleeveSize, sleeveSize, sleeveSize * 0.006);
  ctx.clip();
  drawArtworkFit(
    ctx,
    art,
    { x: sleeveX, y: sleeveY, w: sleeveSize, h: sleeveSize },
    'cover',
    palette.ink
  );

  // Subtle circular record-ring emboss impression on matte cardboard
  const embossGrad = ctx.createRadialGradient(
    sleeveX + sleeveSize * 0.5,
    sleeveY + sleeveSize * 0.5,
    sleeveSize * 0.42,
    sleeveX + sleeveSize * 0.5,
    sleeveY + sleeveSize * 0.5,
    sleeveSize * 0.5
  );
  embossGrad.addColorStop(0, 'rgba(255,255,255,0)');
  embossGrad.addColorStop(0.56, 'rgba(255,255,255,0.085)');
  embossGrad.addColorStop(0.68, 'rgba(0,0,0,0.11)');
  embossGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = embossGrad;
  ctx.fillRect(sleeveX, sleeveY, sleeveSize, sleeveSize);

  // Crisp left-edge spine crease highlight & shadow
  const spineW = sleeveSize * 0.036;
  const spineGrad = ctx.createLinearGradient(sleeveX, 0, sleeveX + spineW, 0);
  spineGrad.addColorStop(0, 'rgba(255,255,255,0.22)');
  spineGrad.addColorStop(0.42, 'rgba(255,255,255,0.03)');
  spineGrad.addColorStop(0.75, 'rgba(0,0,0,0.18)');
  spineGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spineGrad;
  ctx.fillRect(sleeveX, sleeveY, spineW, sleeveSize);

  // Subtle sleeve right-edge shadow lip where disc slides out
  const lipGrad = ctx.createLinearGradient(
    sleeveX + sleeveSize - sleeveSize * 0.02,
    0,
    sleeveX + sleeveSize,
    0
  );
  lipGrad.addColorStop(0, 'rgba(0,0,0,0)');
  lipGrad.addColorStop(1, 'rgba(0,0,0,0.26)');
  ctx.fillStyle = lipGrad;
  ctx.fillRect(sleeveX + sleeveSize - sleeveSize * 0.02, sleeveY, sleeveSize * 0.02, sleeveSize);

  // Cardboard micro-grain matte finish
  drawFiberOverlay(
    ctx,
    { x: sleeveX, y: sleeveY, w: sleeveSize, h: sleeveSize },
    0.04 + (palette.grain / 100) * 0.075,
    1.25,
    false
  );
  ctx.restore();

  // Whisper-thin cardboard outer edge bevel
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = Math.max(1, w * 0.0009);
  traceRoundRect(
    ctx,
    sleeveX + 0.5,
    sleeveY + 0.5,
    sleeveSize - 1,
    sleeveSize - 1,
    sleeveSize * 0.006
  );
  ctx.stroke();
}

/**
 * Render the finished artwork mounted inside one of 4 gallery-grade physical scenes.
 */
export function renderMockupScene(
  ctx: CanvasRenderingContext2D,
  artCanvas: HTMLCanvasElement,
  options: MockupRenderOptions
): void {
  const width = Math.max(1, Math.round(options.width ?? DEFAULT_PREVIEW_WIDTH));
  const height = Math.max(1, Math.round(options.height ?? DEFAULT_PREVIEW_HEIGHT));

  if (ctx.canvas && (ctx.canvas.width !== width || ctx.canvas.height !== height)) {
    ctx.canvas.width = width;
    ctx.canvas.height = height;
  }

  ctx.save();
  drawBackdrop(ctx, width, height, options.backdrop);
  const preparedArt = prepareArtworkCanvas(artCanvas, options.kit, options.applyKitToArt);

  switch (options.scene) {
    case 'framed-print':
      renderFramedPrint(ctx, preparedArt, width, height, options);
      break;
    case 'riso-wall':
      renderRisoWall(ctx, preparedArt, width, height, options);
      break;
    case 'zine-spread':
      renderZineSpread(ctx, preparedArt, width, height, options);
      break;
    case 'vinyl-sleeve':
      renderVinylSleeve(ctx, preparedArt, width, height, options);
      break;
  }
  ctx.restore();
}

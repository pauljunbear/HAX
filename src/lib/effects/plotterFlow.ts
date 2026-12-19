import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { getPaperFiberTile, sampleFiberTile, type RGB } from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

export interface PlotterPalette {
  name: string;
  ink: RGB;
  paper: RGB;
  accent?: RGB;
  photoColor?: boolean;
}

export const PLOTTER_MODE_NAMES = [
  'Contour Flow',
  'Single-Line Spiral',
  'Cross-Hatch Pen',
  'Silk Waves',
] as const;

export const PLOTTER_PALETTES: readonly PlotterPalette[] = [
  { name: 'Technical Ink', ink: [18, 22, 28], paper: [248, 246, 240], accent: [195, 52, 42] },
  { name: 'Architect Blue', ink: [236, 244, 255], paper: [18, 56, 112], accent: [140, 200, 255] },
  { name: 'Sepia Quill', ink: [64, 38, 22], paper: [245, 236, 214], accent: [148, 72, 34] },
  { name: 'Chalk on Slate', ink: [236, 236, 232], paper: [28, 32, 36], accent: [180, 194, 204] },
  {
    name: 'Photo Strokes',
    ink: [26, 26, 30],
    paper: [247, 243, 234],
    accent: [100, 100, 110],
    photoColor: true,
  },
];

export const PLOTTER_FLOW_EFFECT: EffectConfig = {
  label: 'Plotter Flow',
  category: 'Texture',
  settings: [
    {
      id: 'mode',
      label: 'Mode (0=Contour Flow, 1=Single-Line Spiral, 2=Cross-Hatch Pen, 3=Silk Waves)',
      min: 0,
      max: PLOTTER_MODE_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Pen plotter path strategy following image contours, spiral, hatching, or waves',
    },
    {
      id: 'palette',
      label:
        'Palette (0=Technical Ink, 1=Architect Blue, 2=Sepia Quill, 3=Chalk on Slate, 4=Photo Strokes)',
      min: 0,
      max: PLOTTER_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Pen ink and archival paper stock combination',
    },
    {
      id: 'density',
      label: 'Line Density',
      min: 20,
      max: 100,
      defaultValue: 62,
      step: 1,
      description: 'Spacing and tonal coverage of plotted strokes',
    },
    {
      id: 'lineWeight',
      label: 'Pen Weight',
      min: 0.5,
      max: 3.5,
      defaultValue: 1.2,
      step: 0.1,
      description: 'Physical nib width of the plotted lines',
    },
    {
      id: 'smoothness',
      label: 'Flow Smoothness',
      min: 0,
      max: 100,
      defaultValue: 65,
      step: 1,
      description: 'Smoothing passes applied along traced streamlines',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed controlling streamline placement',
    },
  ],
};

export interface PlotterFlowSettings {
  mode?: number;
  palette?: number;
  density?: number;
  lineWeight?: number;
  smoothness?: number;
  seed?: number;
}

interface PlotterPolyline {
  /** Flat array [x0, y0, x1, y1, ...] */
  points: number[];
  weight: number;
  color: RGB;
  alpha: number;
}

interface PlotterScene {
  width: number;
  height: number;
  paper: RGB;
  isDarkPaper: boolean;
  polylines: PlotterPolyline[];
}

function paperIsDark(paper: RGB): boolean {
  return paper[0] * 0.299 + paper[1] * 0.587 + paper[2] * 0.114 < 128;
}

function sampleAvgPhotoRgb(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  pts: number[]
): RGB {
  const n = pts.length >> 1;
  if (n === 0) return [30, 30, 34];
  const stride = Math.max(1, Math.floor(n / 12));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < n; i += stride) {
    const x = Math.max(0, Math.min(width - 1, Math.round(pts[i * 2])));
    const y = Math.max(0, Math.min(height - 1, Math.round(pts[i * 2 + 1])));
    const off = (y * width + x) * 4;
    r += data[off];
    g += data[off + 1];
    b += data[off + 2];
    count++;
  }
  return count > 0
    ? [clampByteRound(r / count), clampByteRound(g / count), clampByteRound(b / count)]
    : [30, 30, 34];
}

function smoothPolyline(pts: number[], passes: number): number[] {
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const n = cur.length >> 1;
    if (n < 3) break;
    const next = new Array<number>(cur.length);
    next[0] = cur[0];
    next[1] = cur[1];
    for (let i = 1; i < n - 1; i++) {
      const k = i * 2;
      next[k] = cur[k - 2] * 0.22 + cur[k] * 0.56 + cur[k + 2] * 0.22;
      next[k + 1] = cur[k - 1] * 0.22 + cur[k + 1] * 0.56 + cur[k + 3] * 0.22;
    }
    next[cur.length - 2] = cur[cur.length - 2];
    next[cur.length - 1] = cur[cur.length - 1];
    cur = next;
  }
  return cur;
}

class OccupancyGrid {
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  private buckets: number[][];
  private xs: number[] = [];
  private ys: number[] = [];

  constructor(width: number, height: number, sep: number) {
    this.cellSize = Math.max(1.5, sep);
    this.cols = Math.max(1, Math.ceil(width / this.cellSize));
    this.rows = Math.max(1, Math.ceil(height / this.cellSize));
    this.buckets = Array.from({ length: this.cols * this.rows }, () => []);
  }

  isFree(x: number, y: number, minDist: number): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const md2 = minDist * minDist;
    for (let dy = -1; dy <= 1; dy++) {
      const ry = cy + dy;
      if (ry < 0 || ry >= this.rows) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const rx = cx + dx;
        if (rx < 0 || rx >= this.cols) continue;
        const b = this.buckets[ry * this.cols + rx];
        for (let i = 0; i < b.length; i++) {
          const idx = b[i];
          const px = x - this.xs[idx];
          const py = y - this.ys[idx];
          if (px * px + py * py < md2) return false;
        }
      }
    }
    return true;
  }

  add(x: number, y: number): void {
    const idx = this.xs.length;
    this.xs.push(x);
    this.ys.push(y);
    const cx = Math.max(0, Math.min(this.cols - 1, Math.floor(x / this.cellSize)));
    const cy = Math.max(0, Math.min(this.rows - 1, Math.floor(y / this.cellSize)));
    this.buckets[cy * this.cols + cx].push(idx);
  }
}

function sampleTensorDir(
  tensor: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  perpendicular: boolean
): [number, number, number] {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const o = (iy * width + ix) * 4;
  const tx = tensor[o];
  const ty = tensor[o + 1];
  const coh = tensor[o + 2];
  return perpendicular ? [-ty, tx, coh] : [tx, ty, coh];
}

function generateStreamlinePass(
  width: number,
  height: number,
  luma: Float32Array,
  tensor: Float32Array,
  data: Uint8ClampedArray,
  sep: number,
  maxToneThreshold: number,
  weight: number,
  smoothPasses: number,
  ink: RGB,
  photoColor: boolean,
  isDarkPaper: boolean,
  rng: () => number,
  perpendicular: boolean,
  diagMix: number
): PlotterPolyline[] {
  const grid = new OccupancyGrid(width, height, sep);
  const dTest = sep * 0.62;
  const stepLen = Math.max(1.5, Math.min(4.0, sep * 0.45));
  const maxSteps = Math.max(
    24,
    Math.min(110, Math.round(Math.hypot(width, height) / (stepLen * 3.5)))
  );
  const polylines: PlotterPolyline[] = [];

  // Build seed candidates ordered on a jittered grid, keeping darker (or brighter on dark paper) spots first
  const seedStep = Math.max(2.5, sep * 1.15);
  const seeds: { x: number; y: number; priority: number }[] = [];
  for (let y = seedStep * 0.5; y < height - 1; y += seedStep) {
    for (let x = seedStep * 0.5; x < width - 1; x += seedStep) {
      const sx = Math.max(0, Math.min(width - 1, x + (rng() - 0.5) * seedStep * 0.8));
      const sy = Math.max(0, Math.min(height - 1, y + (rng() - 0.5) * seedStep * 0.8));
      const idx = Math.round(sy) * width + Math.round(sx);
      const lum = Math.sqrt(clamp01(luma[idx]));
      const tone = isDarkPaper ? lum : 1 - lum;
      const grad = tensor[idx * 4 + 3];
      if (tone + grad * 0.25 < 1 - maxToneThreshold) continue;
      seeds.push({ x: sx, y: sy, priority: tone + grad * 0.45 });
    }
  }
  seeds.sort((a, b) => b.priority - a.priority);

  const traceHalf = (sx: number, sy: number, initDx: number, initDy: number, outPts: number[]) => {
    let x = sx;
    let y = sy;
    let pdx = initDx;
    let pdy = initDy;

    for (let s = 0; s < maxSteps; s++) {
      // RK2 midpoint along flow vector
      const [fx1, fy1, coh1] = sampleTensorDir(tensor, width, height, x, y, perpendicular);
      let d1x = fx1;
      let d1y = fy1;
      if (diagMix > 0) {
        const bx = 0.70710678;
        const by = 0.70710678;
        d1x = d1x * (1 - diagMix) + bx * diagMix;
        d1y = d1y * (1 - diagMix) + by * diagMix;
        const n1 = Math.hypot(d1x, d1y) || 1;
        d1x /= n1;
        d1y /= n1;
      } else if (coh1 < 0.12) {
        // Gentle structured drift in flat zones so strokes stay cohesive instead of jittery
        const bias = perpendicular ? [0, 1] : [1, 0];
        d1x = d1x * 0.45 + bias[0] * 0.55;
        d1y = d1y * 0.45 + bias[1] * 0.55;
        const n1 = Math.hypot(d1x, d1y) || 1;
        d1x /= n1;
        d1y /= n1;
      }
      if (d1x * pdx + d1y * pdy < 0) {
        d1x = -d1x;
        d1y = -d1y;
      }

      const mx = x + d1x * stepLen * 0.5;
      const my = y + d1y * stepLen * 0.5;
      if (mx < 0 || mx >= width - 1 || my < 0 || my >= height - 1) break;

      const [fx2, fy2] = sampleTensorDir(tensor, width, height, mx, my, perpendicular);
      let d2x = fx2;
      let d2y = fy2;
      if (diagMix > 0) {
        d2x = d2x * (1 - diagMix) + 0.70710678 * diagMix;
        d2y = d2y * (1 - diagMix) + 0.70710678 * diagMix;
        const n2 = Math.hypot(d2x, d2y) || 1;
        d2x /= n2;
        d2y /= n2;
      }
      if (d2x * d1x + d2y * d1y < 0) {
        d2x = -d2x;
        d2y = -d2y;
      }

      const nx = x + d2x * stepLen;
      const ny = y + d2y * stepLen;
      if (nx < 0 || nx >= width - 1 || ny < 0 || ny >= height - 1) break;

      const idx = Math.round(ny) * width + Math.round(nx);
      const lum = Math.sqrt(clamp01(luma[idx]));
      const tone = isDarkPaper ? lum : 1 - lum;
      const grad = tensor[idx * 4 + 3];
      if (s > 3 && tone + grad * 0.2 < 1 - maxToneThreshold * 1.08) break;
      if (!grid.isFree(nx, ny, dTest)) break;

      outPts.push(nx, ny);
      x = nx;
      y = ny;
      pdx = d2x;
      pdy = d2y;
    }
  };

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];
    if (!grid.isFree(seed.x, seed.y, sep * 0.85)) continue;

    const [fx, fy] = sampleTensorDir(tensor, width, height, seed.x, seed.y, perpendicular);
    let dx = fx;
    let dy = fy;
    if (diagMix > 0) {
      dx = dx * (1 - diagMix) + 0.70710678 * diagMix;
      dy = dy * (1 - diagMix) + 0.70710678 * diagMix;
      const norm = Math.hypot(dx, dy) || 1;
      dx /= norm;
      dy /= norm;
    }

    const fwd: number[] = [];
    const bwd: number[] = [];
    traceHalf(seed.x, seed.y, dx, dy, fwd);
    traceHalf(seed.x, seed.y, -dx, -dy, bwd);

    const totalPts = 1 + (fwd.length >> 1) + (bwd.length >> 1);
    if (totalPts < 4) continue;

    const pts: number[] = [];
    for (let k = bwd.length - 2; k >= 0; k -= 2) {
      pts.push(bwd[k], bwd[k + 1]);
    }
    pts.push(seed.x, seed.y);
    for (let k = 0; k < fwd.length; k += 2) {
      pts.push(fwd[k], fwd[k + 1]);
    }

    // Commit points into occupancy grid so subsequent streamlines space cleanly
    for (let k = 0; k < pts.length; k += 2) {
      grid.add(pts[k], pts[k + 1]);
    }

    const smoothed = smoothPasses > 0 ? smoothPolyline(pts, smoothPasses) : pts;
    const strokeColor = photoColor ? sampleAvgPhotoRgb(data, width, height, smoothed) : ink;
    polylines.push({
      points: smoothed,
      weight,
      color: strokeColor,
      alpha: 0.9,
    });
  }

  return polylines;
}

function generatePlotterScene(
  imageData: KonvaImageData,
  settings: PlotterFlowSettings = {}
): PlotterScene {
  const { width, height, data } = imageData;
  const mode = Math.max(
    0,
    Math.min(PLOTTER_MODE_NAMES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const palIdx = Math.max(
    0,
    Math.min(PLOTTER_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
  );
  const density = Math.max(20, Math.min(100, finite(settings.density, 62)));
  const lineWeight = Math.max(0.5, Math.min(3.5, finite(settings.lineWeight, 1.2)));
  const smoothness = Math.max(0, Math.min(100, finite(settings.smoothness, 65)));
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const pal = PLOTTER_PALETTES[palIdx];
  const isDarkPaper = paperIsDark(pal.paper);
  const atlas = getImageAtlas(imageData);
  const { luma, tensor } = atlas;
  const rng = mulberry32(seed * 6151 + mode * 13337 + 31);
  const diag = Math.hypot(width, height);
  const smoothPasses = Math.round((smoothness / 100) * 3);
  const photoColor = Boolean(pal.photoColor);

  const polylines: PlotterPolyline[] = [];

  if (mode === 0) {
    // Contour Flow: multi-tier Jobard-Lefer streamlines along structure tensor
    const baseSep = Math.max(2.6, diag * (0.0125 - (density - 20) * 0.000105));
    const pass1 = generateStreamlinePass(
      width,
      height,
      luma,
      tensor,
      data,
      baseSep,
      0.92,
      lineWeight,
      smoothPasses,
      pal.ink,
      photoColor,
      isDarkPaper,
      rng,
      false,
      0
    );
    polylines.push(...pass1);
    // Secondary fine shadow contour fill
    if (density >= 40) {
      const pass2 = generateStreamlinePass(
        width,
        height,
        luma,
        tensor,
        data,
        baseSep * 0.68,
        0.48,
        lineWeight * 0.82,
        smoothPasses,
        pal.accent ?? pal.ink,
        photoColor,
        isDarkPaper,
        rng,
        false,
        0
      );
      for (let i = 0; i < pass2.length; i++) {
        pass2[i].alpha = 0.72;
        pass2[i].color = photoColor ? pass2[i].color : pal.ink;
      }
      polylines.push(...pass2);
    }
  } else if (mode === 1) {
    // Single-Line Spiral: continuous Archimedes spiral covering the full frame without clipping
    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR = Math.hypot(cx, cy);
    const ringGap = Math.max(2.4, diag * (0.014 - (density - 20) * 0.000118));
    const totalTurns = maxR / ringGap;
    const pts: number[] = [];
    const maxTheta = totalTurns * Math.PI * 2;
    const startAngle = rng() * Math.PI * 2;
    let theta = 0;
    let phase = rng() * Math.PI * 2;
    // Adapt arcStep so even dense spirals on large frames complete the full radius under budget
    const estArcLen = Math.PI * maxR * totalTurns;
    const minStepForCap = estArcLen / 24000;
    const arcStep = Math.max(ringGap * 0.36, Math.max(1.4, minStepForCap));

    while (theta <= maxTheta) {
      const rBase = (theta / (Math.PI * 2)) * ringGap;
      const a = theta + startAngle;
      const sx = cx + Math.cos(a) * rBase;
      const sy = cy + Math.sin(a) * rBase;
      const ix = Math.max(0, Math.min(width - 1, Math.round(sx)));
      const iy = Math.max(0, Math.min(height - 1, Math.round(sy)));
      const lum = Math.sqrt(clamp01(luma[iy * width + ix]));
      const tone = isDarkPaper ? lum : 1 - lum;
      const freq = 0.25 + tone * 0.85;
      phase += freq;
      const amp = tone * ringGap * 0.46;
      const rMod = rBase + Math.sin(phase) * amp;
      const px = cx + Math.cos(a) * rMod;
      const py = cy + Math.sin(a) * rMod;
      if (px >= -2 && px <= width + 1 && py >= -2 && py <= height + 1) {
        pts.push(Math.max(0, Math.min(width - 1, px)), Math.max(0, Math.min(height - 1, py)));
      }
      theta += arcStep / Math.max(ringGap * 0.7, rBase);
    }
    const finalPts = smoothPasses > 1 ? smoothPolyline(pts, 1) : pts;
    const spiralColor = photoColor ? sampleAvgPhotoRgb(data, width, height, finalPts) : pal.ink;
    polylines.push({
      points: finalPts,
      weight: lineWeight,
      color: spiralColor,
      alpha: 0.94,
    });
  } else if (mode === 2) {
    // Cross-Hatch Pen: tangent + perpendicular + diagonal shadow hatching
    const baseSep = Math.max(3.2, diag * (0.0145 - (density - 20) * 0.000118));
    const p1 = generateStreamlinePass(
      width,
      height,
      luma,
      tensor,
      data,
      baseSep,
      0.82,
      lineWeight,
      smoothPasses,
      pal.ink,
      photoColor,
      isDarkPaper,
      rng,
      false,
      0
    );
    const p2 = generateStreamlinePass(
      width,
      height,
      luma,
      tensor,
      data,
      baseSep * 0.95,
      0.5,
      lineWeight * 0.86,
      smoothPasses,
      pal.ink,
      photoColor,
      isDarkPaper,
      rng,
      true,
      0
    );
    const p3 = generateStreamlinePass(
      width,
      height,
      luma,
      tensor,
      data,
      baseSep * 0.85,
      0.28,
      lineWeight * 0.74,
      smoothPasses,
      pal.accent ?? pal.ink,
      photoColor,
      isDarkPaper,
      rng,
      false,
      0.65
    );
    polylines.push(...p1, ...p2, ...p3);
  } else {
    // Silk Waves: horizontal flowing ribbons displaced by luminance (Joy Division / contour relief)
    const rowCount = Math.max(
      18,
      Math.min(130, Math.round(height / Math.max(3.2, diag * (0.018 - (density - 20) * 0.00015))))
    );
    const spacing = height / (rowCount + 1);
    const xStep = Math.max(1.5, width / Math.min(260, Math.max(90, width * 0.65)));
    const ampScale = spacing * 1.45;
    const smoothLuma = atlas.getBlurredLuma(Math.max(1, Math.round(spacing * 0.45)));

    for (let r = 0; r < rowCount; r++) {
      const yBase = (r + 1) * spacing;
      const pts: number[] = [];
      let totalTone = 0;
      let count = 0;
      for (let x = 0; x <= width - 1; x += xStep) {
        const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
        const iy = Math.max(0, Math.min(height - 1, Math.round(yBase)));
        const lum = Math.sqrt(clamp01(smoothLuma[iy * width + ix]));
        const tone = isDarkPaper ? lum : 1 - lum;
        totalTone += tone;
        count++;
        const wobble = Math.sin(x * 0.045 + r * 0.41 + seed) * 0.14 * tone;
        const py = yBase - (tone + wobble) * ampScale;
        pts.push(x, Math.max(0, Math.min(height - 1, py)));
      }
      const smoothed = smoothPasses > 0 ? smoothPolyline(pts, Math.min(2, smoothPasses)) : pts;
      const avgTone = count > 0 ? totalTone / count : 0.3;
      const strokeColor = photoColor ? sampleAvgPhotoRgb(data, width, height, smoothed) : pal.ink;
      polylines.push({
        points: smoothed,
        weight: lineWeight * (0.72 + avgTone * 0.72),
        color: strokeColor,
        alpha: 0.88,
      });
    }
  }

  return { width, height, paper: pal.paper, isDarkPaper, polylines };
}

function drawCapsuleAA(
  cov: Float32Array,
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfWidth: number,
  alpha: number,
  color: RGB,
  useColorBuf: boolean
): void {
  const pad = halfWidth + 1.0;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));

  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const outer = halfWidth + 0.65;

  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    for (let x = minX; x <= maxX; x++) {
      let t = 0;
      if (len2 > 1e-6) {
        t = ((x - x0) * dx + (y - y0) * dy) / len2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
      }
      const dist = Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
      if (dist >= outer) continue;
      const a = Math.min(1, Math.max(0, outer - dist)) * alpha;
      const idx = row + x;
      if (useColorBuf) {
        const prev = cov[idx];
        const next = prev + a * (1 - prev);
        if (next > 1e-4) {
          const w = a / next;
          rBuf[idx] = rBuf[idx] * (1 - w) + color[0] * w;
          gBuf[idx] = gBuf[idx] * (1 - w) + color[1] * w;
          bBuf[idx] = bBuf[idx] * (1 - w) + color[2] * w;
          cov[idx] = next;
        }
      } else {
        // Ink accumulation over paper
        cov[idx] = cov[idx] + a * (1 - cov[idx]);
      }
    }
  }
}

export function createPlotterFlow(settings: PlotterFlowSettings = {}): KonvaFilterFunction {
  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const mode = Math.max(
      0,
      Math.min(PLOTTER_MODE_NAMES.length - 1, Math.round(finite(settings.mode, 0)))
    );
    const palIdx = Math.max(
      0,
      Math.min(PLOTTER_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
    );
    const pal = PLOTTER_PALETTES[palIdx];
    const scene = generatePlotterScene(imageData, settings);
    const count = width * height;
    const cov = new Float32Array(count);
    const useColorBuf = Boolean(pal.photoColor || (mode === 2 && pal.accent));
    const rBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);
    const gBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);
    const bBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);

    for (let p = 0; p < scene.polylines.length; p++) {
      const line = scene.polylines[p];
      const pts = line.points;
      const halfW = Math.max(0.32, line.weight * 0.5);
      for (let i = 0; i + 3 < pts.length; i += 2) {
        drawCapsuleAA(
          cov,
          rBuf,
          gBuf,
          bBuf,
          width,
          height,
          pts[i],
          pts[i + 1],
          pts[i + 2],
          pts[i + 3],
          halfW,
          line.alpha,
          line.color,
          useColorBuf
        );
      }
    }

    const fiberTile = getPaperFiberTile();
    const pr = scene.paper[0];
    const pg = scene.paper[1];
    const pb = scene.paper[2];
    const ir = pal.ink[0];
    const ig = pal.ink[1];
    const ib = pal.ink[2];

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const off = idx * 4;
        const alpha = data[off + 3];
        if (alpha === 0) continue;

        const fiber = sampleFiberTile(fiberTile, x, y, 0.9);
        const grain = 1 + fiber * (scene.isDarkPaper ? 0.045 : 0.028);
        const bgR = pr * grain;
        const bgG = pg * grain;
        const bgB = pb * grain;
        const c = cov[idx];
        const fgR = useColorBuf && c > 0.001 ? rBuf[idx] : ir;
        const fgG = useColorBuf && c > 0.001 ? gBuf[idx] : ig;
        const fgB = useColorBuf && c > 0.001 ? bBuf[idx] : ib;

        data[off] = clampByteRound(bgR + (fgR - bgR) * c);
        data[off + 1] = clampByteRound(bgG + (fgG - bgG) * c);
        data[off + 2] = clampByteRound(bgB + (fgB - bgB) * c);
        data[off + 3] = alpha;
      }
    }
  };
}

function fmt(v: number): string {
  return (Math.round(v * 10) / 10).toString();
}

function rgbStr(c: RGB): string {
  return `rgb(${clampByteRound(c[0])},${clampByteRound(c[1])},${clampByteRound(c[2])})`;
}

export function buildPlotterSvg(
  imageData: KonvaImageData,
  settings: PlotterFlowSettings = {}
): string {
  const { width, height, data } = imageData;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>';
  }
  const scene = generatePlotterScene(imageData, settings);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}">`,
    `<rect width="${scene.width}" height="${scene.height}" fill="${rgbStr(scene.paper)}"/>`,
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">`,
  ];

  for (let p = 0; p < scene.polylines.length; p++) {
    const line = scene.polylines[p];
    const pts = line.points;
    if (pts.length < 4) continue;
    let d = `M${fmt(pts[0])} ${fmt(pts[1])}`;
    for (let i = 2; i < pts.length; i += 2) {
      d += `L${fmt(pts[i])} ${fmt(pts[i + 1])}`;
    }
    const op = line.alpha < 0.99 ? ` stroke-opacity="${fmt(line.alpha)}"` : '';
    parts.push(
      `<path d="${d}" stroke="${rgbStr(line.color)}" stroke-width="${fmt(line.weight)}"${op}/>`
    );
  }

  parts.push(`</g></svg>`);
  return parts.join('');
}

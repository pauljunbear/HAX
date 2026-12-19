import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { getPaperFiberTile, sampleFiberTile, type RGB } from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

export interface ThreadPalette {
  name: string;
  ink: RGB;
  paper: RGB;
  accent?: RGB;
}

export const THREAD_MODE_NAMES = [
  'Circular Loom',
  'Frame Loom',
  'Op-Art Wave',
  'Radial Moiré',
] as const;

export const THREAD_PALETTES: readonly ThreadPalette[] = [
  // Vivid 2-color duotone thread pairings for dramatic woven portraits & 2-pen plotter export
  { name: 'Charcoal Vermilion', ink: [20, 20, 24], paper: [244, 238, 224], accent: [208, 52, 34] },
  { name: 'Cobalt Amber', ink: [18, 52, 148], paper: [246, 244, 236], accent: [228, 138, 24] },
  { name: 'Crimson Indigo', ink: [176, 24, 38], paper: [247, 241, 228], accent: [34, 42, 118] },
  { name: 'Silver Cyan Noir', ink: [228, 234, 244], paper: [12, 14, 20], accent: [24, 198, 228] },
  { name: 'Gold Magenta Noir', ink: [236, 190, 72], paper: [16, 12, 18], accent: [228, 56, 152] },
];

export const THREAD_LOOM_EFFECT: EffectConfig = {
  label: 'Thread Loom',
  category: 'Special FX',
  settings: [
    {
      id: 'mode',
      label: 'Mode (0=Circular Loom, 1=Frame Loom, 2=Op-Art Wave, 3=Radial Moiré)',
      min: 0,
      max: THREAD_MODE_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Perimeter-pin Radon string art or optical-interference moiré waves',
    },
    {
      id: 'palette',
      label:
        'Palette (0=Charcoal Vermilion, 1=Cobalt Amber, 2=Crimson Indigo, 3=Silver Cyan Noir, 4=Gold Magenta Noir)',
      min: 0,
      max: THREAD_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Two-color duotone thread pigment and linen ground pairing',
    },
    {
      id: 'threads',
      label: 'Thread Count',
      min: 200,
      max: 3000,
      defaultValue: 1400,
      step: 50,
      description: 'Number of woven chords (or wave grating density in Moiré modes)',
    },
    {
      id: 'pins',
      label: 'Perimeter Pins',
      min: 60,
      max: 240,
      defaultValue: 144,
      step: 12,
      description: 'Anchor pins around the loom ring/frame (or contour bands in Moiré)',
    },
    {
      id: 'weight',
      label: 'Thread Opacity',
      min: 10,
      max: 100,
      defaultValue: 42,
      step: 1,
      description: 'Translucent thread layering strength and line thickness',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed for chord tie-breaking and phase offset',
    },
  ],
};

export interface ThreadLoomSettings {
  mode?: number;
  palette?: number;
  threads?: number;
  pins?: number;
  weight?: number;
  seed?: number;
}

interface Chord {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  alpha: number;
  color: RGB;
  layer: 'primary' | 'accent';
}

interface WavePath {
  /** Flat [x0, y0, x1, y1, ...] */
  points: number[];
  /** Optional per-vertex stroke weight for variable-thickness optical contours */
  weights?: number[];
  weight: number;
  alpha: number;
  color: RGB;
}

interface ThreadScene {
  width: number;
  height: number;
  mode: number;
  paper: RGB;
  isDarkPaper: boolean;
  ring?: { cx: number; cy: number; r: number };
  chords: Chord[];
  paths: WavePath[];
}

function paperIsDark(paper: RGB): boolean {
  return paper[0] * 0.299 + paper[1] * 0.587 + paper[2] * 0.114 < 128;
}

function buildPins(
  mode: number,
  width: number,
  height: number,
  count: number
): {
  xs: Float32Array;
  ys: Float32Array;
  sides: Uint8Array;
  ring?: { cx: number; cy: number; r: number };
} {
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const sides = new Uint8Array(count);

  if (mode === 0) {
    // Circular Loom inscribed comfortably inside frame
    const cx = width * 0.5;
    const cy = height * 0.5;
    const r = Math.min(width, height) * 0.46;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      xs[i] = cx + Math.cos(a) * r;
      ys[i] = cy + Math.sin(a) * r;
      sides[i] = 0;
    }
    return { xs, ys, sides, ring: { cx, cy, r } };
  }

  // Frame Loom: evenly spaced around all 4 sides of the rectangular margin (safe for <8px canvases)
  const padX = Math.min(width * 0.25, Math.max(0.5, width * 0.035));
  const padY = Math.min(height * 0.25, Math.max(0.5, height * 0.035));
  const w = Math.max(0.5, width - padX * 2);
  const h = Math.max(0.5, height - padY * 2);
  const perim = 2 * (w + h);
  for (let i = 0; i < count; i++) {
    const d = (i / count) * perim;
    if (d < w) {
      xs[i] = padX + d;
      ys[i] = padY;
      sides[i] = 0;
    } else if (d < w + h) {
      xs[i] = padX + w;
      ys[i] = padY + (d - w);
      sides[i] = 1;
    } else if (d < 2 * w + h) {
      xs[i] = padX + w - (d - w - h);
      ys[i] = padY + h;
      sides[i] = 2;
    } else {
      xs[i] = padX;
      ys[i] = padY + h - (d - 2 * w - h);
      sides[i] = 3;
    }
  }
  return { xs, ys, sides };
}

function generateThreadScene(
  imageData: KonvaImageData,
  settings: ThreadLoomSettings = {}
): ThreadScene {
  const { width, height } = imageData;
  const mode = Math.max(
    0,
    Math.min(THREAD_MODE_NAMES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const palIdx = Math.max(
    0,
    Math.min(THREAD_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
  );
  const threads = Math.max(200, Math.min(3000, Math.round(finite(settings.threads, 1400))));
  const pins = Math.max(60, Math.min(240, Math.round(finite(settings.pins, 144))));
  const weightNorm = clamp01(finite(settings.weight, 42) / 100);
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const pal = THREAD_PALETTES[palIdx];
  const isDarkPaper = paperIsDark(pal.paper);
  const accent: RGB = pal.accent ?? pal.ink;
  const atlas = getImageAtlas(imageData);
  const { luma } = atlas;
  const rng = mulberry32(seed * 8821 + mode * 19301 + 29);

  if (mode === 0 || mode === 1) {
    // 2-Color Duotone Greedy Radon Chord Reconstruction on fast downscaled residual grids:
    // ~82% crisp primary structural shadow threads + ~18% subtle accent mid-shadow highlight threads.
    const { xs, ys, sides, ring } = buildPins(mode, width, height, pins);
    const maxRes = 96;
    const scale = maxRes / Math.max(width, height);
    const resW = Math.max(40, Math.round(width * scale));
    const resH = Math.max(30, Math.round(height * scale));
    const primaryRes = new Float32Array(resW * resH);
    const accentRes = new Float32Array(resW * resH);
    const { tensor } = atlas;

    for (let y = 0; y < resH; y++) {
      const py = Math.min(height - 1, Math.floor(((y + 0.5) * height) / resH));
      for (let x = 0; x < resW; x++) {
        const px = Math.min(width - 1, Math.floor(((x + 0.5) * width) / resW));
        const pIdx = py * width + px;
        const lum = Math.sqrt(clamp01(luma[pIdx]));
        const dark = isDarkPaper ? lum : 1 - lum;
        // Tightened portrait darkness curve so bright areas stay open & facial features carve crisply.
        const boosted = Math.pow(clamp01((dark - 0.08) * 1.25), 1.05);
        primaryRes[y * resW + x] = boosted;
        // Subtle mid-shadow accent residual targets cheekbones, hair/contour edges without flooding highlights.
        const midBand = 1 - Math.abs(dark - 0.52) * 2.4;
        const grad = tensor[pIdx * 4 + 3];
        accentRes[y * resW + x] = clamp01(
          Math.max(0, midBand) * 0.65 + grad * 0.45 + boosted * 0.22
        );
      }
    }

    const rXs = new Float32Array(pins);
    const rYs = new Float32Array(pins);
    for (let i = 0; i < pins; i++) {
      rXs[i] = Math.max(0.5, Math.min(resW - 1.5, xs[i] * (resW / width)));
      rYs[i] = Math.max(0.5, Math.min(resH - 1.5, ys[i] * (resH / height)));
    }

    const minPinGap = Math.max(6, Math.round(pins * 0.08));
    // Stronger residual subtraction & gentler per-chord opacity keep eyes/nose/features razor crisp.
    const subtractPrimary = 0.13 + weightNorm * 0.15;
    const subtractAccent = 0.14 + weightNorm * 0.15;
    const alphaPrimary = 0.16 + weightNorm * 0.18;
    const alphaAccent = 0.12 + weightNorm * 0.14;
    const chords: Chord[] = [];

    // Strict undirected edge dedup across both primary and accent layers prevents any chord
    // from stacking into a dark scar, paired with O(1) recent-pin cooldown for sweeping weaves.
    const usedEdge = new Uint8Array(pins * pins);
    const lastUsed = new Int32Array(pins).fill(-100);
    const candStride = pins > 120 ? 2 : 1;
    const samples = 18;
    const invSamples = 1 / samples;
    const invSampleCount = 1 / (samples + 1);

    const primaryCount = Math.round(threads * 0.82);
    const accentCount = threads - primaryCount;

    const weavePass = (
      count: number,
      residual: Float32Array,
      subtractAmt: number,
      alphaVal: number,
      color: RGB,
      layer: 'primary' | 'accent',
      startPin: number,
      stepOffset: number
    ): number => {
      let curPin = startPin;
      for (let t = 0; t < count; t++) {
        const iter = stepOffset + t;
        const x0 = rXs[curPin];
        const y0 = rYs[curPin];
        const side0 = sides[curPin];
        const rowOff = curPin * pins;
        let bestPin = -1;
        let bestScore = -1e9;
        const startOffset = candStride > 1 ? iter & 1 : 0;

        for (let p = startOffset; p < pins; p += candStride) {
          if (p === curPin || usedEdge[rowOff + p] || iter - lastUsed[p] < 10) continue;
          if (mode === 1 && sides[p] === side0) continue;
          if (mode === 0) {
            const diff = p > curPin ? p - curPin : curPin - p;
            const wrapDiff = diff < pins - diff ? diff : pins - diff;
            if (wrapDiff < minPinGap) continue;
          }

          const x1 = rXs[p];
          const y1 = rYs[p];
          const dx = (x1 - x0) * invSamples;
          const dy = (y1 - y0) * invSamples;

          let sum = 0;
          let sx = x0 + 0.5;
          let sy = y0 + 0.5;
          for (let s = 0; s <= samples; s++) {
            sum += residual[(sy | 0) * resW + (sx | 0)];
            sx += dx;
            sy += dy;
          }
          const score = sum * invSampleCount;
          if (score > bestScore) {
            bestScore = score;
            bestPin = p;
          }
        }

        if (bestPin === -1) break;

        // Subtract ink along winning chord from residual map
        const bx1 = rXs[bestPin];
        const by1 = rYs[bestPin];
        const steps = Math.max(12, Math.ceil(Math.hypot(bx1 - x0, by1 - y0)));
        const invSteps = 1 / steps;
        const ddx = (bx1 - x0) * invSteps;
        const ddy = (by1 - y0) * invSteps;
        let sx = x0 + 0.5;
        let sy = y0 + 0.5;
        for (let s = 0; s <= steps; s++) {
          const idx = (sy | 0) * resW + (sx | 0);
          const nextVal = residual[idx] - subtractAmt;
          residual[idx] = nextVal < -0.15 ? -0.15 : nextVal;
          sx += ddx;
          sy += ddy;
        }

        chords.push({
          x0: xs[curPin],
          y0: ys[curPin],
          x1: xs[bestPin],
          y1: ys[bestPin],
          alpha: alphaVal,
          color,
          layer,
        });

        usedEdge[rowOff + bestPin] = 1;
        usedEdge[bestPin * pins + curPin] = 1;
        lastUsed[curPin] = iter;
        curPin = bestPin;
      }
      return curPin;
    };

    const startPrimary = Math.floor(rng() * pins);
    weavePass(
      primaryCount,
      primaryRes,
      subtractPrimary,
      alphaPrimary,
      pal.ink,
      'primary',
      startPrimary,
      0
    );
    const startAccent =
      (startPrimary + Math.floor(rng() * pins * 0.5) + Math.floor(pins * 0.25)) % pins;
    weavePass(
      accentCount,
      accentRes,
      subtractAccent,
      alphaAccent,
      accent,
      'accent',
      startAccent,
      primaryCount
    );

    return { width, height, mode, paper: pal.paper, isDarkPaper, ring, chords, paths: [] };
  }

  // Optical-Interference Moiré Modes (2 = Op-Art Wave, 3 = Radial Moiré)
  const paths: WavePath[] = [];
  const smoothLuma = atlas.getBlurredLuma(Math.max(1, Math.round(Math.min(width, height) * 0.012)));

  if (mode === 2) {
    // Op-Art Wave: tighter Bridget Riley grating where BOTH wave phase AND stroke thickness
    // respond strongly to photo darkness so faces/silhouettes pop unmistakably.
    const lineCount = Math.max(
      34,
      Math.min(136, Math.round(30 + (pins - 60) * 0.48 + (threads - 200) * 0.018))
    );
    const spacing = height / (lineCount + 1);
    const xStep = Math.max(1.8, width / Math.min(240, Math.max(100, width * 0.55)));
    const phaseOffset = rng() * Math.PI * 2;
    const maxW = Math.max(1.1, spacing * (0.48 + weightNorm * 0.34));
    const minW = Math.max(0.45, spacing * 0.09);
    const amp = spacing * (1.12 + weightNorm * 0.62);

    for (let i = 0; i < lineCount; i++) {
      const yBase = (i + 1) * spacing;
      const refPts: number[] = [];
      const modPts: number[] = [];
      const modWeights: number[] = [];
      for (let x = 0; x <= width - 1; x += xStep) {
        const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
        const iy = Math.max(0, Math.min(height - 1, Math.round(yBase)));
        const lum = Math.sqrt(clamp01(smoothLuma[iy * width + ix]));
        const tone = isDarkPaper ? lum : 1 - lum;
        const carrierY = yBase + Math.sin(x * 0.04 + phaseOffset) * spacing * 0.14;
        refPts.push(x, Math.max(0, Math.min(height - 1, carrierY)));
        const shift =
          Math.sin(x * 0.062 + i * 0.32 + tone * Math.PI * 2.6 + phaseOffset) *
          (0.18 + tone * 0.82) *
          amp *
          0.56;
        modPts.push(x, Math.max(0, Math.min(height - 1, yBase + shift)));
        modWeights.push(minW + Math.pow(tone, 0.92) * (maxW - minW));
      }
      paths.push({ points: refPts, weight: minW * 0.95, alpha: 0.24, color: accent });
      paths.push({
        points: modPts,
        weights: modWeights,
        weight: (minW + maxW) * 0.5,
        alpha: 0.94,
        color: pal.ink,
      });
    }
  } else {
    // Radial Moiré: tighter concentric optical ring families with strong phase + stroke modulation
    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR = Math.hypot(cx, cy) * 1.04;
    const ringCount = Math.max(
      28,
      Math.min(116, Math.round(24 + (pins - 60) * 0.42 + (threads - 200) * 0.015))
    );
    const ringGap = maxR / ringCount;
    const maxW = Math.max(1.1, ringGap * (0.48 + weightNorm * 0.34));
    const minW = Math.max(0.45, ringGap * 0.09);
    const offX = (rng() - 0.5) * width * 0.08;
    const offY = (rng() - 0.5) * height * 0.08;

    for (let rIdx = 1; rIdx <= ringCount; rIdx++) {
      const rBase = rIdx * ringGap;
      const segs = Math.max(40, Math.min(160, Math.round(rBase * 0.52)));
      const refPts: number[] = [];
      const modPts: number[] = [];
      const modWeights: number[] = [];

      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        refPts.push(cx + offX + cosA * rBase, cy + offY + sinA * rBase);

        const ix = Math.max(0, Math.min(width - 1, Math.round(cx + cosA * rBase)));
        const iy = Math.max(0, Math.min(height - 1, Math.round(cy + sinA * rBase)));
        const lum = Math.sqrt(clamp01(smoothLuma[iy * width + ix]));
        const tone = isDarkPaper ? lum : 1 - lum;
        const phaseWave =
          Math.sin(a * 6 + rIdx * 0.36 + tone * Math.PI * 2.1) * (0.15 + tone * 0.35);
        const rMod =
          rBase + ((tone - 0.38) * 1.15 + phaseWave) * ringGap * (0.72 + weightNorm * 0.52);
        modPts.push(cx + cosA * rMod, cy + sinA * rMod);
        modWeights.push(minW + Math.pow(tone, 0.92) * (maxW - minW));
      }
      paths.push({ points: refPts, weight: minW * 0.9, alpha: 0.24, color: accent });
      paths.push({
        points: modPts,
        weights: modWeights,
        weight: (minW + maxW) * 0.5,
        alpha: 0.94,
        color: pal.ink,
      });
    }
  }

  return { width, height, mode, paper: pal.paper, isDarkPaper, chords: [], paths };
}

function drawLineAA(
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfW: number,
  alpha: number,
  color: RGB
): void {
  // Fast Xiaolin-Wu style stepping for thin loom chords (huge speedup over bounding-box SDF)
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.max(Math.abs(dx), Math.abs(dy));
  if (len < 0.5) return;

  if (halfW <= 0.6) {
    const steps = Math.ceil(len);
    const ixStep = dx / steps;
    const iyStep = dy / steps;
    let x = x0;
    let y = y0;
    const cr = color[0];
    const cg = color[1];
    const cb = color[2];
    for (let s = 0; s <= steps; s++) {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      // 2x2 bilinear splat
      if (ix >= 0 && ix < width && iy >= 0 && iy < height) {
        const w = (1 - fx) * (1 - fy) * alpha;
        const idx = iy * width + ix;
        rBuf[idx] += (cr - rBuf[idx]) * w;
        gBuf[idx] += (cg - gBuf[idx]) * w;
        bBuf[idx] += (cb - bBuf[idx]) * w;
      }
      if (ix + 1 >= 0 && ix + 1 < width && iy >= 0 && iy < height) {
        const w = fx * (1 - fy) * alpha;
        const idx = iy * width + ix + 1;
        rBuf[idx] += (cr - rBuf[idx]) * w;
        gBuf[idx] += (cg - gBuf[idx]) * w;
        bBuf[idx] += (cb - bBuf[idx]) * w;
      }
      if (ix >= 0 && ix < width && iy + 1 >= 0 && iy + 1 < height) {
        const w = (1 - fx) * fy * alpha;
        const idx = (iy + 1) * width + ix;
        rBuf[idx] += (cr - rBuf[idx]) * w;
        gBuf[idx] += (cg - gBuf[idx]) * w;
        bBuf[idx] += (cb - bBuf[idx]) * w;
      }
      if (ix + 1 >= 0 && ix + 1 < width && iy + 1 >= 0 && iy + 1 < height) {
        const w = fx * fy * alpha;
        const idx = (iy + 1) * width + ix + 1;
        rBuf[idx] += (cr - rBuf[idx]) * w;
        gBuf[idx] += (cg - gBuf[idx]) * w;
        bBuf[idx] += (cb - bBuf[idx]) * w;
      }
      x += ixStep;
      y += iyStep;
    }
    return;
  }

  // Thick capsule SDF for Moiré waves
  const pad = halfW + 1.0;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));
  const len2 = dx * dx + dy * dy;
  const outer = halfW + 0.65;
  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    for (let x = minX; x <= maxX; x++) {
      let t = ((x - x0) * dx + (y - y0) * dy) / len2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dist = Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy));
      if (dist >= outer) continue;
      const w = Math.min(1, Math.max(0, outer - dist)) * alpha;
      const idx = row + x;
      rBuf[idx] += (color[0] - rBuf[idx]) * w;
      gBuf[idx] += (color[1] - gBuf[idx]) * w;
      bBuf[idx] += (color[2] - bBuf[idx]) * w;
    }
  }
}

export function createThreadLoom(settings: ThreadLoomSettings = {}): KonvaFilterFunction {
  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const scene = generateThreadScene(imageData, settings);
    const count = width * height;
    const rBuf = new Float32Array(count).fill(scene.paper[0]);
    const gBuf = new Float32Array(count).fill(scene.paper[1]);
    const bBuf = new Float32Array(count).fill(scene.paper[2]);

    // Delicate loom perimeter ring hairline for Circular Loom
    if (scene.ring) {
      const { cx, cy, r } = scene.ring;
      const steps = Math.max(120, Math.round(r * 4));
      for (let i = 0; i < steps; i++) {
        const a0 = (i / steps) * Math.PI * 2;
        const a1 = ((i + 1) / steps) * Math.PI * 2;
        drawLineAA(
          rBuf,
          gBuf,
          bBuf,
          width,
          height,
          cx + Math.cos(a0) * r,
          cy + Math.sin(a0) * r,
          cx + Math.cos(a1) * r,
          cy + Math.sin(a1) * r,
          0.45,
          0.25,
          scene.paper[0] > 128 ? [90, 82, 70] : [180, 175, 165]
        );
      }
    }

    const weightNorm = clamp01(finite(settings.weight, 42) / 100);
    const chordHalfW = 0.28 + weightNorm * 0.52;
    for (let i = 0; i < scene.chords.length; i++) {
      const c = scene.chords[i];
      drawLineAA(
        rBuf,
        gBuf,
        bBuf,
        width,
        height,
        c.x0,
        c.y0,
        c.x1,
        c.y1,
        chordHalfW,
        c.alpha,
        c.color
      );
    }

    for (let i = 0; i < scene.paths.length; i++) {
      const p = scene.paths[i];
      const pts = p.points;
      const ws = p.weights;
      const baseHalfW = Math.max(0.35, p.weight * 0.5);
      for (let k = 0; k + 3 < pts.length; k += 2) {
        const vIdx = k >> 1;
        const halfW = ws ? Math.max(0.28, (ws[vIdx] + ws[vIdx + 1]) * 0.25) : baseHalfW;
        drawLineAA(
          rBuf,
          gBuf,
          bBuf,
          width,
          height,
          pts[k],
          pts[k + 1],
          pts[k + 2],
          pts[k + 3],
          halfW,
          p.alpha,
          p.color
        );
      }
    }

    const fiberTile = getPaperFiberTile();
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const off = idx * 4;
        const alpha = data[off + 3];
        if (alpha === 0) continue;

        const fiber = sampleFiberTile(fiberTile, x, y, 0.85);
        const grain = 1 + fiber * (scene.isDarkPaper ? 0.04 : 0.028);
        data[off] = clampByteRound(rBuf[idx] * grain);
        data[off + 1] = clampByteRound(gBuf[idx] * grain);
        data[off + 2] = clampByteRound(bBuf[idx] * grain);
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

export function buildThreadLoomSvg(
  imageData: KonvaImageData,
  settings: ThreadLoomSettings = {}
): string {
  const { width, height, data } = imageData;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>';
  }
  const weightNorm = clamp01(finite(settings.weight, 42) / 100);
  const chordStrokeW = fmt(0.4 + weightNorm * 0.9);
  const scene = generateThreadScene(imageData, settings);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}">`,
    `<rect width="${scene.width}" height="${scene.height}" fill="${rgbStr(scene.paper)}"/>`,
  ];

  if (scene.ring) {
    const strokeCol = scene.isDarkPaper ? 'rgb(180,175,165)' : 'rgb(90,82,70)';
    parts.push(
      `<circle cx="${fmt(scene.ring.cx)}" cy="${fmt(scene.ring.cy)}" r="${fmt(scene.ring.r)}" fill="none" stroke="${strokeCol}" stroke-width="0.8" stroke-opacity="0.35"/>`
    );
  }

  if (scene.chords.length > 0) {
    // Separate primary and accent threads into named SVG groups for 1-click multi-pen plotting / Figma layers
    const primaryLines: string[] = [];
    const accentLines: string[] = [];
    for (let i = 0; i < scene.chords.length; i++) {
      const c = scene.chords[i];
      const line = `<line x1="${fmt(c.x0)}" y1="${fmt(c.y0)}" x2="${fmt(c.x1)}" y2="${fmt(c.y1)}" stroke="${rgbStr(c.color)}" stroke-opacity="${fmt(c.alpha)}"/>`;
      if (c.layer === 'accent') accentLines.push(line);
      else primaryLines.push(line);
    }
    if (primaryLines.length > 0) {
      parts.push(`<g id="loom-primary" stroke-width="${chordStrokeW}" stroke-linecap="round">`);
      parts.push(...primaryLines);
      parts.push(`</g>`);
    }
    if (accentLines.length > 0) {
      parts.push(`<g id="loom-accent" stroke-width="${chordStrokeW}" stroke-linecap="round">`);
      parts.push(...accentLines);
      parts.push(`</g>`);
    }
  }

  if (scene.paths.length > 0) {
    parts.push(`<g fill="none" stroke-linecap="round" stroke-linejoin="round">`);
    for (let i = 0; i < scene.paths.length; i++) {
      const p = scene.paths[i];
      const pts = p.points;
      if (pts.length < 4) continue;
      const ws = p.weights;
      if (ws && ws.length >= pts.length >> 1) {
        // Export variable-thickness ribbon polygon so SVG matches the dramatic Moiré raster look
        const n = pts.length >> 1;
        const upper: string[] = [];
        const lower: string[] = [];
        for (let v = 0; v < n; v++) {
          const x = pts[v * 2];
          const y = pts[v * 2 + 1];
          const prev = Math.max(0, v - 1);
          const next = Math.min(n - 1, v + 1);
          const tx = pts[next * 2] - pts[prev * 2];
          const ty = pts[next * 2 + 1] - pts[prev * 2 + 1];
          const len = Math.hypot(tx, ty) || 1;
          const nx = -ty / len;
          const ny = tx / len;
          const hw = ws[v] * 0.5;
          upper.push(`${v === 0 ? 'M' : 'L'}${fmt(x + nx * hw)} ${fmt(y + ny * hw)}`);
          lower.push(`L${fmt(x - nx * hw)} ${fmt(y - ny * hw)}`);
        }
        lower.reverse();
        parts.push(
          `<path d="${upper.join('')}${lower.join('')}Z" fill="${rgbStr(p.color)}" fill-opacity="${fmt(p.alpha)}" stroke="none"/>`
        );
      } else {
        let d = `M${fmt(pts[0])} ${fmt(pts[1])}`;
        for (let k = 2; k < pts.length; k += 2) {
          d += `L${fmt(pts[k])} ${fmt(pts[k + 1])}`;
        }
        parts.push(
          `<path d="${d}" stroke="${rgbStr(p.color)}" stroke-width="${fmt(p.weight)}" stroke-opacity="${fmt(p.alpha)}"/>`
        );
      }
    }
    parts.push(`</g>`);
  }

  parts.push(`</svg>`);
  return parts.join('');
}

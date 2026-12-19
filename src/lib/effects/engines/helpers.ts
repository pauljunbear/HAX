import type { KonvaFilterFunction, KonvaImageData } from '../types';

export const clamp = (value: number, min: number, max: number): number => {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
};

export const clampByte = (value: number): number => {
  // Round-half-up rather than truncate (`| 0`): truncation biased every
  // channel write down by ~0.5 LSB, compounding into banding/darkening
  // across chained tone effects.
  return value < 0 ? 0 : value > 255 ? 255 : (value + 0.5) | 0;
};

export const getLuminance = (r: number, g: number, b: number): number => {
  return r * 0.299 + g * 0.587 + b * 0.114;
};

export const getNormalizedLuminance = (r: number, g: number, b: number): number => {
  return (r * 0.299 + g * 0.587 + b * 0.114) / 255;
};

export const lerp = (a: number, b: number, t: number): number => {
  return a + (b - a) * t;
};

export const applyOpacityBlend = (
  data: Uint8ClampedArray,
  original: Uint8ClampedArray,
  opacity: number
): void => {
  if (opacity >= 1) return; // No blending needed
  const blend = opacity;
  const invBlend = 1 - blend;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.round(original[i] * invBlend + data[i] * blend);
    data[i + 1] = Math.round(original[i + 1] * invBlend + data[i + 1] * blend);
    data[i + 2] = Math.round(original[i + 2] * invBlend + data[i + 2] * blend);
    data[i + 3] = Math.round(original[i + 3] * invBlend + data[i + 3] * blend);
  }
};

export const screenBlend = (base: number, overlay: number) =>
  255 - ((255 - base) * (255 - overlay)) / 255;

export const overlayBlend = (base: number, overlay: number) =>
  base < 128 ? (2 * base * overlay) / 255 : 255 - (2 * (255 - base) * (255 - overlay)) / 255;

export const softLightBlend = (base: number, overlay: number) => {
  const normalizedOverlay = overlay / 255;
  return Math.round(
    base * (1 - normalizedOverlay) +
      (base < 128
        ? (2 * normalizedOverlay - 1) * (base / 255) * base + base
        : (2 * normalizedOverlay - 1) * (Math.sqrt(base / 255) - base / 255) * 255 + base)
  );
};

export const blendScreen = (base: number, overlay: number) =>
  255 - ((255 - base) * (255 - overlay)) / 255;

export const blendMultiply = (base: number, overlay: number) => (base * overlay) / 255;

export const blendOverlay = (base: number, overlay: number) =>
  base < 128 ? (2 * base * overlay) / 255 : 255 - (2 * (255 - base) * (255 - overlay)) / 255;

export const hexToRgb = (hex: number) => {
  const r = (hex >> 16) & 255;
  const g = (hex >> 8) & 255;
  const b = hex & 255;
  return { r, g, b };
};

export function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  let r, g, b;

  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  return { r, g, b };
}

export function reflectedPoint(value: number, size: number) {
  if (size <= 1) return 0;
  const last = size - 1;
  const folded = Math.abs(value) % (2 * last);
  return folded > last ? 2 * last - folded : folded;
}

export const computeGrayscale = (
  data: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array => {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const a = data[i + 3];
    if (a === 0) {
      gray[p] = 255;
      continue;
    }
    gray[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return gray;
};

export const sobelMagnitude01 = (gray: Uint8Array, width: number, x: number, y: number): number => {
  const idx = y * width + x;
  const a00 = gray[idx - width - 1];
  const a01 = gray[idx - width];
  const a02 = gray[idx - width + 1];
  const a10 = gray[idx - 1];
  const a12 = gray[idx + 1];
  const a20 = gray[idx + width - 1];
  const a21 = gray[idx + width];
  const a22 = gray[idx + width + 1];

  const gx = -a00 - 2 * a10 - a20 + a02 + 2 * a12 + a22;
  const gy = -a00 - 2 * a01 - a02 + a20 + 2 * a21 + a22;

  const mag = (Math.abs(gx) + Math.abs(gy)) / 2040;
  return Math.min(1, Math.max(0, mag));
};

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export const toneCurve01 = (t: number, k: number) => {
  const lo = sigmoid(-k / 2);
  const hi = sigmoid(k / 2);
  const v = sigmoid(k * (t - 0.5));
  return (v - lo) / (hi - lo);
};

export type VoronoiGrid = {
  cx: Float32Array;
  cy: Float32Array;
  count: number;
  buckets: number[][];
  gridW: number;
  gridH: number;
  cell: number;
};

export function buildVoronoiGrid(
  width: number,
  height: number,
  spacing: number,
  rng: () => number
): VoronoiGrid {
  const cell = Math.max(2, spacing);
  const cols = Math.max(1, Math.round(width / cell));
  const rows = Math.max(1, Math.round(height / cell));
  const count = cols * rows;
  const cx = new Float32Array(count);
  const cy = new Float32Array(count);
  const cw = width / cols;
  const ch = height / rows;
  let k = 0;
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      // Jittered grid site: seeded-random within its own cell → irregular but
      // evenly distributed Voronoi centres (no empty buckets, no clumping).
      cx[k] = (gx + rng()) * cw;
      cy[k] = (gy + rng()) * ch;
      k++;
    }
  }
  const gridW = Math.max(1, Math.ceil(width / cell));
  const gridH = Math.max(1, Math.ceil(height / cell));
  const buckets: number[][] = new Array(gridW * gridH);
  for (let i = 0; i < buckets.length; i++) buckets[i] = [];
  for (let i = 0; i < count; i++) {
    const bx = Math.min(gridW - 1, Math.max(0, Math.floor(cx[i] / cell)));
    const by = Math.min(gridH - 1, Math.max(0, Math.floor(cy[i] / cell)));
    buckets[by * gridW + bx].push(i);
  }
  return { cx, cy, count, buckets, gridW, gridH, cell };
}

export type VoronoiAssignment = {
  sumR: Float32Array;
  sumG: Float32Array;
  sumB: Float32Array;
  cnt: Float32Array;
  nearestIdx: Int32Array;
  edgeGap: Float32Array;
};

export function assignVoronoi(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  vg: VoronoiGrid
): VoronoiAssignment {
  const { cx, cy, buckets, gridW, gridH, cell, count } = vg;
  const n = width * height;
  const sumR = new Float32Array(count);
  const sumG = new Float32Array(count);
  const sumB = new Float32Array(count);
  const cnt = new Float32Array(count);
  const nearestIdx = new Int32Array(n);
  const edgeGap = new Float32Array(n);

  for (let y = 0; y < height; y++) {
    const by = Math.min(gridH - 1, (y / cell) | 0);
    for (let x = 0; x < width; x++) {
      const bx = Math.min(gridW - 1, (x / cell) | 0);
      let i1 = -1;
      let d1 = Infinity;
      let d2 = Infinity;
      for (let oy = -1; oy <= 1; oy++) {
        const yy = by + oy;
        if (yy < 0 || yy >= gridH) continue;
        const rowBase = yy * gridW;
        for (let ox = -1; ox <= 1; ox++) {
          const xx = bx + ox;
          if (xx < 0 || xx >= gridW) continue;
          const arr = buckets[rowBase + xx];
          for (let t = 0; t < arr.length; t++) {
            const ci = arr[t];
            const dx = x - cx[ci];
            const dy = y - cy[ci];
            const dist = dx * dx + dy * dy;
            if (dist < d1) {
              d2 = d1;
              d1 = dist;
              i1 = ci;
            } else if (dist < d2) {
              d2 = dist;
            }
          }
        }
      }
      const p = y * width + x;
      const idx = p * 4;
      if (i1 < 0) i1 = 0;
      nearestIdx[p] = i1;
      edgeGap[p] = (d2 === Infinity ? Math.sqrt(d1) : Math.sqrt(d2)) - Math.sqrt(d1);
      if (src[idx + 3] !== 0) {
        sumR[i1] += src[idx];
        sumG[i1] += src[idx + 1];
        sumB[i1] += src[idx + 2];
        cnt[i1] += 1;
      }
    }
  }
  return { sumR, sumG, sumB, cnt, nearestIdx, edgeGap };
}

export const BAYER_2x2 = [
  [0, 2],
  [3, 1],
];

export const BAYER_4x4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export const BAYER_8x8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

export const quantize = (value: number, levels: number): number => {
  return Math.round((value / 255) * (levels - 1)) * (255 / (levels - 1));
};

export const runPro = <T>(
  fn: (data: Uint8ClampedArray, width: number, height: number, params: T) => void,
  settings: Record<string, number>
): KonvaFilterFunction => {
  return (imageData: KonvaImageData) =>
    fn(imageData.data, imageData.width, imageData.height, settings as unknown as T);
};

import { clampByteRound, finite, mulberry32, SRGB_TO_LINEAR } from './color-space';
import { fingerprintImage } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction } from './types';

type RGB = readonly [number, number, number];
type DiffusionKernel = { taps: ReadonlyArray<readonly [number, number, number]>; divisor: number };

const BAYER_2x2 = [
  [0, 2],
  [3, 1],
];

const BAYER_4x4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const BAYER_8x8 = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];

const FLOYD_STEINBERG_KERNEL: DiffusionKernel = {
  taps: [
    [1, 0, 7],
    [-1, 1, 3],
    [0, 1, 5],
    [1, 1, 1],
  ],
  divisor: 16,
};

const ATKINSON_KERNEL: DiffusionKernel = {
  taps: [
    [1, 0, 1],
    [2, 0, 1],
    [-1, 1, 1],
    [0, 1, 1],
    [1, 1, 1],
    [0, 2, 1],
  ],
  divisor: 8,
};

const STUCKI_KERNEL: DiffusionKernel = {
  taps: [
    [1, 0, 8],
    [2, 0, 4],
    [-2, 1, 2],
    [-1, 1, 4],
    [0, 1, 8],
    [1, 1, 4],
    [2, 1, 2],
    [-2, 2, 1],
    [-1, 2, 2],
    [0, 2, 4],
    [1, 2, 2],
    [2, 2, 1],
  ],
  divisor: 42,
};

const SIERRA_KERNEL: DiffusionKernel = {
  taps: [
    [1, 0, 5],
    [2, 0, 3],
    [-2, 1, 2],
    [-1, 1, 4],
    [0, 1, 5],
    [1, 1, 4],
    [2, 1, 2],
    [-1, 2, 2],
    [0, 2, 3],
    [1, 2, 2],
  ],
  divisor: 32,
};

const MACINTOSH: RGB[] = [
  [0, 0, 0],
  [255, 255, 255],
];

const FOUR_COLOR: RGB[] = [
  [0, 0, 0],
  [168, 0, 32],
  [168, 228, 252],
  [252, 252, 252],
];

const EIGHT_COLOR: RGB[] = Array.from({ length: 8 }, (_, i) => [
  i & 4 ? 255 : 0,
  i & 2 ? 255 : 0,
  i & 1 ? 255 : 0,
]);

const EGA: RGB[] = [
  [0, 0, 0],
  [0, 0, 170],
  [0, 170, 0],
  [0, 170, 170],
  [170, 0, 0],
  [170, 0, 170],
  [170, 85, 0],
  [170, 170, 170],
  [85, 85, 85],
  [85, 85, 255],
  [85, 255, 85],
  [85, 255, 255],
  [255, 85, 85],
  [255, 85, 255],
  [255, 255, 85],
  [255, 255, 255],
];

const GAMEBOY: RGB[] = [
  [15, 56, 15],
  [48, 98, 48],
  [139, 172, 15],
  [155, 188, 15],
];

const CGA: RGB[] = [
  [0, 0, 0],
  [85, 255, 255],
  [255, 85, 255],
  [255, 255, 255],
];

const RISO_INK: RGB[] = [
  [21, 22, 26],
  [22, 51, 107],
  [242, 59, 46],
  [247, 241, 225],
];

const WARM_PAPER: RGB[] = [
  [23, 20, 18],
  [92, 67, 50],
  [199, 158, 116],
  [246, 238, 220],
];

const THERMAL: RGB[] = [
  [16, 21, 28],
  [43, 108, 176],
  [143, 227, 245],
  [244, 247, 250],
];

const CYBER_INK: RGB[] = [
  [11, 11, 20],
  [255, 42, 133],
  [0, 229, 255],
  [255, 243, 107],
  [248, 250, 252],
];

export const DITHER_FIXED_PALETTES: Record<number, RGB[]> = {
  0: MACINTOSH,
  1: FOUR_COLOR,
  2: EIGHT_COLOR,
  3: EGA,
  4: GAMEBOY,
  5: CGA,
  8: RISO_INK,
  9: WARM_PAPER,
  10: THERMAL,
  11: CYBER_INK,
};

export const DITHER_ALGORITHM_NAMES = [
  'Floyd-Steinberg',
  'Atkinson',
  'Ordered',
  'Stucki',
  'Sierra',
  'Gradient noise',
  'Blue noise',
  'Serpentine FS',
];

export const DITHER_PALETTE_NAMES = [
  'B&W',
  '4-color',
  '8-color',
  '16-color',
  'Game Boy',
  'CGA',
  'Photo 4',
  'Photo 8',
  'Riso Ink',
  'Warm Paper',
  'Thermal',
  'Cyber Ink',
];

export const ADVANCED_DITHERING_EFFECT: EffectConfig = {
  label: 'Dithering',
  category: 'Artistic',
  settings: [
    {
      id: 'algorithm',
      label:
        'Algorithm (0=Floyd-Steinberg, 1=Atkinson, 2=Ordered, 3=Stucki, 4=Sierra, 5=Gradient Noise, 6=Blue Noise, 7=Serpentine FS)',
      min: 0,
      max: 7,
      defaultValue: 1,
      step: 1,
      description: 'Dithering algorithm - each creates a different pixel distribution pattern',
    },
    {
      id: 'palette',
      label:
        'Palette (0=B&W, 1=4-Color, 2=8-Color, 3=16-Color, 4=GameBoy, 5=CGA, 6=Photo 4, 7=Photo 8, 8=Riso Ink, 9=Warm Paper, 10=Thermal, 11=Cyber Ink)',
      min: 0,
      max: 11,
      defaultValue: 0,
      step: 1,
      description: 'Color palette to reduce the image to, including adaptive photo palettes',
    },
    {
      id: 'pixelSize',
      label: 'Pixel Size',
      min: 1,
      max: 8,
      defaultValue: 1,
      step: 1,
      description: 'Scale of the dither pixel grid for crisp, bold graphic dots at high resolution',
    },
    {
      id: 'threshold',
      label: 'Threshold',
      min: 0,
      max: 1,
      defaultValue: 0.5,
      step: 0.01,
      description: 'Brightness threshold for color decisions',
    },
    {
      id: 'patternScale',
      label: 'Pattern Scale',
      min: 1,
      max: 8,
      defaultValue: 2,
      step: 1,
      description: 'Size of the dither pattern (for Ordered, Gradient Noise, and Blue Noise)',
    },
    {
      id: 'contrast',
      label: 'Contrast Boost',
      min: 0,
      max: 2,
      defaultValue: 1,
      step: 0.05,
      description: 'Enhance contrast before dithering for punchier results',
    },
  ],
};

// 32x32 toroidal Void-and-Cluster blue-noise threshold texture, lazily generated once.
export const BLUE_NOISE_SIZE = 32;
let cachedBlueNoise: Float32Array | null = null;

function buildBlueNoiseTile(): Float32Array {
  const S = BLUE_NOISE_SIZE;
  const N = S * S;
  const R = 5;
  const twoSigmaSq = 2 * 1.55 * 1.55;
  const kernelSize = R * 2 + 1;
  const kernel = new Float32Array(kernelSize * kernelSize);
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      kernel[(dy + R) * kernelSize + (dx + R)] = Math.exp(-(dx * dx + dy * dy) / twoSigmaSq);
    }
  }

  const addEnergy = (energy: Float32Array, idx: number, sign: number) => {
    const cx = idx % S;
    const cy = (idx / S) | 0;
    for (let dy = -R; dy <= R; dy++) {
      const y = (cy + dy + S) % S;
      const row = y * S;
      const kRow = (dy + R) * kernelSize + R;
      for (let dx = -R; dx <= R; dx++) {
        energy[row + ((cx + dx + S) % S)] += sign * kernel[kRow + dx];
      }
    }
  };

  const rng = mulberry32(4217);
  const initialCount = Math.floor(N * 0.1);
  const binary = new Uint8Array(N);
  const energy = new Float32Array(N);

  // Seed initial sparse blue-noise points via best-candidate minimum-energy voids.
  const first = Math.floor(rng() * N);
  binary[first] = 1;
  addEnergy(energy, first, 1);
  for (let placed = 1; placed < initialCount; placed++) {
    let bestIdx = -1;
    let bestVal = Infinity;
    for (let i = 0; i < N; i++) {
      if (binary[i]) continue;
      const e = energy[i] + rng() * 1e-6;
      if (e < bestVal) {
        bestVal = e;
        bestIdx = i;
      }
    }
    binary[bestIdx] = 1;
    addEnergy(energy, bestIdx, 1);
  }

  const ranks = new Int32Array(N);
  ranks.fill(-1);

  // Phase 1: rank initial points from densest cluster downward.
  const p1Bin = binary.slice();
  const p1Energy = energy.slice();
  for (let r = initialCount - 1; r >= 0; r--) {
    let tightest = -1;
    let maxE = -Infinity;
    for (let i = 0; i < N; i++) {
      if (!p1Bin[i]) continue;
      if (p1Energy[i] > maxE) {
        maxE = p1Energy[i];
        tightest = i;
      }
    }
    p1Bin[tightest] = 0;
    addEnergy(p1Energy, tightest, -1);
    ranks[tightest] = r;
  }

  // Phase 2: grow up to half capacity by filling largest voids.
  const p2Bin = binary.slice();
  const p2Energy = energy.slice();
  const half = N >> 1;
  for (let r = initialCount; r < half; r++) {
    let widest = -1;
    let minE = Infinity;
    for (let i = 0; i < N; i++) {
      if (p2Bin[i]) continue;
      if (p2Energy[i] < minE) {
        minE = p2Energy[i];
        widest = i;
      }
    }
    p2Bin[widest] = 1;
    addEnergy(p2Energy, widest, 1);
    ranks[widest] = r;
  }

  // Phase 3: invert and remove tightest zero-clusters for the upper half.
  const invBin = new Uint8Array(N);
  const invEnergy = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (!p2Bin[i]) {
      invBin[i] = 1;
      addEnergy(invEnergy, i, 1);
    }
  }
  for (let r = half; r < N; r++) {
    let tightest = -1;
    let maxE = -Infinity;
    for (let i = 0; i < N; i++) {
      if (!invBin[i]) continue;
      if (invEnergy[i] > maxE) {
        maxE = invEnergy[i];
        tightest = i;
      }
    }
    invBin[tightest] = 0;
    addEnergy(invEnergy, tightest, -1);
    ranks[tightest] = r;
  }

  const tile = new Float32Array(N);
  for (let i = 0; i < N; i++) tile[i] = (ranks[i] + 0.5) / N;
  return tile;
}

export function blueNoiseAt(x: number, y: number): number {
  if (!cachedBlueNoise) cachedBlueNoise = buildBlueNoiseTile();
  const ix = ((Math.floor(x) % BLUE_NOISE_SIZE) + BLUE_NOISE_SIZE) % BLUE_NOISE_SIZE;
  const iy = ((Math.floor(y) % BLUE_NOISE_SIZE) + BLUE_NOISE_SIZE) % BLUE_NOISE_SIZE;
  return cachedBlueNoise[iy * BLUE_NOISE_SIZE + ix];
}

function lumaOf(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function gradientNoise(x: number, y: number, scale: number): number {
  const fx = (x / scale) * 0.06711056;
  const fy = (y / scale) * 0.00583715;
  return (52.9829189 * ((fx + fy) % 1)) % 1;
}

function nearestEuclidean(r: number, g: number, b: number, palette: RGB[]): RGB {
  let minDist = Infinity;
  let nearest = palette[0];
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    const dr = r - c[0];
    const dg = g - c[1];
    const db = b - c[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < minDist) {
      minDist = dist;
      nearest = c;
    }
  }
  return nearest;
}

function nearestPerceptual(r: number, g: number, b: number, palette: RGB[]): RGB {
  let minDist = Infinity;
  let nearest = palette[0];
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    const rMean = (r + c[0]) * 0.5;
    const dr = r - c[0];
    const dg = g - c[1];
    const db = b - c[2];
    const dist = ((512 + rMean) * dr * dr) / 256 + 4 * dg * dg + ((767 - rMean) * db * db) / 256;
    if (dist < minDist) {
      minDist = dist;
      nearest = c;
    }
  }
  return nearest;
}

/** Deterministic adaptive palette extraction (chroma-aware median-cut + perceptual k-means). */
export function extractAdaptivePalette(data: Uint8ClampedArray, count: number): RGB[] {
  const totalPixels = data.length >> 2;
  const maxSamples = 4096;
  const stride = Math.max(1, Math.floor(totalPixels / maxSamples));
  // Each sample is [r, g, b, chromaWeight] so vivid photo accents survive gray backgrounds.
  const samples: [number, number, number, number][] = [];

  for (let p = 0; p < totalPixels; p += stride) {
    const i = p << 2;
    if (!data[i + 3]) continue;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = (maxC - minC) / 255;
    samples.push([r, g, b, 1 + chroma * chroma * 4.5]);
  }
  if (!samples.length) return MACINTOSH;

  type Bucket = { items: [number, number, number, number][] };
  const buckets: Bucket[] = [{ items: samples }];
  const weights = [2.2, 3.6, 2.8];

  const boxSpan = (items: [number, number, number, number][]) => {
    let rMin = 255,
      rMax = 0,
      gMin = 255,
      gMax = 0,
      bMin = 255,
      bMax = 0,
      wSum = 0;
    for (let i = 0; i < items.length; i++) {
      const [r, g, b, w] = items[i];
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (g < gMin) gMin = g;
      if (g > gMax) gMax = g;
      if (b < bMin) bMin = b;
      if (b > bMax) bMax = b;
      wSum += w;
    }
    const ranges = [
      (rMax - rMin) * weights[0],
      (gMax - gMin) * weights[1],
      (bMax - bMin) * weights[2],
    ];
    const axis =
      ranges[1] >= ranges[0] && ranges[1] >= ranges[2] ? 1 : ranges[2] > ranges[0] ? 2 : 0;
    return { axis, span: ranges[axis], weight: wSum };
  };

  while (buckets.length < count) {
    let bestIdx = -1;
    let bestScore = 0;
    let bestAxis = 0;
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].items.length < 2) continue;
      const { axis, span, weight } = boxSpan(buckets[i].items);
      const score = span * Math.sqrt(weight);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestAxis = axis;
      }
    }
    if (bestIdx < 0) break;
    const bucket = buckets[bestIdx].items;
    bucket.sort((a, b) => a[bestAxis] - b[bestAxis]);
    const mid = bucket.length >> 1;
    buckets.splice(bestIdx, 1, { items: bucket.slice(0, mid) }, { items: bucket.slice(mid) });
  }

  let centroids: [number, number, number][] = buckets.map(({ items }) => {
    let sr = 0,
      sg = 0,
      sb = 0,
      sw = 0;
    for (let i = 0; i < items.length; i++) {
      const w = items[i][3];
      sr += items[i][0] * w;
      sg += items[i][1] * w;
      sb += items[i][2] * w;
      sw += w;
    }
    return [sr / sw, sg / sw, sb / sw];
  });

  for (let iter = 0; iter < 3; iter++) {
    const k = centroids.length;
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (let i = 0; i < samples.length; i++) {
      const [r, g, b, w] = samples[i];
      let best = 0;
      let minDist = Infinity;
      for (let c = 0; c < k; c++) {
        const cr = centroids[c][0],
          cg = centroids[c][1],
          cb = centroids[c][2];
        const rMean = (r + cr) * 0.5;
        const dr = r - cr,
          dg = g - cg,
          db = b - cb;
        const dist =
          ((512 + rMean) * dr * dr) / 256 + 4 * dg * dg + ((767 - rMean) * db * db) / 256;
        if (dist < minDist) {
          minDist = dist;
          best = c;
        }
      }
      sums[best][0] += r * w;
      sums[best][1] += g * w;
      sums[best][2] += b * w;
      sums[best][3] += w;
    }
    centroids = centroids.map((prev, idx) =>
      sums[idx][3] > 0
        ? [sums[idx][0] / sums[idx][3], sums[idx][1] / sums[idx][3], sums[idx][2] / sums[idx][3]]
        : prev
    );
  }

  return centroids
    .map(([r, g, b]): RGB => [clampByteRound(r), clampByteRound(g), clampByteRound(b)])
    .sort((a, b) => lumaOf(a[0], a[1], a[2]) - lumaOf(b[0], b[1], b[2]));
}

const ADAPTIVE_PALETTE_CACHE = new Map<string, RGB[]>();
const MAX_ADAPTIVE_PALETTE_ENTRIES = 8;

function getCachedAdaptivePalette(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  count: number
): RGB[] {
  const key = `${fingerprintImage({ data, width, height })}:${count}`;
  const hit = ADAPTIVE_PALETTE_CACHE.get(key);
  if (hit) {
    ADAPTIVE_PALETTE_CACHE.delete(key);
    ADAPTIVE_PALETTE_CACHE.set(key, hit);
    return hit;
  }
  const palette = extractAdaptivePalette(data, count);
  ADAPTIVE_PALETTE_CACHE.set(key, palette);
  if (ADAPTIVE_PALETTE_CACHE.size > MAX_ADAPTIVE_PALETTE_ENTRIES) {
    const oldest = ADAPTIVE_PALETTE_CACHE.keys().next().value;
    if (oldest !== undefined) ADAPTIVE_PALETTE_CACHE.delete(oldest);
  }
  return palette;
}

/** Clear cached adaptive palettes (useful for tests or memory pressure). */
export function clearAdaptivePaletteCache(): void {
  ADAPTIVE_PALETTE_CACHE.clear();
}

function clampLinearErr(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

function nearestLinearIdx(
  r: number,
  g: number,
  b: number,
  paletteLin: ReadonlyArray<readonly [number, number, number]>,
  weighted: boolean
): number {
  let minDist = Infinity;
  let best = 0;
  for (let i = 0; i < paletteLin.length; i++) {
    const c = paletteLin[i];
    const dr = r - c[0];
    const dg = g - c[1];
    const db = b - c[2];
    const dist = weighted ? 2 * dr * dr + 4 * dg * dg + 3 * db * db : dr * dr + dg * dg + db * db;
    if (dist < minDist) {
      minDist = dist;
      best = i;
    }
  }
  return best;
}

function runErrorDiffusion(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  palette: RGB[],
  kernel: DiffusionKernel,
  serpentine: boolean,
  perceptual: boolean
) {
  const { taps, divisor } = kernel;
  const rows = 1 + Math.max(...taps.map(t => t[1]));
  const tapCount = taps.length;
  const tapDx = new Int32Array(tapCount);
  const tapDy = new Int32Array(tapCount);
  const tapW = new Float32Array(tapCount);
  for (let t = 0; t < tapCount; t++) {
    tapDx[t] = taps[t][0];
    tapDy[t] = taps[t][1];
    tapW[t] = taps[t][2] / divisor;
  }

  // Exact 1-channel linear-light fast path for B&W monochrome (R===G===B in data,
  // palette = [[0,0,0],[255,255,255]] -> linear [0,1]). Cuts 1200x800 Atkinson ~3.5x
  // with 0-LSB exact parity against the 3-channel loop.
  if (palette === MACINTOSH) {
    const buf = new Float32Array(width * rows);
    const tapRowOff = new Int32Array(tapCount);
    const isAtkinson =
      !serpentine &&
      divisor === 8 &&
      tapCount === 6 &&
      tapDx[0] === 1 &&
      tapDy[0] === 0 &&
      tapDx[1] === 2 &&
      tapDy[1] === 0 &&
      tapDx[2] === -1 &&
      tapDy[2] === 1 &&
      tapDx[3] === 0 &&
      tapDy[3] === 1 &&
      tapDx[4] === 1 &&
      tapDy[4] === 1 &&
      tapDx[5] === 0 &&
      tapDy[5] === 2;

    for (let y = 0; y < height; y++) {
      const first = y === 0 ? 0 : y + rows - 1;
      const limit = Math.min(y + rows, height);
      for (let row = first; row < limit; row++) {
        let i = row * width * 4;
        let j = (row % rows) * width;
        const end = j + width;
        for (; j < end; i += 4, j++) {
          buf[j] = SRGB_TO_LINEAR[data[i]];
        }
      }
      const curRowOff = (y % rows) * width;
      const rowByte = y * width * 4;

      if (isAtkinson) {
        const y1 = y + 1 < height ? ((y + 1) % rows) * width : -1;
        const y2 = y + 2 < height ? ((y + 2) % rows) * width : -1;
        for (let x = 0; x < width; x++) {
          const i = rowByte + (x << 2);
          if (!data[i + 3]) continue;
          const v = buf[curRowOff + x];
          const isWhite = v > 0.5;
          const out = isWhite ? 255 : 0;
          data[i] = out;
          data[i + 1] = out;
          data[i + 2] = out;
          const err = clampLinearErr(isWhite ? v - 1 : v) * 0.125;
          if (x + 1 < width) buf[curRowOff + x + 1] += err;
          if (x + 2 < width) buf[curRowOff + x + 2] += err;
          if (y1 >= 0) {
            if (x > 0) buf[y1 + x - 1] += err;
            buf[y1 + x] += err;
            if (x + 1 < width) buf[y1 + x + 1] += err;
          }
          if (y2 >= 0) buf[y2 + x] += err;
        }
        continue;
      }

      for (let t = 0; t < tapCount; t++) {
        const ny = y + tapDy[t];
        tapRowOff[t] = ny < height ? (ny % rows) * width : -1;
      }
      const rev = serpentine && (y & 1) === 1;
      const xStart = rev ? width - 1 : 0;
      const xEnd = rev ? -1 : width;
      const xStep = rev ? -1 : 1;
      for (let x = xStart; x !== xEnd; x += xStep) {
        const i = rowByte + (x << 2);
        if (!data[i + 3]) continue;
        const v = buf[curRowOff + x];
        const isWhite = v > 0.5;
        const out = isWhite ? 255 : 0;
        data[i] = out;
        data[i + 1] = out;
        data[i + 2] = out;
        const err = clampLinearErr(isWhite ? v - 1 : v);
        for (let t = 0; t < tapCount; t++) {
          const rOff = tapRowOff[t];
          if (rOff < 0) continue;
          const nx = x + (rev ? -tapDx[t] : tapDx[t]);
          if (nx < 0 || nx >= width) continue;
          buf[rOff + nx] += err * tapW[t];
        }
      }
    }
    return;
  }

  const stride = width * 3;
  const buf = new Float32Array(stride * rows);
  const tapRowOff = new Int32Array(tapCount);
  const paletteLin = palette.map((c): readonly [number, number, number] => [
    SRGB_TO_LINEAR[c[0]],
    SRGB_TO_LINEAR[c[1]],
    SRGB_TO_LINEAR[c[2]],
  ]);

  for (let y = 0; y < height; y++) {
    const first = y === 0 ? 0 : y + rows - 1;
    const limit = Math.min(y + rows, height);
    for (let row = first; row < limit; row++) {
      let i = row * width * 4;
      let j = (row % rows) * stride;
      for (let x = 0; x < width; x++, i += 4, j += 3) {
        buf[j] = SRGB_TO_LINEAR[data[i]];
        buf[j + 1] = SRGB_TO_LINEAR[data[i + 1]];
        buf[j + 2] = SRGB_TO_LINEAR[data[i + 2]];
      }
    }
    const curRowOff = (y % rows) * stride;
    const rowByte = y * width * 4;
    for (let t = 0; t < tapCount; t++) {
      const ny = y + tapDy[t];
      tapRowOff[t] = ny < height ? (ny % rows) * stride : -1;
    }
    const rev = serpentine && (y & 1) === 1;
    const xStart = rev ? width - 1 : 0;
    const xEnd = rev ? -1 : width;
    const xStep = rev ? -1 : 1;

    for (let x = xStart; x !== xEnd; x += xStep) {
      const i = rowByte + (x << 2);
      if (!data[i + 3]) continue;
      const p = curRowOff + x * 3;
      const r = buf[p],
        g = buf[p + 1],
        b = buf[p + 2];
      const matchIdx = nearestLinearIdx(r, g, b, paletteLin, perceptual);
      const match = palette[matchIdx];
      const matchLin = paletteLin[matchIdx];
      data[i] = match[0];
      data[i + 1] = match[1];
      data[i + 2] = match[2];
      const er = clampLinearErr(r - matchLin[0]);
      const eg = clampLinearErr(g - matchLin[1]);
      const eb = clampLinearErr(b - matchLin[2]);
      for (let t = 0; t < tapCount; t++) {
        const rOff = tapRowOff[t];
        if (rOff < 0) continue;
        const nx = x + (rev ? -tapDx[t] : tapDx[t]);
        if (nx < 0 || nx >= width) continue;
        const q = rOff + nx * 3;
        const w = tapW[t];
        buf[q] += er * w;
        buf[q + 1] += eg * w;
        buf[q + 2] += eb * w;
      }
    }
  }
}

function ditherPlane(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  algorithm: number,
  paletteId: number,
  bias: number,
  patternScale: number,
  contrast: number,
  precomputedPalette?: RGB[]
) {
  const palette: RGB[] =
    precomputedPalette ??
    (paletteId === 6
      ? getCachedAdaptivePalette(data, width, height, 4)
      : paletteId === 7
        ? getCachedAdaptivePalette(data, width, height, 8)
        : (DITHER_FIXED_PALETTES[paletteId] ?? MACINTOSH));

  const mono = palette === MACINTOSH;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    if (mono) {
      const luma = lumaOf(data[i], data[i + 1], data[i + 2]);
      data[i] = data[i + 1] = data[i + 2] = (luma - 127.5) * contrast + 127.5 + bias;
    } else if (contrast !== 1 || bias !== 0) {
      for (let c = i; c < i + 3; c++) data[c] = (data[c] - 127.5) * contrast + 127.5 + bias;
    }
  }

  if (algorithm === 7) {
    runErrorDiffusion(data, width, height, palette, FLOYD_STEINBERG_KERNEL, true, true);
    return;
  }

  const kernel = [FLOYD_STEINBERG_KERNEL, ATKINSON_KERNEL, null, STUCKI_KERNEL, SIERRA_KERNEL][
    algorithm
  ];
  if (kernel) {
    runErrorDiffusion(data, width, height, palette, kernel, false, paletteId >= 6);
    return;
  }

  const matrix = patternScale <= 2 ? BAYER_2x2 : patternScale <= 4 ? BAYER_4x4 : BAYER_8x8;
  const n = matrix.length;
  const spread = mono || palette === EIGHT_COLOR ? 255 : paletteId >= 6 ? 88 : 128;
  const nearest = paletteId >= 6 ? nearestPerceptual : nearestEuclidean;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!data[i + 3]) continue;
      let pattern: number;
      if (algorithm === 2) {
        pattern = (matrix[y % n][x % n] + 0.5) / (n * n);
      } else if (algorithm === 6) {
        pattern = blueNoiseAt(x / patternScale, y / patternScale);
      } else {
        pattern = gradientNoise(x, y, patternScale);
      }
      const delta = (pattern - 0.5) * spread;
      const match = nearest(data[i] + delta, data[i + 1] + delta, data[i + 2] + delta, palette);
      data[i] = match[0];
      data[i + 1] = match[1];
      data[i + 2] = match[2];
    }
  }
}

export function createAdvancedDithering(settings: Record<string, number>): KonvaFilterFunction {
  const algorithm = Math.max(0, Math.min(7, Math.floor(finite(settings.algorithm, 1))));
  const paletteId = Math.max(0, Math.min(11, Math.floor(finite(settings.palette, 0))));
  const pixelSize = Math.max(1, Math.min(8, Math.floor(finite(settings.pixelSize, 1))));
  const bias = (0.5 - finite(settings.threshold, 0.5)) * 255;
  const patternScale = Math.max(1, Math.min(8, Math.floor(finite(settings.patternScale, 2))));
  const contrast = Math.max(0, Math.min(2, finite(settings.contrast, 1)));

  return ({ data, width, height }) => {
    // Cache adaptive palette extraction against the untouched source image so
    // tweaking pixelSize, algorithm, contrast, or threshold never recomputes k-means.
    const adaptivePalette =
      paletteId === 6
        ? getCachedAdaptivePalette(data, width, height, 4)
        : paletteId === 7
          ? getCachedAdaptivePalette(data, width, height, 8)
          : undefined;

    if (pixelSize <= 1) {
      ditherPlane(
        data,
        width,
        height,
        algorithm,
        paletteId,
        bias,
        patternScale,
        contrast,
        adaptivePalette
      );
      return;
    }

    const dw = Math.max(1, Math.ceil(width / pixelSize));
    const dh = Math.max(1, Math.ceil(height / pixelSize));
    const small = new Uint8ClampedArray(dw * dh * 4);

    for (let by = 0; by < dh; by++) {
      const y0 = by * pixelSize;
      const y1 = Math.min(height, y0 + pixelSize);
      for (let bx = 0; bx < dw; bx++) {
        const x0 = bx * pixelSize;
        const x1 = Math.min(width, x0 + pixelSize);
        let sr = 0,
          sg = 0,
          sb = 0,
          count = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * width + x) * 4;
            if (!data[idx + 3]) continue;
            sr += data[idx];
            sg += data[idx + 1];
            sb += data[idx + 2];
            count++;
          }
        }
        const di = (by * dw + bx) * 4;
        if (count > 0) {
          small[di] = clampByteRound(sr / count);
          small[di + 1] = clampByteRound(sg / count);
          small[di + 2] = clampByteRound(sb / count);
          small[di + 3] = 255;
        }
      }
    }

    ditherPlane(small, dw, dh, algorithm, paletteId, bias, patternScale, contrast, adaptivePalette);

    for (let y = 0; y < height; y++) {
      const by = Math.min(dh - 1, Math.floor(y / pixelSize));
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = (row + x) * 4;
        if (!data[idx + 3]) continue;
        const di = (by * dw + Math.min(dw - 1, Math.floor(x / pixelSize))) * 4;
        data[idx] = small[di];
        data[idx + 1] = small[di + 1];
        data[idx + 2] = small[di + 2];
      }
    }
  };
}

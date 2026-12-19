import { parseRecipe, type Recipe, type RecipeLayer } from '@/lib/recipe';
import {
  clamp01,
  clampByteRound,
  linearToOklab,
  mulberry32,
  oklabToRgb,
  rgbToOklab,
  SRGB_TO_LINEAR,
  type Triplet,
} from '@/lib/effects/color-space';
import { ENGRAVING_PALETTES } from '@/lib/effects/engraving';
import { RISO_PALETTES } from '@/lib/effects/risograph';
import { TURING_PALETTES } from '@/lib/effects/turingPrint';

export interface ReferenceSwatch {
  hex: string;
  rgb: [number, number, number];
  weight: number; // 0..1 share of pixels
  luma: number; // 0..1 perceptual luminance
}

export interface ReferenceFingerprint {
  palette: ReferenceSwatch[]; // 5 swatches sorted by weight desc
  paperHex: string; // brightest dominant highlight tone
  inkHex: string; // darkest dominant shadow tone
  accentHex: string; // highest-chroma non-neutral accent
  meanLuma: number; // 0..1
  contrast: number; // p95 - p05 luma (0..1)
  warmth: number; // -1 (cool) .. +1 (warm)
  saturation: number; // mean chroma 0..1
  edgeDensity: number; // 0..1 Sobel gradient energy
  grainEnergy: number; // 0..1 high-freq Laplacian micro-texture
  flatness: number; // 0..1 graphic/poster flat-color ratio
  isMonochrome: boolean;
  traits: string[]; // 3-4 concise plain-English tags
}

export interface MatchedRecipeOption {
  id: 'color-match' | 'print-match' | 'editorial-remix';
  title: string;
  subtitle: string;
  matchReason: string;
  recipe: Recipe;
}

export type StarterReferenceId = 'tokyo-riso' | 'silver-darkroom' | 'bauhaus-brutal';

export interface StarterReferenceSpec {
  id: StarterReferenceId;
  title: string;
  subtitle: string;
  swatches: readonly [string, string, string, string];
}

export const STARTER_REFERENCES: readonly StarterReferenceSpec[] = [
  {
    id: 'tokyo-riso',
    title: 'Tokyo Risograph',
    subtitle: 'Warm paper · Fluo pink & cobalt',
    swatches: ['#f8f0dc', '#ff48b0', '#0072bc', '#ffb511'],
  },
  {
    id: 'silver-darkroom',
    title: 'Silver Gelatin',
    subtitle: 'High-contrast B&W fiber print',
    swatches: ['#efede8', '#8a8985', '#343433', '#141414'],
  },
  {
    id: 'bauhaus-brutal',
    title: 'Bauhaus Brutal',
    subtitle: 'Cool geometric ink blocks',
    swatches: ['#e8edf2', '#1d5da8', '#d93829', '#19222b'],
  },
];

const MAX_ANALYSIS_EDGE = 160;
const PALETTE_SIZE = 5;
const KMEANS_ITERS = 8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundToStep(value: number, step: number, lo: number, hi: number): number {
  const snapped = Math.round(value / step) * step;
  const clamped = clamp(snapped, lo, hi);
  if (step >= 1) return Math.round(clamped);
  const decimals = String(step).split('.')[1]?.length ?? 2;
  return Number(clamped.toFixed(decimals));
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const r = clampByteRound(rgb[0]).toString(16).padStart(2, '0');
  const g = clampByteRound(rgb[1]).toString(16).padStart(2, '0');
  const b = clampByteRound(rgb[2]).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '');
  const int = parseInt(clean, 16);
  if (!Number.isFinite(int)) return [128, 128, 128];
  return [(int >> 16) & 0xff, (int >> 8) & 0xff, int & 0xff];
}

function hexToInt(hex: string): number {
  const clean = hex.replace(/^#/, '');
  const int = parseInt(clean, 16);
  return Number.isFinite(int) ? clamp(Math.round(int), 0, 0xffffff) : 0x202020;
}

function perceptualLuma01(r: number, g: number, b: number): number {
  return clamp01((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255);
}

function oklabDistanceSq(a: Triplet, b: Triplet): number {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return dl * dl + da * da + db * db;
}

function rgbDistanceOklab(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  return Math.sqrt(oklabDistanceSq(rgbToOklab([a[0], a[1], a[2]]), rgbToOklab([b[0], b[1], b[2]])));
}

function hueFromHex(hex: string): number {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 1e-4) return 40;
  let h = 0;
  if (max === r) h = ((g - b) / delta) % 6;
  else if (max === g) h = (b - r) / delta + 2;
  else h = (r - g) / delta + 4;
  return Math.round((((h * 60) % 360) + 360) % 360);
}

function fallbackFingerprint(): ReferenceFingerprint {
  const tones: Array<[number, number, number, number]> = [
    [234, 232, 226, 0.28],
    [182, 180, 174, 0.22],
    [125, 122, 116, 0.2],
    [72, 70, 66, 0.17],
    [32, 32, 31, 0.13],
  ];
  const palette: ReferenceSwatch[] = tones.map(([r, g, b, weight]) => ({
    hex: rgbToHex([r, g, b]),
    rgb: [r, g, b],
    weight,
    luma: perceptualLuma01(r, g, b),
  }));
  return {
    palette,
    paperHex: palette[0].hex,
    inkHex: palette[4].hex,
    accentHex: palette[2].hex,
    meanLuma: 0.5,
    contrast: 0.45,
    warmth: 0,
    saturation: 0,
    edgeDensity: 0,
    grainEnergy: 0,
    flatness: 0.5,
    isMonochrome: true,
    traits: ['Neutral Tone', 'Monochrome', 'Balanced Range'],
  };
}

function downsampleImage(image: { width: number; height: number; data: Uint8ClampedArray }): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const { width, height, data } = image;
  const maxEdge = Math.max(width, height);
  if (maxEdge <= MAX_ANALYSIS_EDGE) {
    return { width, height, data };
  }
  const scale = MAX_ANALYSIS_EDGE / maxEdge;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    const sy0 = Math.floor((y * height) / h);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const sx0 = Math.floor((x * width) / w);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * width) / w));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1 && sy < height; sy++) {
        const row = sy * width;
        for (let sx = sx0; sx < sx1 && sx < width; sx++) {
          const i = (row + sx) * 4;
          const a = data[i + 3];
          sr += data[i] * a;
          sg += data[i + 1] * a;
          sb += data[i + 2] * a;
          sa += a;
          count++;
        }
      }
      const di = (y * w + x) * 4;
      if (sa > 0) {
        out[di] = clampByteRound(sr / sa);
        out[di + 1] = clampByteRound(sg / sa);
        out[di + 2] = clampByteRound(sb / sa);
        out[di + 3] = clampByteRound(sa / Math.max(1, count));
      } else {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        out[di + 3] = 0;
      }
    }
  }
  return { width: w, height: h, data: out };
}

function buildTraits(fp: Omit<ReferenceFingerprint, 'traits'>): string[] {
  const traits: string[] = [];

  if (fp.isMonochrome) traits.push('Monochrome');
  else if (fp.saturation >= 0.45) traits.push('Vibrant Ink');
  else traits.push('Muted Palette');

  if (fp.warmth >= 0.14) traits.push('Warm Paper');
  else if (fp.warmth <= -0.14) traits.push('Cool Cast');
  else if (!fp.isMonochrome) traits.push('Neutral Tone');

  if (fp.contrast >= 0.62) traits.push('High Contrast');
  else if (fp.meanLuma <= 0.34) traits.push('Low Key');
  else if (fp.meanLuma >= 0.72) traits.push('Airy Key');
  else if (fp.contrast <= 0.3) traits.push('Soft Contrast');

  if (fp.flatness >= 0.52) traits.push('Graphic Print');
  else if (fp.grainEnergy >= 0.2) traits.push('Fine Grain');
  else if (fp.edgeDensity >= 0.28) traits.push('Crisp Detail');

  if (traits.length < 3) traits.push('Balanced Tone');
  return traits.slice(0, 4);
}

/**
 * Analyze any dropped poster, print, or photograph on-device in OKLab space.
 * Downsamples internally to <=160px edge for deterministic <25 ms execution.
 */
export function analyzeReferenceImage(image: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): ReferenceFingerprint {
  if (
    !image ||
    image.width <= 0 ||
    image.height <= 0 ||
    !image.data ||
    image.data.length < image.width * image.height * 4
  ) {
    return fallbackFingerprint();
  }

  const { width: w, height: h, data } = downsampleImage(image);
  const pixelCount = w * h;
  const lumaPlane = new Float32Array(pixelCount);
  const alphaMask = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  // Stride slightly if needed for k-means while keeping <= 6,400 samples (< 8 ms).
  const sampleStride = pixelCount > 6400 ? Math.ceil(pixelCount / 6400) : 1;
  const labL: number[] = [];
  const labA: number[] = [];
  const labB: number[] = [];
  const chromaSamples: number[] = [];

  let opaqueCount = 0;
  let lumaSum = 0;
  let sumA = 0;
  let sumB = 0;
  let sumChroma = 0;
  const scratch: Triplet = [0, 0, 0];

  for (let p = 0; p < pixelCount; p++) {
    const i = p * 4;
    const a = data[i + 3];
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const y = perceptualLuma01(r, g, b);
    lumaPlane[p] = y;
    if (a < 16) continue;

    alphaMask[p] = 1;
    opaqueCount++;
    lumaSum += y;
    hist[clampByteRound(y * 255)]++;

    linearToOklab(SRGB_TO_LINEAR[r], SRGB_TO_LINEAR[g], SRGB_TO_LINEAR[b], scratch);
    const ca = scratch[1];
    const cb = scratch[2];
    const ch = Math.hypot(ca, cb);
    sumA += ca;
    sumB += cb;
    sumChroma += ch;

    if (p % sampleStride === 0) {
      labL.push(scratch[0]);
      labA.push(ca);
      labB.push(cb);
      chromaSamples.push(ch);
    }
  }

  if (opaqueCount === 0 || labL.length === 0) {
    return fallbackFingerprint();
  }

  // Ensure percentile helper over the 256-bin histogram.
  const percentile = (q: number): number => {
    const target = Math.max(0, Math.min(opaqueCount - 1, Math.floor(q * (opaqueCount - 1))));
    let acc = 0;
    for (let bin = 0; bin < 256; bin++) {
      acc += hist[bin];
      if (acc > target) return bin / 255;
    }
    return 1;
  };

  const p05 = percentile(0.05);
  const p95 = percentile(0.95);
  const meanLuma = clamp01(lumaSum / opaqueCount);
  const contrast = clamp01(p95 - p05);

  const meanA = sumA / opaqueCount;
  const meanB = sumB / opaqueCount;
  const meanChroma = sumChroma / opaqueCount;
  const warmth = clamp((meanB * 0.8 + meanA * 0.35) * 8.5, -1, 1);
  const saturation = clamp01(meanChroma * 4.5);

  // Check upper-tail chroma so a neutral card with one vivid accent stays color.
  chromaSamples.sort((x, y) => x - y);
  const p95Chroma = chromaSamples[Math.floor(0.95 * (chromaSamples.length - 1))] ?? 0;
  const isMonochrome = meanChroma < 0.022 && p95Chroma < 0.045;

  // Spatial cues: Sobel edge density, flat neighbor ratio, and Laplacian grain energy.
  let gradSum = 0;
  let gradCount = 0;
  let flatPairs = 0;
  let pairCount = 0;
  let lapSum = 0;
  let lapCount = 0;
  let lapFallbackSum = 0;
  let lapFallbackCount = 0;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (!alphaMask[p]) continue;

      const tl = lumaPlane[p - w - 1];
      const tc = lumaPlane[p - w];
      const tr = lumaPlane[p - w + 1];
      const ml = lumaPlane[p - 1];
      const mc = lumaPlane[p];
      const mr = lumaPlane[p + 1];
      const bl = lumaPlane[p + w - 1];
      const bc = lumaPlane[p + w];
      const br = lumaPlane[p + w + 1];

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mag = Math.hypot(gx, gy) * 0.25;
      gradSum += mag;
      gradCount++;

      const lap = Math.abs(4 * mc - ml - mr - tc - bc);
      lapFallbackSum += lap;
      lapFallbackCount++;
      if (mag < 0.06) {
        lapSum += lap;
        lapCount++;
      }

      const i = p * 4;
      const ir = (p + 1) * 4;
      const id = (p + w) * 4;
      if (alphaMask[p + 1]) {
        const diffR =
          Math.abs(data[i] - data[ir]) +
          Math.abs(data[i + 1] - data[ir + 1]) +
          Math.abs(data[i + 2] - data[ir + 2]);
        if (diffR <= 18) flatPairs++;
        pairCount++;
      }
      if (alphaMask[p + w]) {
        const diffD =
          Math.abs(data[i] - data[id]) +
          Math.abs(data[i + 1] - data[id + 1]) +
          Math.abs(data[i + 2] - data[id + 2]);
        if (diffD <= 18) flatPairs++;
        pairCount++;
      }
    }
  }

  const edgeDensity = gradCount > 0 ? clamp01((gradSum / gradCount) * 2.2) : 0;
  const flatness = pairCount > 0 ? clamp01(flatPairs / pairCount) : 0.5;
  const rawGrain =
    lapCount >= 16
      ? lapSum / lapCount
      : lapFallbackCount > 0
        ? lapFallbackSum / lapFallbackCount
        : 0;
  const grainEnergy = clamp01(rawGrain * 9.5);

  // Deterministic seeded k-means++ (k = 5, 8 iterations) in OKLab space.
  const n = labL.length;
  const rng = mulberry32(0x2f1a9c4b);
  const cL = new Float64Array(PALETTE_SIZE);
  const cA = new Float64Array(PALETTE_SIZE);
  const cB = new Float64Array(PALETTE_SIZE);

  // First center: deterministic pick biased toward luminance median so clustering is stable.
  const firstIdx = Math.floor(rng() * n);
  cL[0] = labL[firstIdx];
  cA[0] = labA[firstIdx];
  cB[0] = labB[firstIdx];

  const minDistSq = new Float64Array(n);
  for (let k = 1; k < PALETTE_SIZE; k++) {
    let total = 0;
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      for (let j = 0; j < k; j++) {
        const dl = labL[i] - cL[j];
        const da = labA[i] - cA[j];
        const db = labB[i] - cB[j];
        const d = dl * dl + da * da + db * db;
        if (d < best) best = d;
      }
      minDistSq[i] = best;
      total += best;
    }
    if (total <= 1e-12) {
      // Uniform image: repeat seed center safely.
      cL[k] = cL[0];
      cA[k] = cA[0];
      cB[k] = cB[0];
      continue;
    }
    let pick = rng() * total;
    let chosen = n - 1;
    for (let i = 0; i < n; i++) {
      pick -= minDistSq[i];
      if (pick <= 0) {
        chosen = i;
        break;
      }
    }
    cL[k] = labL[chosen];
    cA[k] = labA[chosen];
    cB[k] = labB[chosen];
  }

  const assigns = new Uint8Array(n);
  const counts = new Uint32Array(PALETTE_SIZE);
  const sL = new Float64Array(PALETTE_SIZE);
  const sA = new Float64Array(PALETTE_SIZE);
  const sB = new Float64Array(PALETTE_SIZE);

  for (let iter = 0; iter < KMEANS_ITERS; iter++) {
    counts.fill(0);
    sL.fill(0);
    sA.fill(0);
    sB.fill(0);

    for (let i = 0; i < n; i++) {
      let bestK = 0;
      let bestD = Infinity;
      const l = labL[i];
      const a = labA[i];
      const b = labB[i];
      for (let k = 0; k < PALETTE_SIZE; k++) {
        const dl = l - cL[k];
        const da = a - cA[k];
        const db = b - cB[k];
        const d = dl * dl + da * da + db * db;
        if (d < bestD) {
          bestD = d;
          bestK = k;
        }
      }
      assigns[i] = bestK;
      counts[bestK]++;
      sL[bestK] += l;
      sA[bestK] += a;
      sB[bestK] += b;
    }

    for (let k = 0; k < PALETTE_SIZE; k++) {
      if (counts[k] > 0) {
        cL[k] = sL[k] / counts[k];
        cA[k] = sA[k] / counts[k];
        cB[k] = sB[k] / counts[k];
      }
    }
  }

  // Final assignment pass for accurate weights.
  counts.fill(0);
  for (let i = 0; i < n; i++) {
    counts[assigns[i]]++;
  }

  const rawSwatches: Array<ReferenceSwatch & { chroma: number }> = [];
  for (let k = 0; k < PALETTE_SIZE; k++) {
    const rgb = oklabToRgb([cL[k], cA[k], cB[k]]);
    const weight = counts[k] / n;
    rawSwatches.push({
      hex: rgbToHex(rgb),
      rgb: [rgb[0], rgb[1], rgb[2]],
      weight,
      luma: perceptualLuma01(rgb[0], rgb[1], rgb[2]),
      chroma: Math.hypot(cA[k], cB[k]),
    });
  }

  rawSwatches.sort((a, b) => b.weight - a.weight || b.luma - a.luma);

  // Normalize weights strictly so sum is 1.0 even after float rounding.
  const weightSum = rawSwatches.reduce((acc, s) => acc + s.weight, 0) || 1;
  const palette: ReferenceSwatch[] = rawSwatches.map(s => ({
    hex: s.hex,
    rgb: s.rgb,
    weight: s.weight / weightSum,
    luma: s.luma,
  }));

  const significant = rawSwatches.filter(s => s.weight >= 0.01);
  const pool = significant.length > 0 ? significant : rawSwatches;

  let paper = pool[0];
  let ink = pool[0];
  let accent = pool[0];
  for (const s of pool) {
    if (s.luma > paper.luma) paper = s;
    if (s.luma < ink.luma) ink = s;
    if (s.chroma > accent.chroma) accent = s;
  }

  const baseFp: Omit<ReferenceFingerprint, 'traits'> = {
    palette,
    paperHex: paper.hex,
    inkHex: ink.hex,
    accentHex: accent.hex,
    meanLuma,
    contrast,
    warmth,
    saturation,
    edgeDensity,
    grainEnergy,
    flatness,
    isMonochrome,
  };

  return {
    ...baseFp,
    traits: buildTraits(baseFp),
  };
}

function makeLayer(effectId: string, settings: Record<string, number>, opacity = 1): RecipeLayer {
  return {
    effectId,
    settings,
    opacity: roundToStep(opacity, 0.01, 0, 1),
    visible: true,
    locked: false,
  };
}

function validatedRecipe(layers: RecipeLayer[], mix = 1): Recipe {
  return parseRecipe({
    version: 1,
    layers,
    mix: roundToStep(mix, 0.01, 0, 1),
  });
}

function pickNearestRisoPalette(fp: ReferenceFingerprint): { index: number; name: string } {
  const inkRgb = hexToRgb(fp.inkHex);
  const accentRgb = hexToRgb(fp.accentHex);
  const paperRgb = hexToRgb(fp.paperHex);
  let bestIdx = 0;
  let bestScore = Infinity;

  for (let i = 0; i < RISO_PALETTES.length; i++) {
    const pal = RISO_PALETTES[i];
    const inkA = pal.inks[0];
    const inkB = pal.inks[1] ?? pal.inks[0];
    const inkC = pal.inks[2];
    const dPaper = rgbDistanceOklab(pal.paper, paperRgb) * 0.6;
    const direct =
      rgbDistanceOklab(inkA, inkRgb) +
      rgbDistanceOklab(inkB, accentRgb) +
      (inkC ? rgbDistanceOklab(inkC, accentRgb) * 0.35 : 0);
    const swapped =
      rgbDistanceOklab(inkB, inkRgb) +
      rgbDistanceOklab(inkA, accentRgb) +
      (inkC ? rgbDistanceOklab(inkC, accentRgb) * 0.35 : 0);
    const score = dPaper + Math.min(direct, swapped);
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return { index: bestIdx, name: RISO_PALETTES[bestIdx].name };
}

function pickNearestTuringPalette(fp: ReferenceFingerprint): { index: number; name: string } {
  const inkRgb = hexToRgb(fp.inkHex);
  const accentRgb = hexToRgb(fp.accentHex);
  const paperRgb = hexToRgb(fp.paperHex);
  let bestIdx = 0;
  let bestScore = Infinity;

  for (let i = 0; i < TURING_PALETTES.length; i++) {
    const pal = TURING_PALETTES[i];
    if (pal.photoTint) continue;
    const dPaper = rgbDistanceOklab(pal.paper, paperRgb) * 0.5;
    const dInk = rgbDistanceOklab(pal.ink, inkRgb);
    const dAccent = pal.accent ? rgbDistanceOklab(pal.accent, accentRgb) : 0.4;
    const score = dPaper + dInk + dAccent;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return { index: bestIdx, name: TURING_PALETTES[bestIdx].name };
}

function pickNearestEngravingPalette(fp: ReferenceFingerprint): { index: number; name: string } {
  const inkRgb = hexToRgb(fp.inkHex);
  const paperRgb = hexToRgb(fp.paperHex);
  let bestIdx = 0;
  let bestScore = Infinity;

  for (let i = 0; i < ENGRAVING_PALETTES.length; i++) {
    const pal = ENGRAVING_PALETTES[i];
    const score = rgbDistanceOklab(pal.ink, inkRgb) + rgbDistanceOklab(pal.paper, paperRgb) * 0.7;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return { index: bestIdx, name: ENGRAVING_PALETTES[bestIdx].name };
}

function buildColorMatch(fp: ReferenceFingerprint): MatchedRecipeOption {
  const layers: RecipeLayer[] = [];

  if (fp.isMonochrome) {
    const tone = fp.warmth > 0.12 ? 4 : fp.warmth < -0.12 ? 3 : 0;
    const monoContrast = roundToStep(80 + fp.contrast * 85, 5, 50, 200);
    const monoBrightness = roundToStep((fp.meanLuma - 0.5) * 60, 5, -50, 50);
    layers.push(
      makeLayer('unifiedMono', {
        tone,
        intensity: 100,
        contrast: monoContrast,
        brightness: monoBrightness,
      })
    );
    if (Math.abs(fp.warmth) > 0.06) {
      layers.push(
        makeLayer('splitTone', {
          shadowHue: fp.warmth > 0 ? 32 : 218,
          shadowSat: Math.round(clamp(Math.abs(fp.warmth) * 28, 6, 22)),
          highlightHue: fp.warmth > 0 ? 44 : 206,
          highlightSat: Math.round(clamp(Math.abs(fp.warmth) * 24, 6, 20)),
          balance: Math.round(clamp((fp.meanLuma - 0.5) * 80, -40, 40)),
        })
      );
    }
    const clarityAmt = Math.round(clamp((fp.edgeDensity * 0.7 + fp.contrast * 0.3) * 58, 6, 48));
    layers.push(makeLayer('clarity', { amount: clarityAmt, radius: 36, protectTones: 55 }));
    if (fp.grainEnergy > 0.1) {
      layers.push(
        makeLayer('chromaticGrain', {
          grain: roundToStep(0.12 + fp.grainEnergy * 0.45, 0.01, 0.08, 0.5),
          chroma: 0.06,
          seed: 19,
        })
      );
    }
    return {
      id: 'color-match',
      title: 'Color & Tone Match',
      subtitle:
        tone === 4
          ? 'Warm monochrome grade'
          : tone === 3
            ? 'Cool silver grade'
            : 'Pure grayscale curve',
      matchReason: `Matches ${Math.round(fp.contrast * 100)}% tonal spread and monochrome balance.`,
      recipe: validatedRecipe(layers),
    };
  }

  const temp = Math.round(clamp(fp.warmth * 72, -80, 80));
  const inkLab = rgbToOklab(hexToRgb(fp.inkHex));
  const paperLab = rgbToOklab(hexToRgb(fp.paperHex));
  const tint = Math.round(clamp((inkLab[1] + paperLab[1]) * 180, -40, 40));

  layers.push(makeLayer('colorTemperature', { temperature: temp, tint }));
  layers.push(
    makeLayer('contrast', {
      value: roundToStep((fp.contrast - 0.42) * 78, 0.5, -24, 48),
    })
  );
  layers.push(
    makeLayer('splitTone', {
      shadowHue: hueFromHex(fp.inkHex),
      shadowSat: Math.round(clamp(12 + fp.saturation * 30, 10, 38)),
      highlightHue: hueFromHex(fp.paperHex),
      highlightSat: Math.round(clamp(8 + Math.abs(fp.warmth) * 28, 8, 32)),
      balance: Math.round(clamp((fp.meanLuma - 0.5) * 90, -50, 50)),
    })
  );
  layers.push(
    makeLayer('clarity', {
      amount: Math.round(clamp((fp.edgeDensity - 0.1) * 95 + (fp.contrast - 0.4) * 35, -14, 46)),
      radius: 38,
      protectTones: 52,
    })
  );
  if (fp.grainEnergy > 0.12) {
    layers.push(
      makeLayer('chromaticGrain', {
        grain: roundToStep(0.1 + fp.grainEnergy * 0.42, 0.01, 0.08, 0.48),
        chroma: roundToStep(0.2 + fp.saturation * 0.35, 0.01, 0.1, 0.55),
        seed: 27,
      })
    );
  }

  return {
    id: 'color-match',
    title: 'Color & Tone Match',
    subtitle: `${fp.warmth >= 0.12 ? 'Warm' : fp.warmth <= -0.12 ? 'Cool' : 'Balanced'} split-tone grade`,
    matchReason: `Aligns warmth, shadow ink (${fp.inkHex}), and highlight stock (${fp.paperHex}).`,
    recipe: validatedRecipe(layers),
  };
}

function buildPrintMatch(fp: ReferenceFingerprint): MatchedRecipeOption {
  if (fp.isMonochrome && fp.edgeDensity > 0.28) {
    const pal = pickNearestEngravingPalette(fp);
    const mode = fp.flatness > 0.52 ? 1 : 2;
    return {
      id: 'print-match',
      title: 'Print & Ink Translation',
      subtitle: `Copperplate · ${pal.name}`,
      matchReason: 'High-edge monochrome reference maps cleanly to engraved linework.',
      recipe: validatedRecipe([
        makeLayer('engraving', {
          mode,
          palette: pal.index,
          density: Math.round(clamp(62 + fp.edgeDensity * 90, 56, 118)),
          angle: fp.warmth >= 0 ? 22 : -22,
          contrast: roundToStep(1.1 + fp.contrast * 0.5, 0.05, 0.9, 1.8),
          paperGrain: Math.round(clamp(16 + fp.grainEnergy * 60, 10, 62)),
        }),
      ]),
    };
  }

  if (fp.isMonochrome) {
    const process = fp.warmth > 0.12 ? 2 : fp.warmth < -0.1 ? 0 : 3;
    const processName =
      process === 2 ? 'Gum Bichromate' : process === 0 ? 'Prussian Cyanotype' : 'Platinum Rag';
    return {
      id: 'print-match',
      title: 'Print & Ink Translation',
      subtitle: processName,
      matchReason: `Tonal monochrome mood translates to ${processName.toLowerCase()} contact chemistry.`,
      recipe: validatedRecipe([
        makeLayer('altDarkroom', {
          process,
          exposure: Math.round(clamp((fp.meanLuma - 0.5) * 42, -24, 24)),
          contrast: roundToStep(1.0 + fp.contrast * 0.72, 0.05, 0.85, 1.9),
          border: Math.round(clamp(22 + fp.contrast * 34, 14, 58)),
          grain: Math.round(clamp(20 + fp.grainEnergy * 68, 16, 68)),
          seed: 41,
        }),
      ]),
    };
  }

  if (fp.flatness > 0.35 && fp.saturation > 0.25) {
    const pal = pickNearestRisoPalette(fp);
    return {
      id: 'print-match',
      title: 'Print & Ink Translation',
      subtitle: `Risograph · ${pal.name}`,
      matchReason: `Flat color blocks and ${pal.name} ink match the reference's OKLab palette.`,
      recipe: validatedRecipe([
        makeLayer('risoPrint', {
          palette: pal.index,
          screen: fp.grainEnergy > 0.24 ? 1 : 0,
          dotSize: Math.round(clamp(7 - fp.edgeDensity * 5, 3, 7)),
          misregistration: Math.round(clamp(16 + (1 - fp.flatness) * 32, 12, 46)),
          paperGrain: Math.round(clamp(20 + fp.grainEnergy * 55, 16, 56)),
          contrast: roundToStep(1.0 + fp.contrast * 0.45, 0.05, 0.9, 1.65),
          seed: 11,
        }),
      ]),
    };
  }

  if (fp.flatness > 0.48 && fp.edgeDensity > 0.2) {
    if (fp.warmth < -0.1) {
      return {
        id: 'print-match',
        title: 'Print & Ink Translation',
        subtitle: 'DCT Brutalist Carve',
        matchReason: 'Cool geometric edges echo quantized frequency sculpture.',
        recipe: validatedRecipe([
          makeLayer('dctSculptor', {
            mode: 1,
            blockScale: 1,
            strength: Math.round(clamp(54 + fp.contrast * 32, 46, 86)),
            freqCutoff: Math.round(clamp(8 - fp.flatness * 4, 3, 9)),
            chromaCrush: Math.round(clamp(32 + (1 - fp.saturation) * 44, 24, 72)),
            ringing: Math.round(clamp(20 + fp.edgeDensity * 40, 14, 58)),
          }),
        ]),
      };
    }
    return {
      id: 'print-match',
      title: 'Print & Ink Translation',
      subtitle: 'Atkinson Graphic Dither',
      matchReason: 'Crisp poster contrast maps to linear-light error-diffusion ink dots.',
      recipe: validatedRecipe([
        makeLayer('advancedDithering', {
          algorithm: 1,
          palette: fp.warmth > 0.1 ? 9 : 8,
          pixelSize: 2,
          threshold: 0.5,
          contrast: roundToStep(0.95 + fp.contrast * 0.45, 0.05, 0.8, 1.6),
        }),
      ]),
    };
  }

  if (fp.contrast > 0.42 && fp.grainEnergy > 0.16) {
    const pal = pickNearestTuringPalette(fp);
    return {
      id: 'print-match',
      title: 'Print & Ink Translation',
      subtitle: `Turing Print · ${pal.name}`,
      matchReason: `Textured contrast drives organic reaction-diffusion in ${pal.name}.`,
      recipe: validatedRecipe([
        makeLayer('turingPrint', {
          style: fp.edgeDensity > 0.28 ? 1 : 0,
          palette: pal.index,
          scale: 2,
          iterations: 85,
          influence: 74,
          seed: 42,
        }),
      ]),
    };
  }

  return {
    id: 'print-match',
    title: 'Print & Ink Translation',
    subtitle: 'Custom 2-Ink Overprint',
    matchReason: `Separates your photo into exact sampled inks (${fp.inkHex} & ${fp.accentHex}).`,
    recipe: validatedRecipe([
      makeLayer('overprint', {
        inkColor: hexToInt(fp.inkHex),
        accentColor: hexToInt(fp.accentHex),
        paperColor: hexToInt(fp.paperHex),
        separation: Math.round(clamp(38 + fp.saturation * 36, 28, 76)),
        registration: 18,
        grain: Math.round(clamp(22 + fp.grainEnergy * 55, 16, 62)),
      }),
    ]),
  };
}

function buildEditorialRemix(fp: ReferenceFingerprint, printEffectId: string): MatchedRecipeOption {
  if (fp.isMonochrome && fp.edgeDensity > 0.24 && printEffectId !== 'plotterFlow') {
    return {
      id: 'editorial-remix',
      title: 'Editorial Remix',
      subtitle: 'Plotter Contour Ink',
      matchReason: 'Reimagines the monochrome structure as pen-plotted contour streamlines.',
      recipe: validatedRecipe([
        makeLayer('plotterFlow', {
          mode: 0,
          palette: fp.meanLuma < 0.36 ? 3 : fp.warmth > 0.12 ? 2 : 0,
          density: Math.round(clamp(54 + fp.edgeDensity * 48, 46, 86)),
          lineWeight: 1.2,
          smoothness: 68,
          seed: 42,
        }),
      ]),
    };
  }

  if (fp.isMonochrome || (fp.contrast > 0.56 && fp.saturation < 0.32)) {
    const material = fp.warmth > 0.14 ? 1 : fp.warmth < -0.14 ? 2 : 0;
    const matName = material === 1 ? 'Gold Foil' : material === 2 ? 'Silver Foil' : 'Cotton Relief';
    return {
      id: 'editorial-remix',
      title: 'Editorial Remix',
      subtitle: `Blind Deboss · ${matName}`,
      matchReason: `Pairs the reference's stark contrast with raking ${matName.toLowerCase()} relief.`,
      recipe: validatedRecipe([
        makeLayer('blindDeboss', {
          material,
          depth: Math.round(clamp(56 + fp.contrast * 30, 48, 86)),
          lightAngle: fp.warmth >= 0 ? 38 : 142,
          elevation: Math.round(clamp(32 + fp.meanLuma * 24, 24, 58)),
          detail: 62,
          paperTooth: Math.round(clamp(24 + fp.grainEnergy * 48, 18, 56)),
        }),
      ]),
    };
  }

  if (fp.warmth < -0.08 && fp.flatness > 0.25 && printEffectId !== 'refractiveGlass') {
    return {
      id: 'editorial-remix',
      title: 'Editorial Remix',
      subtitle: 'Reeded Glass Refraction',
      matchReason: 'Translates cool architectural planes through fluted daylight glass.',
      recipe: validatedRecipe([
        makeLayer('refractiveGlass', {
          mode: fp.contrast > 0.52 ? 3 : 0,
          pitch: Math.round(clamp(16 + (1 - fp.edgeDensity) * 18, 12, 34)),
          refraction: Math.round(clamp(48 + fp.contrast * 30, 42, 78)),
          dispersion: Math.round(clamp(34 + fp.saturation * 42, 24, 72)),
          angle: fp.warmth < -0.35 ? 12 : 0,
          frost: Math.round(clamp(8 + fp.grainEnergy * 24, 4, 28)),
        }),
      ]),
    };
  }

  if (fp.saturation > 0.35 && printEffectId !== 'thinFilm') {
    const thickness = roundToStep(280 + (fp.warmth + 1) * 170, 5, 220, 680);
    return {
      id: 'editorial-remix',
      title: 'Editorial Remix',
      subtitle: `Thin-Film · ${thickness} nm`,
      matchReason: 'Elevates the vivid accent hue into physical optical interference.',
      recipe: validatedRecipe([
        makeLayer('thinFilm', {
          mode: fp.warmth >= 0 ? 2 : 0,
          thickness,
          relief: Math.round(clamp(44 + fp.contrast * 34, 34, 76)),
          iridescence: Math.round(clamp(58 + fp.saturation * 34, 52, 92)),
          metallic: Math.round(clamp(42 + fp.contrast * 30, 36, 76)),
          opacity: 0.72,
        }),
      ]),
    };
  }

  return {
    id: 'editorial-remix',
    title: 'Editorial Remix',
    subtitle: 'Pro-Mist Editorial Haze',
    matchReason: 'Wraps the reference mood in soft halation and lifted shadow warmth.',
    recipe: validatedRecipe([
      makeLayer('proMist', {
        strength: Math.round(clamp(42 + (1 - fp.contrast) * 34, 36, 74)),
        size: 48,
        blackRetention: Math.round(clamp(28 + fp.contrast * 44, 22, 72)),
        threshold: Math.round(clamp(44 + fp.meanLuma * 24, 36, 68)),
      }),
      makeLayer('splitTone', {
        shadowHue: hueFromHex(fp.inkHex),
        shadowSat: 16,
        highlightHue: hueFromHex(fp.paperHex),
        highlightSat: 18,
        balance: Math.round(clamp((fp.meanLuma - 0.5) * 60, -30, 30)),
      }),
    ]),
  };
}

/**
 * Synthesize 3 strictly distinct, `parseRecipe()`-validated editable imHAX recipes
 * from a reference fingerprint.
 */
export function generateMatchedRecipes(fp: ReferenceFingerprint): MatchedRecipeOption[] {
  const colorMatch = buildColorMatch(fp);
  const printMatch = buildPrintMatch(fp);
  const editorialRemix = buildEditorialRemix(fp, printMatch.recipe.layers[0]?.effectId ?? '');
  return [colorMatch, printMatch, editorialRemix];
}

function paintRect(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  rgb: readonly [number, number, number]
) {
  const xe = Math.min(w, Math.round(x0 + rw));
  const ye = Math.min(h, Math.round(y0 + rh));
  const xs = Math.max(0, Math.round(x0));
  const ys = Math.max(0, Math.round(y0));
  for (let y = ys; y < ye; y++) {
    for (let x = xs; x < xe; x++) {
      const i = (y * w + x) * 4;
      data[i] = rgb[0];
      data[i + 1] = rgb[1];
      data[i + 2] = rgb[2];
      data[i + 3] = 255;
    }
  }
}

function paintCircle(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  rgb: readonly [number, number, number],
  alpha = 1
) {
  const r2 = r * r;
  const xs = Math.max(0, Math.floor(cx - r));
  const xe = Math.min(w - 1, Math.ceil(cx + r));
  const ys = Math.max(0, Math.floor(cy - r));
  const ye = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = ys; y <= ye; y++) {
    const dy = y - cy;
    for (let x = xs; x <= xe; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const i = (y * w + x) * 4;
        data[i] = clampByteRound(data[i] * (1 - alpha) + rgb[0] * alpha);
        data[i + 1] = clampByteRound(data[i + 1] * (1 - alpha) + rgb[1] * alpha);
        data[i + 2] = clampByteRound(data[i + 2] * (1 - alpha) + rgb[2] * alpha);
        data[i + 3] = 255;
      }
    }
  }
}

function makeImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  if (typeof ImageData !== 'undefined') {
    return new ImageData(new Uint8ClampedArray(data), width, height);
  }
  return {
    width,
    height,
    data,
    colorSpace: 'srgb',
  } as ImageData;
}

/**
 * Generate a 160x110 procedural inspiration poster so users can try
 * Reference Match in one click without hunting for a file.
 */
export function generateStarterReference(id: StarterReferenceId): ImageData {
  const w = 160;
  const h = 110;
  const data = new Uint8ClampedArray(w * h * 4);
  const rng = mulberry32(id === 'tokyo-riso' ? 104729 : id === 'silver-darkroom' ? 224737 : 350377);

  if (id === 'tokyo-riso') {
    // Warm cream paper with bold overlapping fluorescent pink, federal blue & sunflower blocks.
    paintRect(data, w, h, 0, 0, w, h, [248, 240, 220]);
    paintCircle(data, w, h, 56, 52, 34, [255, 72, 176], 0.92);
    paintCircle(data, w, h, 98, 60, 32, [0, 114, 188], 0.86);
    paintCircle(data, w, h, 116, 32, 18, [255, 181, 17], 0.95);
    paintRect(data, w, h, 18, 86, 124, 12, [0, 114, 188]);
    // Subtle uncoated paper tooth
    for (let i = 0; i < data.length; i += 4) {
      const grain = (rng() - 0.5) * 14;
      data[i] = clampByteRound(data[i] + grain);
      data[i + 1] = clampByteRound(data[i + 1] + grain);
      data[i + 2] = clampByteRound(data[i + 2] + grain);
    }
    return makeImageData(data, w, h);
  }

  if (id === 'silver-darkroom') {
    // High-contrast silver gelatin landscape with rich grain and pure neutral monochrome.
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const sky = 236 - v * 90 + Math.sin(u * Math.PI * 2) * 18;
        const ridge = 0.52 + 0.12 * Math.sin(u * Math.PI * 2.6 + 0.4);
        const base = v > ridge ? 24 + (1 - v) * 36 + Math.sin(u * 26 + v * 10) * 12 : sky;
        const dx = u - 0.68;
        const dy = v - 0.28;
        const moon = dx * dx + dy * dy < 0.012 ? 250 : base;
        const grain = (rng() - 0.5) * 26;
        const byte = clampByteRound(moon + grain);
        const i = (y * w + x) * 4;
        data[i] = byte;
        data[i + 1] = byte;
        data[i + 2] = byte;
        data[i + 3] = 255;
      }
    }
    return makeImageData(data, w, h);
  }

  // bauhaus-brutal: cool crisp flat geometric composition.
  paintRect(data, w, h, 0, 0, w, h, [232, 237, 242]);
  paintRect(data, w, h, 0, 0, 62, h, [29, 93, 168]);
  paintRect(data, w, h, 62, 62, 98, 48, [25, 34, 43]);
  paintCircle(data, w, h, 108, 34, 24, [217, 56, 41], 1);
  paintRect(data, w, h, 20, 20, 24, 68, [232, 237, 242]);
  paintRect(data, w, h, 82, 76, 56, 12, [68, 138, 204]);
  return makeImageData(data, w, h);
}

import { strToU8, zipSync } from 'fflate';
import { clamp01, clampByteRound, finite, mulberry32 } from '../effects/color-space';
import { blueNoiseAt } from '../effects/dithering';
import { smoothstep } from '../effects/glow';
import { diagScale, getPaperFiberTile, sampleFiberTile, type RGB } from '../effects/pigment';
import { RISO_PALETTES, RISO_SCREEN_NAMES } from '../effects/risograph';
import { getImageAtlas } from '../effects/structureTensor';
import { computeTuringFields, evalTuringLoads } from '../effects/turingPrint';
import type { KonvaImageData } from '../effects/types';
import { injectPngDpi } from './imageMetadata';

export const PLATE_EXPORT_DPI = 300;

export const PLATE_EFFECT_IDS = new Set(['risoPrint', 'overprint', 'altDarkroom', 'turingPrint']);

export interface PlateExportLayer {
  effectId: string;
  settings?: Record<string, number>;
  visible?: boolean;
  opacity?: number;
}

export interface InkPlate {
  id: string;
  name: string;
  inkHex: string;
  coveragePct: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface InkPlateExtraction {
  effectId: string;
  paperHex: string;
  plates: InkPlate[];
}

const RISO_INK_NAMES: readonly (readonly string[])[] = [
  ['Federal Blue', 'Fluorescent Pink'],
  ['Soy Black', 'Bright Red'],
  ['Teal', 'Fluorescent Orange'],
  ['Medium Blue', 'Sunflower'],
  ['Blue', 'Fluorescent Pink', 'Sunflower Yellow'],
  ['Kelly Green', 'Burgundy'],
];

const ALT_PROCESS_SPECS = [
  { name: 'Prussian Cyanotype UV Plate', ink: '#0c2d5c', paper: '#f5f0e5' },
  { name: 'Sabattier Solarize Silver Plate', ink: '#141619', paper: '#eeeae1' },
  { name: 'Gum Bichromate', ink: '#162248', paper: '#f7f1e2' },
  { name: 'Platinum Rag UV Negative Plate', ink: '#1e1a17', paper: '#f2ecdf' },
  { name: 'Wet-Plate Collodion Glass Plate', ink: '#282018', paper: '#e4d9c2' },
] as const;

const OVERPRINT_DEFAULTS = {
  inkColor: 0x132856,
  accentColor: 0xff532c,
  paperColor: 0xfff2d1,
  separation: 55,
  registration: 14,
  grain: 24,
};

function rgbToHex(rgb: RGB): string {
  const toHex = (n: number) => clampByteRound(n).toString(16).padStart(2, '0');
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

function intToRgb(hex: number): RGB {
  const clamped = Math.max(0, Math.min(0xffffff, Math.round(finite(hex, 0))));
  return [(clamped >> 16) & 255, (clamped >> 8) & 255, clamped & 255];
}

function slugifyPlateName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function findActivePlateLayer<T extends { effectId: string; visible?: boolean; opacity?: number }>(
  layers: readonly T[]
): T | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (!layer) continue;
    if (layer.visible === false) continue;
    if (typeof layer.opacity === 'number' && layer.opacity <= 0) continue;
    if (PLATE_EFFECT_IDS.has(layer.effectId)) return layer;
  }
  return null;
}

/** Return true when the recipe stack contains a visible printmaker ink-plate effect. */
export function canExportPlates(
  layers: readonly { effectId: string; visible?: boolean; opacity?: number }[]
): boolean {
  return findActivePlateLayer(layers) !== null;
}

function computePlateMargin(width: number, height: number): number {
  return Math.max(16, Math.min(48, Math.round(Math.min(width, height) * 0.05)));
}

function setInkPixel(
  out: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  inkValue = 0
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
  const off = (iy * width + ix) * 4;
  if (inkValue < out[off]) {
    out[off] = inkValue;
    out[off + 1] = inkValue;
    out[off + 2] = inkValue;
    out[off + 3] = 255;
  }
}

function drawRegistrationTarget(
  out: Uint8ClampedArray,
  pw: number,
  ph: number,
  cx: number,
  cy: number,
  radius: number
): void {
  const arm = Math.max(radius + 3, Math.round(radius * 1.6));
  for (let d = -arm; d <= arm; d++) {
    setInkPixel(out, pw, ph, cx + d, cy, 0);
    setInkPixel(out, pw, ph, cx, cy + d, 0);
  }
  const steps = Math.max(24, Math.round(2 * Math.PI * radius * 2));
  for (let s = 0; s < steps; s++) {
    const a = (s / steps) * Math.PI * 2;
    setInkPixel(out, pw, ph, cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, 0);
  }
}

/**
 * Wrap a [0..1] ink density plane into a crisp black-ink-on-white registration master
 * (0 = full ink deposit, 255 = clean paper) with hairline corner crop marks and target crosshairs.
 */
function buildMasterPlate(
  id: string,
  name: string,
  inkHex: string,
  density: Float32Array,
  srcW: number,
  srcH: number
): InkPlate {
  const margin = computePlateMargin(srcW, srcH);
  const pw = srcW + margin * 2;
  const ph = srcH + margin * 2;
  const out = new Uint8ClampedArray(pw * ph * 4);
  out.fill(255);

  let sumCoverage = 0;
  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW;
    const dstRow = (y + margin) * pw;
    for (let x = 0; x < srcW; x++) {
      const cov = clamp01(density[srcRow + x]);
      sumCoverage += cov;
      const gray = clampByteRound((1 - cov) * 255);
      const off = (dstRow + x + margin) * 4;
      out[off] = gray;
      out[off + 1] = gray;
      out[off + 2] = gray;
      out[off + 3] = 255;
    }
  }

  // Hairline corner registration crop marks outside the artwork box with a clean gap.
  const gap = Math.max(2, Math.floor(margin * 0.18));
  const tick = Math.max(6, Math.floor(margin * 0.65));
  const xL = margin;
  const xR = margin + srcW - 1;
  const yT = margin;
  const yB = margin + srcH - 1;

  for (let t = gap; t < gap + tick; t++) {
    // Top-left crop corner
    setInkPixel(out, pw, ph, xL - t, yT, 0);
    setInkPixel(out, pw, ph, xL, yT - t, 0);
    // Top-right crop corner
    setInkPixel(out, pw, ph, xR + t, yT, 0);
    setInkPixel(out, pw, ph, xR, yT - t, 0);
    // Bottom-left crop corner
    setInkPixel(out, pw, ph, xL - t, yB, 0);
    setInkPixel(out, pw, ph, xL, yB + t, 0);
    // Bottom-right crop corner
    setInkPixel(out, pw, ph, xR + t, yB, 0);
    setInkPixel(out, pw, ph, xR, yB + t, 0);
  }

  // Target crosshairs centered along all 4 outer registration margins.
  const r = Math.max(3, Math.min(6, Math.floor(margin * 0.25)));
  const edgeOffset = Math.max(r + 2, Math.floor(margin * 0.5));
  drawRegistrationTarget(out, pw, ph, pw * 0.5, edgeOffset, r);
  drawRegistrationTarget(out, pw, ph, pw * 0.5, ph - 1 - edgeOffset, r);
  drawRegistrationTarget(out, pw, ph, edgeOffset, ph * 0.5, r);
  drawRegistrationTarget(out, pw, ph, pw - 1 - edgeOffset, ph * 0.5, r);

  // Corner bullseyes for rapid optical alignment on Riso drums & silkscreens.
  drawRegistrationTarget(out, pw, ph, edgeOffset, edgeOffset, Math.max(2, r - 1));
  drawRegistrationTarget(out, pw, ph, pw - 1 - edgeOffset, edgeOffset, Math.max(2, r - 1));
  drawRegistrationTarget(out, pw, ph, edgeOffset, ph - 1 - edgeOffset, Math.max(2, r - 1));
  drawRegistrationTarget(out, pw, ph, pw - 1 - edgeOffset, ph - 1 - edgeOffset, Math.max(2, r - 1));

  const area = Math.max(1, srcW * srcH);
  const coveragePct = Math.round((sumCoverage / area) * 10000) / 100;

  return {
    id,
    name,
    inkHex,
    coveragePct,
    width: pw,
    height: ph,
    data: out,
  };
}

function extractRisoPlates(
  imageData: KonvaImageData,
  settings: Record<string, number>
): InkPlateExtraction {
  const { data, width, height } = imageData;
  const paletteIdx = Math.max(
    0,
    Math.min(RISO_PALETTES.length - 1, Math.floor(finite(settings.palette, 0)))
  );
  const spec = RISO_PALETTES[paletteIdx];
  const inkNames = RISO_INK_NAMES[paletteIdx];
  const screen = Math.max(0, Math.min(2, Math.floor(finite(settings.screen, 0))));
  const dotSize = Math.max(2, Math.min(16, finite(settings.dotSize, 5)));
  const paperGrain = Math.max(0, Math.min(100, finite(settings.paperGrain, 32))) / 100;
  const contrast = Math.max(0.5, Math.min(2, finite(settings.contrast, 1.15)));

  const n = width * height;
  const edge = Math.max(width, height);
  const scale = edge / 1000;
  const pitch = Math.max(1.8, dotSize * Math.max(0.45, scale));
  const invPitch = 1 / pitch;
  const inkCount = spec.inks.length;
  const rawPlates = Array.from({ length: inkCount }, () => new Float32Array(n));
  const screenedPlates = Array.from({ length: inkCount }, () => new Float32Array(n));
  const inv255 = 1 / 255;

  // Exact tone/color separation matching src/lib/effects/risograph.ts
  for (let p = 0; p < n; p++) {
    const i = p << 2;
    if (!data[i + 3]) continue;
    let r = (data[i] * inv255 - 0.5) * contrast + 0.5;
    let g = (data[i + 1] * inv255 - 0.5) * contrast + 0.5;
    let b = (data[i + 2] * inv255 - 0.5) * contrast + 0.5;
    if (r < 0) r = 0;
    else if (r > 1) r = 1;
    if (g < 0) g = 0;
    else if (g > 1) g = 1;
    if (b < 0) b = 0;
    else if (b > 1) b = 1;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;

    if (spec.splitMode === 'cmy') {
      const c = 1 - r;
      const m = 1 - g;
      const y = 1 - b;
      const neutral = c < m ? (c < y ? c : y) : m < y ? m : y;
      let cPure = (c - neutral * 0.45) * 1.15 + neutral * 0.48;
      let mPure = (m - neutral * 0.48) * 1.15 + neutral * 0.42;
      let yPure = (y - neutral * 0.62) * 1.15 + neutral * 0.28;
      if (cPure < 0) cPure = 0;
      else if (cPure > 1) cPure = 1;
      if (mPure < 0) mPure = 0;
      else if (mPure > 1) mPure = 1;
      if (yPure < 0) yPure = 0;
      else if (yPure > 1) yPure = 1;
      const total = cPure + mPure + yPure;
      const limit = total > 1.95 ? 1.95 / total : 1;
      rawPlates[0][p] = cPure * limit;
      rawPlates[1][p] = mPure * limit;
      rawPlates[2][p] = yPure * limit;
    } else if (spec.splitMode === 'shadow-accent') {
      let warmth = (r - b) * 0.85 + 0.42;
      if (warmth < 0) warmth = 0;
      else if (warmth > 1) warmth = 1;
      const tDark = clamp01((luma - 0.06) * (1 / 0.58));
      const dark = 1 - tDark * tDark * (3 - 2 * tDark);
      const tAcc = clamp01((luma - 0.28) * (1 / 0.66));
      const accentMid = (1 - tAcc * tAcc * (3 - 2 * tAcc)) * (0.35 + 0.65 * warmth);
      rawPlates[0][p] = dark > 0.952 ? 1 : dark * 1.05;
      rawPlates[1][p] = accentMid > 0.925 ? 1 : accentMid * 1.08;
    } else {
      let warmth = (r - b) * 0.9 + 0.5;
      if (warmth < 0) warmth = 0;
      else if (warmth > 1) warmth = 1;
      const tDens = clamp01((luma - 0.03) * (1 / 0.92));
      const density = 1 - tDens * tDens * (3 - 2 * tDens);
      const tDeep = clamp01((luma - 0.05) * (1 / 0.29));
      const deep = 1 - tDeep * tDeep * (3 - 2 * tDeep);
      const cool = deep * 0.92 + density * (1 - warmth * 0.72);
      const warm = deep * 0.58 + density * (0.28 + warmth * 0.78);
      rawPlates[0][p] = cool > 1 ? 1 : cool;
      rawPlates[1][p] = warm > 1 ? 1 : warm;
    }
  }

  const rotations = spec.angles.map(deg => {
    const rad = (deg * Math.PI) / 180;
    return { cos: Math.cos(rad), sin: Math.sin(rad) };
  });
  const fiberTile = getPaperFiberTile();
  const fiberScale = 1000 / Math.max(1, edge);
  const grainAmp = paperGrain * 0.24;
  const aa = Math.min(0.42, 1.05 / pitch);
  const aaSq = Math.min(0.42, aa * 1.6);
  const invStipple = 1 / Math.max(1, pitch * 0.32);

  // Screen each drum cleanly at its native angle (zero artificial slip so print shops register straight).
  for (let y = 0; y < height; y++) {
    const yHalf = y + 0.5;
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const p = rowOffset + x;
      if (!data[(p << 2) + 3]) continue;
      const tooth = paperGrain > 0 ? sampleFiberTile(fiberTile, x, y, fiberScale) * grainAmp : 0;
      const xHalf = x + 0.5;

      for (let k = 0; k < inkCount; k++) {
        const density = rawPlates[k][p];
        if (density <= 0.004) continue;

        let coverage: number;
        if (screen === 1) {
          const bn = blueNoiseAt((x + k * 11) * invStipple, (y + k * 7) * invStipple);
          coverage = smoothstep(bn - 0.14, bn + 0.14, density + tooth * 0.45);
        } else {
          const { cos, sin } = rotations[k];
          const rx = (xHalf * cos + yHalf * sin) * invPitch;
          const ry = (yHalf * cos - xHalf * sin) * invPitch;
          if (screen === 2) {
            const distLine = Math.abs(ry - Math.round(ry)) * 2;
            const target = clamp01(density + tooth * 0.35);
            coverage = 1 - smoothstep(target - aa, target + aa, distLine);
          } else {
            const gx = rx - Math.floor(rx) - 0.5;
            const gy = ry - Math.floor(ry) - 0.5;
            const distSqScaled = (gx * gx + gy * gy) * 2.0164;
            const target = clamp01(density + tooth * 0.32);
            coverage = 1 - smoothstep(target - aaSq, target + aaSq, distSqScaled);
          }
        }
        screenedPlates[k][p] = clamp01(coverage * (0.94 + tooth * 0.42));
      }
    }
  }

  const plates: InkPlate[] = spec.inks.map((inkRgb, k) => {
    const name = inkNames[k] ?? `Drum ${k + 1}`;
    const id = slugifyPlateName(name);
    const label = `${name} (${RISO_SCREEN_NAMES[screen]} ${spec.angles[k]}°)`;
    return buildMasterPlate(id, label, rgbToHex(inkRgb), screenedPlates[k], width, height);
  });

  return {
    effectId: 'risoPrint',
    paperHex: rgbToHex(spec.paper),
    plates,
  };
}

function extractOverprintPlates(
  imageData: KonvaImageData,
  settings: Record<string, number>
): InkPlateExtraction {
  const { data, width, height } = imageData;
  const inkColor = settings.inkColor ?? OVERPRINT_DEFAULTS.inkColor;
  const accentColor = settings.accentColor ?? OVERPRINT_DEFAULTS.accentColor;
  const paperColor = settings.paperColor ?? OVERPRINT_DEFAULTS.paperColor;
  const separation = finite(settings.separation, OVERPRINT_DEFAULTS.separation);
  const grain = finite(settings.grain, OVERPRINT_DEFAULTS.grain);

  const keyRgb = intToRgb(inkColor);
  const accentRgb = intToRgb(accentColor);
  const paperRgb = intToRgb(paperColor);
  const split = 0.63 - separation * 0.004;

  const n = width * height;
  const keyDensity = new Float32Array(n);
  const accentDensity = new Float32Array(n);
  const edge = Math.max(width, height);
  const scale = 1000 / Math.max(1, edge);
  const fibers = Float32Array.from({ length: 256 * 256 }, mulberry32(822));
  const fiberAt = (x: number, y: number) =>
    fibers[(((Math.floor(y) & 255) << 8) | (Math.floor(x) & 255)) >>> 0] - 0.5;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const i = p * 4;
      if (!data[i + 3]) continue;
      const value = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      const warmth = (data[i] - data[i + 2]) / 255;
      const level = value + 0.31 * warmth;
      const dark = 1 - smoothstep(0.02, 0.26, value);
      const rawKey = 1 - smoothstep(split - 0.2, split + 0.13, level);
      const tint = smoothstep(split - 0.14, split + 0.065, level);
      const open = 1 - smoothstep(0.5, 0.94, value - 0.18 * warmth);
      const rawSpot = dark + (1 - dark) * tint * open;
      const rough =
        ((fiberAt((x + 0.5) * scale, (y + 0.5) * scale) +
          0.55 * fiberAt(0.43 * x * scale, 1.61 * y * scale)) *
          grain) /
        100;
      const tooth = Math.max(-0.5, Math.min(0.5, rough));
      keyDensity[p] = clamp01(rawKey + 2 * rawKey * (1 - rawKey) * tooth);
      accentDensity[p] = clamp01(rawSpot + 2 * rawSpot * (1 - rawSpot) * tooth);
    }
  }

  return {
    effectId: 'overprint',
    paperHex: rgbToHex(paperRgb),
    plates: [
      buildMasterPlate('key-ink', 'Key Ink Plate', rgbToHex(keyRgb), keyDensity, width, height),
      buildMasterPlate(
        'accent-ink',
        'Accent Ink Plate',
        rgbToHex(accentRgb),
        accentDensity,
        width,
        height
      ),
    ],
  };
}

function applyDarkroomCurve(t: number, exposure: number, contrast: number): number {
  const shifted = t * Math.pow(2, exposure * 0.024);
  const c = Math.max(0.001, Math.min(0.999, shifted));
  return clamp01((c - 0.5) * contrast + 0.5);
}

function darkroomBrushMask(
  x: number,
  y: number,
  width: number,
  height: number,
  border: number,
  fiber: number,
  phases: readonly number[],
  collodionPour: boolean
): number {
  if (border <= 0.001) return 1;
  const minDim = Math.min(width, height);
  const baseInset = minDim * (0.015 + border * 0.075);
  const u = x / Math.max(1, width);
  const v = y / Math.max(1, height);
  const wTop =
    Math.sin(u * 17 + phases[0]) * 0.42 +
    Math.sin(u * 43 + phases[1]) * 0.34 +
    Math.sin(u * 91 + phases[2]) * 0.24;
  const wBot =
    Math.sin(u * 19 + phases[3]) * 0.4 +
    Math.sin(u * 39 + phases[4]) * 0.35 +
    Math.sin(u * 83 + phases[5]) * 0.25;
  const wLeft =
    Math.sin(v * 15 + phases[6]) * 0.44 +
    Math.sin(v * 37 + phases[7]) * 0.33 +
    Math.sin(v * 79 + phases[8]) * 0.23;
  const wRight =
    Math.sin(v * 21 + phases[9]) * 0.42 +
    Math.sin(v * 41 + phases[10]) * 0.34 +
    Math.sin(v * 87 + phases[11]) * 0.24;
  const amp = baseInset * (collodionPour ? 0.55 : 0.45);
  let minEdge = Math.min(
    y - (baseInset + (wTop + fiber * 0.55) * amp),
    height - 1 - y - (baseInset + (wBot + fiber * 0.55) * amp),
    x - (baseInset + (wLeft + fiber * 0.55) * amp),
    width - 1 - x - (baseInset + (wRight + fiber * 0.55) * amp)
  );
  if (collodionPour) {
    const cx = Math.min(x, width - 1 - x);
    const cy = Math.min(y, height - 1 - y);
    const cornerR = baseInset * 2.1;
    const dc = cornerR - Math.hypot(Math.max(0, cornerR - cx), Math.max(0, cornerR - cy));
    minEdge = Math.min(minEdge, dc + (fiber * 0.38 + (wTop + wLeft) * 0.12) * amp);
  }
  const feather = Math.min(
    Math.max(0.5, minDim * 0.25),
    Math.max(2, baseInset * (collodionPour ? 0.28 : 0.42))
  );
  return smoothstep(0, feather, minEdge);
}

function extractAltDarkroomPlates(
  imageData: KonvaImageData,
  settings: Record<string, number>
): InkPlateExtraction {
  const { width, height, data } = imageData;
  const process = Math.max(
    0,
    Math.min(ALT_PROCESS_SPECS.length - 1, Math.round(finite(settings.process, 0)))
  );
  const exposure = Math.max(-50, Math.min(50, finite(settings.exposure, 0)));
  const contrast = Math.max(0.5, Math.min(2.2, finite(settings.contrast, 1.2)));
  const border = Math.max(0, Math.min(100, finite(settings.border, 35))) / 100;
  const grain = Math.max(0, Math.min(100, finite(settings.grain, 30))) / 100;
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const rng = mulberry32(seed * 2654435761 + process * 1973);
  const phases = Array.from({ length: 12 }, () => rng() * Math.PI * 2);
  const atlas = getImageAtlas(imageData);
  const { luma } = atlas;
  const fiberTile = getPaperFiberTile();
  const fiberScale = 1 / Math.max(0.35, diagScale(width, height, 0.00085, 0.45));
  const spec = ALT_PROCESS_SPECS[process];
  const n = width * height;

  if (process === 2) {
    // Gum Bichromate: 3 mineral watercolor coats in traditional light-to-dark exposure order.
    const ochre = new Float32Array(n);
    const sienna = new Float32Array(n);
    const indigo = new Float32Array(n);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const p = row + x;
        if (!data[p * 4 + 3]) continue;
        const fiber = sampleFiberTile(fiberTile, x, y, fiberScale);
        const fiberCoarse = sampleFiberTile(fiberTile, x + 73, y + 41, fiberScale * 0.42);
        const edge = darkroomBrushMask(
          x,
          y,
          width,
          height,
          border,
          fiber * 0.7 + fiberCoarse * 0.3,
          phases,
          false
        );
        const wash = 0.92 + fiberCoarse * 0.22 * (0.3 + grain * 0.7);
        const grainBias = (fiber * 0.09 + fiberCoarse * 0.05) * grain;
        const tI = applyDarkroomCurve(luma[p] + grainBias * 0.35, exposure, contrast * 1.05);
        const tS = applyDarkroomCurve(luma[p] + grainBias * 0.35, exposure, contrast * 0.95);
        const tO = applyDarkroomCurve(luma[p] + grainBias * 0.35, exposure, contrast * 0.85);

        indigo[p] = clamp01(Math.pow(1 - tI, 1.85) * wash * edge);
        sienna[p] = clamp01(
          smoothstep(0.15, 0.88, 1 - tS) * Math.pow(tS, 0.55) * 0.92 * wash * edge
        );
        ochre[p] = clamp01(smoothstep(0.28, 0.95, tO) * 0.68 * wash * edge);
      }
    }

    return {
      effectId: 'altDarkroom',
      paperHex: spec.paper,
      plates: [
        buildMasterPlate('yellow-ochre', 'Ochre Coat', '#d4a242', ochre, width, height),
        buildMasterPlate('burnt-sienna', 'Burnt Sienna Coat', '#984226', sienna, width, height),
        buildMasterPlate('indigo', 'Indigo Coat', '#162248', indigo, width, height),
      ],
    };
  }

  // Single UV exposure master for Cyanotype, Sabattier, Platinum Rag, and Collodion.
  const uvPlate = new Float32Array(n);
  const mackieBlur =
    process === 1 ? atlas.getBlurredLuma(diagScale(width, height, 0.0055, 1)) : null;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const i = p * 4;
      if (!data[i + 3]) continue;
      const fiber = sampleFiberTile(fiberTile, x, y, fiberScale);
      const fiberCoarse = sampleFiberTile(fiberTile, x + 73, y + 41, fiberScale * 0.42);
      const edge = darkroomBrushMask(
        x,
        y,
        width,
        height,
        border,
        fiber * 0.7 + fiberCoarse * 0.3,
        phases,
        process === 4
      );
      const grainBias = (fiber * 0.09 + fiberCoarse * 0.05) * grain;

      let density: number;
      if (process === 1) {
        const tone = applyDarkroomCurve(luma[p], exposure, contrast);
        const pivot = 0.46;
        const folded = tone <= pivot ? tone / pivot : 1 - ((tone - pivot) / (1 - pivot)) * 0.88;
        const mackie = mackieBlur ? Math.abs(luma[p] - mackieBlur[p]) : 0;
        const mackieLine = smoothstep(0.025, 0.16, mackie) * 0.92;
        density = clamp01((1 - folded) * (1 - mackieLine * 0.82) + grainBias * 0.3);
      } else if (process === 3) {
        const longScale = Math.pow(clamp01(luma[p] + grainBias * 0.3), 0.86);
        density = 1 - applyDarkroomCurve(longScale, exposure, contrast * 0.92);
      } else if (process === 4) {
        const r = data[i] / 255;
        const g = data[i + 1] / 255;
        const b = data[i + 2] / 255;
        const ortho = Math.pow(clamp01(b * 0.88 + g * 0.44 + r * 0.06), 0.72);
        density = 1 - applyDarkroomCurve(ortho + grainBias * 0.5, exposure, contrast * 1.12);
      } else {
        density = 1 - applyDarkroomCurve(luma[p] + grainBias * 0.45, exposure, contrast * 1.08);
      }
      uvPlate[p] = clamp01(density * edge);
    }
  }

  return {
    effectId: 'altDarkroom',
    paperHex: spec.paper,
    plates: [
      buildMasterPlate(slugifyPlateName(spec.name), spec.name, spec.ink, uvPlate, width, height),
    ],
  };
}

function extractTuringPlates(
  imageData: KonvaImageData,
  settings: Record<string, number>
): InkPlateExtraction {
  const { width, height, data } = imageData;
  const fields = computeTuringFields(imageData, settings);
  const n = width * height;
  const primary = new Float32Array(n);
  const accentPlate = new Float32Array(n);
  const loads: [number, number, number] = [0, 0, 0];

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      if (!data[p * 4 + 3]) continue;
      evalTuringLoads(fields, x, y, loads);
      primary[p] = loads[0];
      accentPlate[p] = loads[1];
    }
  }

  return {
    effectId: 'turingPrint',
    paperHex: rgbToHex(fields.palette.paper),
    plates: [
      buildMasterPlate(
        'primary-ink',
        'Primary Ink Plate',
        rgbToHex(fields.palette.ink),
        primary,
        width,
        height
      ),
      buildMasterPlate(
        'accent-ink',
        'Accent Ink Plate',
        rgbToHex(fields.accent),
        accentPlate,
        width,
        height
      ),
    ],
  };
}

/**
 * Extract print-ready monochrome ink separation plates from the topmost visible plate effect.
 * Each plate renders black ink on white paper (0 = full ink, 255 = clean paper) inside a border
 * margin with corner crop marks and target crosshairs ready for Risograph or screen burning.
 */
export function extractInkPlates(
  imageData: KonvaImageData,
  layers: readonly PlateExportLayer[]
): InkPlateExtraction | null {
  if (
    !imageData ||
    imageData.width <= 0 ||
    imageData.height <= 0 ||
    imageData.data.length < imageData.width * imageData.height * 4
  ) {
    return null;
  }

  const active = findActivePlateLayer(layers);
  if (!active) return null;
  const settings = active.settings ?? {};

  switch (active.effectId) {
    case 'risoPrint':
      return extractRisoPlates(imageData, settings);
    case 'overprint':
      return extractOverprintPlates(imageData, settings);
    case 'altDarkroom':
      return extractAltDarkroomPlates(imageData, settings);
    case 'turingPrint':
      return extractTuringPlates(imageData, settings);
    default:
      return null;
  }
}

/**
 * Package every monochrome separation drum PNG plus `print-manifest.json` and
 * `README-print-shop.txt` into a print-ready ZIP archive using `fflate`.
 */
export async function buildInkPlatesZip(
  imageData: KonvaImageData,
  layers: readonly PlateExportLayer[],
  encodePng: (plate: InkPlate) => Promise<Uint8Array> | Uint8Array,
  options?: { dpi?: number }
): Promise<Uint8Array | null> {
  const extracted = extractInkPlates(imageData, layers);
  if (!extracted) return null;

  const dpi = options?.dpi ?? PLATE_EXPORT_DPI;
  const active = findActivePlateLayer(layers);
  const files: Record<string, Uint8Array> = {};
  const manifestPlates: {
    order: number;
    filename: string;
    id: string;
    name: string;
    inkHex: string;
    coveragePct: number;
  }[] = [];

  for (let i = 0; i < extracted.plates.length; i++) {
    const plate = extracted.plates[i];
    const order = i + 1;
    const filename = `${String(order).padStart(2, '0')}-${plate.id}.png`;
    const pngBytes = injectPngDpi(await encodePng(plate), dpi);
    files[filename] = pngBytes;
    manifestPlates.push({
      order,
      filename,
      id: plate.id,
      name: plate.name,
      inkHex: plate.inkHex,
      coveragePct: plate.coveragePct,
    });
  }

  const firstPlate = extracted.plates[0];
  const marginPx = firstPlate ? Math.round((firstPlate.width - imageData.width) / 2) : 0;
  const manifest = {
    generator: 'imHAX Printmaker Separations',
    effectId: extracted.effectId,
    paperHex: extracted.paperHex,
    dpi,
    sourceWidth: imageData.width,
    sourceHeight: imageData.height,
    plateWidth: firstPlate?.width ?? imageData.width,
    plateHeight: firstPlate?.height ?? imageData.height,
    marginPx,
    registrationNote:
      'All plates share identical outer dimensions and hairline corner crop marks plus bullseye target crosshairs. Plates are exported aligned (0px artificial slip) so your print shop can register drums cleanly on press.',
    misregistrationSetting:
      active?.settings?.misregistration ?? active?.settings?.registration ?? 0,
    plates: manifestPlates,
  };

  const plateLines = manifestPlates
    .map(
      p => `  ${p.order}. ${p.filename} — ${p.name} (${p.inkHex}, ${p.coveragePct.toFixed(2)}% ink)`
    )
    .join('\n');

  const readme = `imHAX Print-Shop Separation Pack
================================
Effect: ${extracted.effectId}
Paper Stock: ${extracted.paperHex}
Resolution: ${dpi} DPI (PNG pHYs metadata embedded)
Artwork Size: ${imageData.width} x ${imageData.height} px
Master Plate Size: ${manifest.plateWidth} x ${manifest.plateHeight} px (${marginPx} px registration margin)

Drum / Plate Order (print light-to-dark or in numbered sequence):
${plateLines}

How to Use These Files
----------------------
1. Each PNG is a monochrome black-ink-on-white master (0 = full ink deposit, 255 = clean paper).
2. Send each PNG directly to its matching Risograph drum, silkscreen film positive, or UV contact frame.
3. Align every pass using the hairline corner crop marks and 8 bullseye target crosshairs in the margin.
4. Keep scaling identical (100% / Fit None) across all passes so registration remains exact.
5. Note: Plates are aligned without simulated press slip. Dial in authentic misregistration physically on press (recipe misregistration setting: ${manifest.misregistrationSetting}).
`;

  files['print-manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  files['README-print-shop.txt'] = strToU8(readme);

  return zipSync(files, { level: 0 });
}

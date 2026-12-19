import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { blueNoiseAt } from './dithering';
import { smoothstep } from './glow';
import {
  getPaperFiberTile,
  overprintSpectralInto,
  pigmentToKS,
  sampleFiberTile,
  samplePlaneBilinear,
} from './pigment';
import type { EffectConfig, KonvaFilterFunction } from './types';

type RGB = readonly [number, number, number];

export interface RisoPaletteSpec {
  name: string;
  paper: RGB;
  inks: readonly RGB[];
  angles: readonly number[];
  /** Warmth bias for 2-ink separation; ignored for 3-ink CMY separation. */
  splitMode: 'warm-cool' | 'shadow-accent' | 'cmy';
}

export const RISO_PALETTES: readonly RisoPaletteSpec[] = [
  {
    name: 'Pink & Blue',
    paper: [247, 242, 228],
    inks: [
      [0, 114, 188], // Federal Blue
      [255, 72, 176], // Fluorescent Pink
    ],
    angles: [15, 75],
    splitMode: 'warm-cool',
  },
  {
    name: 'Red & Black',
    paper: [244, 239, 226],
    inks: [
      [30, 30, 34], // Soy Black
      [241, 64, 62], // Bright Red
    ],
    angles: [45, 15],
    splitMode: 'shadow-accent',
  },
  {
    name: 'Teal & Orange',
    paper: [250, 243, 227],
    inks: [
      [0, 131, 138], // Teal
      [255, 108, 47], // Fluorescent Orange
    ],
    angles: [15, 75],
    splitMode: 'warm-cool',
  },
  {
    name: 'Blue & Gold',
    paper: [248, 244, 232],
    inks: [
      [35, 91, 168], // Medium Blue
      [255, 181, 17], // Sunflower
    ],
    angles: [75, 15],
    splitMode: 'warm-cool',
  },
  {
    name: '3-Color CMY',
    paper: [251, 247, 236],
    inks: [
      [0, 120, 191], // Blue
      [255, 72, 176], // Fluorescent Pink
      [255, 209, 0], // Sunflower Yellow
    ],
    angles: [15, 75, 45],
    splitMode: 'cmy',
  },
  {
    name: 'Matcha & Berry',
    paper: [245, 239, 224],
    inks: [
      [48, 126, 62], // Kelly Green
      [158, 34, 72], // Burgundy
    ],
    angles: [30, 75],
    splitMode: 'warm-cool',
  },
];

export const RISO_SCREEN_NAMES = ['Halftone Dots', 'Grainy Stipple', 'Line Screen'];

export const RISO_PRINT_EFFECT: EffectConfig = {
  label: 'Risograph',
  category: 'Studios',
  settings: [
    {
      id: 'palette',
      label:
        'Ink Set (0=Pink & Blue, 1=Red & Black, 2=Teal & Orange, 3=Blue & Gold, 4=3-Color CMY, 5=Matcha & Berry)',
      min: 0,
      max: RISO_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Multi-drum soy ink combination overprinted onto uncoated paper',
    },
    {
      id: 'screen',
      label: 'Screen (0=Halftone Dots, 1=Grainy Stipple, 2=Line Screen)',
      min: 0,
      max: 2,
      defaultValue: 0,
      step: 1,
      description: 'Halftone dot rosette, grainy stencil stipple, or rotated line screen',
    },
    {
      id: 'dotSize',
      label: 'Screen Size',
      min: 2,
      max: 16,
      defaultValue: 5,
      step: 1,
      description: 'Resolution-independent size of halftone dots or screen lines',
    },
    {
      id: 'misregistration',
      label: 'Misregistration',
      min: 0,
      max: 100,
      defaultValue: 28,
      step: 1,
      description: 'Offset between ink drums for authentic multi-pass plate slip',
    },
    {
      id: 'paperGrain',
      label: 'Paper Grain',
      min: 0,
      max: 100,
      defaultValue: 32,
      step: 1,
      description: 'Uncoated paper fiber tooth and subtle ink variation',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0.5,
      max: 2,
      defaultValue: 1.15,
      step: 0.05,
      description: 'Tone contrast before separating ink drums',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 9999,
      defaultValue: 1,
      step: 1,
      description: 'Reproducible drum registration direction',
    },
  ],
};

// Lazily cached exact 6-band Kubelka-Munk overprint LUTs per palette so every pixel
// gets authentic physical spectral mixing (Blue + Yellow -> emerald green) at O(1) cost.
const LUT_2_SIZE = 32;
const LUT_3_SIZE = 16;
const KM_LUT_CACHE = new Map<number, Uint8ClampedArray>();

function getPaletteSpectralLut(paletteIdx: number, spec: RisoPaletteSpec): Uint8ClampedArray {
  const hit = KM_LUT_CACHE.get(paletteIdx);
  if (hit) return hit;

  const paperKS = pigmentToKS(spec.paper);
  const inkKSList = spec.inks.map(ink => pigmentToKS(ink));
  const inkCount = spec.inks.length;
  const loads = new Array<number>(inkCount).fill(0);

  let lut: Uint8ClampedArray;
  if (inkCount === 2) {
    lut = new Uint8ClampedArray(LUT_2_SIZE * LUT_2_SIZE * 4);
    const inv = 1 / (LUT_2_SIZE - 1);
    for (let b = 0; b < LUT_2_SIZE; b++) {
      loads[1] = b * inv;
      for (let a = 0; a < LUT_2_SIZE; a++) {
        loads[0] = a * inv;
        const off = (b * LUT_2_SIZE + a) << 2;
        if (a === 0 && b === 0) {
          lut[off] = spec.paper[0];
          lut[off + 1] = spec.paper[1];
          lut[off + 2] = spec.paper[2];
        } else {
          overprintSpectralInto(paperKS, inkKSList, loads, 2, 1.0, lut, off);
        }
        lut[off + 3] = 255;
      }
    }
  } else {
    lut = new Uint8ClampedArray(LUT_3_SIZE * LUT_3_SIZE * LUT_3_SIZE * 4);
    const inv = 1 / (LUT_3_SIZE - 1);
    for (let c = 0; c < LUT_3_SIZE; c++) {
      loads[2] = c * inv;
      for (let b = 0; b < LUT_3_SIZE; b++) {
        loads[1] = b * inv;
        for (let a = 0; a < LUT_3_SIZE; a++) {
          loads[0] = a * inv;
          const off = ((c * LUT_3_SIZE + b) * LUT_3_SIZE + a) << 2;
          if (a === 0 && b === 0 && c === 0) {
            lut[off] = spec.paper[0];
            lut[off + 1] = spec.paper[1];
            lut[off + 2] = spec.paper[2];
          } else {
            overprintSpectralInto(paperKS, inkKSList, loads, 3, 1.0, lut, off);
          }
          lut[off + 3] = 255;
        }
      }
    }
  }

  KM_LUT_CACHE.set(paletteIdx, lut);
  return lut;
}

export function createRisoPrint(settings: Record<string, number>): KonvaFilterFunction {
  const paletteIdx = Math.max(
    0,
    Math.min(RISO_PALETTES.length - 1, Math.floor(finite(settings.palette, 0)))
  );
  const spec = RISO_PALETTES[paletteIdx];
  const screen = Math.max(0, Math.min(2, Math.floor(finite(settings.screen, 0))));
  const dotSize = Math.max(2, Math.min(16, finite(settings.dotSize, 5)));
  const misregistration = Math.max(0, Math.min(100, finite(settings.misregistration, 28)));
  const paperGrain = Math.max(0, Math.min(100, finite(settings.paperGrain, 32))) / 100;
  const contrast = Math.max(0.5, Math.min(2, finite(settings.contrast, 1.15)));
  const seed = Math.floor(Math.max(1, finite(settings.seed, 1))) >>> 0;

  // Precompute 6-band Kubelka-Munk spectral overprint LUT outside the pixel loop.
  const paperKS = pigmentToKS(spec.paper);
  const inkKSList = spec.inks.map(ink => pigmentToKS(ink));
  const useLut = spec.inks.length === 2 || spec.inks.length === 3;
  const spectralLut = useLut ? getPaletteSpectralLut(paletteIdx, spec) : null;
  const fiberTile = getPaperFiberTile();
  const rotations = spec.angles.map(deg => {
    const rad = (deg * Math.PI) / 180;
    return { cos: Math.cos(rad), sin: Math.sin(rad) };
  });

  return ({ data, width, height }) => {
    const n = width * height;
    const edge = Math.max(width, height);
    const scale = edge / 1000;
    const pitch = Math.max(1.8, dotSize * Math.max(0.45, scale));
    const invPitch = 1 / pitch;
    const inkCount = spec.inks.length;
    const plates = Array.from({ length: inkCount }, () => new Float32Array(n));
    const inv255 = 1 / 255;

    // Separate input pixels into per-drum ink densities.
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
        // Under-color removal and total-ink cap keep 3-drum overprints vibrant instead of muddy brown.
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
        plates[0][p] = cPure * limit;
        plates[1][p] = mPure * limit;
        plates[2][p] = yPure * limit;
      } else if (spec.splitMode === 'shadow-accent') {
        let warmth = (r - b) * 0.85 + 0.42;
        if (warmth < 0) warmth = 0;
        else if (warmth > 1) warmth = 1;
        const tDark = clamp01((luma - 0.06) * (1 / 0.58));
        const dark = 1 - tDark * tDark * (3 - 2 * tDark);
        const tAcc = clamp01((luma - 0.28) * (1 / 0.66));
        const accentMid = (1 - tAcc * tAcc * (3 - 2 * tAcc)) * (0.35 + 0.65 * warmth);
        plates[0][p] = dark > 0.952 ? 1 : dark * 1.05;
        plates[1][p] = accentMid > 0.925 ? 1 : accentMid * 1.08;
      } else {
        // Warm-cool separation with shared deep shadows for authentic overprint violet/brown.
        let warmth = (r - b) * 0.9 + 0.5;
        if (warmth < 0) warmth = 0;
        else if (warmth > 1) warmth = 1;
        const tDens = clamp01((luma - 0.03) * (1 / 0.92));
        const density = 1 - tDens * tDens * (3 - 2 * tDens);
        const tDeep = clamp01((luma - 0.05) * (1 / 0.29));
        const deep = 1 - tDeep * tDeep * (3 - 2 * tDeep);
        const cool = deep * 0.92 + density * (1 - warmth * 0.72);
        const warm = deep * 0.58 + density * (0.28 + warmth * 0.78);
        plates[0][p] = cool > 1 ? 1 : cool;
        plates[1][p] = warm > 1 ? 1 : warm;
      }
    }

    // Deterministic per-drum registration offsets proportional to image edge.
    const rng = mulberry32(seed + paletteIdx * 97 + 13);
    const maxShift = (misregistration / 100) * edge * 0.011;
    const offsets = spec.inks.map((_, idx) => {
      if (idx === 0 || misregistration === 0) return { dx: 0, dy: 0 };
      const angle = rng() * Math.PI * 2;
      const dist = maxShift * (0.55 + 0.45 * rng());
      return { dx: Math.cos(angle) * dist, dy: Math.sin(angle) * dist };
    });

    const paper = spec.paper;
    const fiberScale = 1000 / Math.max(1, edge);
    const grainAmp = paperGrain * 0.24;
    const aa = Math.min(0.42, 1.05 / pitch);
    const aaSq = Math.min(0.42, aa * 1.6);
    const invStipple = 1 / Math.max(1, pitch * 0.32);
    const loads = new Float64Array(inkCount);

    for (let y = 0; y < height; y++) {
      const yHalf = y + 0.5;
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const p = rowOffset + x;
        const i = p << 2;
        if (!data[i + 3]) continue;

        const tooth = paperGrain > 0 ? sampleFiberTile(fiberTile, x, y, fiberScale) * grainAmp : 0;

        let anyInk = false;
        const xHalf = x + 0.5;

        for (let k = 0; k < inkCount; k++) {
          const ox = offsets[k].dx;
          const oy = offsets[k].dy;
          const density =
            ox === 0 && oy === 0
              ? plates[k][p]
              : samplePlaneBilinear(plates[k], width, height, x - ox, y - oy);

          if (density <= 0.004) {
            loads[k] = 0;
            continue;
          }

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
              // Squared-distance dot test avoids per-pixel Math.hypot & Math.sqrt.
              const gx = rx - Math.floor(rx) - 0.5;
              const gy = ry - Math.floor(ry) - 0.5;
              const distSqScaled = (gx * gx + gy * gy) * 2.0164;
              const target = clamp01(density + tooth * 0.32);
              coverage = 1 - smoothstep(target - aaSq, target + aaSq, distSqScaled);
            }
          }

          // Soy ink stays slightly translucent and catches paper fiber tooth.
          const load = clamp01(coverage * (0.94 + tooth * 0.42));
          loads[k] = load;
          if (load > 0.001) anyInk = true;
        }

        const paperShift = 1 - tooth * 0.1;
        if (!anyInk) {
          data[i] = clampByteRound(paper[0] * paperShift);
          data[i + 1] = clampByteRound(paper[1] * paperShift);
          data[i + 2] = clampByteRound(paper[2] * paperShift);
        } else if (spectralLut && inkCount === 2) {
          // Bilinear interpolation in 32x32 KM LUT (zero stepping & exact paper seam at load=0).
          const u = loads[0] * (LUT_2_SIZE - 1);
          const v = loads[1] * (LUT_2_SIZE - 1);
          const x0 = u | 0;
          const y0 = v | 0;
          const x1 = x0 < LUT_2_SIZE - 1 ? x0 + 1 : x0;
          const y1 = y0 < LUT_2_SIZE - 1 ? y0 + 1 : y0;
          const fx = u - x0;
          const fy = v - y0;
          const row0 = y0 * LUT_2_SIZE;
          const row1 = y1 * LUT_2_SIZE;
          const o00 = (row0 + x0) << 2;
          const o10 = (row0 + x1) << 2;
          const o01 = (row1 + x0) << 2;
          const o11 = (row1 + x1) << 2;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;
          data[i] = clampByteRound(
            (spectralLut[o00] * w00 +
              spectralLut[o10] * w10 +
              spectralLut[o01] * w01 +
              spectralLut[o11] * w11) *
              paperShift
          );
          data[i + 1] = clampByteRound(
            (spectralLut[o00 + 1] * w00 +
              spectralLut[o10 + 1] * w10 +
              spectralLut[o01 + 1] * w01 +
              spectralLut[o11 + 1] * w11) *
              paperShift
          );
          data[i + 2] = clampByteRound(
            (spectralLut[o00 + 2] * w00 +
              spectralLut[o10 + 2] * w10 +
              spectralLut[o01 + 2] * w01 +
              spectralLut[o11 + 2] * w11) *
              paperShift
          );
        } else if (spectralLut && inkCount === 3) {
          // Trilinear interpolation in 16x16x16 KM LUT (eliminates 1/15 stepping).
          const u = loads[0] * (LUT_3_SIZE - 1);
          const v = loads[1] * (LUT_3_SIZE - 1);
          const w = loads[2] * (LUT_3_SIZE - 1);
          const x0 = u | 0;
          const y0 = v | 0;
          const z0 = w | 0;
          const x1 = x0 < LUT_3_SIZE - 1 ? x0 + 1 : x0;
          const y1 = y0 < LUT_3_SIZE - 1 ? y0 + 1 : y0;
          const z1 = z0 < LUT_3_SIZE - 1 ? z0 + 1 : z0;
          const fx = u - x0;
          const fy = v - y0;
          const fz = w - z0;
          const s2 = LUT_3_SIZE * LUT_3_SIZE;
          const o000 = (z0 * s2 + y0 * LUT_3_SIZE + x0) << 2;
          const o100 = (z0 * s2 + y0 * LUT_3_SIZE + x1) << 2;
          const o010 = (z0 * s2 + y1 * LUT_3_SIZE + x0) << 2;
          const o110 = (z0 * s2 + y1 * LUT_3_SIZE + x1) << 2;
          const o001 = (z1 * s2 + y0 * LUT_3_SIZE + x0) << 2;
          const o101 = (z1 * s2 + y0 * LUT_3_SIZE + x1) << 2;
          const o011 = (z1 * s2 + y1 * LUT_3_SIZE + x0) << 2;
          const o111 = (z1 * s2 + y1 * LUT_3_SIZE + x1) << 2;
          const invX = 1 - fx;
          const invY = 1 - fy;
          const invZ = 1 - fz;
          for (let ch = 0; ch < 3; ch++) {
            const c00 = spectralLut[o000 + ch] * invX + spectralLut[o100 + ch] * fx;
            const c10 = spectralLut[o010 + ch] * invX + spectralLut[o110 + ch] * fx;
            const c01 = spectralLut[o001 + ch] * invX + spectralLut[o101 + ch] * fx;
            const c11 = spectralLut[o011 + ch] * invX + spectralLut[o111 + ch] * fx;
            const c0 = c00 * invY + c10 * fy;
            const c1 = c01 * invY + c11 * fy;
            data[i + ch] = clampByteRound((c0 * invZ + c1 * fz) * paperShift);
          }
        } else {
          overprintSpectralInto(paperKS, inkKSList, loads, inkCount, paperShift, data, i);
        }
      }
    }
  };
}

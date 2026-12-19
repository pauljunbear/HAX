import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { blueNoiseAt } from './dithering';
import { smoothstep } from './glow';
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

const fiberTable = Float32Array.from({ length: 256 * 256 }, mulberry32(9137));

function paperFiber(x: number, y: number): number {
  const ix = ((Math.floor(x) & 255) + 256) & 255;
  const iy = ((Math.floor(y) & 255) + 256) & 255;
  return fiberTable[(iy << 8) | ix] - 0.5;
}

function sampleBilinearPlane(
  plane: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number
): number {
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const r0 = y0 * width;
  const r1 = y1 * width;
  const a = plane[r0 + x0] + (plane[r0 + x1] - plane[r0 + x0]) * fx;
  const b = plane[r1 + x0] + (plane[r1 + x1] - plane[r1 + x0]) * fx;
  return a + (b - a) * fy;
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

  // Subtractive absorption per ink channel: paper * (1 - absorption * coverage)
  const absorptions = spec.inks.map(ink => [1 - ink[0] / 255, 1 - ink[1] / 255, 1 - ink[2] / 255]);
  const rotations = spec.angles.map(deg => {
    const rad = (deg * Math.PI) / 180;
    return { cos: Math.cos(rad), sin: Math.sin(rad) };
  });

  return ({ data, width, height }) => {
    const n = width * height;
    const edge = Math.max(width, height);
    const scale = edge / 1000;
    const pitch = Math.max(1.8, dotSize * Math.max(0.45, scale));
    const inkCount = spec.inks.length;
    const plates = Array.from({ length: inkCount }, () => new Float32Array(n));

    // Separate input pixels into per-drum ink densities.
    for (let p = 0; p < n; p++) {
      const i = p << 2;
      if (!data[i + 3]) continue;
      const r = clamp01((data[i] / 255 - 0.5) * contrast + 0.5);
      const g = clamp01((data[i + 1] / 255 - 0.5) * contrast + 0.5);
      const b = clamp01((data[i + 2] / 255 - 0.5) * contrast + 0.5);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      if (spec.splitMode === 'cmy') {
        // Under-color removal and total-ink cap keep 3-drum overprints vibrant instead of muddy brown.
        const c = clamp01(1 - r);
        const m = clamp01(1 - g);
        const y = clamp01(1 - b);
        const neutral = Math.min(c, m, y);
        const cPure = clamp01((c - neutral * 0.45) * 1.15 + neutral * 0.48);
        const mPure = clamp01((m - neutral * 0.48) * 1.15 + neutral * 0.42);
        const yPure = clamp01((y - neutral * 0.62) * 1.15 + neutral * 0.28);
        const total = cPure + mPure + yPure;
        const limit = total > 1.95 ? 1.95 / total : 1;
        plates[0][p] = clamp01(cPure * limit);
        plates[1][p] = clamp01(mPure * limit);
        plates[2][p] = clamp01(yPure * limit);
      } else if (spec.splitMode === 'shadow-accent') {
        const warmth = clamp01((r - b) * 0.85 + 0.42);
        const dark = 1 - smoothstep(0.06, 0.64, luma);
        const accentMid = (1 - smoothstep(0.28, 0.94, luma)) * (0.35 + 0.65 * warmth);
        plates[0][p] = clamp01(dark * 1.05);
        plates[1][p] = clamp01(accentMid * 1.08);
      } else {
        // Warm-cool separation with shared deep shadows for authentic overprint violet/brown.
        const warmth = clamp01((r - b) * 0.9 + 0.5);
        const density = 1 - smoothstep(0.03, 0.95, luma);
        const deep = 1 - smoothstep(0.05, 0.34, luma);
        const coolInk = clamp01(deep * 0.92 + density * (1 - warmth * 0.72));
        const warmInk = clamp01(deep * 0.58 + density * (0.28 + warmth * 0.78));
        plates[0][p] = coolInk;
        plates[1][p] = warmInk;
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
    const grainAmp = paperGrain * 0.34;
    const aa = Math.min(0.42, 1.05 / pitch);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (!data[i + 3]) continue;

        const tooth =
          paperGrain > 0
            ? (paperFiber(x * fiberScale * 1.15, y * fiberScale * 1.15) +
                0.55 * paperFiber(x * fiberScale * 0.47, y * fiberScale * 1.83)) *
              grainAmp
            : 0;

        let outR = paper[0];
        let outG = paper[1];
        let outB = paper[2];

        for (let k = 0; k < inkCount; k++) {
          const density = sampleBilinearPlane(
            plates[k],
            width,
            height,
            x - offsets[k].dx,
            y - offsets[k].dy
          );
          if (density <= 0.004) continue;

          let coverage: number;
          if (screen === 1) {
            const bn = blueNoiseAt(
              (x + k * 11) / Math.max(1, pitch * 0.32),
              (y + k * 7) / Math.max(1, pitch * 0.32)
            );
            coverage = smoothstep(bn - 0.14, bn + 0.14, density + tooth * 0.45);
          } else {
            const { cos, sin } = rotations[k];
            const rx = ((x + 0.5) * cos + (y + 0.5) * sin) / pitch;
            const ry = ((y + 0.5) * cos - (x + 0.5) * sin) / pitch;
            if (screen === 2) {
              const distLine = Math.abs(ry - Math.round(ry)) * 2;
              const target = clamp01(density + tooth * 0.35);
              coverage = 1 - smoothstep(target - aa, target + aa, distLine);
            } else {
              const gx = rx - Math.floor(rx) - 0.5;
              const gy = ry - Math.floor(ry) - 0.5;
              const dist = Math.hypot(gx, gy) * 1.42;
              const radius = Math.sqrt(clamp01(density + tooth * 0.32));
              coverage = 1 - smoothstep(radius - aa, radius + aa, dist);
            }
          }

          // Soy ink stays slightly translucent and catches paper fiber variation.
          const inkLoad = clamp01(coverage * (0.9 + tooth * 0.45));
          const abs = absorptions[k];
          outR *= 1 - abs[0] * inkLoad;
          outG *= 1 - abs[1] * inkLoad;
          outB *= 1 - abs[2] * inkLoad;
        }

        const paperShift = 1 - tooth * 0.14;
        data[i] = clampByteRound(outR * paperShift);
        data[i + 1] = clampByteRound(outG * paperShift);
        data[i + 2] = clampByteRound(outB * paperShift);
      }
    }
  };
}

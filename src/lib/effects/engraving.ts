import { blurPlane } from '../performance/OptimizedBlur';
import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { blueNoiseAt } from './dithering';
import { smoothstep } from './glow';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

type RGB = readonly [number, number, number];

export interface EngravingPalette {
  name: string;
  ink: RGB;
  paper: RGB;
}

export const ENGRAVING_MODE_NAMES = ['Mezzotint Stipple', 'Currency Lines', 'Crosshatch Etch'];

export const ENGRAVING_PALETTES: readonly EngravingPalette[] = [
  { name: 'Banknote', ink: [19, 32, 27], paper: [244, 239, 227] },
  { name: 'Proof Black', ink: [20, 20, 20], paper: [250, 248, 243] },
  { name: 'Blueprint', ink: [20, 58, 110], paper: [242, 247, 251] },
  { name: 'Sanguine', ink: [142, 41, 31], paper: [247, 238, 219] },
];

export const ENGRAVING_EFFECT: EffectConfig = {
  label: 'Copperplate',
  category: 'Texture',
  settings: [
    {
      id: 'mode',
      label: 'Style (0=Mezzotint Stipple, 1=Currency Lines, 2=Crosshatch Etch)',
      min: 0,
      max: ENGRAVING_MODE_NAMES.length - 1,
      defaultValue: 1,
      step: 1,
      description:
        'Mezzotint stipple dots, currency wave lines, or multi-pass copperplate crosshatch',
    },
    {
      id: 'palette',
      label: 'Ink & Paper (0=Banknote, 1=Proof Black, 2=Blueprint, 3=Sanguine)',
      min: 0,
      max: ENGRAVING_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Archival ink and paper stock color combination',
    },
    {
      id: 'density',
      label: 'Line Density',
      min: 20,
      max: 160,
      defaultValue: 72,
      step: 1,
      description: 'Resolution-independent density of engraved cuts or stipple dots',
    },
    {
      id: 'angle',
      label: 'Angle (°)',
      min: -90,
      max: 90,
      defaultValue: 22,
      step: 1,
      description: 'Primary direction of engraved lines or hatching passes',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0.5,
      max: 2.2,
      defaultValue: 1.25,
      step: 0.05,
      description: 'Contrast applied before engraving',
    },
    {
      id: 'paperGrain',
      label: 'Paper Grain',
      min: 0,
      max: 100,
      defaultValue: 22,
      step: 1,
      description: 'Cotton rag texture and subtle burin pressure variation',
    },
  ],
};

const ragNoise = Float32Array.from({ length: 256 * 256 }, mulberry32(3191));
function ragAt(x: number, y: number): number {
  const ix = ((Math.floor(x) & 255) + 256) & 255;
  const iy = ((Math.floor(y) & 255) + 256) & 255;
  return ragNoise[(iy << 8) | ix] - 0.5;
}

function luma01(data: Uint8ClampedArray, i: number): number {
  return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
}

function buildElevation({ data, width, height }: KonvaImageData, step: number) {
  const w = Math.max(1, Math.ceil(width / step));
  const h = Math.max(1, Math.ceil(height / step));
  const values = new Float32Array(w * h);
  const weights = new Float32Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.min(h - 1, Math.floor(y / step)) * w;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3];
      if (!a) continue;
      const p = row + Math.min(w - 1, Math.floor(x / step));
      values[p] += luma01(data, i) * a;
      weights[p] += a;
    }
  }
  for (let p = 0; p < values.length; p++) values[p] = weights[p] ? values[p] / weights[p] : 1;
  blurPlane(values, values, weights, w, h, 2.2);
  return (x: number, y: number) => {
    const u = Math.min(w - 1, Math.max(0, (x + 0.5) / step - 0.5));
    const v = Math.min(h - 1, Math.max(0, (y + 0.5) / step - 0.5));
    const x0 = Math.floor(u),
      y0 = Math.floor(v);
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const fx = u - x0,
      fy = v - y0;
    const a = values[y0 * w + x0] + (values[y0 * w + x1] - values[y0 * w + x0]) * fx;
    const b = values[y1 * w + x0] + (values[y1 * w + x1] - values[y1 * w + x0]) * fx;
    return a + (b - a) * fy;
  };
}

export function createEngraving(settings: Record<string, number>): KonvaFilterFunction {
  const mode = Math.max(0, Math.min(2, Math.floor(finite(settings.mode, 1))));
  const palIdx = Math.max(
    0,
    Math.min(ENGRAVING_PALETTES.length - 1, Math.floor(finite(settings.palette, 0)))
  );
  const { ink, paper } = ENGRAVING_PALETTES[palIdx];
  const density = Math.max(20, Math.min(160, finite(settings.density, 72)));
  const angle = Math.max(-90, Math.min(90, finite(settings.angle, 22)));
  const contrast = Math.max(0.5, Math.min(2.2, finite(settings.contrast, 1.25)));
  const paperGrain = Math.max(0, Math.min(100, finite(settings.paperGrain, 22))) / 100;

  const rad1 = (angle * Math.PI) / 180;
  const c1 = Math.cos(rad1),
    s1 = Math.sin(rad1);
  const rad2 = ((angle - 60) * Math.PI) / 180;
  const c2 = Math.cos(rad2),
    s2 = Math.sin(rad2);
  const rad3 = ((angle + 60) * Math.PI) / 180;
  const c3 = Math.cos(rad3),
    s3 = Math.sin(rad3);

  return image => {
    const { data, width, height } = image;
    const edge = Math.max(width, height);
    const pitch = Math.max(1.5, edge / density);
    const guide = mode === 1 ? buildElevation(image, Math.max(1, pitch / 2.5)) : null;
    // Compute smoothed structure-tensor contour tangent & low-pass luma once before mutating pixels.
    const atlas = mode === 1 || mode === 2 ? getImageAtlas(image) : null;
    const tensor = atlas ? atlas.tensor : null;
    const smoothLuma = atlas ? atlas.getBlurredLuma(Math.max(2, Math.round(pitch * 0.7))) : null;
    const aa = Math.min(0.45, 1.15 / pitch);
    const grainScale = 1000 / Math.max(1, edge);
    const invPitch = 1 / pitch;
    const invPitch118 = 1 / (pitch * 1.18);
    const invPitch105 = 1 / (pitch * 1.05);
    const invPitch095 = 1 / (pitch * 0.95);

    for (let y = 0; y < height; y++) {
      const yHalf = y + 0.5;
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const p = rowOffset + x;
        const i = p * 4;
        if (!data[i + 3]) continue;

        const rawTone = clamp01((luma01(data, i) - 0.5) * contrast + 0.5);
        const darkness = 1 - rawTone;
        const rag =
          paperGrain > 0
            ? ragAt(x * grainScale * 1.3, y * grainScale * 1.3) * paperGrain * 0.28
            : 0;

        let inkCoverage: number;
        if (mode === 0) {
          // Mezzotint stipple: crisp blue-noise archival dot distribution scaled by density.
          const step = Math.max(0.6, pitch * 0.22);
          const bn = blueNoiseAt(x / step, y / step);
          const shaped = Math.pow(clamp01(darkness + rag * 0.5), 0.92);
          inkCoverage = smoothstep(bn - 0.08, bn + 0.08, shaped);
        } else {
          // Fixed burin-angle base coordinates + bounded smooth contour phase warp.
          // Avoids origin-centered (y*bx - x*by)/pitch phase explosion (dv/dtheta = u)
          // and uses hemisphere-invariant tangent projection to eliminate sign-flip seams.
          const xHalf = x + 0.5;
          let disp = 0;
          if (tensor && smoothLuma) {
            const tOff = p * 4;
            const tx = tensor[tOff];
            const ty = tensor[tOff + 1];
            const coh = tensor[tOff + 2];
            // (tx*c1 + ty*s1)*(ty*c1 - tx*s1) == 0.5*sin(2*(theta_t - theta_1)):
            // invariant under (tx, ty) -> (-tx, -ty), strictly bounded in [-0.5, 0.5].
            const tAlong = tx * c1 + ty * s1;
            const tAcross = ty * c1 - tx * s1;
            const tangentBias = tAlong * tAcross * coh * 0.45;
            const lumaWarp = (smoothLuma[p] - 0.5) * 1.1;
            disp = lumaWarp + tangentBias;
            if (disp < -1.1) disp = -1.1;
            else if (disp > 1.1) disp = 1.1;
          }

          if (mode === 1) {
            // Currency wave engraving: smooth relief + bounded contour warp + shadow cross-cut.
            const relief = guide!(x, y);
            const u = (xHalf * c1 + yHalf * s1) * invPitch;
            const vBase = (yHalf * c1 - xHalf * s1) * invPitch;
            const wave =
              Math.sin(u * 0.34) * 0.16 + (relief - 0.5) * 0.95 + disp * 0.65 + rag * 0.18;
            const clampedWave = wave < -1.1 ? -1.1 : wave > 1.1 ? 1.1 : wave;
            const lineDist = Math.abs(vBase + clampedWave - Math.round(vBase + clampedWave)) * 2;
            const strokeWidth = clamp01(darkness * 1.18 + rag * 0.22);
            let primary = 1 - smoothstep(strokeWidth - aa, strokeWidth + aa, lineDist);

            if (darkness > 0.56) {
              const v2 = (yHalf * c2 - xHalf * s2) * invPitch118 + disp * 0.35;
              const dist2 = Math.abs(v2 - Math.round(v2)) * 2;
              const crossWidth = clamp01((darkness - 0.56) * 2.1);
              const secondary = 1 - smoothstep(crossWidth - aa, crossWidth + aa, dist2);
              primary = Math.max(primary, secondary * 0.92);
            }
            inkCoverage = primary;
          } else {
            // 3-pass contour-warped copperplate crosshatch etching (uniform from origin to far corner).
            const jitter = rag * 0.24;
            const v1 = (yHalf * c1 - xHalf * s1) * invPitch + disp + jitter;
            const d1 = Math.abs(v1 - Math.round(v1)) * 2;
            const w1 = clamp01((darkness - 0.08) * 1.25);
            let hatch = 1 - smoothstep(w1 - aa, w1 + aa, d1);

            if (darkness > 0.36) {
              const v2 = (yHalf * c2 - xHalf * s2) * invPitch105 - disp * 0.65 - jitter;
              const d2 = Math.abs(v2 - Math.round(v2)) * 2;
              const w2 = clamp01((darkness - 0.36) * 1.45);
              hatch = Math.max(hatch, 1 - smoothstep(w2 - aa, w2 + aa, d2));
            }
            if (darkness > 0.66) {
              const v3 = (yHalf * c3 - xHalf * s3) * invPitch095 + disp * 0.45 + jitter;
              const d3 = Math.abs(v3 - Math.round(v3)) * 2;
              const w3 = clamp01((darkness - 0.66) * 2.1);
              hatch = Math.max(hatch, 1 - smoothstep(w3 - aa, w3 + aa, d3));
            }
            inkCoverage = hatch;
          }
        }

        const paperShade = 1 - rag * 0.16;
        for (let c = 0; c < 3; c++) {
          const pVal = paper[c] * paperShade;
          data[i + c] = clampByteRound(pVal + (ink[c] - pVal) * inkCoverage);
        }
      }
    }
  };
}

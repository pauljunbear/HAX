import { clamp01, finite, linearToSrgbByte, mulberry32, SRGB_TO_LINEAR } from './color-space';
import { smoothstep } from './glow';
import {
  diagScale,
  getPaperFiberTile,
  overprintSpectralInto,
  pigmentToKS,
  sampleFiberTile,
  samplePlaneBilinear,
  type Spectral6,
} from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const ALT_PROCESS_NAMES = [
  'Prussian Cyanotype',
  'Sabattier Solarize',
  'Gum Bichromate',
  'Platinum Rag',
  'Wet-Plate Collodion',
] as const;

export const ALT_DARKROOM_SWATCHES: Record<number, readonly string[]> = {
  0: ['#0c2d5c', '#1a6c94', '#f5f0e5'],
  1: ['#141619', '#c8cdd4', '#ece8df'],
  2: ['#162248', '#984226', '#d4a242'],
  3: ['#221e1b', '#584c42', '#f2ecdf'],
  4: ['#241c15', '#8b775f', '#e4d9c2'],
};

export const ALT_DARKROOM_EFFECT: EffectConfig = {
  label: 'Alt Darkroom',
  category: 'Studios',
  settings: [
    {
      id: 'process',
      label:
        'Process (0=Prussian Cyanotype, 1=Sabattier Solarize, 2=Gum Bichromate, 3=Platinum Rag, 4=Wet-Plate Collodion)',
      min: 0,
      max: ALT_PROCESS_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Historic 19th-century UV contact print or darkroom emulsion process',
    },
    {
      id: 'exposure',
      label: 'Exposure',
      min: -50,
      max: 50,
      defaultValue: 0,
      step: 1,
      description: 'Contact-frame UV or enlarger print exposure shift',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0.5,
      max: 2.2,
      defaultValue: 1.2,
      step: 0.05,
      description: 'Sensitometric characteristic curve steepness',
    },
    {
      id: 'border',
      label: 'Emulsion Border',
      min: 0,
      max: 100,
      defaultValue: 35,
      step: 1,
      description: 'Hand-brushed sensitizer edge or hand-poured wet-plate collodion frame',
    },
    {
      id: 'grain',
      label: 'Paper Grain',
      min: 0,
      max: 100,
      defaultValue: 30,
      step: 1,
      description: 'Mineral pigment settling and cotton rag fiber absorption texture',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed for hand-brushed edges, pours, and wash variations',
    },
  ],
};

function applyPrintCurve(t: number, exposure: number, contrast: number): number {
  const shifted = t * Math.pow(2, exposure * 0.024);
  const c = Math.max(0.001, Math.min(0.999, shifted));
  const centered = (c - 0.5) * contrast + 0.5;
  return clamp01(centered);
}

/** Deterministic brush-stroke edge profile in [0..1] simulating hand-coated UV emulsion. */
function brushMask(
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

  // Normalized coordinates along each edge for multi-harmonic bristle streaks.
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
  const dTop = y - (baseInset + (wTop + fiber * 0.55) * amp);
  const dBot = height - 1 - y - (baseInset + (wBot + fiber * 0.55) * amp);
  const dLeft = x - (baseInset + (wLeft + fiber * 0.55) * amp);
  const dRight = width - 1 - x - (baseInset + (wRight + fiber * 0.55) * amp);

  let minEdge = Math.min(dTop, dBot, dLeft, dRight);

  if (collodionPour) {
    // Organic rounded glass-plate corners where poured collodion recedes.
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

export function createAltDarkroom(
  settings: Record<string, number | undefined> = {}
): KonvaFilterFunction {
  const process = Math.max(
    0,
    Math.min(ALT_PROCESS_NAMES.length - 1, Math.round(finite(settings.process, 0)))
  );
  const exposure = Math.max(-50, Math.min(50, finite(settings.exposure, 0)));
  const contrast = Math.max(0.5, Math.min(2.2, finite(settings.contrast, 1.2)));
  const border = Math.max(0, Math.min(100, finite(settings.border, 35))) / 100;
  const grain = Math.max(0, Math.min(100, finite(settings.grain, 30))) / 100;
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  return function altDarkroomFilter(imageData) {
    const { data, width, height } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const rng = mulberry32(seed * 2654435761 + process * 1973);
    const phases = Array.from({ length: 12 }, () => rng() * Math.PI * 2);
    const jitterOX = (rng() - 0.5) * 1.4;
    const jitterOY = (rng() - 0.5) * 1.4;

    const atlas = getImageAtlas({ width, height, data });
    const luma = atlas.luma;
    const mackieBlur =
      process === 1 ? atlas.getBlurredLuma(diagScale(width, height, 0.0055, 1)) : null;
    const fiberTile = getPaperFiberTile();
    const fiberScale = 1 / Math.max(0.35, diagScale(width, height, 0.00085, 0.45));

    // Precompute Kubelka-Munk spectral paper & pigment K/S ratios outside pixel loop.
    let paperKS: Spectral6;
    let inkKS: Spectral6[] = [];
    let rawPaperRGB: readonly [number, number, number];
    const loads = [0, 0, 0];

    if (process === 0) {
      // Prussian Cyanotype
      rawPaperRGB = [245, 240, 229];
      paperKS = pigmentToKS(rawPaperRGB);
      inkKS = [
        pigmentToKS([12, 45, 92]), // Deep Prussian Blue
        pigmentToKS([26, 108, 148]), // Midtone iron-salt Turquoise
      ];
    } else if (process === 1) {
      // Sabattier Solarize (silver-gelatin cool neutral print)
      rawPaperRGB = [238, 234, 225];
      paperKS = pigmentToKS(rawPaperRGB);
      inkKS = [
        pigmentToKS([20, 22, 26]), // Neutral silver-selenium Dmax
        pigmentToKS([95, 104, 118]), // Silvery solarized halftone veil
      ];
    } else if (process === 2) {
      // Gum Bichromate (3-coat hand-registered mineral watercolor)
      rawPaperRGB = [247, 241, 226];
      paperKS = pigmentToKS(rawPaperRGB);
      inkKS = [
        pigmentToKS([22, 34, 72]), // Indigo shadows
        pigmentToKS([152, 66, 38]), // Burnt Sienna midtones
        pigmentToKS([212, 162, 66]), // Yellow Ochre warm highlights
      ];
    } else if (process === 3) {
      // Platinum Rag (warm neutral platinum-palladium matte print)
      rawPaperRGB = [242, 236, 223];
      paperKS = pigmentToKS(rawPaperRGB);
      inkKS = [
        pigmentToKS([30, 26, 23]), // Velvety Palladium Dmax
        pigmentToKS([92, 80, 68]), // Warm Platinum midtone umber
      ];
    } else {
      // Wet-Plate Collodion (ambertype/glass plate silver-sepia + dark border pour)
      rawPaperRGB = [228, 217, 194];
      paperKS = pigmentToKS(rawPaperRGB);
      inkKS = [
        pigmentToKS([40, 32, 24]), // Aged silver-sepia shadow deposit
        pigmentToKS([128, 108, 82]), // Collodion mid-tan haze
      ];
    }

    // Subtle misregistration offsets for 3-coat Gum Bichromate.
    const gumShift = diagScale(width, height, 0.0022, 0.8);
    const shiftX1 = (rng() - 0.5) * 2 * gumShift;
    const shiftY1 = (rng() - 0.5) * 2 * gumShift;
    const shiftX2 = (rng() - 0.5) * 2 * gumShift;
    const shiftY2 = (rng() - 0.5) * 2 * gumShift;

    // Raw paper baseline for border edge fallback (dark amber glass edge for Collodion).
    const borderR = process === 4 ? 0.025 : SRGB_TO_LINEAR[rawPaperRGB[0]];
    const borderG = process === 4 ? 0.02 : SRGB_TO_LINEAR[rawPaperRGB[1]];
    const borderB = process === 4 ? 0.017 : SRGB_TO_LINEAR[rawPaperRGB[2]];

    const outPx = new Uint8ClampedArray(4);

    for (let y = 0; y < height; y++) {
      const vNorm = y / Math.max(1, height);
      const row = y * width;

      for (let x = 0; x < width; x++) {
        const uNorm = x / Math.max(1, width);
        const p = row + x;
        const i = p * 4;
        const a = data[i + 3];
        if (a === 0) continue;

        const rLin = SRGB_TO_LINEAR[data[i]];
        const gLin = SRGB_TO_LINEAR[data[i + 1]];
        const bLin = SRGB_TO_LINEAR[data[i + 2]];

        const fiber = sampleFiberTile(fiberTile, x, y, fiberScale);
        const fiberCoarse = sampleFiberTile(fiberTile, x + 73, y + 41, fiberScale * 0.42);
        const edge = brushMask(
          x,
          y,
          width,
          height,
          border,
          fiber * 0.7 + fiberCoarse * 0.3,
          phases,
          process === 4
        );

        const paperShift = Math.max(
          0.84,
          Math.min(1.06, 1 + (fiber * 0.065 + fiberCoarse * 0.04) * (0.25 + grain * 1.15))
        );
        const grainBias = (fiber * 0.09 + fiberCoarse * 0.05) * grain;

        // Per-process tonal mapping & Kubelka-Munk spectral ink deposition.
        let inkCount = 2;
        if (process === 0) {
          // Prussian Cyanotype: rich blue shadows rolling smoothly through luminous turquoise midtones.
          const tone = applyPrintCurve(luma[p] + grainBias * 0.45, exposure, contrast * 1.08);
          const density = clamp01(1 - tone);
          const prussian = Math.pow(density, 1.32) * 1.18;
          const cyan = smoothstep(0.08, 0.78, density) * (1 - density * 0.35) * 0.62;
          loads[0] = prussian * edge;
          loads[1] = cyan * edge;
          inkCount = 2;
        } else if (process === 1) {
          // Sabattier Solarize: folded H&D exposure curve + glowing silver Mackie edge halos!
          const tone = applyPrintCurve(luma[p], exposure, contrast);
          // Solarization reversal folds midtones/shadows back up while leaving deep blacks anchored.
          const pivot = 0.46;
          const folded = tone <= pivot ? tone / pivot : 1 - ((tone - pivot) / (1 - pivot)) * 0.88;
          const mackie = mackieBlur ? Math.abs(luma[p] - mackieBlur[p]) : 0;
          const mackieLine = smoothstep(0.025, 0.16, mackie) * 0.92;
          const density = clamp01((1 - folded) * (1 - mackieLine * 0.82) + grainBias * 0.3);
          loads[0] = Math.pow(density, 1.45) * 1.25 * edge;
          loads[1] = (smoothstep(0.12, 0.65, folded) * 0.28 + grain * 0.06) * edge;
          inkCount = 2;
        } else if (process === 2) {
          // Gum Bichromate: 3 hand-registered watercolor mineral coats (Indigo, Sienna, Ochre).
          const lIndigo = samplePlaneBilinear(luma, width, height, x, y);
          const lSienna = samplePlaneBilinear(luma, width, height, x + shiftX1, y + shiftY1);
          const lOchre = samplePlaneBilinear(luma, width, height, x + shiftX2, y + shiftY2);

          const wash = 0.92 + fiberCoarse * 0.22 * (0.3 + grain * 0.7);
          const tI = applyPrintCurve(lIndigo + grainBias * 0.35, exposure, contrast * 1.05);
          const tS = applyPrintCurve(lSienna + grainBias * 0.35, exposure, contrast * 0.95);
          const tO = applyPrintCurve(lOchre + grainBias * 0.35, exposure, contrast * 0.85);

          loads[0] = Math.pow(1 - tI, 1.85) * 1.15 * wash * edge;
          loads[1] = smoothstep(0.15, 0.88, 1 - tS) * Math.pow(tS, 0.55) * 0.92 * wash * edge;
          loads[2] = smoothstep(0.28, 0.95, tO) * 0.48 * wash * edge;
          inkCount = 3;
        } else if (process === 3) {
          // Platinum Rag: ultra-long tonal scale velvety matte platinum-palladium print.
          const raw = luma[p] + grainBias * 0.3;
          // Gentle logarithmic toe/shoulder expansion preserves subtle shadow & highlight nuance.
          const longScale = Math.pow(clamp01(raw), 0.86);
          const tone = applyPrintCurve(longScale, exposure, contrast * 0.92);
          const d = 1 - tone;
          loads[0] = Math.pow(d, 1.55) * 1.12 * edge;
          loads[1] = smoothstep(0.04, 0.82, d) * (1 - d * 0.3) * 0.46 * edge;
          inkCount = 2;
        } else {
          // Wet-Plate Collodion: authentic blue-sensitive orthochromatic emulsion!
          // Heavy blue/cyan sensitivity lifts skies to luminous milky silver while dropping reds dark.
          const orthoRaw = Math.min(1, bLin * 0.88 + gLin * 0.44 + rLin * 0.06);
          const ortho = Math.pow(clamp01(orthoRaw), 0.72);
          // Subtle organic poured chemical swirl & gentle corner vignette.
          const dx = uNorm - 0.5 + jitterOX * 0.05;
          const dy = vNorm - 0.5 + jitterOY * 0.05;
          const r2 = dx * dx + dy * dy;
          const vig = smoothstep(0.26, 0.72, r2) * (0.2 + border * 0.26);
          const swirl = Math.sin(dx * 9 - dy * 7 + fiberCoarse * 2.1) * 0.032 * (0.3 + grain * 0.7);
          const tone = applyPrintCurve(
            ortho - vig + swirl + grainBias * 0.5,
            exposure,
            contrast * 1.12
          );
          const d = 1 - tone;
          loads[0] = Math.pow(d, 1.48) * 1.14 * edge;
          loads[1] = (smoothstep(0.12, 0.8, d) * 0.36 + vig * 0.32) * edge;
          inkCount = 2;
        }

        overprintSpectralInto(paperKS, inkKS, loads, inkCount, paperShift, outPx, 0);

        // Smoothly transition into uncoated archival paper (or dark ambrotype glass edge for Collodion).
        if (edge < 0.999) {
          const pr = SRGB_TO_LINEAR[outPx[0]];
          const pg = SRGB_TO_LINEAR[outPx[1]];
          const pb = SRGB_TO_LINEAR[outPx[2]];
          const mix = edge;
          const inv = 1 - mix;
          data[i] = linearToSrgbByte(pr * mix + borderR * paperShift * inv);
          data[i + 1] = linearToSrgbByte(pg * mix + borderG * paperShift * inv);
          data[i + 2] = linearToSrgbByte(pb * mix + borderB * paperShift * inv);
        } else {
          data[i] = outPx[0];
          data[i + 1] = outPx[1];
          data[i + 2] = outPx[2];
        }
        data[i + 3] = a;
      }
    }
  };
}

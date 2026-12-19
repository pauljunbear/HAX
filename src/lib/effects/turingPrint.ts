import {
  clamp01,
  clampByteRound,
  finite,
  linearToSrgbByte,
  mulberry32,
  SRGB_TO_LINEAR,
} from './color-space';
import { smoothstep } from './glow';
import {
  diagScale,
  getPaperFiberTile,
  overprintSpectralInto,
  pigmentToKS,
  sampleFiberTile,
  samplePlaneBilinear,
  type RGB,
  type Spectral6,
} from './pigment';
import { getImageAtlas, separableBlurPlane } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

export interface TuringPalette {
  name: string;
  ink: RGB;
  paper: RGB;
  accent?: RGB;
  photoTint?: boolean;
}

export const TURING_STYLE_NAMES = [
  'Coral Labyrinth',
  'Fingerprint',
  'Mitosis Dots',
  'Botanical Veins',
  'Woodcut Bio',
] as const;

export const TURING_PALETTES: readonly TuringPalette[] = [
  // Rich two-ink pairings for authentic Kubelka-Munk spectral overprint
  { name: 'Obsidian Gold', ink: [20, 22, 26], paper: [244, 238, 224], accent: [214, 152, 34] },
  { name: 'Prussian Vermilion', ink: [18, 48, 108], paper: [242, 238, 226], accent: [208, 48, 34] },
  { name: 'Teal Fluo Pink', ink: [12, 82, 92], paper: [246, 241, 232], accent: [236, 48, 128] },
  { name: 'Forest Ochre', ink: [22, 72, 48], paper: [243, 233, 206], accent: [206, 134, 28] },
  { name: 'Ultraviolet Cyan', ink: [64, 22, 138], paper: [244, 238, 250], accent: [18, 184, 212] },
  {
    name: 'Photo Ink',
    ink: [24, 24, 28],
    paper: [246, 242, 232],
    accent: [120, 120, 128],
    photoTint: true,
  },
];

export const TURING_PRINT_EFFECT: EffectConfig = {
  label: 'Turing Print',
  category: 'Studios',
  settings: [
    {
      id: 'style',
      label:
        'Style (0=Coral Labyrinth, 1=Fingerprint, 2=Mitosis Dots, 3=Botanical Veins, 4=Woodcut Bio)',
      min: 0,
      max: TURING_STYLE_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Reaction-diffusion growth regime shaping organic print ridges and cells',
    },
    {
      id: 'palette',
      label:
        'Palette (0=Obsidian Gold, 1=Prussian Vermilion, 2=Teal Fluo Pink, 3=Forest Ochre, 4=Ultraviolet Cyan, 5=Photo Ink)',
      min: 0,
      max: TURING_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Two-ink Kubelka-Munk overprint and archival cotton-rag paper stock pairing',
    },
    {
      id: 'scale',
      label: 'Pattern Scale',
      min: 1,
      max: 6,
      defaultValue: 2,
      step: 0.5,
      description: 'Spatial scale of the reaction-diffusion growth cells',
    },
    {
      id: 'iterations',
      label: 'Growth Steps',
      min: 20,
      max: 240,
      defaultValue: 90,
      step: 5,
      description: 'Number of Gray-Scott PDE evolution steps',
    },
    {
      id: 'influence',
      label: 'Photo Guidance',
      min: 0,
      max: 100,
      defaultValue: 70,
      step: 1,
      description: 'Strength of photo luminance and contour guidance on pattern growth',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed controlling organic growth nucleation',
    },
  ],
};

interface StyleParams {
  actR: number;
  inhR: number;
  stepRate: number;
  aniso: number;
  toneBias: number;
  multiScale: boolean;
}

const STYLE_PARAMS: readonly StyleParams[] = [
  // 0: Coral Labyrinth — classic crisp meandering brain-coral ridges
  { actR: 1, inhR: 4, stepRate: 1.38, aniso: 0.24, toneBias: 0.0, multiScale: false },
  // 1: Fingerprint — strong contour-hugging anisotropic ridges
  { actR: 1, inhR: 4, stepRate: 1.42, aniso: 0.62, toneBias: 0.0, multiScale: false },
  // 2: Mitosis Dots — crisp biological cells multiplying in shadows
  { actR: 1, inhR: 3, stepRate: 1.65, aniso: 0.08, toneBias: -0.055, multiScale: false },
  // 3: Botanical Veins — multi-scale branching dendritic networks
  { actR: 1, inhR: 4, stepRate: 1.32, aniso: 0.36, toneBias: 0.025, multiScale: true },
  // 4: Woodcut Bio — bold carved relief ridges
  { actR: 2, inhR: 5, stepRate: 1.55, aniso: 0.48, toneBias: 0.01, multiScale: false },
];

export interface TuringPrintSettings {
  style?: number;
  palette?: number;
  scale?: number;
  iterations?: number;
  influence?: number;
  seed?: number;
}

export interface TuringFields {
  width: number;
  height: number;
  simW: number;
  simH: number;
  coarseField: Float32Array;
  fineField: Float32Array;
  simDark: Float32Array;
  simGrad: Float32Array;
  styleIdx: number;
  paletteIdx: number;
  palette: TuringPalette;
  accent: RGB;
  edgeLo: number;
  edgeHi: number;
  fineLo: number;
  fineHi: number;
  fiberTile: Float32Array;
  fiberScale: number;
  /** Primary ink load in [0, 1] at image pixel (x, y) — identical between canvas render and print plates. */
  primaryLoadAt: (x: number, y: number) => number;
  /** Secondary complementary ink load in [0, 1] at image pixel (x, y). */
  accentLoadAt: (x: number, y: number) => number;
}

/**
 * Evaluate primary ink load, secondary accent ink load, and paper fiber tooth at pixel (x, y).
 * Shared zero-allocation core used by both `createTuringPrint` and `plateExport.ts` so printed
 * separation plates always match rendered screen output identically.
 */
export function evalTuringLoads(
  fields: TuringFields,
  x: number,
  y: number,
  out: [number, number, number]
): void {
  const {
    width,
    height,
    simW,
    simH,
    coarseField,
    fineField,
    simDark,
    simGrad,
    edgeLo,
    edgeHi,
    fineLo,
    fineHi,
    fiberTile,
    fiberScale,
  } = fields;
  const fx = (x + 0.5) * (simW / width) - 0.5;
  const fy = (y + 0.5) * (simH / height) - 0.5;
  const vCoarse = samplePlaneBilinear(coarseField, simW, simH, fx, fy);
  const vFine = samplePlaneBilinear(fineField, simW, simH, fx, fy);
  const localDark = samplePlaneBilinear(simDark, simW, simH, fx, fy);
  const localGrad = samplePlaneBilinear(simGrad, simW, simH, fx, fy);

  const fiber = sampleFiberTile(fiberTile, x, y, fiberScale);

  // Multi-scale ridge synthesis: bold structural trunks in shadows, delicate fine tendrils in highlights/edges.
  const shadowWeight = smoothstep(0.32, 0.78, localDark);
  const highlightWeight = 1 - smoothstep(0.24, 0.64, localDark);
  const coarseRidge = clamp01(vCoarse + fiber * 0.025);
  const fineRidge = clamp01(vFine + fiber * 0.03);

  const coarseCov = smoothstep(edgeLo, edgeHi, coarseRidge);
  const fineCov = smoothstep(fineLo, fineHi, fineRidge);
  const haloCov = smoothstep(edgeLo - 0.1, edgeLo + 0.04, coarseRidge) * (1 - coarseCov);

  // Primary ink load carries structural coral trunks plus crisp edge etchings.
  const primaryLoad = clamp01(
    coarseCov * (0.48 + shadowWeight * 0.62) +
      fineCov * (0.14 + localGrad * 0.24) * (1 - highlightWeight * 0.45)
  );
  // Secondary complementary ink overprints midtones, flanks coarse ridges, and sparks fine coral tendrils.
  const midBand = smoothstep(0.14, 0.52, localDark) * (1 - smoothstep(0.84, 1.0, localDark) * 0.22);
  const accentLoad = clamp01(
    fineCov * (0.36 + highlightWeight * 0.42 + localGrad * 0.18) +
      haloCov * (0.58 + midBand * 0.34) +
      coarseCov * shadowWeight * 0.52
  );

  out[0] = primaryLoad;
  out[1] = accentLoad;
  out[2] = fiber;
}

/**
 * Compute multi-scale Activator-Inhibitor Turing Morphogenesis fields once per image.
 * Shared single source of truth for both `createTuringPrint` and `plateExport.ts` so printed
 * separation plates never drift from screen rendering.
 */
export function computeTuringFields(
  imageData: KonvaImageData,
  settings: TuringPrintSettings = {}
): TuringFields {
  const { width, height } = imageData;
  const styleIdx = Math.max(
    0,
    Math.min(STYLE_PARAMS.length - 1, Math.round(finite(settings.style, 0)))
  );
  const paletteIdx = Math.max(
    0,
    Math.min(TURING_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
  );
  const scale = Math.max(1, Math.min(6, finite(settings.scale, 2)));
  const iterations = Math.max(20, Math.min(240, Math.round(finite(settings.iterations, 90))));
  const influence = clamp01(finite(settings.influence, 70) / 100);
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const params = STYLE_PARAMS[styleIdx];
  const palette = TURING_PALETTES[paletteIdx];
  const accent: RGB = palette.accent ?? palette.ink;
  const edgeLo = styleIdx === 4 ? 0.42 : 0.44;
  const edgeHi = styleIdx === 4 ? 0.56 : 0.56;
  const fineLo = 0.48;
  const fineHi = 0.64;

  const fiberTile = getPaperFiberTile();
  const fiberScale = 1 / Math.max(0.6, diagScale(width, height, 0.0012, 0.65));

  if (width <= 0 || height <= 0 || imageData.data.length === 0) {
    const empty = new Float32Array(0);
    return {
      width,
      height,
      simW: 0,
      simH: 0,
      coarseField: empty,
      fineField: empty,
      simDark: empty,
      simGrad: empty,
      styleIdx,
      paletteIdx,
      palette,
      accent,
      edgeLo,
      edgeHi,
      fineLo,
      fineHi,
      fiberTile,
      fiberScale,
      primaryLoadAt: () => 0,
      accentLoadAt: () => 0,
    };
  }

  const atlas = getImageAtlas(imageData);
  const { luma, tensor } = atlas;

  // Smoothly monotonic simulation grid across scale 1..6 (never capped dead at 184px,
  // and zero discontinuous jump when iterations crosses 150).
  const maxW = Math.min(360, Math.max(48, width));
  const simW = Math.max(48, Math.min(360, Math.round(maxW / Math.pow(scale, 0.72))));
  const simH = Math.max(36, Math.round(simW * (height / width)));
  const simCount = simW * simH;

  // Multi-scale Activator-Inhibitor Turing Morphogenesis (McCabe reaction-diffusion):
  // Combine a bold structural coral trunk layer with a fine-detail highlight/edge tendril layer
  // so shadows etch deep dual-ink labyrinths and highlights break into delicate organic filaments.
  const simDark = new Float32Array(simCount);
  const simTx = new Float32Array(simCount);
  const simTy = new Float32Array(simCount);
  const simCoh = new Float32Array(simCount);
  const simGrad = new Float32Array(simCount);
  let field = new Float32Array(simCount);
  let nextField = new Float32Array(simCount);
  const fineField = new Float32Array(simCount);

  const rng = mulberry32(seed * 7919 + styleIdx * 104729 + 17);
  const sx = width / simW;
  const sy = height / simH;

  const softLuma = atlas.getBlurredLuma(Math.max(1, Math.round(Math.min(width, height) * 0.008)));

  for (let y = 0; y < simH; y++) {
    const py = Math.min(height - 1, Math.round((y + 0.5) * sy));
    for (let x = 0; x < simW; x++) {
      const px = Math.min(width - 1, Math.round((x + 0.5) * sx));
      const pIdx = py * width + px;
      const sIdx = y * simW + x;

      const lum = Math.sqrt(clamp01(softLuma[pIdx]));
      const fineLum = Math.sqrt(clamp01(luma[pIdx]));
      const dark = 1 - (lum * 0.65 + fineLum * 0.35);
      simDark[sIdx] = dark;

      const tOff = pIdx * 4;
      simTx[sIdx] = tensor[tOff];
      simTy[sIdx] = tensor[tOff + 1];
      simCoh[sIdx] = tensor[tOff + 2];
      simGrad[sIdx] = tensor[tOff + 3];

      // Seed continuous Turing field directly from photo darkness + edge ridge + micro-noise
      const n = rng();
      const nFine = rng();
      const photoInit = dark * (0.55 * influence + 0.15) + simGrad[sIdx] * 0.22 * influence;
      field[sIdx] = clamp01(photoInit * 0.68 + n * 0.42 + (1 - influence) * 0.18);
      fineField[sIdx] = clamp01(
        (1 - fineLum) * (0.48 * influence + 0.14) + simGrad[sIdx] * 0.35 * influence + nFine * 0.44
      );
    }
  }

  const { actR, inhR, stepRate, aniso, toneBias, multiScale } = params;
  const steps = Math.max(5, Math.min(20, Math.round(iterations / 8)));
  const fineSteps = Math.max(3, Math.min(7, Math.round(steps * 0.45)));

  for (let step = 0; step < steps; step++) {
    // Optional contour-aligned tangent pre-smoothing so ridges curl like organic fingerprints
    if (aniso > 0.05) {
      for (let y = 0; y < simH; y++) {
        for (let x = 0; x < simW; x++) {
          const idx = y * simW + x;
          const wAniso = aniso * (0.25 + 0.75 * simCoh[idx]) * (0.35 + 0.65 * influence);
          const dx = simTx[idx] * 1.4;
          const dy = simTy[idx] * 1.4;
          const s1 = samplePlaneBilinear(field, simW, simH, x + dx, y + dy);
          const s2 = samplePlaneBilinear(field, simW, simH, x - dx, y - dy);
          nextField[idx] = field[idx] * (1 - wAniso) + (s1 + s2) * 0.5 * wAniso;
        }
      }
      const tmp = field;
      field = nextField;
      nextField = tmp;
    }

    const act = separableBlurPlane(field, simW, simH, actR);
    const inh = separableBlurPlane(field, simW, simH, inhR);
    const inh2 = multiScale ? separableBlurPlane(field, simW, simH, 2) : null;

    for (let i = 0; i < simCount; i++) {
      let diff = act[i] - inh[i];
      if (inh2) diff = diff * 0.72 + (field[i] - inh2[i]) * 0.45;
      // Photo tone drift pulls local ridge fill density toward photo darkness
      const drift = ((simDark[i] - 0.48) * 0.14 + simGrad[i] * 0.05) * influence + toneBias * 0.06;
      const nv = field[i] + diff * stepRate + drift;
      field[i] = nv <= 0 ? 0 : nv >= 1 ? 1 : nv;
    }
  }

  // Fine-detail high-frequency tendril layer for highlight breakup & crisp etched micro-texture
  for (let step = 0; step < fineSteps; step++) {
    const fInh = separableBlurPlane(fineField, simW, simH, 2);
    for (let i = 0; i < simCount; i++) {
      const diff = fineField[i] - fInh[i];
      const drift = ((simDark[i] - 0.42) * 0.12 + simGrad[i] * 0.1) * influence;
      const nv = fineField[i] + diff * (stepRate * 0.96) + drift;
      fineField[i] = nv <= 0 ? 0 : nv >= 1 ? 1 : nv;
    }
  }

  const scratch: [number, number, number] = [0, 0, 0];
  const fields: TuringFields = {
    width,
    height,
    simW,
    simH,
    coarseField: field,
    fineField,
    simDark,
    simGrad,
    styleIdx,
    paletteIdx,
    palette,
    accent,
    edgeLo,
    edgeHi,
    fineLo,
    fineHi,
    fiberTile,
    fiberScale,
    primaryLoadAt: (x: number, y: number) => {
      evalTuringLoads(fields, x, y, scratch);
      return scratch[0];
    },
    accentLoadAt: (x: number, y: number) => {
      evalTuringLoads(fields, x, y, scratch);
      return scratch[1];
    },
  };
  return fields;
}

export function createTuringPrint(settings: TuringPrintSettings = {}): KonvaFilterFunction {
  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const fields = computeTuringFields(imageData, settings);
    const { palette: pal, accent } = fields;

    // Precompute exact 6-band Kubelka-Munk 2-ink overprint onto a 33x33 lookup table (takes <0.1ms)
    // so the pixel loop gets authentic spectral mixing with zero per-pixel Math.sqrt / Math.pow.
    const paperKS: Spectral6 = pigmentToKS(pal.paper);
    const inkKSList: readonly Spectral6[] = [pigmentToKS(pal.ink), pigmentToKS(accent)];
    const LUT_N = 32;
    const LUT_STRIDE = LUT_N + 1;
    const kmLut = new Uint8ClampedArray(LUT_STRIDE * LUT_STRIDE * 3);
    const lutLoads = new Float32Array(2);
    if (!pal.photoTint) {
      for (let ai = 0; ai <= LUT_N; ai++) {
        lutLoads[1] = ai / LUT_N;
        for (let pi = 0; pi <= LUT_N; pi++) {
          lutLoads[0] = pi / LUT_N;
          overprintSpectralInto(
            paperKS,
            inkKSList,
            lutLoads,
            2,
            1,
            kmLut,
            (ai * LUT_STRIDE + pi) * 3
          );
        }
      }
    }

    const paperR = pal.paper[0];
    const paperG = pal.paper[1];
    const paperB = pal.paper[2];
    const loadOut: [number, number, number] = [0, 0, 0];

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = (row + x) * 4;
        const alpha = data[i + 3];
        if (alpha === 0) continue;

        evalTuringLoads(fields, x, y, loadOut);
        const primaryLoad = loadOut[0];
        const accentLoad = loadOut[1];
        const fiber = loadOut[2];
        const paperGrain = 1 + fiber * 0.032;

        if (pal.photoTint) {
          // Photo Ink mode: deepen photo chroma for authentic duotone bio-ink without per-pixel K/S setup
          const origR = data[i];
          const origG = data[i + 1];
          const origB = data[i + 2];
          const lr = SRGB_TO_LINEAR[origR];
          const lg = SRGB_TO_LINEAR[origG];
          const lb = SRGB_TO_LINEAR[origB];
          const maxC = Math.max(lr, lg, lb, 1e-4);
          const normScale = 0.24 / maxC;
          const ir = linearToSrgbByte(lr * normScale * 0.72 + 0.04);
          const ig = linearToSrgbByte(lg * normScale * 0.72 + 0.04);
          const ib = linearToSrgbByte(lb * normScale * 0.72 + 0.04);
          const ar = linearToSrgbByte(lr * normScale * 1.45 + 0.08);
          const ag = linearToSrgbByte(lg * normScale * 1.15 + 0.06);
          const ab = linearToSrgbByte(lb * normScale * 1.3 + 0.06);

          const pr = paperR * paperGrain;
          const pg = paperG * paperGrain;
          const pb = paperB * paperGrain;
          let outR = pr + (ar - pr) * (accentLoad * 0.55);
          let outG = pg + (ag - pg) * (accentLoad * 0.55);
          let outB = pb + (ab - pb) * (accentLoad * 0.55);
          outR += (ir - outR) * primaryLoad;
          outG += (ig - outG) * primaryLoad;
          outB += (ib - outB) * primaryLoad;
          data[i] = clampByteRound(outR);
          data[i + 1] = clampByteRound(outG);
          data[i + 2] = clampByteRound(outB);
          data[i + 3] = alpha;
        } else {
          const pLoad = clamp01(primaryLoad * (0.94 + fiber * 0.06)) * LUT_N;
          const aLoad = clamp01(accentLoad * (0.86 + fiber * 0.06)) * LUT_N;
          const p0 = pLoad | 0;
          const a0 = aLoad | 0;
          const p1 = p0 < LUT_N ? p0 + 1 : LUT_N;
          const a1 = a0 < LUT_N ? a0 + 1 : LUT_N;
          const fp = pLoad - p0;
          const fa = aLoad - a0;
          const row0 = a0 * LUT_STRIDE;
          const row1 = a1 * LUT_STRIDE;
          const o00 = (row0 + p0) * 3;
          const o10 = (row0 + p1) * 3;
          const o01 = (row1 + p0) * 3;
          const o11 = (row1 + p1) * 3;
          const w00 = (1 - fp) * (1 - fa);
          const w10 = fp * (1 - fa);
          const w01 = (1 - fp) * fa;
          const w11 = fp * fa;
          const r =
            (kmLut[o00] * w00 + kmLut[o10] * w10 + kmLut[o01] * w01 + kmLut[o11] * w11) *
            paperGrain;
          const g =
            (kmLut[o00 + 1] * w00 +
              kmLut[o10 + 1] * w10 +
              kmLut[o01 + 1] * w01 +
              kmLut[o11 + 1] * w11) *
            paperGrain;
          const b =
            (kmLut[o00 + 2] * w00 +
              kmLut[o10 + 2] * w10 +
              kmLut[o01 + 2] * w01 +
              kmLut[o11 + 2] * w11) *
            paperGrain;
          data[i] = clampByteRound(r);
          data[i + 1] = clampByteRound(g);
          data[i + 2] = clampByteRound(b);
          data[i + 3] = alpha;
        }
      }
    }
  };
}

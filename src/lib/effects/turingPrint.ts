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
  sampleFiberTile,
  samplePlaneBilinear,
  type RGB,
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
  { name: 'Obsidian Cream', ink: [22, 22, 26], paper: [244, 238, 224], accent: [118, 108, 92] },
  { name: 'Prussian Rag', ink: [18, 48, 92], paper: [242, 238, 226], accent: [86, 128, 172] },
  { name: 'Vermilion Ivory', ink: [182, 40, 28], paper: [248, 241, 225], accent: [40, 32, 28] },
  { name: 'Forest Ochre', ink: [26, 68, 48], paper: [243, 233, 206], accent: [176, 118, 42] },
  { name: 'Ultraviolet', ink: [58, 24, 126], paper: [244, 238, 250], accent: [216, 56, 148] },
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
        'Palette (0=Obsidian Cream, 1=Prussian Rag, 2=Vermilion Ivory, 3=Forest Ochre, 4=Ultraviolet, 5=Photo Ink)',
      min: 0,
      max: TURING_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Archival ink and paper stock combination',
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

export function createTuringPrint(settings: TuringPrintSettings = {}): KonvaFilterFunction {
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
  const pal = TURING_PALETTES[paletteIdx];
  const accent: RGB = pal.accent ?? pal.ink;

  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const atlas = getImageAtlas(imageData);
    const { luma, tensor } = atlas;
    const fiberTile = getPaperFiberTile();
    const fiberScale = 1 / Math.max(0.6, diagScale(width, height, 0.0012, 0.65));

    // Smoothly monotonic simulation grid across scale 1..6 (never capped dead at 184px,
    // and zero discontinuous jump when iterations crosses 150).
    const maxW = Math.min(360, Math.max(48, width));
    const simW = Math.max(48, Math.min(360, Math.round(maxW / Math.pow(scale, 0.72))));
    const simH = Math.max(36, Math.round(simW * (height / width)));
    const simCount = simW * simH;

    // Multi-scale Activator-Inhibitor Turing Morphogenesis (McCabe reaction-diffusion):
    // Short-range activation minus long-range inhibition rapidly converges in 6..20 steps
    // to crisp interlocking brain-coral / fingerprint labyrinths whose ridge thickness
    // directly encodes the photograph's tones and edges.
    const simDark = new Float32Array(simCount);
    const simTx = new Float32Array(simCount);
    const simTy = new Float32Array(simCount);
    const simCoh = new Float32Array(simCount);
    const simGrad = new Float32Array(simCount);
    let field = new Float32Array(simCount);
    let nextField = new Float32Array(simCount);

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
        const photoInit = dark * (0.55 * influence + 0.15) + simGrad[sIdx] * 0.22 * influence;
        field[sIdx] = clamp01(photoInit * 0.68 + n * 0.42 + (1 - influence) * 0.18);
      }
    }

    const { actR, inhR, stepRate, aniso, toneBias, multiScale } = params;
    const steps = Math.max(5, Math.min(20, Math.round(iterations / 8)));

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
        const drift =
          ((simDark[i] - 0.48) * 0.14 + simGrad[i] * 0.05) * influence + toneBias * 0.06;
        const nv = field[i] + diff * stepRate + drift;
        field[i] = nv <= 0 ? 0 : nv >= 1 ? 1 : nv;
      }
    }

    const vNorm = field;

    // Composite crisp anti-aliased ink-on-paper print with paper fiber tooth and strong photo legibility
    const invW = simW / width;
    const invH = simH / height;
    const paperR = pal.paper[0];
    const paperG = pal.paper[1];
    const paperB = pal.paper[2];
    const inkR = pal.ink[0];
    const inkG = pal.ink[1];
    const inkB = pal.ink[2];
    const accR = accent[0];
    const accG = accent[1];
    const accB = accent[2];

    for (let y = 0; y < height; y++) {
      const fy = (y + 0.5) * invH - 0.5;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const pIdx = row + x;
        const i = pIdx * 4;
        const alpha = data[i + 3];
        if (alpha === 0) continue;

        const fx = (x + 0.5) * invW - 0.5;
        const vSample = samplePlaneBilinear(vNorm, simW, simH, fx, fy);

        const origR = data[i];
        const origG = data[i + 1];
        const origB = data[i + 2];

        const fiber = sampleFiberTile(fiberTile, x, y, fiberScale);
        const ridgeVal = clamp01(vSample + fiber * 0.025);
        const edgeLo = styleIdx === 4 ? 0.44 : 0.45;
        const edgeHi = styleIdx === 4 ? 0.56 : 0.55;
        const inkCov = smoothstep(edgeLo, edgeHi, ridgeVal);
        const haloCov = smoothstep(edgeLo - 0.08, edgeLo + 0.01, ridgeVal) * (1 - inkCov);

        // Subtle print grain variation in ink density
        const paperGrain = 1 + fiber * 0.035;
        const pr = paperR * paperGrain;
        const pg = paperG * paperGrain;
        const pb = paperB * paperGrain;

        let ir = inkR;
        let ig = inkG;
        let ib = inkB;

        if (pal.photoTint) {
          // Photo Ink mode: deepen photo chroma for authentic duotone/tritone bio-ink
          const lr = SRGB_TO_LINEAR[origR];
          const lg = SRGB_TO_LINEAR[origG];
          const lb = SRGB_TO_LINEAR[origB];
          const maxC = Math.max(lr, lg, lb, 1e-4);
          const normScale = 0.22 / maxC;
          ir = linearToSrgbByte(lr * normScale * 0.75 + 0.04);
          ig = linearToSrgbByte(lg * normScale * 0.75 + 0.04);
          ib = linearToSrgbByte(lb * normScale * 0.75 + 0.04);
        }

        // Mix paper -> accent edge halo -> rich Turing ink
        let outR = pr + (accR - pr) * (haloCov * 0.28);
        let outG = pg + (accG - pg) * (haloCov * 0.28);
        let outB = pb + (accB - pb) * (haloCov * 0.28);

        const inkAlpha = clamp01(inkCov * (0.94 + fiber * 0.05));
        outR = outR + (ir - outR) * inkAlpha;
        outG = outG + (ig - outG) * inkAlpha;
        outB = outB + (ib - outB) * inkAlpha;

        data[i] = clampByteRound(outR);
        data[i + 1] = clampByteRound(outG);
        data[i + 2] = clampByteRound(outB);
        data[i + 3] = alpha;
      }
    }
  };
}

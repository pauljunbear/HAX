import { clamp01, clampByteRound, finite, linearToSrgbByte, SRGB_TO_LINEAR } from './color-space';
import { smoothstep } from './glow';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const THIN_FILM_MODES = [
  'Oil Slick Chrome',
  'Anodized Titanium',
  'Pearl Nacre',
  'Bismuth Terraces',
  'Dichroic Darkroom',
] as const;

export const THIN_FILM_SWATCHES: Record<number, readonly string[]> = {
  0: ['#1a1033', '#22b8cf', '#f7b731'],
  1: ['#4b5563', '#6366f1', '#d6b47c'],
  2: ['#f7e8e3', '#cfeae4', '#dfd7f2'],
  3: ['#d4a13e', '#d63384', '#1aa7b8'],
  4: ['#0f172a', '#e11d74', '#06b6d4'],
};

export const THIN_FILM_EFFECT: EffectConfig = {
  label: 'Thin-Film Optics',
  category: 'Color',
  settings: [
    {
      id: 'mode',
      label:
        'Optics (0=Oil Slick Chrome, 1=Anodized Titanium, 2=Pearl Nacre, 3=Bismuth Terraces, 4=Dichroic Darkroom)',
      min: 0,
      max: THIN_FILM_MODES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Physical thin-film optical substrate and interference response',
    },
    {
      id: 'thickness',
      label: 'Thickness (nm)',
      min: 100,
      max: 900,
      defaultValue: 380,
      step: 5,
      description: 'Base optical film thickness in nanometers controlling interference hue order',
    },
    {
      id: 'relief',
      label: 'Relief',
      min: 0,
      max: 100,
      defaultValue: 55,
      step: 1,
      description: 'How strongly image luminance and surface normals modulate local film thickness',
    },
    {
      id: 'iridescence',
      label: 'Iridescence',
      min: 0,
      max: 100,
      defaultValue: 78,
      step: 1,
      description: 'Spectral Airy interference chroma saturation',
    },
    {
      id: 'metallic',
      label: 'Metallic',
      min: 0,
      max: 100,
      defaultValue: 60,
      step: 1,
      description: 'Specular sheen and darkroom reflection contrast',
    },
    {
      id: 'opacity',
      label: 'Opacity',
      min: 0,
      max: 1,
      defaultValue: 1,
      step: 0.01,
      description: 'Blend strength with the original photograph',
    },
  ],
};

// 6 physical wavelengths across the visible spectrum (nm) paired with balanced RGB sensitivities.
// Tightened green overlap prevents olive-green muddying and brings out crisp violet/magenta/cyan/gold bands.
const WAVELENGTHS_NM = [440, 480, 520, 560, 600, 640] as const;
const WL_TO_R = [0.42, 0.02, 0.0, 0.28, 0.92, 1.0] as const;
const WL_TO_G = [0.02, 0.24, 0.96, 0.62, 0.14, 0.0] as const;
const WL_TO_B = [1.0, 0.92, 0.28, 0.0, 0.0, 0.04] as const;

const SUM_R = WL_TO_R.reduce<number>((a, b) => a + b, 0);
const SUM_G = WL_TO_G.reduce<number>((a, b) => a + b, 0);
const SUM_B = WL_TO_B.reduce<number>((a, b) => a + b, 0);

interface FilmMaterial {
  nFilm: number;
  nSub: number;
  phaseShift: number;
  chromaBoost: number;
}

const MODE_MATERIALS: readonly FilmMaterial[] = [
  { nFilm: 1.48, nSub: 2.35, phaseShift: 0.25, chromaBoost: 1.68 }, // Oil Slick Chrome
  { nFilm: 2.15, nSub: 3.1, phaseShift: 0.65, chromaBoost: 1.25 }, // Anodized Titanium
  { nFilm: 1.53, nSub: 1.66, phaseShift: 0.0, chromaBoost: 1.15 }, // Pearl Nacre
  { nFilm: 1.85, nSub: 2.8, phaseShift: 1.05, chromaBoost: 1.62 }, // Bismuth Terraces
  { nFilm: 1.62, nSub: 2.5, phaseShift: 2.1, chromaBoost: 1.48 }, // Dichroic Darkroom
];

const LUT_SIZE = 1024;
const LUT_MAX_OPD = 6400; // nm of effective 2*n*d*cos(theta), covers all thicknesses/reliefs with zero wrap seam
const lutCache = new Map<number, Float32Array>();

/**
 * Precompute Airy two-beam spectral interference LUT mapping optical path difference
 * OPD = 2 * nFilm * d * cos(theta) in [0..LUT_MAX_OPD] -> linear RGB in [0, 1].
 */
function getAiryLut(mode: number): Float32Array {
  const hit = lutCache.get(mode);
  if (hit) return hit;

  const mat = MODE_MATERIALS[mode] ?? MODE_MATERIALS[0];
  const r12 = (1 - mat.nFilm) / (1 + mat.nFilm);
  const r23 = (mat.nFilm - mat.nSub) / (mat.nFilm + mat.nSub);
  const r12Sq = r12 * r12;
  const r23Sq = r23 * r23;
  const prod2 = 2 * r12 * r23;
  const numBase = r12Sq + r23Sq;
  const denBase = 1 + r12Sq * r23Sq;

  // Determine exact theoretical min/max reflectance so LUT spans full crisp interference contrast.
  const rMin = (numBase - Math.abs(prod2)) / (denBase - Math.abs(prod2));
  const rMax = (numBase + Math.abs(prod2)) / (denBase + Math.abs(prod2));
  const rSpan = Math.max(1e-4, rMax - rMin);

  const lut = new Float32Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const opd = (i / (LUT_SIZE - 1)) * LUT_MAX_OPD;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let w = 0; w < WAVELENGTHS_NM.length; w++) {
      const delta = (2 * Math.PI * opd) / WAVELENGTHS_NM[w] + mat.phaseShift;
      const cosD = Math.cos(delta);
      const R = (numBase + prod2 * cosD) / (denBase + prod2 * cosD);
      const normR = (R - rMin) / rSpan;
      sr += normR * WL_TO_R[w];
      sg += normR * WL_TO_G[w];
      sb += normR * WL_TO_B[w];
    }
    let rr = sr / SUM_R;
    let gg = sg / SUM_G;
    let bb = sb / SUM_B;

    // Gentle spectral purity boost keeping neutral energy centered.
    const mean = (rr + gg + bb) * (1 / 3);
    rr = clamp01(mean + (rr - mean) * mat.chromaBoost);
    gg = clamp01(mean + (gg - mean) * mat.chromaBoost);
    bb = clamp01(mean + (bb - mean) * mat.chromaBoost);

    lut[i * 3] = rr;
    lut[i * 3 + 1] = gg;
    lut[i * 3 + 2] = bb;
  }

  lutCache.set(mode, lut);
  return lut;
}

function sampleLut(lut: Float32Array, opdNm: number, out: [number, number, number]): void {
  const clamped = opdNm < 0 ? 0 : opdNm > LUT_MAX_OPD ? LUT_MAX_OPD : opdNm;
  const f = (clamped / LUT_MAX_OPD) * (LUT_SIZE - 1);
  const i0 = f | 0;
  const i1 = i0 + 1 < LUT_SIZE ? i0 + 1 : i0;
  const t = f - i0;
  const o0 = i0 * 3;
  const o1 = i1 * 3;
  out[0] = lut[o0] + (lut[o1] - lut[o0]) * t;
  out[1] = lut[o0 + 1] + (lut[o1 + 1] - lut[o0 + 1]) * t;
  out[2] = lut[o0 + 2] + (lut[o1 + 2] - lut[o0 + 2]) * t;
}

export function createThinFilm(
  settings: Record<string, number | undefined> = {}
): KonvaFilterFunction {
  const mode = Math.max(
    0,
    Math.min(THIN_FILM_MODES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const thicknessNm = Math.max(100, Math.min(900, finite(settings.thickness, 380)));
  const relief = Math.max(0, Math.min(100, finite(settings.relief, 55))) / 100;
  const iridescence = Math.max(0, Math.min(100, finite(settings.iridescence, 78))) / 100;
  const metallic = Math.max(0, Math.min(100, finite(settings.metallic, 60))) / 100;
  const opacity = clamp01(finite(settings.opacity, 1));

  return function thinFilmFilter(imageData) {
    const { data, width, height } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;
    if (opacity <= 0) return; // Exact RGBA preservation when opacity is 0.

    const atlas = getImageAtlas({ width, height, data });
    const luma = atlas.luma;
    const normals = atlas.getNormals();
    const lut = getAiryLut(mode);
    const mat = MODE_MATERIALS[mode];

    // Studio key light from upper-left to catch liquid-metal / bismuth crystal facets.
    const lx = -0.48;
    const ly = -0.52;
    const lz = 0.71;
    const hx = lx;
    const hy = ly;
    const hz = lz + 1;
    const hInv = 1 / Math.hypot(hx, hy, hz);

    const specRGB: [number, number, number] = [0, 0, 0];
    const count = width * height;

    for (let p = 0; p < count; p++) {
      const i = p * 4;
      const a = data[i + 3];
      if (a === 0) continue;

      const sr = SRGB_TO_LINEAR[data[i]];
      const sg = SRGB_TO_LINEAR[data[i + 1]];
      const sb = SRGB_TO_LINEAR[data[i + 2]];
      const L = luma[p];

      const no = p * 3;
      const nx = normals[no];
      const ny = normals[no + 1];
      const nz = normals[no + 2];

      // Local viewing angle cosine modulated by sculptural surface normal.
      const cosTheta = Math.max(0.28, nz * 0.85 + 0.15);
      let localHeight = L;

      let stepEdge = 0;
      if (mode === 3) {
        // Bismuth Terraces: quantized hopper-crystal steps with luminous step-edge spikes.
        const levels = 6 + Math.round(relief * 6);
        const scaled = L * levels;
        const frac = scaled - Math.floor(scaled);
        localHeight = (Math.floor(scaled) + smoothstep(0.08, 0.24, frac) * 0.18) / levels;
        stepEdge = smoothstep(0.0, 0.14, frac) * smoothstep(0.28, 0.14, frac);
      }

      // Local thin-film thickness in nanometers sweeps across multiple vivid interference orders (320..980nm modulation).
      const slopeShift = (1 - nz) * 540 * relief + (nx * 0.65 - ny * 0.45) * 180 * relief;
      const dLocal = thicknessNm + (localHeight - 0.48) * 760 * relief + slopeShift;
      const opd = 2 * mat.nFilm * Math.max(80, dLocal) * cosTheta;

      sampleLut(lut, opd, specRGB);

      // Push spectral chroma saturation so violet/magenta/cyan/gold soap-bubble fringes sing.
      const specMean = (specRGB[0] + specRGB[1] + specRGB[2]) * (1 / 3);
      const satBoost = 0.45 + iridescence * 1.45;
      specRGB[0] = clamp01(specMean + (specRGB[0] - specMean) * satBoost);
      specRGB[1] = clamp01(specMean + (specRGB[1] - specMean) * satBoost);
      specRGB[2] = clamp01(specMean + (specRGB[2] - specMean) * satBoost);

      // Blend spectral interference chroma with neutral white according to iridescence.
      const irR = 1 + (specRGB[0] - 0.5) * iridescence * 1.65;
      const irG = 1 + (specRGB[1] - 0.5) * iridescence * 1.65;
      const irB = 1 + (specRGB[2] - 0.5) * iridescence * 1.65;

      const ndoth = clamp01((nx * hx + ny * hy + nz * hz) * hInv);
      const fresnel = Math.pow(1 - clamp01(nz), 2.5);
      const specGlint = Math.pow(ndoth, mode === 2 ? 14 : 28) * (0.3 + 0.78 * metallic);

      let outR = sr;
      let outG = sg;
      let outB = sb;

      if (mode === 0) {
        // Oil Slick Chrome: sleek obsidian liquid chrome sweeping through vivid violet/magenta/cyan/gold bands.
        const chromeBase = 0.08 + Math.pow(L, 1.05 - metallic * 0.2) * 0.92;
        const filmMix = iridescence * (0.58 + 0.42 * fresnel + 0.22 * smoothstep(0.12, 0.85, L));
        const oilR = specRGB[0] * (chromeBase * 1.12 + fresnel * 0.55 + specGlint * 0.95);
        const oilG = specRGB[1] * (chromeBase * 1.12 + fresnel * 0.55 + specGlint * 0.95);
        const oilB = specRGB[2] * (chromeBase * 1.12 + fresnel * 0.55 + specGlint * 0.95);
        const baseWeight = 1 - Math.min(0.88, filmMix * 0.78);
        const darkFloor = 1 - metallic * 0.34;
        outR = (sr * baseWeight + oilR * filmMix) * darkFloor + specRGB[0] * specGlint * 0.72;
        outG = (sg * baseWeight + oilG * filmMix) * darkFloor + specRGB[1] * specGlint * 0.72;
        outB = (sb * baseWeight + oilB * filmMix) * darkFloor + specRGB[2] * specGlint * 0.72;
      } else if (mode === 1) {
        // Anodized Titanium: sleek aerospace metallic sheen with disciplined single-order tint.
        const lumCurve = Math.pow(L, 1.0 + metallic * 0.25);
        const metalR = 0.08 + lumCurve * 0.78 * irR;
        const metalG = 0.085 + lumCurve * 0.78 * irG;
        const metalB = 0.095 + lumCurve * 0.8 * irB;
        const sheen = 0.42 + 0.5 * metallic;
        outR = sr * (1 - sheen) + metalR * sheen + specRGB[0] * specGlint * 0.42;
        outG = sg * (1 - sheen) + metalG * sheen + specRGB[1] * specGlint * 0.42;
        outB = sb * (1 - sheen) + metalB * sheen + specRGB[2] * specGlint * 0.42;
      } else if (mode === 2) {
        // Pearl Nacre: soft luminous opalescent ivory-mother-of-pearl wash.
        const pearlL = 0.14 + Math.pow(L, 0.82) * 0.82;
        const nacreMix = iridescence * (0.28 + 0.55 * (1 - Math.abs(L - 0.55)) + 0.35 * fresnel);
        const pR = pearlL * (0.86 + specRGB[0] * 0.28);
        const pG = pearlL * (0.85 + specRGB[1] * 0.26);
        const pB = pearlL * (0.87 + specRGB[2] * 0.28);
        outR =
          sr * (1 - nacreMix * 0.65) +
          pR * nacreMix * 0.65 +
          specRGB[0] * specGlint * 0.28 * metallic;
        outG =
          sg * (1 - nacreMix * 0.65) +
          pG * nacreMix * 0.65 +
          specRGB[1] * specGlint * 0.28 * metallic;
        outB =
          sb * (1 - nacreMix * 0.65) +
          pB * nacreMix * 0.65 +
          specRGB[2] * specGlint * 0.28 * metallic;
      } else if (mode === 3) {
        // Bismuth Terraces: bold metallic stepped crystalline terraces & bright oxidized bevels.
        const stepTone = 0.1 + localHeight * 0.72 + stepEdge * 0.38;
        const mix = 0.35 + iridescence * 0.6;
        const bR = stepTone * (0.25 + specRGB[0] * 0.95);
        const bG = stepTone * (0.25 + specRGB[1] * 0.95);
        const bB = stepTone * (0.25 + specRGB[2] * 0.95);
        outR = sr * (1 - mix) + bR * mix + specRGB[0] * (specGlint * 0.65 + stepEdge * 0.28);
        outG = sg * (1 - mix) + bG * mix + specRGB[1] * (specGlint * 0.65 + stepEdge * 0.28);
        outB = sb * (1 - mix) + bB * mix + specRGB[2] * (specGlint * 0.65 + stepEdge * 0.28);
      } else {
        // Dichroic Darkroom: jewel-toned deep obsidian shadows with transmitted complementary split.
        const shadowW = smoothstep(0.55, 0.04, L);
        const highW = smoothstep(0.35, 0.96, L);
        const transR = sr * (1 - shadowW * 0.4) + (1 - specRGB[0]) * shadowW * 0.18 * iridescence;
        const transG = sg * (1 - shadowW * 0.38) + (1 - specRGB[1]) * shadowW * 0.14 * iridescence;
        const transB = sb * (1 - shadowW * 0.26) + (1 - specRGB[2]) * shadowW * 0.24 * iridescence;
        const gain = 0.35 + 0.65 * iridescence;
        outR = transR + specRGB[0] * (highW * 0.58 + fresnel * 0.42 + specGlint * 0.72) * gain;
        outG = transG + specRGB[1] * (highW * 0.54 + fresnel * 0.38 + specGlint * 0.72) * gain;
        outB = transB + specRGB[2] * (highW * 0.64 + fresnel * 0.48 + specGlint * 0.76) * gain;
        // Deep darkroom S-curve pull on low midtones.
        const pull = 1 - metallic * 0.25 * shadowW;
        outR *= pull;
        outG *= pull;
        outB *= pull;
      }

      if (opacity < 1) {
        const inv = 1 - opacity;
        outR = sr * inv + outR * opacity;
        outG = sg * inv + outG * opacity;
        outB = sb * inv + outB * opacity;
      }

      data[i] = linearToSrgbByte(outR);
      data[i + 1] = linearToSrgbByte(outG);
      data[i + 2] = linearToSrgbByte(outB);
      data[i + 3] = clampByteRound(a);
    }
  };
}

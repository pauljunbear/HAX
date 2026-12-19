import { clamp01, clampByteRound, finite, linearToSrgbByte, SRGB_TO_LINEAR } from './color-space';
import { smoothstep } from './glow';
import { diagScale, samplePlaneBilinear } from './pigment';
import { separableBlurPlane } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const REFRACTIVE_MODES = [
  'Reeded Glass',
  'Lenticular Rib',
  'Antique Ripple',
  'Prism Block',
  'Condensation',
] as const;

export const REFRACTIVE_GLASS_EFFECT: EffectConfig = {
  label: 'Refractive Glass',
  category: 'Special FX',
  settings: [
    {
      id: 'mode',
      label:
        'Glass (0=Reeded Glass, 1=Lenticular Rib, 2=Antique Ripple, 3=Prism Block, 4=Condensation)',
      min: 0,
      max: REFRACTIVE_MODES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Physical architectural or optical glass geometry bending light behind it',
    },
    {
      id: 'pitch',
      label: 'Pitch',
      min: 6,
      max: 80,
      defaultValue: 24,
      step: 1,
      description: 'Flute, rib, prism block, or droplet frequency across the frame width',
    },
    {
      id: 'refraction',
      label: 'Refraction',
      min: 0,
      max: 100,
      defaultValue: 55,
      step: 1,
      description: 'Snell displacement strength driven by local glass surface slope',
    },
    {
      id: 'dispersion',
      label: 'Dispersion',
      min: 0,
      max: 100,
      defaultValue: 42,
      step: 1,
      description: 'Physical RGB chromatic separation across different refractive indices',
    },
    {
      id: 'angle',
      label: 'Angle',
      min: -90,
      max: 90,
      defaultValue: 0,
      step: 1,
      description: 'Orientation of glass flutes, ribs, or prism grid in degrees',
    },
    {
      id: 'frost',
      label: 'Frost',
      min: 0,
      max: 100,
      defaultValue: 12,
      step: 1,
      description: 'Acid-etched surface scatter combined with crisp Fresnel caustic highlights',
    },
  ],
};

function hash2(ix: number, iy: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash2b(ix: number, iy: number): number {
  return hash2(ix + 1013, iy - 499);
}

// 4096-entry linear -> sRGB byte LUT eliminates 4.1M Math.pow() calls per 1440x960 frame.
const LIN_LUT_SIZE = 4096;
const LIN_TO_SRGB_LUT = new Uint8Array(LIN_LUT_SIZE + 1);
(() => {
  for (let i = 0; i <= LIN_LUT_SIZE; i++) {
    LIN_TO_SRGB_LUT[i] = linearToSrgbByte(i / LIN_LUT_SIZE);
  }
})();

function fastLinearToSrgbByte(lin: number): number {
  if (lin <= 0) return 0;
  if (lin >= 1) return 255;
  return LIN_TO_SRGB_LUT[(lin * LIN_LUT_SIZE + 0.5) | 0];
}

/** Fast bilinear sample for one linear-RGB channel on fully opaque images (zero alpha checks). */
function sampleChannelOpaque(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  ch: number
): number {
  const cx = x <= 0 ? 0 : x >= width - 1 ? width - 1 : x;
  const cy = y <= 0 ? 0 : y >= height - 1 ? height - 1 : y;
  const x0 = cx | 0;
  const y0 = cy | 0;
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const r0 = y0 * width;
  const r1 = y1 * width;
  const i00 = (r0 + x0) * 4 + ch;
  const i10 = (r0 + x1) * 4 + ch;
  const i01 = (r1 + x0) * 4 + ch;
  const i11 = (r1 + x1) * 4 + ch;
  const top = SRGB_TO_LINEAR[src[i00]] + (SRGB_TO_LINEAR[src[i10]] - SRGB_TO_LINEAR[src[i00]]) * fx;
  const bot = SRGB_TO_LINEAR[src[i01]] + (SRGB_TO_LINEAR[src[i11]] - SRGB_TO_LINEAR[src[i01]]) * fx;
  return top + (bot - top) * fy;
}

/** Fast alpha-safe bilinear sample for a single RGB channel (0, 1, or 2). */
function sampleChannelAlphaSafe(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  ch: number,
  out: [number, number]
): void {
  const cx = x <= 0 ? 0 : x >= width - 1 ? width - 1 : x;
  const cy = y <= 0 ? 0 : y >= height - 1 ? height - 1 : y;
  const x0 = cx | 0;
  const y0 = cy | 0;
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const r0 = y0 * width;
  const r1 = y1 * width;
  const i00 = (r0 + x0) * 4;
  const i10 = (r0 + x1) * 4;
  const i01 = (r1 + x0) * 4;
  const i11 = (r1 + x1) * 4;

  const wa00 = w00 * src[i00 + 3];
  const wa10 = w10 * src[i10 + 3];
  const wa01 = w01 * src[i01 + 3];
  const wa11 = w11 * src[i11 + 3];
  const waSum = wa00 + wa10 + wa01 + wa11;

  if (waSum <= 1e-4) {
    out[0] = 0;
    out[1] = 0;
    return;
  }

  const cLin =
    (SRGB_TO_LINEAR[src[i00 + ch]] * wa00 +
      SRGB_TO_LINEAR[src[i10 + ch]] * wa10 +
      SRGB_TO_LINEAR[src[i01 + ch]] * wa01 +
      SRGB_TO_LINEAR[src[i11 + ch]] * wa11) /
    waSum;
  out[0] = cLin;
  out[1] = waSum * (1 / 255);
}

/** Fast alpha-safe bilinear sample for all 3 RGB channels together (achromatic fast path). */
function sampleRgbAlphaSafe(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  out: [number, number, number, number]
): void {
  const cx = x <= 0 ? 0 : x >= width - 1 ? width - 1 : x;
  const cy = y <= 0 ? 0 : y >= height - 1 ? height - 1 : y;
  const x0 = cx | 0;
  const y0 = cy | 0;
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const r0 = y0 * width;
  const r1 = y1 * width;
  const i00 = (r0 + x0) * 4;
  const i10 = (r0 + x1) * 4;
  const i01 = (r1 + x0) * 4;
  const i11 = (r1 + x1) * 4;

  const wa00 = w00 * src[i00 + 3];
  const wa10 = w10 * src[i10 + 3];
  const wa01 = w01 * src[i01 + 3];
  const wa11 = w11 * src[i11 + 3];
  const waSum = wa00 + wa10 + wa01 + wa11;

  if (waSum <= 1e-4) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    return;
  }

  const inv = 1 / waSum;
  out[0] =
    (SRGB_TO_LINEAR[src[i00]] * wa00 +
      SRGB_TO_LINEAR[src[i10]] * wa10 +
      SRGB_TO_LINEAR[src[i01]] * wa01 +
      SRGB_TO_LINEAR[src[i11]] * wa11) *
    inv;
  out[1] =
    (SRGB_TO_LINEAR[src[i00 + 1]] * wa00 +
      SRGB_TO_LINEAR[src[i10 + 1]] * wa10 +
      SRGB_TO_LINEAR[src[i01 + 1]] * wa01 +
      SRGB_TO_LINEAR[src[i11 + 1]] * wa11) *
    inv;
  out[2] =
    (SRGB_TO_LINEAR[src[i00 + 2]] * wa00 +
      SRGB_TO_LINEAR[src[i10 + 2]] * wa10 +
      SRGB_TO_LINEAR[src[i01 + 2]] * wa01 +
      SRGB_TO_LINEAR[src[i11 + 2]] * wa11) *
    inv;
  out[3] = waSum * (1 / 255);
}

// Precomputed 512-entry cylindrical lens profiles eliminate 1.38M+ asin/tan/cos calls per 1440x960 frame.
const LENS_LUT_N = 512;
const REEDED_DHU = new Float32Array(LENS_LUT_N);
const REEDED_CURV = new Float32Array(LENS_LUT_N);
const LENTICULAR_DHU = new Float32Array(LENS_LUT_N);
const LENTICULAR_CURV = new Float32Array(LENS_LUT_N);
(() => {
  for (let i = 0; i < LENS_LUT_N; i++) {
    const f = i / (LENS_LUT_N - 1) - 0.5;
    const absF = Math.abs(f);

    // Mode 0: Reeded Glass — thick architectural cylindrical convex lens (n = 1.52).
    // Positive dhu for f > 0 gives dispX = -dhu * maxDisp < 0, pulling samples inward toward
    // the flute center to magnify architectural lines cleanly and separate prismatic RGB edges.
    const t0 = Math.max(-0.94, Math.min(0.94, f / 0.535));
    const th0 = Math.asin(t0);
    const tht0 = Math.asin(t0 / 1.52);
    const seam0 = smoothstep(0.498, 0.41, absF);
    REEDED_DHU[i] = Math.tan(th0 - tht0) * 3.6 * (0.34 + 0.66 * seam0);
    REEDED_CURV[i] = Math.cos(th0) * 0.28 - 0.14 - smoothstep(0.32, 0.49, absF) * 0.36;

    // Mode 1: Lenticular Rib — steeper high-power magnifying lens with razor crease seam.
    const t1 = Math.max(-0.96, Math.min(0.96, f / 0.502));
    const th1 = Math.asin(t1);
    const tht1 = Math.asin(t1 / 1.68);
    const seam1 = smoothstep(0.42, 0.495, absF);
    LENTICULAR_DHU[i] =
      Math.tan(th1 - tht1) * 4.2 * (1 - seam1 * 0.14) + (f >= 0 ? 1 : -1) * seam1 * 0.65;
    LENTICULAR_CURV[i] = Math.cos(th1) * 0.42 - seam1 * 0.58;
  }
})();

/** Linearly interpolate a 512-entry lens LUT so large exports at coarse pitch never stair-step. */
function sampleLensLut(lut: Float32Array, frac: number): number {
  const pos = frac * (LENS_LUT_N - 1);
  const i0 = pos | 0;
  const i1 = i0 < LENS_LUT_N - 1 ? i0 + 1 : LENS_LUT_N - 1;
  const t = pos - i0;
  return lut[i0] + (lut[i1] - lut[i0]) * t;
}

/** Evaluate analytical glass height gradient (dh/du, dh/dv) and curvature for caustics. */
function evalGlassSurface(mode: number, u: number, v: number, out: [number, number, number]): void {
  if (mode === 0) {
    // Reeded Glass: cylindrical flute centered symmetrically at u = 0 with subtle draw wave along length.
    const drawWave = Math.sin(v * 1.15) * 0.018 + Math.sin(v * 2.7 + u * 0.4) * 0.006;
    const uf = u + 0.5 + drawWave;
    const frac = uf - Math.floor(uf);
    out[0] = sampleLensLut(REEDED_DHU, frac);
    out[1] = Math.cos(v * 1.15) * 0.028;
    out[2] = sampleLensLut(REEDED_CURV, frac);
    return;
  }

  if (mode === 1) {
    // Lenticular Rib: crisp 2x-frequency cylindrical lenticular sheet with editorial sliced-portrait parallax.
    const uf = u * 2.0 + 0.5;
    const frac = uf - Math.floor(uf);
    out[0] = sampleLensLut(LENTICULAR_DHU, frac);
    out[1] = 0;
    out[2] = sampleLensLut(LENTICULAR_CURV, frac);
    return;
  }

  if (mode === 2) {
    // Antique Ripple: blown crown-glass multi-directional harmonic interference.
    const a1 = u * 1.85 + Math.sin(v * 1.1) * 0.55;
    const a2 = v * 1.45 + Math.cos(u * 1.3) * 0.48;
    const a3 = (u * 0.82 - v * 0.74) * 2.6;
    const a4 = (u * 0.48 + v * 0.92) * 3.8 + 1.1;

    const dhu =
      Math.cos(a1) * 0.42 -
      Math.sin(a2) * (-Math.sin(u * 1.3) * 0.62) * 0.26 +
      Math.cos(a3) * 0.26 +
      Math.cos(a4) * 0.14;
    const dhv =
      Math.cos(a1) * Math.cos(v * 1.1) * 0.22 +
      Math.cos(a2) * 0.34 -
      Math.cos(a3) * 0.22 +
      Math.cos(a4) * 0.22;
    const curv =
      (Math.sin(a1) * 0.42 + Math.sin(a2) * 0.34 + Math.sin(a3) * 0.36 + Math.sin(a4) * 0.25) *
      0.55;
    out[0] = dhu * 0.78;
    out[1] = dhv * 0.78;
    out[2] = curv;
    return;
  }

  if (mode === 3) {
    // Prism Block: 2D beveled architectural glass brick with per-cell tilt variance.
    const iu = Math.floor(u);
    const iv = Math.floor(v);
    const fu = u - iu - 0.5;
    const fv = v - iv - 0.5;
    const cellTiltX = (hash2(iu, iv) - 0.5) * 0.34;
    const cellTiltY = (hash2b(iu, iv) - 0.5) * 0.34;

    // Superellipse pillow profile with steep chamfered mortar bevel.
    const ax = Math.abs(fu) * 2;
    const ay = Math.abs(fv) * 2;
    const r4 = Math.pow(ax, 4) + Math.pow(ay, 4);
    const bevel = smoothstep(0.32, 0.96, Math.max(ax, ay));
    const sx = fu >= 0 ? 1 : -1;
    const sy = fv >= 0 ? 1 : -1;

    const dhu = -(sx * Math.pow(ax, 3) * 0.92 + fu * 0.6) * (0.55 + 0.55 * bevel) + cellTiltX;
    const dhv = -(sy * Math.pow(ay, 3) * 0.92 + fv * 0.6) * (0.55 + 0.55 * bevel) + cellTiltY;
    const curv = smoothstep(0.55, 0.98, Math.max(ax, ay)) * 0.95 - (1 - r4 * 0.45) * 0.12;
    out[0] = dhu * 0.78;
    out[1] = dhv * 0.78;
    out[2] = curv;
    return;
  }

  // mode === 4: Condensation — deterministic 2x2-neighborhood spherical-cap droplets with teardrop sag.
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const oxStart = u - iu < 0.5 ? -1 : 0;
  const oyStart = v - iv < 0.5 ? -1 : 0;
  let bestDhu = 0;
  let bestDhv = 0;
  let bestCurv = 0;

  for (let oy = oyStart; oy <= oyStart + 1; oy++) {
    const cy = iv + oy;
    for (let ox = oxStart; ox <= oxStart + 1; ox++) {
      const cx = iu + ox;
      const present = hash2(cx * 3 + 7, cy * 5 + 11);
      if (present < 0.24) continue;
      const jx = (hash2(cx, cy) - 0.5) * 0.44;
      const jy = (hash2b(cx, cy) - 0.5) * 0.44;
      const dropR = 0.16 + Math.pow(hash2(cx + 19, cy + 43), 1.4) * 0.24;
      const dx = u - (cx + 0.5 + jx);
      // Slight downward teardrop elongation
      const dyRaw = v - (cy + 0.5 + jy);
      const dy = dyRaw * (dyRaw < 0 ? 0.84 : 1.05);
      const distSq = dx * dx + dy * dy;
      const rSq = dropR * dropR;
      if (distSq < rSq) {
        const z = Math.sqrt(Math.max(0.008, rSq - distSq));
        const normR = Math.sqrt(distSq) / dropR;
        const rim = smoothstep(0.68, 0.98, normR);
        // Spherical cap refracts inward sharply like a convex micro-lens.
        bestDhu += (-dx / z) * 0.42;
        bestDhv += (-dy / z) * 0.42;
        bestCurv += 0.48 - normR * 0.15 + rim * 0.85;
      }
    }
  }
  out[0] = bestDhu;
  out[1] = bestDhv;
  out[2] = bestCurv;
}

export function createRefractiveGlass(
  settings: Record<string, number | undefined> = {}
): KonvaFilterFunction {
  const mode = Math.max(
    0,
    Math.min(REFRACTIVE_MODES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const pitch = Math.max(6, Math.min(80, finite(settings.pitch, 24)));
  const refraction = Math.max(0, Math.min(100, finite(settings.refraction, 55))) / 100;
  const dispersion = Math.max(0, Math.min(100, finite(settings.dispersion, 42))) / 100;
  const angleDeg = Math.max(-90, Math.min(90, finite(settings.angle, 0)));
  const frost = Math.max(0, Math.min(100, finite(settings.frost, 12))) / 100;

  return function refractiveGlassFilter(imageData) {
    const { data, width, height } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const src = new Uint8ClampedArray(data);
    const cosA = Math.cos((angleDeg * Math.PI) / 180);
    const sinA = Math.sin((angleDeg * Math.PI) / 180);

    // Resolution-independent cell size & displacement so 1440px preview matches 24MP export.
    const freqScale = pitch / Math.max(1, width);
    const maxDisp = diagScale(width, height, 0.022, 2) * refraction;

    // Physical refractive indices for R, G, B (architectural flint/crown glass centered at 1.52).
    const iorG = 1.52;
    const spread = 0.135 * dispersion;
    const snellR = (iorG - spread - 1) / (iorG - spread) / ((iorG - 1) / iorG);
    const snellB = (iorG + spread - 1) / (iorG + spread) / ((iorG - 1) / iorG);

    // Studio key light from upper-left for refined Fresnel glass edge glint.
    const lx = -0.45;
    const ly = -0.58;
    const lz = 0.68;
    const hInv = 1 / Math.sqrt(lx * lx + ly * ly + (lz + 1) * (lz + 1));
    const hx = lx * hInv;
    const hy = ly * hInv;
    const hz = (lz + 1) * hInv;

    const halfW = width * 0.5;
    const halfH = height * 0.5;

    const surf: [number, number, number] = [0, 0, 0];
    const chSample: [number, number] = [0, 0];
    const rgbSample: [number, number, number, number] = [0, 0, 0, 0];
    const useDispersion = dispersion > 0.002 && maxDisp > 0.01;
    const useFrost = frost > 0.02;
    const frostBlend = useFrost ? Math.pow(frost, 0.82) : 0;
    const lowFrost = frost <= 0.25;
    const specScale = 0.24 + 0.16 * frost;
    const glintMult = 0.22 + 0.54 * refraction;
    const causticMult = 0.042 + 0.088 * refraction;

    // Detect fully opaque input once (<1ms) to skip 12 alpha multiplies/px on photos.
    let allOpaque = true;
    for (let k = 3; k < src.length; k += 4) {
      if (src[k] < 255) {
        allOpaque = false;
        break;
      }
    }

    // Silky smooth optical frost: single downsampled O(N) 3-pass box blur in linear RGB (zero speckle!).
    let blurDs = 1;
    let blurW = 0;
    let blurH = 0;
    let blurR: Float32Array | null = null;
    let blurG: Float32Array | null = null;
    let blurB: Float32Array | null = null;
    let blurA: Float32Array | null = null;
    if (useFrost) {
      blurDs = width >= 720 || height >= 480 ? 3 : width >= 48 && height >= 48 ? 2 : 1;
      blurW = Math.max(1, Math.ceil(width / blurDs));
      blurH = Math.max(1, Math.ceil(height / blurDs));
      const bLen = blurW * blurH;
      const rawR = new Float32Array(bLen);
      const rawG = new Float32Array(bLen);
      const rawB = new Float32Array(bLen);
      const rawA = allOpaque ? null : new Float32Array(bLen);

      for (let by = 0; by < blurH; by++) {
        const y0 = by * blurDs;
        const y1 = Math.min(height, y0 + blurDs);
        for (let bx = 0; bx < blurW; bx++) {
          const x0 = bx * blurDs;
          const x1 = Math.min(width, x0 + blurDs);
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let sa = 0;
          let cnt = 0;
          for (let y = y0; y < y1; y++) {
            const row = y * width;
            for (let x = x0; x < x1; x++) {
              const p = (row + x) * 4;
              cnt++;
              if (allOpaque) {
                sr += SRGB_TO_LINEAR[src[p]];
                sg += SRGB_TO_LINEAR[src[p + 1]];
                sb += SRGB_TO_LINEAR[src[p + 2]];
              } else {
                const a = src[p + 3] * (1 / 255);
                sr += SRGB_TO_LINEAR[src[p]] * a;
                sg += SRGB_TO_LINEAR[src[p + 1]] * a;
                sb += SRGB_TO_LINEAR[src[p + 2]] * a;
                sa += a;
              }
            }
          }
          const idx = by * blurW + bx;
          const invC = 1 / cnt;
          rawR[idx] = sr * invC;
          rawG[idx] = sg * invC;
          rawB[idx] = sb * invC;
          if (rawA) rawA[idx] = sa * invC;
        }
      }

      const frostRadiusPx = diagScale(width, height, 0.011, 1.5) * frost;
      const bRad = Math.max(1, Math.round(frostRadiusPx / blurDs));
      blurR = separableBlurPlane(rawR, blurW, blurH, bRad);
      blurG = separableBlurPlane(rawG, blurW, blurH, bRad);
      blurB = separableBlurPlane(rawB, blurW, blurH, bRad);
      if (rawA) blurA = separableBlurPlane(rawA, blurW, blurH, bRad);
    }
    const invBlurDs = 1 / blurDs;

    for (let y = 0; y < height; y++) {
      const py = y - halfH;
      for (let x = 0; x < width; x++) {
        const px = x - halfW;
        const u = (px * cosA + py * sinA) * freqScale;
        const v = (-px * sinA + py * cosA) * freqScale;

        evalGlassSurface(mode, u, v, surf);
        const dhu = surf[0];
        const dhv = surf[1];
        const curv = surf[2];

        // Analytical surface normal in rotated frame -> rotate back to image space.
        const invN = 1 / Math.sqrt(dhu * dhu + dhv * dhv + 1);
        const nux = -dhu * invN;
        const nuy = -dhv * invN;
        const nz = invN;

        const nx = nux * cosA - nuy * sinA;
        const ny = nux * sinA + nuy * cosA;

        // Thin-slab Snell shift proportional to lateral normal & secant incidence.
        const sec = nz > 0.42 ? 1 / nz : 1 / 0.42;
        const dispX = nx * sec * maxDisp;
        const dispY = ny * sec * maxDisp;

        const i = (y * width + x) * 4;

        let rLin: number;
        let gLin: number;
        let bLin: number;
        let aR = 1;
        let aG = 1;
        let aB = 1;
        let outAlpha: number;

        if (allOpaque) {
          if (useDispersion) {
            rLin = sampleChannelOpaque(
              src,
              width,
              height,
              x + dispX * snellR,
              y + dispY * snellR,
              0
            );
            gLin = sampleChannelOpaque(src, width, height, x + dispX, y + dispY, 1);
            bLin = sampleChannelOpaque(
              src,
              width,
              height,
              x + dispX * snellB,
              y + dispY * snellB,
              2
            );
          } else {
            const gx = x + dispX;
            const gy = y + dispY;
            rLin = sampleChannelOpaque(src, width, height, gx, gy, 0);
            gLin = sampleChannelOpaque(src, width, height, gx, gy, 1);
            bLin = sampleChannelOpaque(src, width, height, gx, gy, 2);
          }
          outAlpha = 1;
        } else if (useDispersion) {
          // Single alpha-safe bilinear sample per RGB channel.
          // Each channel is un-premultiplied by its own neighbor alpha -> zero chromatic edge spikes!
          sampleChannelAlphaSafe(
            src,
            width,
            height,
            x + dispX * snellR,
            y + dispY * snellR,
            0,
            chSample
          );
          rLin = chSample[0];
          aR = chSample[1];
          sampleChannelAlphaSafe(src, width, height, x + dispX, y + dispY, 1, chSample);
          gLin = chSample[0];
          aG = chSample[1];
          sampleChannelAlphaSafe(
            src,
            width,
            height,
            x + dispX * snellB,
            y + dispY * snellB,
            2,
            chSample
          );
          bLin = chSample[0];
          aB = chSample[1];
          outAlpha = (aR + aG + aB) * (1 / 3);
        } else {
          sampleRgbAlphaSafe(src, width, height, x + dispX, y + dispY, rgbSample);
          rLin = rgbSample[0];
          gLin = rgbSample[1];
          bLin = rgbSample[2];
          outAlpha = rgbSample[3];
          aR = outAlpha;
          aG = outAlpha;
          aB = outAlpha;
        }

        // Smoothly blend toward the precomputed downsampled optical blur (silky etched glass, zero grain!).
        if (blurR && blurG && blurB) {
          const invF = 1 - frostBlend;
          if (useDispersion) {
            const rx = (x + dispX * snellR) * invBlurDs - 0.5;
            const ry = (y + dispY * snellR) * invBlurDs - 0.5;
            const gx = (x + dispX) * invBlurDs - 0.5;
            const gy = (y + dispY) * invBlurDs - 0.5;
            const bx = (x + dispX * snellB) * invBlurDs - 0.5;
            const by = (y + dispY * snellB) * invBlurDs - 0.5;

            let br = samplePlaneBilinear(blurR, blurW, blurH, rx, ry);
            let bg = samplePlaneBilinear(blurG, blurW, blurH, gx, gy);
            let bb = samplePlaneBilinear(blurB, blurW, blurH, bx, by);
            if (blurA) {
              const baR = samplePlaneBilinear(blurA, blurW, blurH, rx, ry);
              const baG = samplePlaneBilinear(blurA, blurW, blurH, gx, gy);
              const baB = samplePlaneBilinear(blurA, blurW, blurH, bx, by);
              br = baR > 1e-4 ? br / baR : 0;
              bg = baG > 1e-4 ? bg / baG : 0;
              bb = baB > 1e-4 ? bb / baB : 0;
              outAlpha = outAlpha * invF + (baR + baG + baB) * (1 / 3) * frostBlend;
              // Never pull transparent black (0) into a dispersed channel at a silhouette edge.
              const hasSharpR = aR > 1e-4;
              const hasSharpG = aG > 1e-4;
              const hasSharpB = aB > 1e-4;
              const hasBlurR = baR > 1e-4;
              const hasBlurG = baG > 1e-4;
              const hasBlurB = baB > 1e-4;
              rLin = hasSharpR
                ? hasBlurR
                  ? rLin * invF + br * frostBlend
                  : rLin
                : hasBlurR
                  ? br
                  : rLin;
              gLin = hasSharpG
                ? hasBlurG
                  ? gLin * invF + bg * frostBlend
                  : gLin
                : hasBlurG
                  ? bg
                  : gLin;
              bLin = hasSharpB
                ? hasBlurB
                  ? bLin * invF + bb * frostBlend
                  : bLin
                : hasBlurB
                  ? bb
                  : bLin;

              // If one channel missed the silhouette completely while neighbors hit, hold the
              // silhouette's un-dispersed color (never copy G into R, which turns orange olive!).
              if (
                outAlpha >= 0.002 &&
                ((!hasSharpR && !hasBlurR) ||
                  (!hasSharpG && !hasBlurG) ||
                  (!hasSharpB && !hasBlurB))
              ) {
                const refX = hasSharpG || hasBlurG ? x + dispX : x + dispX * snellB;
                const refY = hasSharpG || hasBlurG ? y + dispY : y + dispY * snellB;
                sampleRgbAlphaSafe(src, width, height, refX, refY, rgbSample);
                if (rgbSample[3] > 1e-4) {
                  if (!hasSharpR && !hasBlurR) rLin = rgbSample[0];
                  if (!hasSharpG && !hasBlurG) gLin = rgbSample[1];
                  if (!hasSharpB && !hasBlurB) bLin = rgbSample[2];
                } else {
                  const brx = refX * invBlurDs - 0.5;
                  const bry = refY * invBlurDs - 0.5;
                  const rBa = samplePlaneBilinear(blurA, blurW, blurH, brx, bry);
                  if (rBa > 1e-4) {
                    const invRBa = 1 / rBa;
                    if (!hasSharpR && !hasBlurR) {
                      rLin = samplePlaneBilinear(blurR, blurW, blurH, brx, bry) * invRBa;
                    }
                    if (!hasSharpG && !hasBlurG) {
                      gLin = samplePlaneBilinear(blurG, blurW, blurH, brx, bry) * invRBa;
                    }
                    if (!hasSharpB && !hasBlurB) {
                      bLin = samplePlaneBilinear(blurB, blurW, blurH, brx, bry) * invRBa;
                    }
                  } else {
                    // Completely transparent at ref coordinate — don't emit a bogus tinted pixel.
                    data[i] = 0;
                    data[i + 1] = 0;
                    data[i + 2] = 0;
                    data[i + 3] = 0;
                    continue;
                  }
                }
              }
            } else {
              rLin = rLin * invF + br * frostBlend;
              gLin = gLin * invF + bg * frostBlend;
              bLin = bLin * invF + bb * frostBlend;
            }
          } else {
            const gx = (x + dispX) * invBlurDs - 0.5;
            const gy = (y + dispY) * invBlurDs - 0.5;
            let br = samplePlaneBilinear(blurR, blurW, blurH, gx, gy);
            let bg = samplePlaneBilinear(blurG, blurW, blurH, gx, gy);
            let bb = samplePlaneBilinear(blurB, blurW, blurH, gx, gy);
            if (blurA) {
              const ba = samplePlaneBilinear(blurA, blurW, blurH, gx, gy);
              if (ba > 1e-4) {
                const invBa = 1 / ba;
                br *= invBa;
                bg *= invBa;
                bb *= invBa;
                if (outAlpha > 1e-4) {
                  rLin = rLin * invF + br * frostBlend;
                  gLin = gLin * invF + bg * frostBlend;
                  bLin = bLin * invF + bb * frostBlend;
                } else {
                  rLin = br;
                  gLin = bg;
                  bLin = bb;
                }
              }
              outAlpha = outAlpha * invF + ba * frostBlend;
            } else {
              rLin = rLin * invF + br * frostBlend;
              gLin = gLin * invF + bg * frostBlend;
              bLin = bLin * invF + bb * frostBlend;
            }
          }
        }

        if (outAlpha < 0.002) {
          data[i] = 0;
          data[i + 1] = 0;
          data[i + 2] = 0;
          data[i + 3] = 0;
          continue;
        }

        // Delicate acid-etch ambient scatter veil proportional to frost (crisp glass body, never milky).
        if (useFrost) {
          const veil = frost * 0.085;
          const lum = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
          const haze = 0.54 + lum * 0.28;
          rLin = rLin * (1 - veil) + haze * veil;
          gLin = gLin * (1 - veil) + haze * veil;
          bLin = bLin * (1 - veil) + (haze + 0.015) * veil;
        }

        // Refined architectural optics: bounded caustic light-bunching, subtle rim shading, crisp specular glint.
        const rawCaustic = 1 + curv * causticMult;
        const causticGain = rawCaustic < 0.88 ? 0.88 : rawCaustic > 1.09 ? 1.09 : rawCaustic;
        const oneMinusNdv = nz < 1 ? 1 - nz : 0;
        const rimShade = 1 - smoothstep(0.32, 0.7, oneMinusNdv) * 0.055 * refraction;
        const f2 = oneMinusNdv * oneMinusNdv;
        const fresnel = 0.025 + 0.975 * f2 * f2;
        const ndotl = clamp01(nx * lx + ny * ly + nz * lz);
        // Half-vector with view (0, 0, 1); fast squaring skips 1.38M Math.pow() calls.
        const ndoth = clamp01(nx * hx + ny * hy + nz * hz);
        let spec = 0;
        if (ndoth > 0.72) {
          const s2 = ndoth * ndoth;
          const s4 = s2 * s2;
          const s8 = s4 * s4;
          const s16 = s8 * s8;
          const s24 = s16 * s8;
          spec = (lowFrost ? s24 * s24 * s24 : s24) * specScale;
        }
        const glint = (fresnel * 0.065 + spec * (0.12 + 0.2 * ndotl)) * glintMult;

        const gain = causticGain * rimShade;
        rLin = rLin * gain + glint * 0.98;
        gLin = gLin * gain + glint * 0.99;
        bLin = bLin * gain + glint * 1.02;

        data[i] = fastLinearToSrgbByte(rLin);
        data[i + 1] = fastLinearToSrgbByte(gLin);
        data[i + 2] = fastLinearToSrgbByte(bLin);
        data[i + 3] = allOpaque ? 255 : clampByteRound(outAlpha * 255);
      }
    }
  };
}

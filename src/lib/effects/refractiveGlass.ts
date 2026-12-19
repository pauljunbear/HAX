import { clamp01, clampByteRound, finite, linearToSrgbByte, SRGB_TO_LINEAR } from './color-space';
import { smoothstep } from './glow';
import { diagScale } from './pigment';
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

/** Deterministic unit-variance float in [-1, 1] for frost micro-diffusion. */
function frostNoise(x: number, y: number, salt: number): number {
  return hash2(x + salt * 37, y - salt * 53) * 2 - 1;
}

/** Evaluate analytical glass height gradient (dh/du, dh/dv) and curvature for caustics. */
function evalGlassSurface(mode: number, u: number, v: number, out: [number, number, number]): void {
  if (mode === 0) {
    // Reeded Glass: architectural cylindrical flute with subtle hand-drawn wave along length.
    const drawWave = Math.sin(v * 1.15) * 0.022 + Math.sin(v * 2.7 + u * 0.4) * 0.008;
    const uf = u + drawWave;
    const f = uf - Math.floor(uf) - 0.5;
    const radius = 0.56;
    const r2 = radius * radius;
    const under = Math.max(0.025, r2 - f * f);
    const h = Math.sqrt(under);
    // Analytical slope dh/du of cylindrical arc; gentle lip softening right at seam.
    const seamFade = smoothstep(0.495, 0.43, Math.abs(f));
    const dhu = (-f / h) * (0.45 + 0.55 * seamFade);
    const dhv = Math.cos(v * 1.15) * 0.035;
    // Curvature proportional to -d2h/du2: positive bunches light on convex crests and ribs.
    const curv = (r2 / (under * h)) * 0.24 - 0.46;
    out[0] = dhu * 0.72;
    out[1] = dhv;
    out[2] = curv;
    return;
  }

  if (mode === 1) {
    // Lenticular Rib: tighter parabolic magnifying crown with razor crease seam.
    const f = u - Math.floor(u) - 0.5;
    const absF = Math.abs(f);
    // Asymmetric lenticular bevel gives editorial sliced-portrait parallax.
    const dhu = -f * 2.35 * (0.7 + 1.1 * absF);
    const seamEdge = smoothstep(0.44, 0.5, absF);
    const seamSpike = (f >= 0 ? 1 : -1) * seamEdge * 0.52;
    const curv = 0.34 - absF * 0.95 + seamEdge * 0.85;
    out[0] = dhu * 0.65 + seamSpike;
    out[1] = 0;
    out[2] = curv;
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
    const frostRadius = diagScale(width, height, 0.0055, 0.5) * frost;

    // Physical refractive indices for R, G, B (crown glass centered at 1.52).
    const iorG = 1.52;
    const spread = 0.095 * dispersion;
    const snellR = (iorG - spread - 1) / (iorG - spread) / ((iorG - 1) / iorG);
    const snellB = (iorG + spread - 1) / (iorG + spread) / ((iorG - 1) / iorG);

    // Studio key light from upper-left for Fresnel glass edge glint.
    const lx = -0.45;
    const ly = -0.58;
    const lz = 0.68;

    const halfW = width * 0.5;
    const halfH = height * 0.5;

    const surf: [number, number, number] = [0, 0, 0];
    const chSample: [number, number] = [0, 0];
    const rgbSample: [number, number, number, number] = [0, 0, 0, 0];
    const useDispersion = dispersion > 0.002 && maxDisp > 0.01;
    const useFrost = frost > 0.02;
    const lowFrost = frost <= 0.25;
    const specScale = 0.28 + 0.25 * frost;
    const glintMult = 0.28 + 0.68 * refraction;
    const causticMult = 0.045 + 0.095 * refraction;

    // Detect fully opaque input once (<1ms) to skip 12 alpha multiplies/px on photos.
    let allOpaque = true;
    for (let k = 3; k < src.length; k += 4) {
      if (src[k] < 255) {
        allOpaque = false;
        break;
      }
    }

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

        const jx = useFrost ? frostNoise(x, y, 1) * frostRadius : 0;
        const jy = useFrost ? frostNoise(x, y, 2) * frostRadius : 0;

        const i = (y * width + x) * 4;

        let rLin: number;
        let gLin: number;
        let bLin: number;
        let outAlpha: number;

        if (allOpaque) {
          if (useDispersion) {
            rLin = sampleChannelOpaque(
              src,
              width,
              height,
              x + dispX * snellR + jx,
              y + dispY * snellR + jy,
              0
            );
            gLin = sampleChannelOpaque(src, width, height, x + dispX + jx, y + dispY + jy, 1);
            bLin = sampleChannelOpaque(
              src,
              width,
              height,
              x + dispX * snellB + jx,
              y + dispY * snellB + jy,
              2
            );
          } else {
            const gx = x + dispX + jx;
            const gy = y + dispY + jy;
            rLin = sampleChannelOpaque(src, width, height, gx, gy, 0);
            gLin = sampleChannelOpaque(src, width, height, gx, gy, 1);
            bLin = sampleChannelOpaque(src, width, height, gx, gy, 2);
          }
          outAlpha = 1;
        } else if (useDispersion) {
          // Single alpha-safe bilinear sample per RGB channel (3x total instead of 9 bicubic taps).
          // Each channel is un-premultiplied by its own neighbor alpha -> zero chromatic edge spikes!
          sampleChannelAlphaSafe(
            src,
            width,
            height,
            x + dispX * snellR + jx,
            y + dispY * snellR + jy,
            0,
            chSample
          );
          rLin = chSample[0];
          const aR = chSample[1];
          sampleChannelAlphaSafe(src, width, height, x + dispX + jx, y + dispY + jy, 1, chSample);
          gLin = chSample[0];
          const aG = chSample[1];
          sampleChannelAlphaSafe(
            src,
            width,
            height,
            x + dispX * snellB + jx,
            y + dispY * snellB + jy,
            2,
            chSample
          );
          bLin = chSample[0];
          const aB = chSample[1];
          outAlpha = (aR + aG + aB) * (1 / 3);
        } else {
          sampleRgbAlphaSafe(src, width, height, x + dispX + jx, y + dispY + jy, rgbSample);
          rLin = rgbSample[0];
          gLin = rgbSample[1];
          bLin = rgbSample[2];
          outAlpha = rgbSample[3];
        }

        if (outAlpha < 0.002) {
          data[i] = 0;
          data[i + 1] = 0;
          data[i + 2] = 0;
          data[i + 3] = 0;
          continue;
        }

        // Subtle acid-etch milky scatter veil proportional to frost (dialed tight so low frost stays crisp).
        if (frost > 0) {
          const veil = frost * 0.14;
          const lum = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
          const haze = 0.56 + lum * 0.3;
          rLin = rLin * (1 - veil) + haze * veil;
          gLin = gLin * (1 - veil) + haze * veil;
          bLin = bLin * (1 - veil) + (haze + 0.018) * veil;
        }

        // Restrained caustic light-bunching + delicate Fresnel edge glint (~65% dialed back vs harsh white stripes).
        const rawCaustic = 1 + curv * causticMult;
        const causticGain = rawCaustic < 0.8 ? 0.8 : rawCaustic > 1.16 ? 1.16 : rawCaustic;
        const oneMinusNdv = nz < 1 ? 1 - nz : 0;
        const f2 = oneMinusNdv * oneMinusNdv;
        const fresnel = 0.03 + 0.97 * f2 * f2;
        const ndotl = clamp01(nx * lx + ny * ly + nz * lz);
        // Half-vector with view (0, 0, 1); fast squaring skips 1.38M Math.pow() calls.
        const hInv = 1 / Math.sqrt(lx * lx + ly * ly + (lz + 1) * (lz + 1));
        const ndoth = clamp01((nx * lx + ny * ly + nz * (lz + 1)) * hInv);
        let spec = 0;
        if (ndoth > 0.7) {
          const s2 = ndoth * ndoth;
          const s4 = s2 * s2;
          const s8 = s4 * s4;
          const s16 = s8 * s8;
          const s24 = s16 * s8;
          spec = (lowFrost ? s24 * s24 * s24 : s24) * specScale;
        }
        const glint = (fresnel * 0.09 + spec * (0.14 + 0.22 * ndotl)) * glintMult;

        rLin = rLin * causticGain + glint * 0.98;
        gLin = gLin * causticGain + glint * 0.99;
        bLin = bLin * causticGain + glint * 1.02;

        data[i] = fastLinearToSrgbByte(rLin);
        data[i + 1] = fastLinearToSrgbByte(gLin);
        data[i + 2] = fastLinearToSrgbByte(bLin);
        data[i + 3] = allOpaque ? 255 : clampByteRound(outAlpha * 255);
      }
    }
  };
}

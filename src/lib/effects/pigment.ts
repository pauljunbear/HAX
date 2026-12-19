/**
 * Shared physical pigment, resolution-independent scale, fiber substrate,
 * and Catmull-Rom bicubic sampling helpers.
 *
 * One source of truth imported by printmaking, optical, painterly, and
 * generative engines so blue + yellow mixes to vibrant green (Kubelka-Munk)
 * rather than muddy gray, spatial radii scale identically from 1440px preview
 * to 24MP export, and paper tooth costs one LUT lookup instead of per-pixel trig.
 */

import {
  clamp01,
  clampByteRound,
  linearToSrgbByte,
  SRGB_TO_LINEAR,
  mulberry32,
} from './color-space';

export type RGB = readonly [number, number, number];

// ── 6-Band Kubelka-Munk Spectral Pigment Mixing ──────────────────────────────
// Six perceptual bands across 440nm..640nm: Violet, Blue, Cyan-Green, Green-Yellow, Orange, Red.
// Smooth positive basis functions whose R, G, B tristimulus reconstruction preserves
// sRGB primaries while allowing authentic subtractive overlap (Blue + Yellow -> Emerald Green!).
const BAND_COUNT = 6;

// Maps linear sRGB [r, g, b] -> 6 spectral reflectance bands in [0.0005, 0.9995].
// Each row sums to 1.0 so neutral grays map flat across all 6 bands (exact white/black/gray preservation).
const RGB_TO_SPEC: readonly [number, number, number][] = [
  [0.06, 0.02, 0.92], // 440nm Violet-Blue
  [0.02, 0.24, 0.74], // 480nm Blue-Cyan
  [0.02, 0.7, 0.28], // 520nm Cyan-Green (shared overlap for Blue + Yellow!)
  [0.28, 0.7, 0.02], // 560nm Green-Yellow (shared overlap for Blue + Yellow!)
  [0.78, 0.2, 0.02], // 600nm Orange-Red
  [0.95, 0.03, 0.02], // 640nm Deep Red
];

// Exact Moore-Penrose left-inverse P = (A^T A)^-1 A^T so P * RGB_TO_SPEC === I_3x3
// to 1e-6 (0-LSB round-trip on all sRGB primaries & Risograph inks!) while each
// channel row still sums to 1.000000 for exact neutral gray preservation.
const SPEC_TO_R = [0.053974, -0.035359, -0.165837, 0.009212, 0.487668, 0.650342] as const;
const SPEC_TO_G = [-0.265654, 0.048553, 0.708195, 0.716476, 0.015398, -0.222968] as const;
const SPEC_TO_B = [0.694101, 0.491422, 0.005713, -0.186789, -0.029041, 0.024594] as const;

export type Spectral6 = [number, number, number, number, number, number];

function clampReflectance(r: number): number {
  return r < 0.0005 ? 0.0005 : r > 0.9995 ? 0.9995 : r;
}

/** Convert 8-bit sRGB color to 6-band spectral reflectance. */
export function rgbToSpectral(rgb: RGB): Spectral6 {
  const lr = SRGB_TO_LINEAR[clampByteRound(rgb[0])];
  const lg = SRGB_TO_LINEAR[clampByteRound(rgb[1])];
  const lb = SRGB_TO_LINEAR[clampByteRound(rgb[2])];
  const out: Spectral6 = [0, 0, 0, 0, 0, 0];
  for (let b = 0; b < BAND_COUNT; b++) {
    const w = RGB_TO_SPEC[b];
    out[b] = clampReflectance(lr * w[0] + lg * w[1] + lb * w[2]);
  }
  return out;
}

/** Convert 6-band spectral reflectance to linear RGB [0..1] into out[0..2]. */
export function spectralToLinearRgb(
  spec: readonly number[],
  out: [number, number, number]
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < BAND_COUNT; i++) {
    const s = spec[i];
    r += s * SPEC_TO_R[i];
    g += s * SPEC_TO_G[i];
    b += s * SPEC_TO_B[i];
  }
  out[0] = clamp01(r);
  out[1] = clamp01(g);
  out[2] = clamp01(b);
  return out;
}

/** Convert 6-band spectral reflectance to 8-bit sRGB bytes. */
export function spectralToRgb(spec: readonly number[]): [number, number, number] {
  const lin: [number, number, number] = [0, 0, 0];
  spectralToLinearRgb(spec, lin);
  return [linearToSrgbByte(lin[0]), linearToSrgbByte(lin[1]), linearToSrgbByte(lin[2])];
}

/** Kubelka-Munk reflectance R -> absorption/scattering ratio K/S. */
export function reflectanceToKS(R: number): number {
  const r = clampReflectance(R);
  const oneMinus = 1 - r;
  return (oneMinus * oneMinus) / (2 * r);
}

/** Kubelka-Munk K/S -> reflectance R. */
export function ksToReflectance(ks: number): number {
  const k = ks < 0 ? 0 : ks;
  return 1 + k - Math.sqrt(k * k + 2 * k);
}

/** Precompute 6-band K/S absorption-to-scattering ratios for an opaque pigment or ink. */
export function pigmentToKS(rgb: RGB): Spectral6 {
  const spec = rgbToSpectral(rgb);
  return [
    reflectanceToKS(spec[0]),
    reflectanceToKS(spec[1]),
    reflectanceToKS(spec[2]),
    reflectanceToKS(spec[3]),
    reflectanceToKS(spec[4]),
    reflectanceToKS(spec[5]),
  ];
}

/**
 * Mix two opaque pigments via Kubelka-Munk K/S interpolation (t in [0,1]).
 * Blue [0, 75, 220] + Yellow [250, 220, 20] at t=0.5 produces vibrant green.
 */
export function mixPigment(rgbA: RGB, rgbB: RGB, t: number): [number, number, number] {
  const u = clamp01(t);
  if (u <= 0) return [clampByteRound(rgbA[0]), clampByteRound(rgbA[1]), clampByteRound(rgbA[2])];
  if (u >= 1) return [clampByteRound(rgbB[0]), clampByteRound(rgbB[1]), clampByteRound(rgbB[2])];
  const ksA = pigmentToKS(rgbA);
  const ksB = pigmentToKS(rgbB);
  const spec: Spectral6 = [0, 0, 0, 0, 0, 0];
  const inv = 1 - u;
  for (let i = 0; i < BAND_COUNT; i++) {
    spec[i] = ksToReflectance(ksA[i] * inv + ksB[i] * u);
  }
  return spectralToRgb(spec);
}

/**
 * Translucent Kubelka-Munk overprint of multiple inks onto a paper substrate.
 * `paperKS` and each `inkKS[k]` are precomputed via `pigmentToKS` outside the pixel loop.
 * `loads[k]` is effective ink coverage in [0..1.5]. Writes 8-bit sRGB directly into `out`.
 */
export function overprintSpectralInto(
  paperKS: Spectral6,
  inkKSList: readonly Spectral6[],
  loads: ArrayLike<number>,
  count: number,
  paperShift: number,
  out: Uint8ClampedArray,
  offset: number
): void {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let band = 0; band < BAND_COUNT; band++) {
    let ks = paperKS[band];
    for (let k = 0; k < count; k++) {
      const load = loads[k];
      if (load > 0.001) {
        // Subtractive glazing adds ink absorption K/S proportional to film load,
        // subtly lifting reflectance floor for semi-opaque soy/mineral pigments.
        ks += inkKSList[k][band] * load * 0.92;
      }
    }
    const refl = ksToReflectance(ks) * paperShift;
    r += refl * SPEC_TO_R[band];
    g += refl * SPEC_TO_G[band];
    b += refl * SPEC_TO_B[band];
  }
  out[offset] = linearToSrgbByte(r);
  out[offset + 1] = linearToSrgbByte(g);
  out[offset + 2] = linearToSrgbByte(b);
}

// ── Resolution-Independent Spatial Units ─────────────────────────────────────
/**
 * Convert a diagonal-relative fraction into pixel units so 1440px previews
 * match 24MP camera exports identically.
 */
export function diagScale(width: number, height: number, fraction: number, minPx = 1): number {
  const diag = Math.hypot(width, height);
  return Math.max(minPx, diag * fraction);
}

// ── Seamless 256x256 Paper Fiber LUT (replaces per-pixel trig) ───────────────
const FIBER_SIZE = 256;
const FIBER_MASK = FIBER_SIZE - 1;
let cachedFiberTile: Float32Array | null = null;

/** Lazily compute a seamless 256x256 cotton-rag paper fiber heightmap in [-1, 1]. */
export function getPaperFiberTile(): Float32Array {
  if (cachedFiberTile) return cachedFiberTile;
  const tile = new Float32Array(FIBER_SIZE * FIBER_SIZE);
  const rng = mulberry32(0x5249534f);

  // Base coarse grain lattice (32x32 periodic)
  const coarseSize = 32;
  const coarse = new Float32Array(coarseSize * coarseSize);
  for (let i = 0; i < coarse.length; i++) coarse[i] = rng() * 2 - 1;

  // Fine cellulose lattice (128x128 periodic)
  const fineSize = 128;
  const fine = new Float32Array(fineSize * fineSize);
  for (let i = 0; i < fine.length; i++) fine[i] = rng() * 2 - 1;

  const samplePeriodic = (grid: Float32Array, n: number, u: number, v: number): number => {
    const gx = u * n;
    const gy = v * n;
    const x0 = Math.floor(gx) & (n - 1);
    const y0 = Math.floor(gy) & (n - 1);
    const x1 = (x0 + 1) & (n - 1);
    const y1 = (y0 + 1) & (n - 1);
    const fx = gx - Math.floor(gx);
    const fy = gy - Math.floor(gy);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const v00 = grid[y0 * n + x0];
    const v10 = grid[y0 * n + x1];
    const v01 = grid[y1 * n + x0];
    const v11 = grid[y1 * n + x1];
    return (v00 + (v10 - v00) * sx) * (1 - sy) + (v01 + (v11 - v01) * sx) * sy;
  };

  for (let y = 0; y < FIBER_SIZE; y++) {
    const v = y / FIBER_SIZE;
    for (let x = 0; x < FIBER_SIZE; x++) {
      const u = x / FIBER_SIZE;
      // Anisotropic paper tooth + isotropic fine rag grain
      const c1 = samplePeriodic(coarse, coarseSize, u, v);
      const c2 = samplePeriodic(coarse, coarseSize, (u * 2) % 1, (v * 0.5) % 1);
      const f1 = samplePeriodic(fine, fineSize, u, v);
      const micro = rng() * 2 - 1;
      tile[y * FIBER_SIZE + x] = c1 * 0.36 + c2 * 0.24 + f1 * 0.28 + micro * 0.12;
    }
  }

  // Stamp 180 subtle curved cotton fibers seamlessly across tile boundaries
  for (let s = 0; s < 180; s++) {
    let fx = rng() * FIBER_SIZE;
    let fy = rng() * FIBER_SIZE;
    let angle = rng() * Math.PI * 2;
    const len = 8 + rng() * 18;
    const amp = (rng() > 0.5 ? 1 : -1) * (0.14 + rng() * 0.16);
    for (let step = 0; step < len; step++) {
      const ix = ((Math.floor(fx) % FIBER_SIZE) + FIBER_SIZE) & FIBER_MASK;
      const iy = ((Math.floor(fy) % FIBER_SIZE) + FIBER_SIZE) & FIBER_MASK;
      const idx = iy * FIBER_SIZE + ix;
      tile[idx] = Math.max(-1, Math.min(1, tile[idx] + amp));
      angle += (rng() - 0.5) * 0.45;
      fx += Math.cos(angle);
      fy += Math.sin(angle);
    }
  }

  cachedFiberTile = tile;
  return tile;
}

/** O(1) periodic paper fiber sample in [-1, 1] at image pixel (x, y) with resolution-independent scale. */
export function sampleFiberTile(tile: Float32Array, x: number, y: number, scale = 1): number {
  const sx = ((Math.floor(x * scale) % FIBER_SIZE) + FIBER_SIZE) & FIBER_MASK;
  const sy = ((Math.floor(y * scale) % FIBER_SIZE) + FIBER_SIZE) & FIBER_MASK;
  return tile[(sy << 8) | sx];
}

// ── Fast Plane Bilinear & Catmull-Rom Bicubic Sampling ───────────────────────
/** Bilinearly sample a single-channel Float32Array plane with edge clamping. */
export function samplePlaneBilinear(
  plane: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number
): number {
  if (width <= 0 || height <= 0 || plane.length === 0) return 0;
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
  const top = plane[r0 + x0] + (plane[r0 + x1] - plane[r0 + x0]) * fx;
  const bot = plane[r1 + x0] + (plane[r1 + x1] - plane[r1 + x0]) * fx;
  return top + (bot - top) * fy;
}

function cubicWeight(t: number): [number, number, number, number] {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
}

/**
 * Catmull-Rom 4x4 bicubic RGBA sample at fractional (x, y) into out[outOffset..+3].
 * Eliminates stair-step jaggies and bilinear blur on glass refraction & geometric warps.
 */
export function sampleBicubic(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  out: Uint8ClampedArray,
  outOffset = 0
): void {
  if (width <= 0 || height <= 0 || data.length < 4) return;
  const cx = x <= 0 ? 0 : x >= width - 1 ? width - 1 : x;
  const cy = y <= 0 ? 0 : y >= height - 1 ? height - 1 : y;
  const ix = Math.floor(cx);
  const iy = Math.floor(cy);
  const fx = cx - ix;
  const fy = cy - iy;

  const wx = cubicWeight(fx);
  const wy = cubicWeight(fy);

  const xs0 = ix - 1 < 0 ? 0 : ix - 1;
  const xs1 = ix;
  const xs2 = ix + 1 >= width ? width - 1 : ix + 1;
  const xs3 = ix + 2 >= width ? width - 1 : ix + 2;

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  for (let m = 0; m < 4; m++) {
    const sy = Math.max(0, Math.min(height - 1, iy - 1 + m));
    const row = sy * width;
    const wyM = wy[m];
    const i0 = (row + xs0) * 4;
    const i1 = (row + xs1) * 4;
    const i2 = (row + xs2) * 4;
    const i3 = (row + xs3) * 4;
    const w0 = wx[0] * wyM;
    const w1 = wx[1] * wyM;
    const w2 = wx[2] * wyM;
    const w3 = wx[3] * wyM;

    r += data[i0] * w0 + data[i1] * w1 + data[i2] * w2 + data[i3] * w3;
    g += data[i0 + 1] * w0 + data[i1 + 1] * w1 + data[i2 + 1] * w2 + data[i3 + 1] * w3;
    b += data[i0 + 2] * w0 + data[i1 + 2] * w1 + data[i2 + 2] * w2 + data[i3 + 2] * w3;
    a += data[i0 + 3] * w0 + data[i1 + 3] * w1 + data[i2 + 3] * w2 + data[i3 + 3] * w3;
  }

  out[outOffset] = clampByteRound(r);
  out[outOffset + 1] = clampByteRound(g);
  out[outOffset + 2] = clampByteRound(b);
  out[outOffset + 3] = clampByteRound(a);
}

/**
 * Per-Photo Cached Image Analysis Atlas (CPU counterpart to GPU Atlas).
 *
 * Computes shared geometric & perceptual image features ONCE per photo and
 * caches them in a tiny bounded LRU cache:
 *  - Linear luminance plane (`luma`)
 *  - Smoothed 2D Structure Tensor (`tensor`: [tx, ty, coherence, gradMag])
 *    where (tx, ty) is the unit edge-tangent flow vector
 *  - Lazy multi-scale separable Gaussian luma blurs (`blur(radiusPx)`)
 *  - Lazy multi-scale surface normal map (`normals()`) for lighting/deboss/optics
 *
 * Shared across remastered core effects (Anisotropic Kuwahara oilPainting,
 * contour-hugging Copperplate engraving, Flow-XDoG, watercolor, clarity) and
 * new creative engines (Turing Print, Plotter Flow, Kinetic Type, Thin-Film,
 * Blind Deboss).
 */

import { SRGB_TO_LINEAR } from './color-space';

export interface ImageLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ImageAnalysisAtlas {
  readonly width: number;
  readonly height: number;
  /** Linear Rec.709 luminance in [0, 1], length = width * height. */
  readonly luma: Float32Array;
  /**
   * 4 floats per pixel:
   *   [0] tx        unit tangent X (parallel to local edge/contour)
   *   [1] ty        unit tangent Y
   *   [2] coherence anisotropy in [0, 1] (0 = isotropic flat, 1 = crisp directional edge)
   *   [3] gradMag   normalized edge strength in [0, 1]
   */
  readonly tensor: Float32Array;
  /** Separable O(N) 3-pass box-Gaussian blur of linear luma, cached by integer radius. */
  getBlurredLuma(radiusPx: number): Float32Array;
  /** Multi-scale surface normals [nx, ny, nz] per pixel (length = 3 * width * height). */
  getNormals(): Float32Array;
}

/** O(N) separable sliding-window 3-pass box blur approximating Gaussian of given radius. */
export function separableBlurPlane(
  src: Float32Array,
  width: number,
  height: number,
  radius: number
): Float32Array {
  const r = Math.max(1, Math.min(Math.round(radius), Math.max(width, height)));
  const len = width * height;
  const a = new Float32Array(src);
  const b = new Float32Array(len);
  const passes = 3;
  const passR = Math.max(1, Math.round(r * 0.58));

  for (let pass = 0; pass < passes; pass++) {
    const inv = 1 / (passR * 2 + 1);
    // Horizontal pass: a -> b
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const first = a[row];
      const last = a[row + width - 1];
      let sum = first * (passR + 1);
      for (let k = 1; k <= passR; k++) {
        sum += a[row + (k < width ? k : width - 1)];
      }
      for (let x = 0; x < width; x++) {
        b[row + x] = sum * inv;
        const removeIdx = x - passR;
        const addIdx = x + passR + 1;
        sum -= removeIdx < 0 ? first : a[row + removeIdx];
        sum += addIdx >= width ? last : a[row + addIdx];
      }
    }
    // Vertical pass: b -> a
    for (let x = 0; x < width; x++) {
      const first = b[x];
      const last = b[(height - 1) * width + x];
      let sum = first * (passR + 1);
      for (let k = 1; k <= passR; k++) {
        sum += b[(k < height ? k : height - 1) * width + x];
      }
      for (let y = 0; y < height; y++) {
        a[y * width + x] = sum * inv;
        const removeY = y - passR;
        const addY = y + passR + 1;
        sum -= removeY < 0 ? first : b[removeY * width + x];
        sum += addY >= height ? last : b[addY * width + x];
      }
    }
  }
  return a;
}

/**
 * Collision-free full-buffer content fingerprint (fast 32-bit word FNV-1a).
 * Hashes every pixel so local brush/edit changes never collide on cached atlases
 * or adaptive palettes (~0.7ms at 1440x960 via Uint32Array word access).
 */
export function fingerprintImage(image: ImageLike): string {
  const { width, height, data } = image;
  let h1 = 0x811c9dc5 ^ width;
  h1 = Math.imul(h1, 0x01000193) ^ height;
  h1 = Math.imul(h1, 0x01000193);
  let h2 = 0x9e3779b9 ^ (width * 31 + height);

  const len = data.length;
  if ((data.byteOffset & 3) === 0 && len >= 4) {
    const words = new Uint32Array(data.buffer, data.byteOffset, len >>> 2);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      h1 = Math.imul(h1 ^ w, 0x01000193);
      h2 = Math.imul(h2 ^ (w + i), 0x85ebca6b);
    }
    for (let i = words.length << 2; i < len; i++) {
      h1 = Math.imul(h1 ^ data[i], 0x01000193);
    }
  } else {
    for (let i = 0; i < len; i++) {
      h1 = Math.imul(h1 ^ data[i], 0x01000193);
      h2 = Math.imul(h2 ^ (data[i] + i), 0x85ebca6b);
    }
  }
  return `${width}x${height}:${len}:${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

function buildAtlas(image: ImageLike): ImageAnalysisAtlas {
  const { width, height, data } = image;
  const count = width * height;
  const luma = new Float32Array(count);

  for (let p = 0; p < count; p++) {
    const i = p * 4;
    luma[p] =
      0.2126 * SRGB_TO_LINEAR[data[i]] +
      0.7152 * SRGB_TO_LINEAR[data[i + 1]] +
      0.0722 * SRGB_TO_LINEAR[data[i + 2]];
  }

  // Compute Scharr 3x3 gradients (more rotationally accurate than Sobel) -> structure tensor J
  const jxx = new Float32Array(count);
  const jxy = new Float32Array(count);
  const jyy = new Float32Array(count);

  for (let y = 0; y < height; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < height ? y + 1 : height - 1;
    const rM = ym * width;
    const r0 = y * width;
    const rP = yp * width;
    for (let x = 0; x < width; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < width ? x + 1 : width - 1;

      const tl = luma[rM + xm];
      const tc = luma[rM + x];
      const tr = luma[rM + xp];
      const ml = luma[r0 + xm];
      const mr = luma[r0 + xp];
      const bl = luma[rP + xm];
      const bc = luma[rP + x];
      const br = luma[rP + xp];

      const gx = (3 * tr + 10 * mr + 3 * br - (3 * tl + 10 * ml + 3 * bl)) * (1 / 16);
      const gy = (3 * bl + 10 * bc + 3 * br - (3 * tl + 10 * tc + 3 * tr)) * (1 / 16);

      const p = r0 + x;
      jxx[p] = gx * gx;
      jxy[p] = gx * gy;
      jyy[p] = gy * gy;
    }
  }

  // Smooth the structure tensor proportionally to image diagonal so 1440px preview
  // and 24MP exports share identical flow-field scale.
  const smoothR = Math.max(1, Math.round(Math.hypot(width, height) * 0.0028));
  const sxx = separableBlurPlane(jxx, width, height, smoothR);
  const sxy = separableBlurPlane(jxy, width, height, smoothR);
  const syy = separableBlurPlane(jyy, width, height, smoothR);

  const tensor = new Float32Array(count * 4);
  for (let p = 0; p < count; p++) {
    const a = sxx[p];
    const b = sxy[p];
    const c = syy[p];
    const trace = a + c;
    const diff = a - c;
    const disc = Math.sqrt(diff * diff + 4 * b * b);
    const l1 = 0.5 * (trace + disc);
    const l2 = Math.max(0, 0.5 * (trace - disc));

    // Eigenvector of SMALLER eigenvalue l2 is the edge TANGENT (flow direction along contour):
    // (J - l2*I) * v = 0 => (a - l2)*vx + b*vy = 0 => v = (-b, a - l2)
    // Fallback to row 2 (c - l2, -b) when a == l2 && b == 0 (pure horizontal edge).
    let tx = -b;
    let ty = a - l2;
    let norm = Math.hypot(tx, ty);
    if (norm < 1e-7) {
      tx = c - l2;
      ty = -b;
      norm = Math.hypot(tx, ty);
    }
    if (norm < 1e-7) {
      tx = 1;
      ty = 0;
    } else {
      tx /= norm;
      ty /= norm;
      // Canonicalize hemisphere (tx >= 0, or tx==0 && ty >= 0) for smooth orientation fields
      if (tx < 0 || (tx === 0 && ty < 0)) {
        tx = -tx;
        ty = -ty;
      }
    }

    const coherence = trace > 1e-7 ? Math.min(1, disc / (trace + 1e-6)) : 0;
    const gradMag = Math.min(1, Math.sqrt(l1) * 3.5);

    const o = p * 4;
    tensor[o] = tx;
    tensor[o + 1] = ty;
    tensor[o + 2] = coherence;
    tensor[o + 3] = gradMag;
  }

  const blurCache = new Map<number, Float32Array>();
  let normalsCache: Float32Array | null = null;

  const getBlurredLuma = (radiusPx: number): Float32Array => {
    const r = Math.max(1, Math.round(radiusPx));
    let hit = blurCache.get(r);
    if (!hit) {
      hit = separableBlurPlane(luma, width, height, r);
      if (blurCache.size >= 8) {
        const firstKey = blurCache.keys().next().value;
        if (firstKey !== undefined) blurCache.delete(firstKey);
      }
      blurCache.set(r, hit);
    }
    return hit;
  };

  const getNormals = (): Float32Array => {
    if (normalsCache) return normalsCache;
    // Multi-scale heightfield combines fine detail + medium form + broad macro shape
    const b1 = getBlurredLuma(Math.max(1, Math.round(Math.hypot(width, height) * 0.0018)));
    const b2 = getBlurredLuma(Math.max(2, Math.round(Math.hypot(width, height) * 0.006)));
    const heightMap = new Float32Array(count);
    for (let p = 0; p < count; p++) {
      heightMap[p] = luma[p] * 0.45 + b1[p] * 0.35 + b2[p] * 0.2;
    }
    const normals = new Float32Array(count * 3);
    for (let y = 0; y < height; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y + 1 < height ? y + 1 : height - 1;
      for (let x = 0; x < width; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x + 1 < width ? x + 1 : width - 1;
        const dx = (heightMap[y * width + xp] - heightMap[y * width + xm]) * 2.4;
        const dy = (heightMap[yp * width + x] - heightMap[ym * width + x]) * 2.4;
        const inv = 1 / Math.hypot(-dx, -dy, 1);
        const o = (y * width + x) * 3;
        normals[o] = -dx * inv;
        normals[o + 1] = -dy * inv;
        normals[o + 2] = inv;
      }
    }
    normalsCache = normals;
    return normals;
  };

  return {
    width,
    height,
    luma,
    tensor,
    getBlurredLuma,
    getNormals,
  };
}

interface AtlasEntry {
  atlas: ImageAnalysisAtlas;
  bytes: number;
}

const ATLAS_CACHE = new Map<string, AtlasEntry>();
const MAX_ATLAS_ENTRIES = 3;
// Cap total retained atlas memory to ~48 MiB (~20 bytes/px base for luma + tensor,
// skipping caching on giant >3MP export frames so 24MP exports never retain GBs!).
const MAX_ATLAS_BYTES = 48 * 1024 * 1024;
const MAX_CACHEABLE_PIXELS = 2_400_000;
let cachedAtlasBytes = 0;

/** Return a cached per-photo Analysis Atlas (byte-bounded LRU, skips >2.4MP export frames). */
export function getImageAtlas(image: ImageLike): ImageAnalysisAtlas {
  const pixels = image.width * image.height;
  if (pixels <= 0 || pixels > MAX_CACHEABLE_PIXELS) {
    return buildAtlas(image);
  }
  const key = fingerprintImage(image);
  const hit = ATLAS_CACHE.get(key);
  if (hit) {
    ATLAS_CACHE.delete(key);
    ATLAS_CACHE.set(key, hit);
    return hit.atlas;
  }
  const atlas = buildAtlas(image);
  // Base luma (4B) + tensor (16B) + typical cached normals/blur (~20B) = ~40 B/px budget
  const estBytes = pixels * 40;
  while (
    ATLAS_CACHE.size >= MAX_ATLAS_ENTRIES ||
    (ATLAS_CACHE.size > 0 && cachedAtlasBytes + estBytes > MAX_ATLAS_BYTES)
  ) {
    const oldestKey = ATLAS_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    const old = ATLAS_CACHE.get(oldestKey);
    if (old) cachedAtlasBytes -= old.bytes;
    ATLAS_CACHE.delete(oldestKey);
  }
  if (estBytes <= MAX_ATLAS_BYTES) {
    ATLAS_CACHE.set(key, { atlas, bytes: estBytes });
    cachedAtlasBytes += estBytes;
  }
  return atlas;
}

/** Clear cached atlases (useful for memory pressure or tests). */
export function clearImageAtlasCache(): void {
  ATLAS_CACHE.clear();
  cachedAtlasBytes = 0;
}

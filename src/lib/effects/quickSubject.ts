import { zlibSync } from 'fflate';
import { MAX_SUBJECT_DATA, MAX_SUBJECT_EDGE, type Subject } from '../subject';
import { clamp01, linearToOklab, SRGB_TO_LINEAR, type Triplet } from './color-space';

const DEFAULT_MAX_EDGE = 160;
const FALLBACK_MAX_EDGES = [112, 80, 56] as const;
const DEFAULT_FEATHER = 2;
const BORDER_FRACTION = 0.08;
const BORDER_MIN_SHARE = 0.14;
const BILATERAL_RADIUS = 2;
const BILATERAL_PASSES = 2;
const BILATERAL_SPATIAL_SIGMA = 1.6;
const BILATERAL_RANGE_SIGMA = 0.065;
const EXP_LUT_MAX = 10;
const EXP_LUT_SIZE = 512;
const EXP_LUT_SCALE = (EXP_LUT_SIZE - 1) / EXP_LUT_MAX;
const EXP_LUT = (() => {
  const lut = new Float32Array(EXP_LUT_SIZE);
  for (let i = 0; i < EXP_LUT_SIZE; i++) {
    lut[i] = Math.exp(-i / EXP_LUT_SCALE);
  }
  return lut;
})();
const UNIFORM_MAX_DIST = 0.025;
const MIN_COVERAGE_FRACTION = 0.005;

export interface QuickSubjectSource {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface QuickSubjectOptions {
  maxEdge?: number;
  label?: string;
}

/**
 * Compress a raw w*h alpha plane with zlib (RFC 1950 + Adler-32 trailer)
 * and base64-encode it for storage inside a `Subject`.
 */
export function encodeSubjectAlpha(bytes: Uint8Array): string {
  const compressed = zlibSync(bytes, { level: 6 });
  const chunk = 8192;
  const parts: string[] = [];
  for (let i = 0; i < compressed.length; i += chunk) {
    const end = Math.min(i + chunk, compressed.length);
    let s = '';
    for (let j = i; j < end; j++) {
      s += String.fromCharCode(compressed[j]);
    }
    parts.push(s);
  }
  return btoa(parts.join(''));
}

function sanitizeLabel(raw: string | undefined): string {
  const cleaned = (raw ?? 'Subject')
    .replace(/[\p{C}]/gu, '')
    .trim()
    .slice(0, 64);
  return cleaned || 'Subject';
}

function downsampleToOklab(
  srcW: number,
  srcH: number,
  data: Uint8ClampedArray,
  targetEdge: number
): { width: number; height: number; lab: Float32Array; alpha: Float32Array; hasCutout: boolean } {
  const maxDim = Math.max(srcW, srcH);
  const scale = maxDim > targetEdge ? targetEdge / maxDim : 1;
  const width = Math.max(1, Math.min(MAX_SUBJECT_EDGE, Math.round(srcW * scale)));
  const height = Math.max(1, Math.min(MAX_SUBJECT_EDGE, Math.round(srcH * scale)));
  const count = width * height;
  const lab = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const tmp: Triplet = [0, 0, 0];

  const xStep = srcW / width;
  const yStep = srcH / height;

  // Use a stratified 2x2 sample grid inside each downsampled cell when shrinking
  // by >2x so 640x480+ photos stay sharp and fast without touching every pixel.
  const subX = Math.max(1, Math.min(2, Math.floor(xStep)));
  const subY = Math.max(1, Math.min(2, Math.floor(yStep)));
  const invCount = 1 / (subX * subY);
  let transparentCount = 0;

  for (let y = 0; y < height; y++) {
    const baseY = y * yStep;
    for (let x = 0; x < width; x++) {
      const baseX = x * xStep;
      let lr = 0;
      let lg = 0;
      let lb = 0;
      let la = 0;
      let opaqueWeight = 0;
      for (let iy = 0; iy < subY; iy++) {
        const sy = Math.min(srcH - 1, Math.floor(baseY + ((iy + 0.5) * yStep) / subY));
        const rowOff = sy * srcW;
        for (let ix = 0; ix < subX; ix++) {
          const sx = Math.min(srcW - 1, Math.floor(baseX + ((ix + 0.5) * xStep) / subX));
          const idx = (rowOff + sx) * 4;
          const a = data[idx + 3] / 255;
          la += a;
          if (a > 0.02) {
            lr += SRGB_TO_LINEAR[data[idx]] * a;
            lg += SRGB_TO_LINEAR[data[idx + 1]] * a;
            lb += SRGB_TO_LINEAR[data[idx + 2]] * a;
            opaqueWeight += a;
          }
        }
      }
      const p = y * width + x;
      const meanA = la * invCount;
      alpha[p] = meanA;
      if (meanA < 0.5) transparentCount++;

      if (opaqueWeight > 0) {
        const invW = 1 / opaqueWeight;
        linearToOklab(lr * invW, lg * invW, lb * invW, tmp);
      } else {
        tmp[0] = 0;
        tmp[1] = 0;
        tmp[2] = 0;
      }
      const o = p * 3;
      lab[o] = tmp[0];
      lab[o + 1] = tmp[1];
      lab[o + 2] = tmp[2];
    }
  }

  // Treat image as a cutout when >2% of pixels are transparent AND at least one opaque pixel exists
  const hasCutout = transparentCount > Math.max(0, count * 0.02) && transparentCount < count;

  return { width, height, lab, alpha, hasCutout };
}

function labDistSq(l1: number, a1: number, b1: number, l2: number, a2: number, b2: number): number {
  const dl = l1 - l2;
  const da = a1 - a2;
  const db = b1 - b2;
  return dl * dl + 1.35 * (da * da + db * db);
}

/**
 * Cluster border strip pixels into k=3 deterministic OKLab prototypes.
 * Tiny border outlier clusters (e.g. shoulders touching the bottom frame)
 * are discarded unless they cover at least BORDER_MIN_SHARE of the border.
 */
function buildBackgroundPrototypes(
  lab: Float32Array,
  alpha: Float32Array,
  width: number,
  height: number
): Float32Array {
  const strip = Math.max(1, Math.round(Math.min(width, height) * BORDER_FRACTION));
  const samples: number[] = [];

  for (let y = 0; y < height; y++) {
    const isTopBottom = y < strip || y >= height - strip;
    const row = y * width;
    if (isTopBottom) {
      for (let x = 0; x < width; x++) {
        const p = row + x;
        if (alpha[p] > 0.08) samples.push(p);
      }
    } else {
      for (let x = 0; x < Math.min(strip, width); x++) {
        const p = row + x;
        if (alpha[p] > 0.08) samples.push(p);
      }
      for (let x = Math.max(strip, width - strip); x < width; x++) {
        const p = row + x;
        if (alpha[p] > 0.08) samples.push(p);
      }
    }
  }

  const m = samples.length;
  if (m === 0) return new Float32Array([lab[0], lab[1], lab[2]]);

  // Mean of border -> farthest pixel as seed 0 (deterministic)
  let ml = 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < m; i++) {
    const o = samples[i] * 3;
    ml += lab[o];
    ma += lab[o + 1];
    mb += lab[o + 2];
  }
  ml /= m;
  ma /= m;
  mb /= m;

  const k = Math.min(3, m);
  const centers = new Float32Array(k * 3);
  let bestIdx = samples[0];
  let bestD = -1;
  for (let i = 0; i < m; i++) {
    const o = samples[i] * 3;
    const d = labDistSq(lab[o], lab[o + 1], lab[o + 2], ml, ma, mb);
    if (d > bestD) {
      bestD = d;
      bestIdx = samples[i];
    }
  }
  centers[0] = lab[bestIdx * 3];
  centers[1] = lab[bestIdx * 3 + 1];
  centers[2] = lab[bestIdx * 3 + 2];

  // Farthest-first seeding for remaining centers
  for (let c = 1; c < k; c++) {
    let fIdx = samples[0];
    let fDist = -1;
    for (let i = 0; i < m; i++) {
      const o = samples[i] * 3;
      const pl = lab[o];
      const pa = lab[o + 1];
      const pb = lab[o + 2];
      let minD = Infinity;
      for (let j = 0; j < c; j++) {
        const co = j * 3;
        const d = labDistSq(pl, pa, pb, centers[co], centers[co + 1], centers[co + 2]);
        if (d < minD) minD = d;
      }
      if (minD > fDist) {
        fDist = minD;
        fIdx = samples[i];
      }
    }
    centers[c * 3] = lab[fIdx * 3];
    centers[c * 3 + 1] = lab[fIdx * 3 + 1];
    centers[c * 3 + 2] = lab[fIdx * 3 + 2];
  }

  // 6 iterations of k-means
  const sums = new Float32Array(k * 3);
  const counts = new Int32Array(k);

  for (let iter = 0; iter < 6; iter++) {
    sums.fill(0);
    counts.fill(0);
    for (let i = 0; i < m; i++) {
      const o = samples[i] * 3;
      const pl = lab[o];
      const pa = lab[o + 1];
      const pb = lab[o + 2];
      let nearest = 0;
      let nearestD = Infinity;
      for (let c = 0; c < k; c++) {
        const co = c * 3;
        const d = labDistSq(pl, pa, pb, centers[co], centers[co + 1], centers[co + 2]);
        if (d < nearestD) {
          nearestD = d;
          nearest = c;
        }
      }
      counts[nearest]++;
      const so = nearest * 3;
      sums[so] += pl;
      sums[so + 1] += pa;
      sums[so + 2] += pb;
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        const inv = 1 / counts[c];
        centers[c * 3] = sums[c * 3] * inv;
        centers[c * 3 + 1] = sums[c * 3 + 1] * inv;
        centers[c * 3 + 2] = sums[c * 3 + 2] * inv;
      }
    }
  }

  // Keep clusters representing at least BORDER_MIN_SHARE of the border (always keep largest)
  let largest = 0;
  for (let c = 1; c < k; c++) {
    if (counts[c] > counts[largest]) largest = c;
  }
  const kept: number[] = [];
  for (let c = 0; c < k; c++) {
    if (c === largest || counts[c] / m >= BORDER_MIN_SHARE) kept.push(c);
  }
  const out = new Float32Array(kept.length * 3);
  for (let i = 0; i < kept.length; i++) {
    const c = kept[i] * 3;
    out[i * 3] = centers[c];
    out[i * 3 + 1] = centers[c + 1];
    out[i * 3 + 2] = centers[c + 2];
  }
  return out;
}

function boxBlurPlane(
  src: Float32Array,
  width: number,
  height: number,
  radius: number
): Float32Array {
  const r = Math.max(1, Math.min(radius, Math.max(width, height)));
  const tmp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  const inv = 1 / (r * 2 + 1);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const first = src[row];
    const last = src[row + width - 1];
    let sum = first * (r + 1);
    for (let k = 1; k <= r; k++) sum += src[row + (k < width ? k : width - 1)];
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum * inv;
      const rem = x - r;
      const add = x + r + 1;
      sum -= rem < 0 ? first : src[row + rem];
      sum += add >= width ? last : src[row + add];
    }
  }
  for (let x = 0; x < width; x++) {
    const first = tmp[x];
    const last = tmp[(height - 1) * width + x];
    let sum = first * (r + 1);
    for (let k = 1; k <= r; k++) sum += tmp[(k < height ? k : height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum * inv;
      const rem = y - r;
      const add = y + r + 1;
      sum -= rem < 0 ? first : tmp[rem * width + x];
      sum += add >= height ? last : tmp[add * width + x];
    }
  }
  return dst;
}

function buildSpatial1DKernel(radius: number, sigma: number): Float32Array {
  const size = radius * 2 + 1;
  const kernel = new Float32Array(size);
  const inv2s2 = 1 / (2 * sigma * sigma);
  for (let d = -radius; d <= radius; d++) {
    kernel[d + radius] = Math.exp(-(d * d) * inv2s2);
  }
  return kernel;
}

const BILATERAL_1D_KERNEL = buildSpatial1DKernel(BILATERAL_RADIUS, BILATERAL_SPATIAL_SIGMA);

/**
 * 2-pass separable edge-preserving joint bilateral filter (horizontal + vertical).
 * Uses OKLab distance so isoluminant color boundaries stay crisp, and an exp LUT
 * for sub-10ms execution on 160x120 frames.
 */
function jointBilateralSmooth(
  src: Float32Array,
  lab: Float32Array,
  width: number,
  height: number
): Float32Array {
  const invRange2 = 1 / (2 * BILATERAL_RANGE_SIGMA * BILATERAL_RANGE_SIGMA);
  const lutFactor = invRange2 * EXP_LUT_SCALE;
  const r = BILATERAL_RADIUS;
  const current: Float32Array = new Float32Array(src);
  const temp: Float32Array = new Float32Array(src.length);

  for (let pass = 0; pass < BILATERAL_PASSES; pass++) {
    // Horizontal pass: current -> temp
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const p = row + x;
        const po = p * 3;
        const cl = lab[po];
        const ca = lab[po + 1];
        const cb = lab[po + 2];
        const xMin = x >= r ? -r : -x;
        const xMax = x + r < width ? r : width - 1 - x;

        let wSum = 0;
        let vSum = 0;
        for (let dx = xMin; dx <= xMax; dx++) {
          const np = p + dx;
          const no = np * 3;
          const dl = lab[no] - cl;
          const da = lab[no + 1] - ca;
          const db = lab[no + 2] - cb;
          const scaled = (dl * dl + 1.35 * (da * da + db * db)) * lutFactor;
          if (scaled >= EXP_LUT_SIZE) continue;
          const w = BILATERAL_1D_KERNEL[dx + r] * EXP_LUT[scaled | 0];
          wSum += w;
          vSum += w * current[np];
        }
        temp[p] = wSum > 0 ? vSum / wSum : current[p];
      }
    }

    // Vertical pass: temp -> current
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const yMin = y >= r ? -r : -y;
      const yMax = y + r < height ? r : height - 1 - y;
      for (let x = 0; x < width; x++) {
        const p = row + x;
        const po = p * 3;
        const cl = lab[po];
        const ca = lab[po + 1];
        const cb = lab[po + 2];

        let wSum = 0;
        let vSum = 0;
        for (let dy = yMin; dy <= yMax; dy++) {
          const np = p + dy * width;
          const no = np * 3;
          const dl = lab[no] - cl;
          const da = lab[no + 1] - ca;
          const db = lab[no + 2] - cb;
          const scaled = (dl * dl + 1.35 * (da * da + db * db)) * lutFactor;
          if (scaled >= EXP_LUT_SIZE) continue;
          const w = BILATERAL_1D_KERNEL[dy + r] * EXP_LUT[scaled | 0];
          wSum += w;
          vSum += w * temp[np];
        }
        current[p] = wSum > 0 ? vSum / wSum : temp[p];
      }
    }
  }

  return current;
}

function otsuThreshold(values: Float32Array): number {
  const bins = 64;
  const hist = new Int32Array(bins);
  const n = values.length;
  for (let i = 0; i < n; i++) {
    const b = Math.min(bins - 1, Math.max(0, (values[i] * bins) | 0));
    hist[b]++;
  }

  let totalSum = 0;
  for (let i = 0; i < bins; i++) totalSum += i * hist[i];

  let bgWeight = 0;
  let bgSum = 0;
  let maxVar = -1;
  let bestBin = bins >> 1;

  for (let i = 0; i < bins; i++) {
    bgWeight += hist[i];
    if (bgWeight === 0) continue;
    const fgWeight = n - bgWeight;
    if (fgWeight === 0) break;
    bgSum += i * hist[i];
    const bgMean = bgSum / bgWeight;
    const fgMean = (totalSum - bgSum) / fgWeight;
    const diff = bgMean - fgMean;
    const between = bgWeight * fgWeight * diff * diff;
    if (between > maxVar) {
      maxVar = between;
      bestBin = i;
    }
  }

  return (bestBin + 0.5) / bins;
}

function morph3x3(src: Uint8Array, width: number, height: number, dilate: boolean): Uint8Array {
  const dst = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < width ? x + 1 : width - 1;
      let val = dilate ? 0 : 1;
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          const v = src[nRow + nx];
          if (dilate ? v > val : v < val) val = v;
        }
      }
      dst[y * width + x] = val;
    }
  }
  return dst;
}

function centeredSoftEllipse(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(width * height);
  const invW = 1 / width;
  const invH = 1 / height;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) * invH - 0.5) / 0.36;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) * invW - 0.5) / 0.34;
      const r = Math.sqrt(nx * nx + ny * ny);
      const t = clamp01((1.25 - r) / 0.55);
      const s = t * t * (3 - 2 * t);
      bytes[row + x] = Math.round(s * 255);
    }
  }
  return bytes;
}

/**
 * Keep the dominant connected foreground component(s) weighted by area & soft
 * center prior, dropping isolated stray blotches on backgrounds.
 */
function keepProminentComponents(
  binary: Uint8Array,
  priorMap: Float32Array,
  width: number,
  height: number
): Uint8Array {
  const n = width * height;
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const scores: number[] = [0];
  let nextLabel = 1;

  for (let start = 0; start < n; start++) {
    if (!binary[start] || labels[start] !== 0) continue;
    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    let area = 0;
    let priorSum = 0;
    labels[start] = label;
    queue[tail++] = start;

    while (head < tail) {
      const p = queue[head++];
      area++;
      priorSum += priorMap[p];
      const x = p % width;
      const y = (p / width) | 0;
      if (x > 0) {
        const np = p - 1;
        if (binary[np] && labels[np] === 0) {
          labels[np] = label;
          queue[tail++] = np;
        }
      }
      if (x + 1 < width) {
        const np = p + 1;
        if (binary[np] && labels[np] === 0) {
          labels[np] = label;
          queue[tail++] = np;
        }
      }
      if (y > 0) {
        const np = p - width;
        if (binary[np] && labels[np] === 0) {
          labels[np] = label;
          queue[tail++] = np;
        }
      }
      if (y + 1 < height) {
        const np = p + width;
        if (binary[np] && labels[np] === 0) {
          labels[np] = label;
          queue[tail++] = np;
        }
      }
    }

    const meanPrior = area > 0 ? priorSum / area : 0;
    scores.push(area * (0.45 + 0.55 * meanPrior));
  }

  if (nextLabel === 1) return binary;

  let bestScore = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > bestScore) bestScore = scores[i];
  }
  const keepThreshold = bestScore * 0.35;
  const out = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const lbl = labels[p];
    if (lbl > 0 && scores[lbl] >= keepThreshold) out[p] = 1;
  }
  return out;
}

/** Fill enclosed interior holes (e.g. eyes/shadows inside a portrait) via border flood fill. */
function fillInteriorHoles(binary: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const exterior = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const pushIfBg = (p: number) => {
    if (!binary[p] && !exterior[p]) {
      exterior[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x++) {
    pushIfBg(x);
    pushIfBg((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    pushIfBg(y * width);
    pushIfBg(y * width + width - 1);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p / width) | 0;
    if (x > 0) pushIfBg(p - 1);
    if (x + 1 < width) pushIfBg(p + 1);
    if (y > 0) pushIfBg(p - width);
    if (y + 1 < height) pushIfBg(p + width);
  }

  const out = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    out[p] = exterior[p] ? 0 : 1;
  }
  return out;
}

function computeAlphaBytes(
  width: number,
  height: number,
  lab: Float32Array,
  alpha: Float32Array,
  hasCutout: boolean
): Uint8Array {
  const n = width * height;

  // Respect transparent cutout PNGs directly without polluting background prototypes
  if (hasCutout) {
    const cutoutBytes = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      cutoutBytes[p] = Math.round(clamp01(alpha[p]) * 255);
    }
    return cutoutBytes;
  }

  if (n <= 4) {
    return centeredSoftEllipse(width, height);
  }

  const protos = buildBackgroundPrototypes(lab, alpha, width, height);
  const protoCount = protos.length / 3;

  // Cue A: perceptual OKLab distance to nearest background prototype
  const dBg = new Float32Array(n);
  let maxDist = 0;
  for (let p = 0; p < n; p++) {
    if (alpha[p] <= 0.08) continue;
    const o = p * 3;
    const pl = lab[o];
    const pa = lab[o + 1];
    const pb = lab[o + 2];
    let minD2 = Infinity;
    for (let c = 0; c < protoCount; c++) {
      const co = c * 3;
      const d2 = labDistSq(pl, pa, pb, protos[co], protos[co + 1], protos[co + 2]);
      if (d2 < minD2) minD2 = d2;
    }
    const d = Math.sqrt(minD2);
    dBg[p] = d;
    if (d > maxDist) maxDist = d;
  }

  // Uniform solid-color image: return a clean centered soft mask safely
  if (maxDist < UNIFORM_MAX_DIST) {
    return centeredSoftEllipse(width, height);
  }

  // 94th-percentile robust scale via histogram so a single specular pixel cannot crush contrast
  const hist = new Int32Array(64);
  const invMax = 1 / maxDist;
  for (let p = 0; p < n; p++) {
    const bin = Math.min(63, (dBg[p] * invMax * 63) | 0);
    hist[bin]++;
  }
  const target = Math.floor(n * 0.94);
  let acc = 0;
  let scale = maxDist;
  for (let i = 0; i < 64; i++) {
    acc += hist[i];
    if (acc >= target) {
      scale = ((i + 1) / 64) * maxDist;
      break;
    }
  }
  const distFloor = 0.03;
  const invScale = 1 / Math.max(0.08, scale - distFloor);

  // Cue B: OKLab color gradient magnitude (catches isoluminant boundaries too)
  const grad = new Float32Array(n);
  let maxGrad = 0;
  for (let y = 0; y < height; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < width ? x + 1 : width - 1;
      const lO = (y * width + xm) * 3;
      const rO = (y * width + xp) * 3;
      const uO = (ym * width + x) * 3;
      const dO = (yp * width + x) * 3;
      const gxL = lab[rO] - lab[lO];
      const gxA = lab[rO + 1] - lab[lO + 1];
      const gxB = lab[rO + 2] - lab[lO + 2];
      const gyL = lab[dO] - lab[uO];
      const gyA = lab[dO + 1] - lab[uO + 1];
      const gyB = lab[dO + 2] - lab[uO + 2];
      const g = Math.sqrt(gxL * gxL + gxA * gxA + gxB * gxB + gyL * gyL + gyA * gyA + gyB * gyB);
      const p = y * width + x;
      grad[p] = g;
      if (g > maxGrad) maxGrad = g;
    }
  }
  const edgeBlur = boxBlurPlane(
    grad,
    width,
    height,
    Math.max(1, Math.round(Math.min(width, height) * 0.025))
  );
  const invGradScale = 1 / Math.max(0.06, maxGrad * 0.45);

  // Cue C: gentle center-prior ellipse (floor keeps off-center objects strong)
  const rawProb = new Float32Array(n);
  const priorMap = new Float32Array(n);
  const invW = 1 / width;
  const invH = 1 / height;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) * invH - 0.52) / 0.6;
    const ny2 = ny * ny;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) * invW - 0.5) / 0.56;
      const prior = 0.25 + 0.75 * Math.exp(-0.5 * (nx * nx + ny2));
      const p = row + x;
      priorMap[p] = prior;
      if (alpha[p] <= 0.08) {
        rawProb[p] = 0;
        continue;
      }
      const colorCue = clamp01((dBg[p] - distFloor) * invScale);
      const edgeCue = clamp01((edgeBlur[p] - 0.015) * invGradScale);
      // Balanced edge + color continuity prevents dark hair/cheek shadows on portraits
      // from collapsing into isolated specular highlights while keeping off-center objects crisp.
      rawProb[p] = clamp01(
        (0.6 * colorCue + 0.25 * edgeCue) * (0.45 + 0.55 * prior) + 0.12 * colorCue
      );
    }
  }

  // Edge-preserving joint bilateral smoothing (2 passes)
  const smooth = jointBilateralSmooth(rawProb, lab, width, height);

  // Adaptive Otsu threshold biased slightly gentle so darker hair/shadow edges stay attached
  const threshold = Math.max(0.18, Math.min(0.56, otsuThreshold(smooth) * 0.9));
  const binary = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    binary[p] = alpha[p] > 0.08 && smooth[p] >= threshold ? 1 : 0;
  }

  // Morphological open then close to clear pinprick noise and connect adjacent regions
  const opened = morph3x3(morph3x3(binary, width, height, false), width, height, true);
  const closed = morph3x3(morph3x3(opened, width, height, true), width, height, false);

  // Drop stray isolated background blotches, then fill enclosed interior holes
  const prominent = keepProminentComponents(closed, priorMap, width, height);
  const cleaned = fillInteriorHoles(prominent, width, height);
  const support = morph3x3(cleaned, width, height, true);

  let foregroundCount = 0;
  for (let p = 0; p < n; p++) foregroundCount += cleaned[p];
  if (foregroundCount < n * MIN_COVERAGE_FRACTION) {
    return centeredSoftEllipse(width, height);
  }

  // Anti-aliased soft edge ramp anchored to the cleaned silhouette
  const halfRamp = 0.12;
  const invRamp = 1 / (halfRamp * 2);
  const bytes = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (alpha[p] <= 0.08) {
      bytes[p] = 0;
    } else if (cleaned[p]) {
      const t = clamp01((smooth[p] - (threshold - halfRamp)) * invRamp);
      const s = t * t * (3 - 2 * t);
      bytes[p] = Math.round(Math.max(0.75, s) * 255);
    } else if (support[p]) {
      const t = clamp01((smooth[p] - (threshold - halfRamp)) * invRamp);
      const s = t * t * (3 - 2 * t);
      bytes[p] = Math.round(s * 200);
    } else {
      bytes[p] = 0;
    }
  }

  return bytes;
}

/**
 * Fast, 100% on-device multi-cue subject extractor that emits a standard
 * `Subject` compatible with `parseSubject()` and `subjectCoverage()`.
 */
export function extractQuickSubject(
  image: QuickSubjectSource,
  options?: QuickSubjectOptions
): Subject | null {
  const { width: srcW, height: srcH, data } = image;
  if (
    !Number.isFinite(srcW) ||
    !Number.isFinite(srcH) ||
    srcW <= 0 ||
    srcH <= 0 ||
    !data ||
    data.length < srcW * srcH * 4
  ) {
    return null;
  }

  const label = sanitizeLabel(options?.label);
  const requested =
    options?.maxEdge !== undefined && Number.isFinite(options.maxEdge)
      ? Math.max(1, Math.min(MAX_SUBJECT_EDGE, Math.round(options.maxEdge)))
      : DEFAULT_MAX_EDGE;

  const attempts = [requested, ...FALLBACK_MAX_EDGES.filter(e => e < requested)];

  for (const edge of attempts) {
    const {
      width,
      height,
      lab,
      alpha: alphaPlane,
      hasCutout,
    } = downsampleToOklab(srcW, srcH, data, edge);
    const bytes = computeAlphaBytes(width, height, lab, alphaPlane, hasCutout);
    const alpha = encodeSubjectAlpha(bytes);
    if (alpha.length <= MAX_SUBJECT_DATA) {
      return {
        label,
        width,
        height,
        alpha,
        feather: DEFAULT_FEATHER,
      };
    }
  }

  return null;
}

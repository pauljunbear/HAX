import type { ColorRange, MaskMotion, RGB, GradientMask, LumaRange } from '../mask';
import { linearToOklab, SRGB_TO_LINEAR as linear, type Triplet } from './color-space';
import { smoothstep } from './glow';

export function maskPixel(n: number, size: number) {
  return Math.min(size - 1, Math.max(0, Math.floor(n * size)));
}

export function sampleColor(
  before: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number
): RGB {
  const offset = 4 * (maskPixel(y, height) * width + maskPixel(x, width));
  return [before[offset], before[offset + 1], before[offset + 2]];
}

// Match the display-referred tones in blendAdjustment. Integer coefficients keep white
// and exact gray thresholds inclusive, even when both endpoints are the same.
export function lumaAt(pixels: Uint8ClampedArray | RGB, offset: number) {
  return (299 * pixels[offset] + 587 * pixels[offset + 1] + 114 * pixels[offset + 2]) / 255000;
}
export function lumaWeight({ low, high, feather }: LumaRange, value: number) {
  if (value >= low && value <= high) return 1;
  if (!feather) return 0;
  return value < low
    ? smoothstep(low - feather, low, value)
    : 1 - smoothstep(high, high + feather, value);
}

function gradientReader(gradient: GradientMask, width: number, height: number) {
  const { kind, angle, feather } = gradient;
  const dx = 0.5 - gradient.x * width,
    dy = 0.5 - gradient.y * height;
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians),
    sin = Math.sin(radians);
  const radius = gradient.radius * Math.min(width, height);
  if (kind === 'linear') {
    return (x: number, y: number) => {
      const t = 0.5 + ((x + dx) * cos + (y + dy) * sin) / (2 * radius);
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      return t + feather * (t * t * (3 - 2 * t) - t);
    };
  }
  const soft = radius * feather;
  const inner = Math.max(0, radius - soft - Math.max(0, 1 - soft) / 2);
  const outer = inner + Math.max(1, soft);
  return (x: number, y: number) => {
    const u = x + dx,
      v = y + dy;
    const distance = kind === 'radial' ? Math.sqrt(u * u + v * v) : Math.abs(u * cos + v * sin);
    return 1 - smoothstep(inner, outer, distance);
  };
}

/** Intersect the color/subject union before manual corrections. Never mutate a cached selection. */
export function rangeCoverage(
  base: Uint8ClampedArray | undefined,
  width: number,
  height: number,
  before: Uint8ClampedArray | undefined,
  luma?: LumaRange,
  gradient?: GradientMask
) {
  if (!luma && !gradient) return base;
  if (luma && before?.length !== width * height * 4)
    throw new Error('Luminosity masks need the pixels before this layer.');
  const shape = gradient && gradientReader(gradient, width, height);
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      let amount = base ? base[i] : 255;
      if (!amount) continue;
      if (shape) amount *= shape(x, y);
      if (luma && before && amount)
        amount *= before[4 * i + 3] ? lumaWeight(luma, lumaAt(before, 4 * i)) : 0;
      out[i] = amount;
    }
  }
  return out;
}

function distanceReader(colors: readonly RGB[], before: Uint8ClampedArray) {
  const samples = colors.map(([r, g, b]) =>
    linearToOklab(linear[r], linear[g], linear[b], [0, 0, 0])
  );
  const lab: Triplet = [0, 0, 0];
  return (i: number, core2: number) => {
    const j = i * 4;
    if (!before[j + 3]) return Infinity;
    linearToOklab(linear[before[j]], linear[before[j + 1]], linear[before[j + 2]], lab);
    let best = Infinity;
    for (let k = 0; k < samples.length; k++) {
      const p = samples[k];
      const dl = lab[0] - p[0];
      const da = lab[1] - p[1];
      const db = lab[2] - p[2];
      best = Math.min(best, dl * dl + da * da + db * db);
      if (best <= core2) break;
    }
    return best;
  };
}

function mapRange(
  size: number,
  tolerance: number,
  softness: number,
  read: (i: number, core2: number) => number
) {
  const coverage = new Uint8ClampedArray(size);
  // Give small perceptual differences more travel at the low end of the slider.
  const limit = tolerance * tolerance;
  const core = limit * (1 - softness);
  const core2 = core * core;
  const limit2 = limit * limit;
  for (let i = 0; i < size; i++) {
    const best = read(i, core2);
    if (best <= core2) coverage[i] = 255;
    else if (best < limit2) coverage[i] = 255 * (1 - smoothstep(core, limit, Math.sqrt(best)));
  }
  return coverage;
}

export function colorCoverage(
  color: ColorRange,
  width: number,
  height: number,
  before: Uint8ClampedArray
): Uint8ClampedArray {
  return mapRange(
    width * height,
    color.tolerance,
    color.softness,
    distanceReader(color.samples, before)
  );
}

/** Only interactive previews retain distances. Full-size exports stream directly into a byte plane. */
export function prepareColorRange(
  samples: readonly RGB[],
  width: number,
  height: number,
  before: Uint8ClampedArray
) {
  const read = distanceReader(samples, before);
  const distances = new Float64Array(width * height);
  for (let i = 0; i < distances.length; i++) distances[i] = read(i, 0);
  return (tolerance: number, softness: number) =>
    mapRange(distances.length, tolerance, softness, i => distances[i]);
}

/** Backward-map the single coverage plane, treating samples beyond the photo as zero. */
export function moveCoverage(
  coverage: Uint8ClampedArray,
  width: number,
  height: number,
  motion: MaskMotion
): Uint8ClampedArray {
  const { progress: t } = motion;
  const inv = 1 / (1 + (motion.scale - 1) * t);
  const tx = motion.x * t * width;
  const ty = motion.y * t * height;
  if (inv === 1 && !tx && !ty) return coverage.slice();
  const moved = new Uint8ClampedArray(coverage.length);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  for (let y = 0; y < height; y++) {
    const sy = (y - cy - ty) * inv + cy;
    if (sy <= -1 || sy >= height) continue;
    const y0 = Math.floor(sy);
    const row = y0 * width;
    const fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = (x - cx - tx) * inv + cx;
      if (sx <= -1 || sx >= width) continue;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const i = row + x0;
      const above =
        y0 < 0
          ? 0
          : (x0 < 0 ? 0 : coverage[i] * (1 - fx)) + (x0 + 1 >= width ? 0 : coverage[i + 1] * fx);
      const below =
        y0 + 1 >= height
          ? 0
          : (x0 < 0 ? 0 : coverage[i + width] * (1 - fx)) +
            (x0 + 1 >= width ? 0 : coverage[i + width + 1] * fx);
      moved[y * width + x] = above * (1 - fy) + below * fy;
    }
  }
  return moved;
}

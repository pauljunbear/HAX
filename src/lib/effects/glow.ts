import { blurPlane } from '../performance/OptimizedBlur';
import { SRGB_TO_LINEAR, linearToSrgbByte } from './color-space';

export function smoothstep(a: number, b: number, x: number): number {
  if (b <= a) return x >= b ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface Diffusion {
  tightSigma: number;
  wideSigma: number;
  tightWeight: number;
  wideWeight: number;
  intensity: number;
  wideGate?: Float64Array;
}

// One pair of blur outputs and one scratch plane serve all three channels.
// Base channels can be decoded directly from the untouched input bytes.
export function screenDiffusion(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sources: [Float32Array, Float32Array, Float32Array],
  params: Diffusion
) {
  const n = width * height;
  const tight = new Float32Array(n);
  const wide = new Float32Array(n);
  const scratch = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    blurPlane(sources[c], tight, scratch, width, height, params.tightSigma);
    blurPlane(sources[c], wide, scratch, width, height, params.wideSigma);
    for (let i = 0, j = c; i < n; i++, j += 4) {
      const glow =
        params.intensity *
        (params.tightWeight * tight[i] + params.wideWeight * wide[i] * (params.wideGate?.[i] ?? 1));
      const base = SRGB_TO_LINEAR[data[j]];
      data[j] = linearToSrgbByte(1 - (1 - base) * (1 - Math.min(1, Math.max(0, glow))));
    }
  }
}

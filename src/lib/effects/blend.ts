import type { BrushMask } from '../mask';

// Separable channel functions from W3C Compositing and Blending Level 1, §10.1.
// Layers are adjustments to one photo, so the photo's alpha is not stacked twice.
export const BLENDS = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'soft-light',
  'hard-light',
  'darken',
  'lighten',
  'difference',
  'exclusion',
] as const;
export const TONES = ['all', 'shadows', 'midtones', 'highlights'] as const;
export type BlendMode = (typeof BLENDS)[number];
export type Tone = (typeof TONES)[number];
export interface Compositing {
  blend?: BlendMode;
  tone?: Tone;
  mask?: BrushMask;
}

function softLight(a: number, b: number) {
  if (b <= 0.5) return a - (1 - 2 * b) * a * (1 - a);
  const light = a <= 0.25 ? ((16 * a - 12) * a + 4) * a : Math.sqrt(a);
  return a + (2 * b - 1) * (light - a);
}
function overlay(a: number, b: number) {
  return a <= 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
}

const mix: Record<BlendMode, (a: number, b: number) => number> = {
  normal: (_, b) => b,
  multiply: (a, b) => a * b,
  screen: (a, b) => 1 - (1 - a) * (1 - b),
  overlay,
  'soft-light': softLight,
  'hard-light': (a, b) => overlay(b, a),
  darken: Math.min,
  lighten: Math.max,
  difference: (a, b) => Math.abs(a - b),
  exclusion: (a, b) => a + b - 2 * a * b,
};

// Three overlapping smooth masks on input luma form a partition of unity.
// A mid-gray pixel is fully selected by Midtones. Black and white are excluded.
function smooth(t: number) {
  if (t >= 1) return 1;
  if (t <= 0) return 0;
  return t * t * (3 - 2 * t);
}
export function toneWeight(tone: Tone, luma: number) {
  if (tone === 'all') return 1;
  const shadow = 1 - smooth((luma - 0.1) / 0.4);
  if (tone === 'shadows') return shadow;
  const highlight = smooth((luma - 0.5) / 0.4);
  return tone === 'highlights' ? highlight : 1 - shadow - highlight;
}

export function blendAdjustment(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  mode: BlendMode,
  tone: Tone,
  opacity: number
) {
  const channel = mix[mode];
  for (let i = 0; i < after.length; i += 4) {
    const amount =
      tone === 'all'
        ? opacity
        : opacity *
          toneWeight(
            tone,
            (0.299 * before[i] + 0.587 * before[i + 1] + 0.114 * before[i + 2]) / 255
          );
    for (let j = i; j < i + 3; j++) {
      const a = before[j];
      const target = channel(a / 255, after[j] / 255) * 255;
      after[j] = a + amount * (target - a);
    }
    after[i + 3] = before[i + 3] + amount * (after[i + 3] - before[i + 3]);
  }
}

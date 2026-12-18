import { mulberry32 } from './color-space';
import { smoothstep } from './glow';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const PRESS_STYLES = [
  'Halftone',
  'Engraving',
  'Weave',
  'Ripple',
  'Mezzotint',
  'Contour',
] as const;

const defaults = { style: 0, density: 44, angle: 18, phase: 0, keepColor: 1 };
export const PRESS_EFFECT: EffectConfig = {
  label: 'Press Screen',
  category: 'Texture',
  presetNames: [...PRESS_STYLES],
  settings: [
    {
      id: 'style',
      label: 'Style',
      min: 0,
      max: PRESS_STYLES.length - 1,
      defaultValue: defaults.style,
      step: 1,
    },
    {
      id: 'density',
      label: 'Density',
      min: 12,
      max: 100,
      defaultValue: defaults.density,
      step: 1,
      description: 'Number of screen cells along the long edge, independent of export size.',
    },
    { id: 'angle', label: 'Angle (°)', min: 0, max: 180, defaultValue: defaults.angle, step: 1 },
    {
      id: 'phase',
      label: 'Phase (%)',
      min: 0,
      max: 100,
      defaultValue: defaults.phase,
      step: 1,
      description: 'Move the texture across the photo.',
    },
    {
      id: 'keepColor',
      label: 'Keep color',
      min: 0,
      max: 1,
      defaultValue: defaults.keepColor,
      step: 1,
      description: 'Preserve the photo’s hues at 1 or print with the style’s ink and paper at 0.',
    },
  ],
};

type RGB = [number, number, number];
interface Screen {
  ink: RGB;
  paper: RGB;
  sample: (u: number, v: number, phase: number, tone: number, cell: number) => number;
}

// A 30% gray patch leaves the highest 30% of spatial ranks uninked.
// Mirror the smoothing kernel at the endpoints to preserve pure black and white.
function coverage(rank: number, tone: number, cell: number) {
  const cut = 1 - tone;
  const softness = Math.min(1, 1.5 * cell);
  let white = smoothstep(-softness, softness, rank - cut);
  if (cut < softness) white += smoothstep(-softness, softness, -rank - cut);
  if (tone < softness) white -= smoothstep(-softness, softness, rank - (1 + tone));
  return white;
}

function lineRank(x: number) {
  return 2 * Math.abs(x - Math.round(x));
}

// The area of a disk intersected with its unit square. Removing four circular
// segments after the dots touch keeps the shadows open all the way to black.
function dotRank(u: number, v: number) {
  const x = u - Math.round(u),
    y = v - Math.round(v);
  const r2 = x * x + y * y;
  if (r2 <= 0.25) return Math.PI * r2;
  const chord = Math.sqrt(4 * r2 - 1);
  return chord + r2 * (Math.PI - 4 * Math.atan(chord));
}

// Advect one fixed grain field. Re-seeding each frame would make the print flicker.
const grain = Float32Array.from({ length: 128 * 128 }, mulberry32(1719));
function tooth(x: number, y: number) {
  return grain[((y & 127) << 7) + (x & 127)];
}

function grainAt(x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y);
  const dx = x - i,
    dy = y - j;
  const top = tooth(i, j) * (1 - dx) + tooth(i + 1, j) * dx;
  const bottom = tooth(i, j + 1) * (1 - dx) + tooth(i + 1, j + 1) * dx;
  return top * (1 - dy) + bottom * dy;
}

const screens: Record<(typeof PRESS_STYLES)[number], Screen> = {
  Halftone: {
    ink: [39, 30, 48],
    paper: [255, 148, 92],
    sample: (u, v, t, tone, cell) => coverage(dotRank(u + 0.76 * t, v + 0.48 * t), tone, cell),
  },
  Engraving: {
    ink: [16, 47, 41],
    paper: [242, 228, 182],
    sample(u, v, t, tone, cell) {
      const bend = 0.43 * Math.sin(0.64 * u + 0.17 * v - 2 * t) + 0.1 * Math.sin(1.74 * u - t);
      return coverage(lineRank(v + 0.82 * t + bend), tone, cell);
    },
  },
  Weave: {
    ink: [54, 26, 75],
    paper: [255, 177, 202],
    sample(u, v, t, tone, cell) {
      const x = u + 0.63 * t,
        y = v - 0.42 * t;
      const over = (Math.round(x) + Math.round(y)) & 1;
      const warp = lineRank(over ? x : y);
      const weft = lineRank(over ? y : x);
      const boundary = smoothstep(1 - cell, 1 + cell, Math.max(warp, weft));
      const thread = coverage(warp, tone, cell);
      return thread + (coverage(weft, tone, cell) - thread) * boundary;
    },
  },
  Ripple: {
    ink: [12, 40, 116],
    paper: [181, 243, 249],
    sample: (u, v, t, tone, cell) =>
      coverage(lineRank(Math.sqrt(u * u * 0.7 + v * v) - t * 0.76), tone, cell),
  },
  Mezzotint: {
    ink: [58, 21, 22],
    paper: [255, 212, 145],
    sample(u, v, t, tone, cell) {
      const x = u + t * 0.48,
        y = v - t * 0.38;
      const rough = grainAt(x * 1.8, y * 1.8);
      const fine = grainAt(x * 4.3, y * 4.3);
      const dust = grainAt(x * 8.8, y * 8.8);
      const centered = rough * 0.55 + fine * 0.28 + dust * 0.17 - 0.5;
      // The weighted grain clusters near mid-gray. Map its cumulative density back to a uniform rank.
      return coverage(1 / (1 + Math.exp(-13 * centered)), tone, cell);
    },
  },
  Contour: {
    ink: [33, 36, 42],
    paper: [219, 250, 111],
    sample: (u, v, t, tone, cell) =>
      coverage(
        lineRank(v * 0.58 + 0.4 * Math.cos(u * 0.55 + t) + 2.45 * tone - t * 0.69),
        tone,
        cell
      ),
  },
};

export function createPressScreen({
  style = defaults.style,
  density = defaults.density,
  angle = defaults.angle,
  phase = defaults.phase,
  keepColor = defaults.keepColor,
}: Record<string, number>): KonvaFilterFunction {
  const { ink, paper, sample } = screens[PRESS_STYLES[style]];
  const radians = (angle * Math.PI) / 180;
  const t = phase / 100;
  return ({ data, width, height }) => {
    const cell = density / Math.max(width, height);
    const c = Math.cos(radians) * cell,
      s = Math.sin(radians) * cell;
    // Roll off details too fine to resolve on a small thumbnail.
    const contrast = Math.min(1, 0.4 / cell);
    for (let y = 0; y < height; y++) {
      const dy = y + 0.5 - height / 2;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (!data[i + 3]) continue;
        const dx = x + 0.5 - width / 2;
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2];
        const luma = (299 * r + 587 * g + 114 * b) / 1000;
        const tone = luma / 255;
        const white = sample(dx * c + dy * s, dy * c - dx * s, t, tone, cell);
        const relief = (white - tone) * contrast;
        if (!keepColor) {
          const level = tone + 0.9 * relief;
          for (let k = 0; k < 3; k++) data[i + k] = ink[k] + (paper[k] - ink[k]) * level;
          continue;
        }

        // Translate all three channels together. Near the gamut boundary,
        // compress chroma uniformly instead of clipping one channel and shifting hue.
        const low = Math.min(r, g, b),
          high = Math.max(r, g, b);
        const light = luma + relief * (207 - 0.35 * (high - low));
        const scale =
          low === high ? 1 : Math.min(1, light / (luma - low), (255 - light) / (high - luma));
        data[i] = light + scale * (r - luma);
        data[i + 1] = light + scale * (g - luma);
        data[i + 2] = light + scale * (b - luma);
      }
    }
  };
}

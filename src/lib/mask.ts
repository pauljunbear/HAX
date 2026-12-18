import type { Subject } from './subject';
/** Shared across every layer of a recipe so saved masks fit the 256 KiB file limit. */
export const MAX_MASK_POINTS = 6144;
export const MAX_MASK_STROKES = 256;
export const MIN_BRUSH_RADIUS = 0.001;
export const MAX_BRUSH_RADIUS = 0.5;
export const MAX_COLOR_SAMPLES = 8;
export const DEFAULT_TOLERANCE = 0.32;
export const DEFAULT_SOFTNESS = 0.4;
export const MIN_MASK_SCALE = 0.25;
export const MAX_MASK_SCALE = 3;

export type RGB = [number, number, number];

export interface ColorRange {
  samples: RGB[];
  tolerance: number;
  softness: number;
}

export type LumaRange = { low: number; high: number; feather: number };
export interface GradientMask {
  kind: 'linear' | 'radial' | 'band';
  x: number;
  y: number;
  /** Fraction of the shorter edge. */
  radius: number;
  /** Clockwise from the right, normal to the focus band. */
  angle: number;
  feather: number;
}
export const MIN_GRADIENT_RADIUS = 0.01;
export const MAX_GRADIENT_RADIUS = 1.5;

export interface MaskMotion {
  /** End displacement in fractions of the image width and height. */
  x: number;
  y: number;
  scale: number;
  /** Fraction of the path from the original mask to its end transform. */
  progress: number;
  /** Optional timeline window and last global playhead, normalized to the loop. */
  start?: number;
  end?: number;
  at?: number;
}

export interface BrushStroke {
  mode: 'paint' | 'erase';
  /** Fraction of the image's shorter edge. */
  radius: number;
  softness: number;
  opacity: number;
  edge?: number;
  /** Normalized x and y from the left and top. */
  points: [number, number][];
}

export interface BrushMask {
  inverted: boolean;
  strokes: BrushStroke[];
  color?: ColorRange;
  subject?: Subject;
  luma?: LumaRange;
  gradient?: GradientMask;
  motion?: MaskMotion;
}

export function hasBaseSelection(mask: BrushMask) {
  return !!(mask.subject || mask.color || mask.luma || mask.gradient);
}

export function hasSelection(mask?: BrushMask) {
  return !!mask && (hasBaseSelection(mask) || mask.strokes.length > 0);
}

export function addSample(
  mask: BrushMask,
  sample: RGB,
  replace: boolean,
  options: Partial<Pick<ColorRange, 'tolerance' | 'softness'>> = {}
): BrushMask {
  const samples = !replace && mask.color ? mask.color.samples : [];
  const duplicate = samples.some(c => c.every((v, i) => v === sample[i]));
  if (duplicate && options.tolerance === undefined && options.softness === undefined) return mask;
  if (!duplicate && samples.length >= MAX_COLOR_SAMPLES)
    throw new Error(
      `A mask can hold at most ${MAX_COLOR_SAMPLES} color samples. Remove a sample or choose Replace.`
    );
  return {
    ...mask,
    inverted: hasSelection(mask) && mask.inverted,
    color: {
      samples: duplicate ? samples : [...samples, sample],
      tolerance: options.tolerance ?? mask.color?.tolerance ?? DEFAULT_TOLERANCE,
      softness: options.softness ?? mask.color?.softness ?? DEFAULT_SOFTNESS,
    },
  };
}

export function roundMaskCoordinate(value: number) {
  return Math.round(value * 100_000) / 100_000;
}

export interface MaskUsage {
  points: number;
  strokes: number;
  subjectBytes?: number;
}

// One normalized [x,y] record occupies up to 18 ASCII bytes in compact JSON.
export function exceedsMaskBudget({ points, subjectBytes = 0 }: MaskUsage) {
  return points * 18 + subjectBytes > MAX_MASK_POINTS * 18;
}

export function checkMaskUsage({ points, strokes, subjectBytes }: MaskUsage) {
  if (strokes > MAX_MASK_STROKES)
    throw new Error(`Expected at most ${MAX_MASK_STROKES} mask strokes per recipe`);
  if (subjectBytes && exceedsMaskBudget({ points, strokes, subjectBytes }))
    throw new Error('Too many subject pixels and mask points. Clear a mask first.');
  if (points > MAX_MASK_POINTS)
    throw new Error(`Expected at most ${MAX_MASK_POINTS} mask points per recipe`);
}

export function maskUsage(layers: readonly { mask?: BrushMask }[]): MaskUsage {
  let points = 0;
  let strokes = 0;
  let subjectBytes = 0;
  for (const { mask } of layers) {
    if (!mask) continue;
    subjectBytes += mask.subject?.alpha.length ?? 0;
    strokes += mask.strokes.length;
    for (const stroke of mask.strokes) points += stroke.points.length;
  }
  return { points, strokes, ...(subjectBytes ? { subjectBytes } : {}) };
}

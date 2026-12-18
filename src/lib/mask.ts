/** Shared across every layer of a recipe so saved masks fit the 256 KiB file limit. */
export const MAX_MASK_POINTS = 6144;
export const MAX_MASK_STROKES = 256;
export const MIN_BRUSH_RADIUS = 0.001;
export const MAX_BRUSH_RADIUS = 0.5;

export interface BrushStroke {
  mode: 'paint' | 'erase';
  /** Fraction of the image's shorter edge. */
  radius: number;
  softness: number;
  opacity: number;
  /** Normalized x and y from the left and top. */
  points: [number, number][];
}

export interface BrushMask {
  inverted: boolean;
  strokes: BrushStroke[];
}

export function roundMaskCoordinate(value: number) {
  return Math.round(value * 100_000) / 100_000;
}

export interface MaskUsage {
  points: number;
  strokes: number;
}

export function checkMaskUsage({ points, strokes }: MaskUsage) {
  if (strokes > MAX_MASK_STROKES)
    throw new Error(`Expected at most ${MAX_MASK_STROKES} mask strokes per recipe`);
  if (points > MAX_MASK_POINTS)
    throw new Error(`Expected at most ${MAX_MASK_POINTS} mask points per recipe`);
}

export function maskUsage(layers: readonly { mask?: BrushMask }[]): MaskUsage {
  let points = 0;
  let strokes = 0;
  for (const { mask } of layers) {
    if (!mask) continue;
    strokes += mask.strokes.length;
    for (const stroke of mask.strokes) points += stroke.points.length;
  }
  return { points, strokes };
}

import type { BrushMask, MaskMotion } from './mask';
import { invertCoverage, moveCoverage, rasterMask } from './effects/maskRaster';
import type { Recipe } from './recipe';

// Inputs come from the validated recipe and motion controls. All 21 samples
// share their immutable brush points and layer settings.
export function maskAt(recipe: Recipe, index: number, motion: MaskMotion): Recipe {
  const layer = recipe.layers[index];
  if (!layer?.mask) throw new Error('Choose a layer with a mask.');
  const layers = recipe.layers.slice();
  layers[index] = { ...layer, mask: { ...layer.mask, motion } };
  return { ...recipe, layers };
}

export function prepareMotionMask(
  mask: BrushMask,
  width: number,
  height: number,
  before: Uint8ClampedArray
) {
  const base = rasterMask({ ...mask, motion: undefined, inverted: false }, width, height, before);
  return (motion: MaskMotion) => {
    const coverage = moveCoverage(base, width, height, motion);
    if (mask.inverted) invertCoverage(coverage);
    return coverage;
  };
}

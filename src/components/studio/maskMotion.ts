import type { BrushMask, MaskMotion } from '@/lib/mask';
import type { Recipe } from '@/lib/recipe';
import { mixMask } from '@/lib/effects/maskRaster';
import { maskAt, prepareMotionMask } from '@/lib/maskMotion';
import { blend, prepareLayer, type Session } from './surface';

export type Endpoint = Omit<MaskMotion, 'progress'>;
export const still: Endpoint = { x: 0, y: 0, scale: 1 };

export function shift(path: Endpoint, dx: number, dy: number): Endpoint {
  const bound = (n: number) => Math.max(-1, Math.min(1, Math.round(n * 1000) / 1000));
  return { ...path, x: bound(path.x + dx), y: bound(path.y + dy) };
}

export function atPhase(path: Endpoint, phase: number): MaskMotion {
  return { ...path, progress: phase / 100 };
}

export function withoutMotion(mask: BrushMask) {
  const next = { ...mask };
  delete next.motion;
  return next;
}

// At the top of the stack the photo and the filtered pixels never change.
// Move the mask at preview resolution and mix them back together. Earlier
// layers need the real downstream effects, including nonlocal filters.
export async function motionPreview(session: Session, recipe: Recipe, index: number) {
  const layer = recipe.layers[index];
  if (!layer?.mask) throw new Error('Choose a layer with a mask.');
  const { source, before, after } = await prepareLayer(session, recipe, index);
  const { width, height } = source;
  const coverage = prepareMotionMask(layer.mask, width, height, before);
  async function renderFrame(next: Recipe) {
    if (!after) {
      const result = await session.render(next.layers);
      return blend(source, result.data, next.mix);
    }
    const pixels = after.slice();
    mixMask(before, pixels, coverage(next.layers[index].mask!.motion!));
    return blend(source, pixels, next.mix);
  }
  function plan(path: Endpoint) {
    return {
      recipeAt: (phase: number) => maskAt(recipe, index, atPhase(path, phase)),
      renderFrame,
      errorMessage: 'Could not render this path. Adjust the end position or try another layer.',
    };
  }
  return { width, height, plan, coverage };
}

export type MotionPreview = Awaited<ReturnType<typeof motionPreview>>;

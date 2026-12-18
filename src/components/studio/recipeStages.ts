import { traceLayers } from '@/lib/effects/trace';
import type { RenderWorkerClient } from '@/lib/effects/workerClient';
import type { Recipe } from '@/lib/recipe';
import { blend } from './surface';

export function throughStage(recipe: Recipe, step: number): Recipe {
  return recipe.layers.slice(step).some(layer => layer.visible && layer.opacity > 0)
    ? { ...recipe, layers: recipe.layers.slice(0, step) }
    : recipe;
}

export function branchAt(recipe: Recipe, step: number): Recipe {
  return {
    ...recipe,
    layers: recipe.layers.map((layer, i) =>
      i >= step && layer.visible && !layer.locked ? { ...layer, visible: false } : layer
    ),
  };
}

export async function stageFrames(source: ImageData, recipe: Recipe, worker?: RenderWorkerClient) {
  // Trace returns raw cumulative frames followed by a separate, already-mixed final frame.
  const frames = worker
    ? await worker.trace(new ImageData(source.data.slice(), source.width, source.height), recipe)
    : await traceLayers(source, recipe);
  return frames.slice(0, -1).map(frame => blend(source, frame.data, recipe.mix));
}

import { mixPixels, type Recipe } from '../recipe';
import { buildSpecs } from '../effects/renderStack';
import type { StudioRenderer, RenderEngine } from '../webgl/studioRenderer';
import { PrefixRenderCache, type PipelineImage } from '../performance/LayerPipeline';

/** Single-use source. No cache copies, and no second frame unless the final blend needs one. */
export async function renderFullFrame(
  frame: PipelineImage,
  recipe: Recipe,
  renderer?: StudioRenderer
) {
  if (!recipe.mix) return;
  const original = recipe.mix === 1 ? null : frame.data.slice();
  const cache = new PrefixRenderCache(0);
  const specs = await buildSpecs(recipe.layers);
  let engine: RenderEngine | undefined;
  if (renderer) engine = renderer.render(frame, specs, cache).engine;
  else cache.renderUncached(frame, specs);
  if (original) mixPixels(original, frame.data, recipe.mix);
  return engine;
}

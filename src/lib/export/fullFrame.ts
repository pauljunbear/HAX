import { mixPixels, type Recipe } from '../recipe';
import { renderStackInto } from '../effects/renderStack';
import { PrefixRenderCache, type PipelineImage } from '../performance/LayerPipeline';

/** Single-use source. No cache copies, and no second frame unless the final blend needs one. */
export async function renderFullFrame(frame: PipelineImage, recipe: Recipe) {
  if (!recipe.mix) return;
  const original = recipe.mix === 1 ? null : frame.data.slice();
  await renderStackInto(frame, recipe.layers, new PrefixRenderCache(0));
  if (original) mixPixels(original, frame.data, recipe.mix);
}

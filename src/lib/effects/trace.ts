import { renderStackInto } from './renderStack';
import { PrefixRenderCache, type PipelineImage } from '../performance/LayerPipeline';
import { mixPixels, type Recipe } from '../recipe';

const frameBudget = 48 * 1024 * 1024;
// Allow for the original, a plane per layer, and the final master mix.
// The dimension bound also holds for a square photo.
export function traceEdge(recipe: Recipe) {
  return Math.min(1440, Math.floor(Math.sqrt(frameBudget / (recipe.layers.length + 2) / 4)));
}
export async function traceLayers(source: PipelineImage, recipe: Recipe): Promise<PipelineImage[]> {
  if (source.data.byteLength * (recipe.layers.length + 2) > frameBudget)
    throw new Error('Reduce the inspection size.');
  const frames = [source];
  const cache = new PrefixRenderCache(0);
  let last = source;
  for (const layer of recipe.layers) {
    if (layer.visible && layer.opacity > 0) {
      const frame = { width: source.width, height: source.height, data: last.data.slice() };
      await renderStackInto(frame, [layer], cache);
      last = frame;
    }
    frames.push(last);
  }
  if (recipe.mix === 0) frames.push(source);
  else if (recipe.mix === 1) frames.push(last);
  else {
    const data = last.data.slice();
    mixPixels(source.data, data, recipe.mix);
    frames.push({ width: source.width, height: source.height, data });
  }
  return frames;
}

export function pixelHex(frame: PipelineImage, x: number, y: number) {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= frame.width ||
    y >= frame.height
  )
    throw new Error('Choose a point inside the preview.');
  const start = (y * frame.width + x) * 4;
  const len = frame.data[start + 3] === 255 ? 3 : 4;
  return (
    '#' +
    Array.from(frame.data.subarray(start, start + len), n => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

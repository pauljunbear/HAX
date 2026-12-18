import { createCanvas, loadImage } from 'canvas';
import { join } from 'node:path';
import { getEffectCategory } from '../categories';
import { getUnifiedEffect } from '../legacy';
import { PrefixRenderCache } from '../../performance/LayerPipeline';
import { renderStackInto } from '../renderStack';
import type { ClosureResult } from '../renderStack';

// Include transparent and partially transparent pixels so old stacks exercise
// the same alpha handling as new ones, over a real photo with fine detail.
const width = 35;
const height = 23;
let source: Uint8ClampedArray;
beforeAll(async () => {
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.drawImage(
    await loadImage(join(__dirname, '../../../../public/studio-sample.jpg')),
    0,
    0,
    width,
    height
  );
  source = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < source.length; i += 4) source[i] = (i - 3) % 256;
});
afterEach(() => {
  jest.restoreAllMocks();
});

async function apply(effectId: string, settings: Record<string, number>) {
  const image = { width, height, data: source.slice() };
  const rendered = await renderStackInto(image, [{ effectId, settings }], new PrefixRenderCache());
  expect(rendered).toBe(1);
  expect(image.data.every((v, i) => i % 4 !== 3 || v === source[i])).toBe(true);
  return image.data;
}

test.each<[string, string, number, string, number, number]>([
  ['halationGlow', 'unifiedGlow', 4, 'strength', 0, 1],
  ['etchedLines', 'unifiedSketch', 2, 'detail', 0.15, 0.95],
  ['inkWash', 'unifiedSketch', 3, 'seed', 44, 45],
  ['inkOutlinePop', 'unifiedSketch', 4, 'saturation', 0, 1],
  ['retroRaster', 'unifiedVintage', 2, 'angle', 0, 45],
])(
  '%s still responds to its original control and points at its Studio preset',
  async (id, unified, preset, property, first, second) => {
    expect(getUnifiedEffect(id)).toEqual({ unified, preset });
    expect(getEffectCategory(unified)).not.toBeNull();
    const original = await apply(id, { [property]: first });
    const changed = await apply(id, { [property]: second });
    expect(changed).not.toEqual(original);
    expect(await apply(id, { [property]: first })).toEqual(original);
    if (id === 'halationGlow') {
      expect(original).toEqual(source);
      expect(changed.every((v, i) => v >= source[i])).toBe(true);
    }
  }
);

test('retired and unknown effects warn without suppressing adjacent working layers', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const ignored = ['threeDPlane', 'threeDCube', 'threeDTilt', 'threeDParallax', 'unknown'];
  const image = { width, height, data: source.slice() };
  const layers = ['invert', ...ignored, 'grayscale'].map(effectId => ({ effectId, settings: {} }));
  expect(await renderStackInto(image, layers, new PrefixRenderCache())).toBe(2);
  const expected = { width, height, data: source.slice() };
  await renderStackInto(expected, [layers[0], layers[layers.length - 1]], new PrefixRenderCache());
  expect(image.data).toEqual(expected.data);
  expect(image.data).not.toEqual(source);
  for (const id of ignored) expect(warn).toHaveBeenCalledWith(expect.stringContaining(id));
});

test('a broken registered filter rejects the whole frame, then retries with a clean cache', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const cause = new Error('Unreadable setting');
  // A non-enumerable accessor fails during filter construction after the cache
  // key is built. The repaired object below has exactly the same cache key.
  const settings = Object.defineProperty({}, 'value', {
    get() {
      throw cause;
    },
  });
  const image = { width, height, data: source.slice() };
  const prefix = new PrefixRenderCache();
  const cache = new Map<string, ClosureResult>();
  const invert = { effectId: 'invert', settings: {} };
  const render = (settings: Record<string, number>) =>
    renderStackInto(image, [invert, { effectId: 'contrast', settings }], prefix, cache);
  await expect(render(settings)).rejects.toThrow('Cannot initialize filter contrast');
  expect(error).toHaveBeenCalledWith(expect.stringContaining('contrast'), cause);
  expect(image.data).toEqual(source);
  expect(await render({})).toBe(2);
  expect(image.data).toEqual(await apply('invert', {}));
});

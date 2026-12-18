import { buildSpecs, renderStackInto } from '../renderStack';
import type { SerializableLayer } from '../renderStack';
import { PrefixRenderCache, applyLayer } from '../../performance/LayerPipeline';
import type { PipelineImage } from '../../performance/LayerPipeline';

function makeImage(w = 24, h = 24): PipelineImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = (x * 10) % 256;
      data[i + 1] = (y * 10) % 256;
      data[i + 2] = ((x + y) * 5) % 256;
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

const STACK: SerializableLayer[] = [
  { effectId: 'unifiedFilm', settings: { seed: 7 } },
  { effectId: 'contrast', settings: { value: 25 } },
  { effectId: 'noise', settings: { seed: 13, value: 0.1 } },
  { effectId: 'proMist', settings: {} },
];

describe('renderStack — shared main/worker pipeline', () => {
  it('builds one spec per visible layer', async () => {
    const specs = await buildSpecs(STACK);
    expect(specs.length).toBe(4);
    expect(specs.map(s => s.effectId)).toEqual(['unifiedFilm', 'contrast', 'noise', 'proMist']);
  });

  it('prefix-cached render is byte-identical to uncached (no cache drift)', async () => {
    const specs = await buildSpecs(STACK);
    const cached = makeImage();
    const uncached = makeImage();

    new PrefixRenderCache().render(cached, specs);
    for (const s of specs) applyLayer(uncached, s);

    expect(Array.from(cached.data)).toEqual(Array.from(uncached.data));
  });

  it('is deterministic across independent renders (same seed → same bytes)', async () => {
    const a = makeImage();
    await renderStackInto(a, STACK, new PrefixRenderCache());

    const b = makeImage();
    await renderStackInto(b, STACK, new PrefixRenderCache());

    expect(Array.from(a.data)).toEqual(Array.from(b.data));
  });

  it('skips invisible layers', async () => {
    const specs = await buildSpecs([
      { effectId: 'unifiedFilm', settings: { seed: 7 } },
      { effectId: 'contrast', settings: { contrast: 25 }, visible: false },
    ]);
    expect(specs.map(s => s.effectId)).toEqual(['unifiedFilm']);
  });
});

test('repeated edits do not retain an unbounded history of filter functions', async () => {
  const cache = new Map();
  for (let value = 0; value < 100; value++) {
    await buildSpecs([{ effectId: 'brightness', settings: { value } }], cache);
  }
  expect(cache.size).toBeLessThanOrEqual(50);
  expect(
    await buildSpecs([{ effectId: 'brightness', settings: { value: 100 }, opacity: 0 }], cache)
  ).toHaveLength(0);
});

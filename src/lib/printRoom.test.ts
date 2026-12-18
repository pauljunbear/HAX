import { PRINT_CATALOG, PRINT_EFFECTS, SINGLES, printRecipe } from './printRoom';
import { parseLayer, parseRecipe, stringifyRecipe, MAX_LAYERS } from './recipe';
import { buildSpecs } from './effects/renderStack';
import { applyLayer } from './performance/LayerPipeline';

test('every single starts at the actual filter defaults', () => {
  expect(SINGLES.map(p => p.id)).toEqual(PRINT_EFFECTS);
  for (const { id } of SINGLES)
    expect(printRecipe(id).layers).toEqual([parseLayer({ effectId: id })]);
});

test.each(PRINT_CATALOG)(
  '$name is a reproducible still. Both controls change the print',
  async ({ id }) => {
    const render = async (first: number, second: number) => {
      const result = printRecipe(id, { first, second });
      const reopened = parseRecipe(JSON.parse(stringifyRecipe(result)));
      expect(reopened).toEqual(result);
      const photo = {
        width: 112,
        height: 84,
        data: Uint8ClampedArray.from({ length: 112 * 84 * 4 }, (_, i) =>
          i % 4 === 3 ? 255 : ((i * 73) ^ (i >> 8)) % 256
        ),
      };
      for (const spec of await buildSpecs(reopened.layers)) applyLayer(photo, spec);
      return Buffer.from(photo.data);
    };
    const start = await render(50, 50);
    expect((await render(50, 50)).equals(start)).toBe(true);
    for (const [a, b] of [
      [0, 50],
      [100, 50],
      [50, 0],
      [50, 100],
    ]) {
      expect((await render(a, b)).equals(start)).toBe(false);
    }
  }
);

test('a print on top of an edit preserves masks, locks and mix and adds an independent finish', () => {
  const base = parseRecipe({
    version: 1,
    layers: [
      {
        effectId: 'invert',
        locked: true,
        mask: { inverted: false, strokes: [], luma: { low: 0.25, high: 0.64, feather: 0.12 } },
      },
    ],
    mix: 0.8,
  });
  const file = stringifyRecipe(base);
  const next = printRecipe(
    'citron',
    { first: 84, finish: { effectId: 'overprint', opacity: 0.3, blend: 'soft-light' } },
    base
  );
  expect(next.layers[0]).toEqual(base.layers[0]);
  expect(next.layers.at(-1)).toMatchObject({
    effectId: 'overprint',
    opacity: 0.3,
    blend: 'soft-light',
  });
  expect(next.mix).toBe(0.8);
  expect(stringifyRecipe(base)).toBe(file);
  expect(() => printRecipe('citron', {}, { ...base, mix: 0 })).toThrow(/Mix/);
  expect(() =>
    printRecipe('citron', {}, { ...base, layers: Array(MAX_LAYERS).fill(base.layers[0]) })
  ).toThrow(/at most/);
  expect(() => printRecipe('unknown')).toThrow(/Unknown/);
  expect(() => printRecipe('violet', { second: 101 })).toThrow(/100/);
});

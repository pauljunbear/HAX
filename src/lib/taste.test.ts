import { TextEncoder } from 'node:util';
import { STARTER_STOCKS } from './personalStocks';
import { parseTaste, recommendStocks, stringifyTaste, tasteScores } from './taste';

beforeAll(() => {
  Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder, configurable: true });
});

const [linen, willow, beeswax] = STARTER_STOCKS;
const row = (stock: unknown, wins: number, losses: number, ties = 0) => ({
  stock,
  wins,
  losses,
  ties,
});
const ballot = (a: unknown, b: unknown, wins: number, losses: number, ties = 0) => ({
  rows: [row(a, wins, losses, ties), row(b, losses, wins, ties)],
});
const profile = (...samples: unknown[]) => ({ format: 'imhax-taste-1', samples });
const personal = {
  id: 'saved-look-42',
  name: 'November',
  description: 'My stock / Version 1',
  recipe: { ...linen.recipe, mix: 0.83 },
};

test('ranks by a smoothed share of actual choices across unequal samples', () => {
  const parsed = parseTaste(
    profile(
      ballot(linen.id, willow.id, 1, 0),
      ballot(beeswax.id, willow.id, 4, 1, 3),
      ballot(beeswax.id, willow.id, 3, 0),
      ballot('film-olive', willow.id, 8, 7),
      ballot(linen.id, beeswax.id, 0, 0, 6)
    )
  );
  expect(recommendStocks(parsed)).toEqual([
    { stock: beeswax, wins: 7, losses: 1, ties: 9 },
    { stock: linen, wins: 1, losses: 0, ties: 6 },
    { stock: expect.objectContaining({ id: 'film-olive' }), wins: 8, losses: 7, ties: 0 },
  ]);
  expect(recommendStocks(parsed, 1).map(r => r.stock.name)).toEqual(['Beeswax']);
  expect(tasteScores(parsed).find(r => r.stock.id === willow.id)).toMatchObject({
    wins: 8,
    losses: 16,
    ties: 3,
  });
});

test('four wins in six decisions rank above a single early win', () => {
  const parsed = parseTaste(
    profile(ballot(linen.id, willow.id, 1, 0), ballot(beeswax.id, willow.id, 4, 2))
  );
  expect(recommendStocks(parsed).map(r => r.stock.name)).toEqual(['Beeswax', 'Linen']);
});

test('no ties, equal splits or missing choices turn into recommendations', () => {
  expect(recommendStocks(parseTaste(profile()))).toEqual([]);
  expect(recommendStocks(parseTaste(profile(ballot(linen.id, willow.id, 0, 0, 5))))).toEqual([]);
  expect(
    recommendStocks(
      parseTaste(profile(ballot(linen.id, willow.id, 2, 0), ballot(linen.id, willow.id, 0, 2)))
    )
  ).toEqual([]);
});

test('the exact personal recipe keeps its votes through rename, new versions and export', () => {
  const revised = {
    ...personal,
    description: 'My stock / Version 2',
    recipe: { ...personal.recipe, mix: 0.5 },
  };
  const encoded = profile(
    ballot(personal, willow.id, 2, 0),
    ballot({ ...personal, name: 'Winter' }, willow.id, 1, 0),
    ballot(revised, willow.id, 0, 2)
  );
  const parsed = parseTaste(encoded);
  expect(JSON.parse(stringifyTaste(parsed))).toEqual(encoded);
  expect(recommendStocks(parsed)).toEqual([
    {
      stock: { ...personal, name: 'Winter' },
      wins: 3,
      losses: 0,
      ties: 0,
    },
  ]);
});

test('rejects unknown stocks, impossible counts, photo metadata and unsafe recipes', () => {
  const valid = ballot(linen.id, willow.id, 1, 0);
  const [first, second] = valid.rows;
  for (const input of [
    null,
    {},
    { ...profile(valid), format: 'imhax-comparison-1' },
    profile({ ...valid, photo: 'source.jpg' }),
    profile({ rows: [first] }),
    profile({ rows: [first, { ...second, source: 'private.png' }] }),
    profile({ rows: [first, { ...second, ties: 1 }] }),
    profile({ rows: [first, { ...second, losses: 3 }] }),
    profile({ rows: [row(linen.id, 1, 1), row(willow.id, 0, 0, 2)] }),
    profile(ballot(linen.id, linen.id, 1, 0)),
    profile(ballot(linen.id, willow.id, 31, 0)),
    profile(
      ballot(
        linen.id,
        {
          ...personal,
          recipe: {
            ...linen.recipe,
            layers: linen.recipe.layers.map(layer => ({ ...layer, locked: true })),
          },
        },
        1,
        0
      )
    ),
    profile(ballot(linen.id, { ...personal, recipe: linen.recipe }, 1, 0)),
    profile(ballot('film-unknown', willow.id, 1, 0)),
    profile(ballot(linen.id, willow.id, -1, 0)),
    profile(ballot(linen.id, willow.id, 1.2, 0)),
    profile(ballot(linen.id, willow.id, 61, 0)),
    profile(ballot(linen.id, willow.id, 0, 0)),
    profile(ballot({ ...personal, recipe: { ...personal.recipe, mix: 2 } }, willow.id, 1, 0)),
    profile(
      ballot(
        { ...personal, recipe: { version: 1, layers: [{ effectId: 'invert' }] } },
        willow.id,
        1,
        0
      )
    ),
    profile(
      ballot(
        {
          ...personal,
          recipe: {
            version: 1,
            layers: [
              {
                effectId: 'unifiedFilm',
                mask: {
                  inverted: false,
                  strokes: [
                    { mode: 'paint', radius: 0.2, opacity: 1, softness: 0.1, points: [[0, 0]] },
                  ],
                },
              },
            ],
          },
        },
        willow.id,
        1,
        0
      )
    ),
    profile(...Array(3000).fill(valid)),
  ])
    expect(() => parseTaste(input)).toThrow();
});

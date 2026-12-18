import { MAX_MASK_POINTS, MAX_MASK_STROKES, maskUsage, type BrushStroke } from './mask';
import { MAX_LAYERS, parseLayer, parseRecipe, stringifyRecipe } from './recipe';

const dot: BrushStroke = {
  mode: 'paint',
  radius: 0.1,
  softness: 0.2,
  opacity: 0.5,
  points: [[0, 1]],
};
const layer = (strokes: unknown) => ({ effectId: 'invert', mask: { inverted: false, strokes } });

test('old v1 recipes keep their full-frame behavior and file formatting', () => {
  const recipe = parseRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
  expect(recipe.layers[0]).not.toHaveProperty('mask');
  expect(stringifyRecipe(recipe)).toBe(JSON.stringify(recipe, null, 2));
  expect(parseLayer(layer([])).mask).toEqual({ inverted: false, strokes: [] });
});

test('keeps stroke order and settings while copying, validating and rounding coordinates', () => {
  const point = [0.12345678, 0.00000499];
  const strokes = [
    { ...dot, radius: 0.001 },
    { ...dot, mode: 'erase', radius: 0.5, points: [point] },
  ];
  const result = parseLayer({ effectId: 'contrast', mask: { inverted: true, strokes } });
  point[0] = 1;
  expect(result.mask).toEqual({
    inverted: true,
    strokes: [strokes[0], { ...strokes[1], points: [[0.12346, 0]] }],
  });
});

test('rejects malformed masks and invalid strokes, including values just beyond rounding', () => {
  for (const mask of [
    null,
    {},
    { strokes: [] },
    { inverted: 0, strokes: [] },
    { inverted: true, strokes: 'bad' },
    { inverted: true, strokes: [], unknown: true },
  ]) {
    expect(() => parseLayer({ effectId: 'invert', mask })).toThrow();
  }
  for (const invalid of [
    null,
    { ...dot, unknown: 0 },
    { ...dot, mode: 'blur' },
    { ...dot, radius: 0.00099 },
    { ...dot, radius: 0.50001 },
    { ...dot, softness: -0.1 },
    { ...dot, opacity: Infinity },
    { ...dot, opacity: undefined },
    { ...dot, points: [] },
    { ...dot, points: [[0, 0, 1]] },
    { ...dot, points: [[1.000001, 0]] },
    { ...dot, points: [[-0.000001, 0]] },
    { ...dot, points: [[NaN, 0]] },
    { ...dot, points: [['0', 1]] },
    { ...dot, points: new Array(1) },
  ]) {
    expect(() => parseLayer(layer([invalid]))).toThrow();
  }
});

test('rejects excessive masks on one layer or across several, including hidden layers', () => {
  const strokes = Array(MAX_MASK_STROKES).fill(dot);
  const points = Array(MAX_MASK_POINTS).fill([1, 0]);
  expect(() => parseLayer(layer([...strokes, dot]))).toThrow(/strokes/);
  expect(() => parseLayer(layer([{ ...dot, points: [...points, [0, 1]] }]))).toThrow(/points/);
  const hidden = { ...layer([dot]), visible: false };
  expect(() => parseRecipe({ version: 1, layers: [layer(strokes), hidden] })).toThrow(/strokes/);
  const full = layer([{ ...dot, points }]);
  expect(() => parseRecipe({ version: 1, layers: [full, hidden] })).toThrow(/points/);
});

test('a full stack at both brush limits fits one file and round trips without losing precision', () => {
  const stroke = {
    ...dot,
    radius: 0.12345678901234567,
    softness: Number.MIN_VALUE,
    opacity: 0.9999999999999999,
    points: Array(MAX_MASK_POINTS / MAX_MASK_STROKES).fill([0.123456789, 0.987654321]),
  };
  const populated = {
    ...layer(Array(MAX_MASK_STROKES / MAX_LAYERS).fill(stroke)),
    effectId: 'unifiedVintage',
    blend: 'soft-light',
    tone: 'highlights',
  };
  const recipe = parseRecipe({ version: 1, layers: Array(MAX_LAYERS).fill(populated) });
  expect(maskUsage(recipe.layers)).toEqual({ points: MAX_MASK_POINTS, strokes: MAX_MASK_STROKES });
  const file = stringifyRecipe(recipe) + '\n';
  expect(Buffer.byteLength(file)).toBeLessThanOrEqual(256 * 1024);
  expect(parseRecipe(JSON.parse(file))).toEqual(recipe);
});

import { history, initial, moveLayer, pairings, remix, timeline } from './document';
import { effectsConfig, FILM_STOCKS } from '@/lib/effects';
import { parseLayer, parseRecipe, mixPixels, MAX_LAYERS } from '@/lib/recipe';
import { renderFullFrame } from '@/lib/export/fullFrame';
import { MOOD_IDS } from '@/lib/randomizer/effectMeta';
import { LOOKS, getLook } from '@/lib/looks/looks';
import { loopPhase, progress } from './transition';

test('all known effects round-trip, including hidden legacy recipes and a supplied zero', () => {
  const values = Object.keys(effectsConfig);
  for (const effectId of values) {
    const doc = parseRecipe({
      version: 1,
      layers: [{ effectId, locked: true, visible: false, opacity: 0 }],
      mix: 0,
    });
    expect(doc).toEqual(parseRecipe(JSON.parse(JSON.stringify(doc))));
    expect(doc.layers[0]).toMatchObject({ locked: true, visible: false, opacity: 0 });
  }
  for (const look of LOOKS)
    expect(parseRecipe({ version: 1, layers: look.layers }).layers).toHaveLength(
      look.layers.length
    );
  const film = getLook('kodachrome-summer')!.layers[0].settings.preset;
  expect(FILM_STOCKS[film].name).toBe('kodachrome64');
});

test.each([
  { version: 2, layers: [] },
  { version: 1, layers: [], mix: 1.01 },
  { layers: [] },
  { version: 1, layers: new Array(MAX_LAYERS + 1).fill({ effectId: 'hue' }) },
  ...[
    { effectId: 'constructor' },
    { effectId: '__proto__' },
    { effectId: 'brightness', settings: { '0': 2 } },
    { effectId: 'brightness', settings: { value: -101 } },
    { effectId: 'hue', visible: 1 },
    { effectId: 'noise', locked: 'false' },
    { effectId: 'invert', opacity: NaN },
    { effectId: 'unifiedFilm', settings: { preset: 1.2 } },
  ].map(layer => ({ version: 1, layers: [layer] })),
])('reject invalid document %# before applying any layer', raw =>
  expect(() => parseRecipe(raw)).toThrow()
);

test('hold preserves pinned settings, mix and visibility through every mood and wildness, in either exclusion direction', () => {
  const pins = ['noise', 'unifiedFilm'].map(effectId =>
    parseLayer({
      effectId,
      locked: true,
      visible: false,
      opacity: 0.42,
      mask: {
        inverted: true,
        strokes: [
          { mode: 'paint', points: [[0.54, 0.48]], opacity: 0.5, softness: 0.1, radius: 0.04 },
        ],
      },
    })
  );
  for (const pin of pins) {
    const other = pin === pins[0] ? 'unifiedFilm' : 'noise';
    const first = initial({ version: 1, layers: [pin], mix: 0.72 });
    for (const mood of MOOD_IDS)
      for (const seed of ['129KL', 'M7', 'HIGH'])
        for (const wildness of [0, 0.42, 1]) {
          const next = remix(first, seed, mood, wildness);
          expect(next.recipe.layers.filter(l => l.locked)).toEqual([pin]);
          expect(next.recipe.mix).toBe(0.72);
          expect(next.recipe.layers.map(l => l.effectId)).not.toContain(other);
          expect(remix(first, seed, mood, wildness)).toEqual(next);
          expect(parseRecipe(next.recipe)).toEqual(next.recipe);
        }
  }
});

test('compatible recommendations avoid redundant grain and already occupied grades', () => {
  const first = initial(parseRecipe({ version: 1, layers: [{ effectId: 'unifiedFilm' }] }));
  for (const mood of MOOD_IDS) {
    const eligible = pairings({ ...first, mood });
    expect(
      eligible.some(k => ['noise', 'unifiedFilm', 'gradientMap', 'cinematicLut'].includes(k))
    ).toBe(false);
  }
});

test('one drag is a single undo. Redo restores the resolved result even after selecting or moving a layer', () => {
  const a = initial(parseRecipe({ version: 1, layers: getLook('mix-signal-red')!.layers }));
  const b = moveLayer(a, 0, 2);
  expect(b.active).toBe(2);
  expect(b.recipe.layers[2]).toBe(a.recipe.layers[0]);
  let state = history(timeline(a), { type: 'start' });
  for (let i = 0; i < 10; i++)
    state = history(state, { type: 'set', value: { ...b, recipe: { ...b.recipe, mix: i / 10 } } });
  expect(history(state, { type: 'cancel' }).current).toBe(a);
  state = history(state, { type: 'end' });
  expect(state.past).toEqual([{ current: a, checkpoint: null }]);
  const prev = history(state, { type: 'undo' });
  expect(prev.current).toBe(a);
  expect(history(prev, { type: 'redo' }).current).toEqual(state.current);
  expect(history(prev, { type: 'set', value: b }).future).toHaveLength(0);
});

test('mix applies only after the stack and preserves the exact endpoints', async () => {
  const src = Uint8ClampedArray.from([5, 128, 220, 213]);
  for (const mix of [0, 0.5, 1]) {
    const frame = { data: src.slice(), width: 1, height: 1 };
    await renderFullFrame(
      frame,
      parseRecipe({
        version: 1,
        layers: [
          { effectId: 'invert' },
          { effectId: 'brightness', settings: { value: 30 }, visible: false },
        ],
        mix,
      })
    );
    const expected = Uint8ClampedArray.from([250, 127, 35, 213]);
    mixPixels(src, expected, mix);
    expect(frame.data).toEqual(expected);
    if (mix === 0) expect(frame.data).toEqual(src);
    if (mix === 0.5) expect(Array.from(frame.data)).toEqual([128, 128, 128, 213]);
  }
  expect(progress(8, 8, 8)).toBe(0);
  expect(progress(12, 16, 8)).toBe(0.5);
  expect([0, 1000, 2000].map(time => loopPhase(time, 2000))).toEqual([0, 1, 0]);
  expect(loopPhase(500, 2000)).toBeCloseTo(loopPhase(1500, 2000));
});

test('undoing Swap restores both versions, and cancelling a drag preserves redo', () => {
  const a = initial(parseRecipe({ version: 1, layers: [{ effectId: 'noise' }] }));
  const b = initial();
  let s = history(timeline(a), { type: 'bookmark' });
  s = history(s, { type: 'set', value: b });
  s = history(s, { type: 'swap' });
  expect(s.current).toBe(a);
  s = history(s, { type: 'undo' });
  expect(s.current).toBe(b);
  expect(s.checkpoint).toBe(a);
  s = history(s, { type: 'start' });
  s = history(s, { type: 'set', value: a });
  s = history(s, { type: 'cancel' });
  expect(s.current).toBe(b);
  expect(history(s, { type: 'redo' }).current).toBe(a);
  expect(history(s, { type: 'swap' }).current).toBe(a);
});

test('slider precision agrees with held and composed values that fall between old detents', () => {
  const { stepFor } = jest.requireActual('./Controls');
  expect(stepFor(67, 0, 5)).toBe(1);
  expect(stepFor(0.59, 0, 0.05)).toBe(0.01);
  expect(stepFor(0.111, 0, 0.05)).toBe('any');
  expect(stepFor(0, -100, 1)).toBe(1);
});

test('a seeded remix with all slot draws missed never silently clears the photo', () => {
  for (const [seed, mood] of [
    ['SBCAAA', 'faded'],
    ['2WAAAA', 'riso'],
  ]) {
    const result = remix(initial(), seed, mood);
    expect(result.recipe.layers.length).toBeGreaterThan(0);
    expect(remix(initial(), seed, mood)).toEqual(result);
  }
  const legacy = parseLayer({ effectId: 'orderedDithering', settings: { matrixSize: 6 } });
  expect(legacy.settings.matrixSize).toBe(8);
});

test('a remix does not reverse two manually reordered locks', () => {
  const pins = ['noise', 'duotone', 'brightness'].map(effectId =>
    parseLayer({ effectId, locked: true })
  );
  const edit = initial({ version: 1, layers: pins, mix: 0.82 });
  for (const mood of MOOD_IDS) {
    const result = remix(edit, 'HM3', mood, 1);
    expect(result.recipe.layers.filter(l => l.locked)).toEqual(pins);
  }
});

import { zlibSync } from 'fflate';
import { parseRecipe, stringifyRecipe } from '@/lib/recipe';
import { initial, moveLayer, replaceLayer } from './document';
import { excludeReview, fitSubjects, subjectPlan, undoFitting } from './refit';
import {
  adjust,
  emptySheet,
  frameRecipe,
  removePhoto,
  selectedFrames,
  setFrameMask,
} from './sheet';

const [a, b, c] = Array.from({ length: 3 }, () => new File([], 'frame.jpg'));
const sheet = { ...emptySheet(), files: [a, b, c] };
const pixels = {
  width: 2,
  height: 1,
  data: Uint8ClampedArray.of(40, 80, 100, 255, 0, 20, 20, 255),
  colorSpace: 'srgb',
} satisfies ImageData;
const alpha = (x: number, y: number) =>
  Buffer.from(zlibSync(Uint8Array.of(x, y))).toString('base64');
const original = { label: 'face', width: 2, height: 1, alpha: alpha(255, 0), feather: 5 };
const found = { label: 'face', width: 2, height: 1, alpha: alpha(0, 255) };
const mask = {
  inverted: true,
  strokes: [{ mode: 'paint', radius: 0.14, softness: 0.35, opacity: 0.9, points: [[0.2, 0.55]] }],
  color: { samples: [[24, 55, 99]], tolerance: 0.08, softness: 0.38 },
  motion: { x: 0.25, y: -0.12, progress: 0.1, scale: 1.05 },
  subject: original,
};
const layer = { effectId: 'invert', mask };
const one = parseRecipe({ version: 1, layers: [layer] });
const lookup = async (): Promise<typeof found | undefined> => found;
const read = async () => pixels;
const signal = new AbortController().signal;

test('one fit per unique subject and selected photo preserves manual exclusions, masks and feather', async () => {
  const recipe = parseRecipe({
    version: 1,
    layers: [
      layer,
      { ...layer, mask: { ...mask, subject: { ...original, feather: 1 } } },
      { ...layer, mask: { ...mask, subject: { ...original, label: 'sky' } } },
      { ...layer, visible: false },
      { ...layer, opacity: 0 },
    ],
  });
  const local = setFrameMask(adjust(sheet, c, { excluded: true }), b, recipe.layers[0], null);
  const prior = setFrameMask(local, b, recipe.layers[1], {
    inverted: false,
    strokes: [],
    subject: original,
  });
  const load = jest.fn(read),
    find = jest.fn(async (_image: ImageData, label: string) =>
      label === 'face' ? found : undefined
    );
  const result = await fitSubjects(prior, recipe, signal, jest.fn(), load, find);
  expect(load.mock.calls).toHaveLength(2);
  expect(find.mock.calls.map(([, label]) => label)).toEqual(['face', 'sky', 'sky']);
  expect(subjectPlan(result, recipe)).toMatchObject({
    fitted: 2,
    protectedCount: 2,
    unchanged: 2,
    canUndo: true,
  });
  const output = selectedFrames(result, recipe);
  expect(output.map(f => f.number)).toEqual([1, 2]);
  const edited = output[0].recipe;
  expect(edited.layers[0].mask).toEqual({
    ...recipe.layers[0].mask,
    subject: { ...found, feather: 5 },
  });
  expect(edited.layers[1].mask?.subject).toEqual({ ...found, feather: 1 });
  expect(edited.layers.slice(2)).toEqual(recipe.layers.slice(2));
  expect(parseRecipe(JSON.parse(stringifyRecipe(edited)))).toEqual(edited);
  expect(output[1].recipe).toEqual(frameRecipe(prior, b, recipe));
  expect(result.masks.has(c)).toBe(false);
  expect(prior.masks.has(a)).toBe(false);
  expect(undoFitting(result).masks).toEqual(prior.masks);
});

test('automatic shapes follow the layer and shared mask edits, except a new subject label', async () => {
  const doc = initial(one);
  const result = await fitSubjects(sheet, doc.recipe, signal, jest.fn(), read, lookup);
  const adjusted = replaceLayer(doc, 0, {
    mask: { inverted: false, strokes: [], subject: { ...original, feather: 12 } },
  });
  const ordered = moveLayer(
    {
      ...adjusted,
      recipe: { ...adjusted.recipe, layers: [...adjusted.recipe.layers, one.layers[0]] },
    },
    0,
    1
  );
  const resolved = frameRecipe(result, a, ordered.recipe);
  expect(resolved.layers[0].mask).toEqual(one.layers[0].mask);
  expect(resolved.layers[1].mask).toEqual({
    inverted: false,
    strokes: [],
    subject: { ...found, feather: 12 },
  });
  const other = replaceLayer(adjusted, 0, {
    mask: { inverted: false, strokes: [], subject: { ...original, label: 'tree' } },
  });
  expect(frameRecipe(result, a, other.recipe)).toEqual(other.recipe);
  expect(subjectPlan(result, other.recipe).jobs).toHaveLength(3);
  expect(subjectPlan(result, other.recipe).canUndo).toBe(false);
  const trees = await fitSubjects(result, other.recipe, signal, jest.fn(), read, async () => ({
    ...found,
    label: 'tree',
  }));
  expect(frameRecipe(undoFitting(trees), a, doc.recipe)).toEqual(
    frameRecipe(result, a, doc.recipe)
  );
});

test('later corrections, removed photos and changed mixes survive undo, even with duplicate names', async () => {
  const fitted = await fitSubjects(sheet, one, signal, jest.fn(), read, lookup);
  expect(subjectPlan(fitted, one).jobs).toHaveLength(0);
  const customized = setFrameMask(fitted, a, one.layers[0], null);
  const current = adjust(removePhoto(customized, b), c, { mix: 0.1 });
  const undo = undoFitting(current);
  expect(undo.files).toEqual([a, c]);
  expect(frameRecipe(undo, a, one).layers[0].mask).toBeUndefined();
  expect(frameRecipe(undo, c, one)).toEqual({ ...one, mix: 0.1 });
  expect(undo.masks.has(b)).toBe(false);
  expect(undo.lastFit).toBeUndefined();
});

test('misses and unreadable photos stay unchanged and can retry without redoing the fitted photo', async () => {
  const result = await fitSubjects(
    sheet,
    one,
    signal,
    jest.fn(),
    async file => {
      if (file === c) throw Error('decode');
      return pixels;
    },
    jest.fn(lookup).mockResolvedValueOnce(found).mockResolvedValueOnce(undefined)
  );
  const plan = subjectPlan(result, one);
  expect(plan.jobs.map(job => job.number)).toEqual([2, 3]);
  expect(plan.review.get(b)?.text).toBe('No match / face');
  expect(plan.review.get(c)?.text).toBe('Unreadable photo / face');
  expect(frameRecipe(result, b, one)).toEqual(one);
  expect(frameRecipe(result, c, one)).toEqual(one);
  const missAgain = await fitSubjects(result, one, signal, jest.fn(), read, async () => undefined);
  expect(undoFitting(missAgain).masks.size).toBe(0);
  const retry = await fitSubjects(result, one, signal, jest.fn(), read, lookup);
  expect(subjectPlan(retry, one).review.size).toBe(0);
  expect(undoFitting(retry).masks).toEqual(result.masks);
});

test('a large mask cannot crowd a photo recipe past the shared point budget', async () => {
  const recipe = parseRecipe({ version: 1, layers: Array.from({ length: 6 }, () => layer) });
  const result = await fitSubjects(sheet, recipe, signal, jest.fn(), read, async () => ({
    ...found,
    width: 128,
    height: 128,
    alpha: Buffer.from(zlibSync(new Uint8Array(128 * 128).fill(255), { level: 0 })).toString(
      'base64'
    ),
  }));
  expect(result.masks).toBe(sheet.masks);
  expect(subjectPlan(result, recipe).review.get(a)?.text).toBe('Mask limit / face');
  expect(frameRecipe(result, a, recipe)).toEqual(recipe);
});

test('late cancellation and backend errors both discard earlier results', async () => {
  const stop = new AbortController();
  const first = jest
    .fn(async () => {
      stop.abort();
      return found;
    })
    .mockResolvedValueOnce(found);
  await expect(fitSubjects(sheet, one, stop.signal, jest.fn(), read, first)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(first).toHaveBeenCalledTimes(2);
  const second = jest
    .fn(lookup)
    .mockResolvedValueOnce(found)
    .mockRejectedValueOnce(Error('model unavailable'));
  await expect(fitSubjects(sheet, one, signal, jest.fn(), read, second)).rejects.toThrow(
    'model unavailable'
  );
  expect(second).toHaveBeenCalledTimes(2);
  expect(sheet.masks.size).toBe(0);
});

test('a mask fading in through keyframes can be fitted even at its zero opacity key', async () => {
  const recipe = parseRecipe({
    version: 1,
    layers: [
      {
        ...layer,
        opacity: 0,
        animation: {
          at: 0,
          tracks: [
            {
              setting: '$opacity',
              keys: [
                { at: 0, value: 0 },
                { at: 1, value: 1 },
              ],
            },
          ],
        },
      },
    ],
  });
  const result = await fitSubjects(sheet, recipe, signal, jest.fn(), read, lookup);
  const output = frameRecipe(result, a, recipe);
  expect(output.layers[0].animation).toEqual(recipe.layers[0].animation);
  expect(output.layers[0].mask?.subject?.alpha).toEqual(found.alpha);
});

test('the same local request preserves the imported label and rejects a mismatched response', async () => {
  const { findSubject } = await import('./subjectFinder');
  const before = global.fetch;
  const request = jest.fn(async () => ({
    headers: { get: () => 'application/json' },
    ok: true,
    json: async () => found,
  }));
  try {
    global.fetch = request as unknown as typeof fetch;
    await expect(findSubject(pixels, ' face ', signal)).resolves.toEqual({
      ...found,
      label: ' face ',
    });
    expect(request).toHaveBeenCalledWith(
      new URL('/api/local-subject', window.location.origin),
      expect.objectContaining({ mode: 'same-origin', signal, redirect: 'error' })
    );
    await expect(findSubject(pixels, 'tree', signal)).rejects.toThrow(/another subject/);
  } finally {
    global.fetch = before;
  }
});

test('review flags under 0.25% are editable matches. Exclusion respects earlier choices, mixes and reset', async () => {
  const d = new File([], 'frame.jpg');
  const input = adjust(adjust({ ...sheet, files: [a, b, c, d] }, d, { excluded: true }), a, {
    mix: 0.3,
  });
  const point = (count: number) => ({
    ...found,
    width: 40,
    height: 20,
    alpha: Buffer.from(zlibSync(new Uint8Array(800).fill(255, 0, count))).toString('base64'),
  });
  const find = jest
    .fn(lookup)
    .mockResolvedValueOnce(point(1))
    .mockResolvedValueOnce(point(2))
    .mockResolvedValueOnce(undefined);
  const result = await fitSubjects(input, one, signal, jest.fn(), read, find);
  const plan = subjectPlan(result, one);
  expect(plan).toMatchObject({ fitted: 2, small: 1, unchanged: 1 });
  expect(plan.review.get(a)?.text).toBe('Small match / face');
  expect(plan.review.get(c)?.text).toBe('No match / face');
  expect(frameRecipe(result, a, one).layers[0].mask?.subject?.alpha).toEqual(point(1).alpha);
  expect(frameRecipe(result, c, one)).toEqual(one);
  const safe = excludeReview(result, plan.review);
  expect(selectedFrames(safe, one).map(f => f.number)).toEqual([2]);
  const restored = adjust(safe, a, { excluded: false });
  expect(selectedFrames(restored, one).map(f => f.number)).toEqual([1, 2]);
  expect(frameRecipe(restored, a, one).mix).toBe(0.3);
  expect(subjectPlan(restored, one).review.size).toBe(1);
  const corrected = setFrameMask(restored, a, one.layers[0], one.layers[0].mask);
  expect(subjectPlan(corrected, one).review.size).toBe(0);
});

import {
  adjust,
  emptySheet,
  removePhoto,
  selectedFrames,
  frameRecipe,
  setFrameMask,
  maskConflict,
} from './sheet';
import { initial, moveLayer, preserveLayerKeys, remix, replaceLayer } from './document';
import { MAX_MASK_STROKES, type BrushMask } from '@/lib/mask';
import { parseRecipe } from '@/lib/recipe';

test('frame exceptions survive a look change and never leak between duplicate filenames', () => {
  const files = [new File([], '1.jpg'), new File([], '1.jpg'), new File([], '2.jpg')];
  const original = { ...emptySheet(), files };
  const quiet = adjust(original, files[0], { mix: 0 });
  const picked = adjust(quiet, files[2], { excluded: true });
  const look = parseRecipe({
    version: 1,
    mix: 0.37,
    layers: [{ effectId: 'invert', locked: true }],
  });
  const frames = selectedFrames(picked, look);
  expect(frames.map(f => f.recipe.mix)).toEqual([0, 0.37]);
  expect(frames[0].recipe.layers[0].locked).toBe(true);
  expect(selectedFrames(original, look).map(f => f.recipe.mix)).toEqual([0.37, 0.37, 0.37]);
  const restored = adjust(picked, files[0], { mix: undefined });
  expect(selectedFrames(restored, { ...look, mix: 0.6 }).map(f => f.recipe.mix)).toEqual([
    0.6, 0.6,
  ]);
  const removed = removePhoto(picked, files[0]);
  expect(removed.settings.has(files[0])).toBe(false);
  expect(selectedFrames(removed, look)[0].file).toBe(files[1]);
  expect(frames[0].recipe.mix).toBe(0);
});

const localMask: BrushMask = {
  inverted: false,
  strokes: [
    { mode: 'paint', opacity: 1, softness: 0.2, radius: 0.15, points: [[0.25, 0.75]], edge: 0.54 },
  ],
  color: { samples: [[2, 3, 4]], tolerance: 0.18, softness: 0.65 },
  motion: { x: 0.2, y: 0, scale: 1, progress: 0.6 },
};
const sharedMask: BrushMask = { inverted: true, strokes: localMask.strokes };
const photo = new File([], 'duplicate.png');
const second = new File([], 'duplicate.png');
const pair = { ...emptySheet(), files: [photo, second] };
const twice = parseRecipe({
  version: 1,
  layers: [{ effectId: 'invert' }, { effectId: 'invert', mask: sharedMask }],
});

test('a frame can change, remove and follow a shared mask independently of its mix and siblings', () => {
  const custom = setFrameMask(pair, photo, twice.layers[0], localMask);
  const removed = setFrameMask(custom, photo, twice.layers[1], null);
  const quiet = adjust(removed, photo, { mix: 0.5 });
  const [first, other] = selectedFrames(quiet, twice);
  expect(first.recipe.mix).toBe(0.5);
  expect(first.recipe.layers.map(l => l.mask)).toEqual([localMask, undefined]);
  expect(other.recipe).toEqual(twice);
  expect(other.recipe.layers).toBe(twice.layers);
  expect(selectedFrames(pair, twice)[0].recipe).toEqual(twice);
  const reset = setFrameMask(quiet, photo, twice.layers[1], undefined);
  expect(frameRecipe(reset, photo, twice).layers.map(l => l.mask)).toEqual([localMask, sharedMask]);
  const hidden = adjust(reset, photo, { excluded: true });
  expect(selectedFrames(hidden, twice)).toEqual([other]);
  expect(selectedFrames(adjust(hidden, photo, { excluded: false }), twice)[0].recipe.mix).toBe(0.5);
  expect(removePhoto(hidden, photo).masks.has(photo)).toBe(false);
  expect(setFrameMask(reset, photo, twice.layers[0], undefined).masks.size).toBe(0);
});

test('the specific placement follows moves, slider edits and locked remixes, never slot numbers or preset names', () => {
  const preset = parseRecipe({ version: 1, layers: [{ effectId: 'contrast', locked: true }] });
  const template = { ...preset, layers: [preset.layers[0], preset.layers[0]] };
  const edit = initial(template);
  const sheet = setFrameMask(pair, photo, edit.recipe.layers[0], localMask);
  const changed = replaceLayer(edit, 0, { settings: { value: 32 } });
  const ordered = moveLayer(changed, 0, 1);
  const resolved = frameRecipe(sheet, photo, ordered.recipe);
  expect(resolved.layers.map(l => l.mask)).toEqual([undefined, localMask]);
  expect(resolved.layers[1].settings.value).toBe(32);
  expect(parseRecipe(JSON.parse(JSON.stringify(resolved)))).toEqual(resolved);
  const mixed = remix(changed, 'flow');
  expect(
    frameRecipe(sheet, photo, mixed.recipe)
      .layers.filter(l => l.locked)
      .map(l => l.mask)
  ).toEqual([localMask, undefined]);
  const fresh = initial(template);
  expect(frameRecipe(sheet, photo, fresh.recipe)).toEqual(template);
  const replacement = replaceLayer(changed, 0, { effectId: 'invert', settings: {} });
  expect(frameRecipe(sheet, photo, replacement.recipe).layers[0].mask).toBeUndefined();
  const noFirst = { ...changed.recipe, layers: changed.recipe.layers.slice(1) };
  expect(frameRecipe(sheet, photo, noFirst)).toEqual(noFirst);
  expect(frameRecipe(sheet, photo, edit.recipe).layers[0].mask).toEqual(localMask);
});

test('texture changes can preserve existing rows without borrowing identity for a new one', () => {
  const sheet = setFrameMask(pair, photo, twice.layers[0], localMask);
  const next = parseRecipe({ ...twice, layers: [...twice.layers, { effectId: 'pressScreen' }] });
  expect(frameRecipe(sheet, photo, next)).toEqual(next);
  const linked = preserveLayerKeys(twice, next, 2);
  expect(frameRecipe(sheet, photo, linked).layers.map(l => l.mask)).toEqual([
    localMask,
    sharedMask,
    undefined,
  ]);
});

test('an expanded shared mask cannot push a local recipe past the parser limit unnoticed', () => {
  const edit = initial(twice);
  const sheet = setFrameMask(pair, second, edit.recipe.layers[0], localMask);
  expect(maskConflict(selectedFrames(sheet, edit.recipe))).toBeUndefined();
  const dense = replaceLayer(edit, 1, {
    mask: { inverted: true, strokes: Array(MAX_MASK_STROKES).fill(localMask.strokes[0]) },
  });
  const frames = selectedFrames(sheet, dense.recipe);
  expect(maskConflict(frames)).toBe(2);
  expect(() => parseRecipe(frames[1].recipe)).toThrow(/mask strokes/);
  expect(
    maskConflict(selectedFrames(adjust(sheet, second, { excluded: true }), dense.recipe))
  ).toBeUndefined();
});

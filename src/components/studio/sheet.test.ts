import { adjust, emptySheet, removePhoto, selectedFrames } from './sheet';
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

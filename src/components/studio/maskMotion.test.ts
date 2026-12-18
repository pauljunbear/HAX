import { renderHook, waitFor } from '@testing-library/react';
import { strFromU8, unzipSync } from 'fflate';
import { origamiArchive } from '@/lib/export/pressKit';
import { maskAt } from '@/lib/maskMotion';
import { PRESS_PHASES } from '@/lib/press';
import { parseRecipe } from '@/lib/recipe';
import { atPhase, motionPreview, shift, still, withoutMotion } from './maskMotion';
import { blend, Session } from './surface';
import { useMotionFrames } from './useMotionFrames';

const path = { x: 0.22, y: -0.11, scale: 0.82 };
function fixture(suffix: boolean) {
  const source = new ImageData(17, 13);
  for (let i = 0; i < source.data.length; i += 4)
    source.data.set(i < 512 ? [97, 23, 12, 255] : [0, 1, 160, 230], i);
  const recipe = parseRecipe({
    version: 1,
    mix: 0.91,
    layers: [
      { effectId: 'invert' },
      {
        effectId: 'brightness',
        settings: { value: -45 },
        locked: true,
        tone: 'midtones',
        opacity: 0.91,
        mask: {
          inverted: true,
          color: { samples: [[158, 232, 243]], tolerance: 0.26, softness: 0.33 },
          strokes: [
            {
              mode: 'paint',
              points: [
                [0.4, 0.68],
                [0.5, 0.74],
              ],
              radius: 0.2,
              softness: 0.5,
              opacity: 0.5,
              edge: 0.76,
            },
          ],
          motion: { x: -0.45, y: 0.3, scale: 1.5, progress: 0.23 },
        },
      },
      { effectId: 'contrast', settings: { value: 35 }, visible: suffix },
    ],
  });
  return { source, recipe };
}

test.each([false, true])(
  'moving a color selection matches direct rendering and survives load, suffix=%s',
  async suffix => {
    const { source, recipe } = fixture(suffix);
    const session = new Session(source);
    const direct = new Session(source);
    const original = JSON.stringify(recipe);
    const calls = jest.spyOn(session, 'render');
    try {
      const preview = await motionPreview(session, recipe, 1);
      const plan = preview.plan(path);
      const recipes = PRESS_PHASES.map(plan.recipeAt);
      const files = unzipSync(origamiArchive(new Uint8Array([1]), recipes, 17, 13, 3, 'mask'));
      expect(strFromU8(files['README.txt'])).toContain('Mask motion');
      const frames = [];
      for (const phase of PRESS_PHASES) {
        const file = 'Recipes/' + String(phase).padStart(3, '0') + '.json';
        const loaded = parseRecipe(JSON.parse(strFromU8(files[file])));
        expect(loaded.layers[1].mask!.motion).toEqual({ ...path, progress: phase / 100 });
        const expected = await direct.render(loaded.layers);
        const frame = await plan.renderFrame(plan.recipeAt(phase));
        expect(frame.data).toEqual(blend(source, expected.data, recipe.mix).data);
        frames.push(frame.data);
      }
      expect(frames[0]).not.toEqual(frames[10]);
      expect(frames[10]).not.toEqual(frames[20]);
      expect(JSON.stringify(recipe)).toBe(original);
      expect(calls).toHaveBeenCalledTimes(suffix ? 22 : 2);
    } finally {
      session.close();
      direct.close();
    }
  }
);

test('drag limits preserve scale and removing motion keeps inverted color and edge selections', () => {
  expect(shift(path, 1, -1)).toEqual({ x: 1, y: -1, scale: 0.82 });
  const { recipe } = fixture(false);
  const posed = maskAt(recipe, 1, atPhase(still, 50));
  expect(posed.layers[1].mask!.motion).toEqual({ ...still, progress: 0.5 });
  expect(withoutMotion(posed.layers[1].mask!)).toEqual(withoutMotion(recipe.layers[1].mask!));
  expect(maskAt.bind(null, recipe, 0, atPhase(path, 100))).toThrow(/mask/);
});

test('a superseded render never supplies the new frames or their editable recipes', async () => {
  const { recipe } = fixture(false);
  let release: (value: ImageData) => void = () => {};
  const held = new Promise<ImageData>(resolve => {
    release = resolve;
  });
  const make = (x: number) => ({
    recipeAt: (phase: number) => maskAt(recipe, 1, atPhase({ ...path, x }, phase)),
    renderFrame: jest.fn(async () => (x < 0 ? held : new ImageData(2, 2))),
    errorMessage: 'failed',
  });
  const stale = make(-0.3),
    next = make(0.4);
  const { result, rerender } = renderHook(plan => useMotionFrames(plan, 23), {
    initialProps: stale,
  });
  await waitFor(() => expect(stale.renderFrame).toHaveBeenCalledTimes(1));
  rerender(next);
  expect(result.current.sequence).toBeUndefined();
  release(new ImageData(1, 1));
  await waitFor(() => expect(result.current.sequence?.frames).toHaveLength(21));
  expect(result.current.frame?.width).toBe(2);
  expect(result.current.sequence?.recipes.map(r => r.layers[1].mask!.motion)).toEqual(
    PRESS_PHASES.map(phase => ({ ...path, x: 0.4, progress: phase / 100 }))
  );
});

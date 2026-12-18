import { MAX_LAYERS, parseRecipe } from '@/lib/recipe';
import { blockedPress, phaseAt, pressBase } from './pressProof';

const ink = { effectId: 'pressScreen', settings: { phase: 21 } };

test.each([
  {
    animation: {
      at: 0,
      tracks: [
        {
          setting: '$opacity',
          keys: [
            { at: 0, value: 0.5 },
            { at: 1, value: 1 },
          ],
        },
      ],
    },
  },
  { locked: true },
  { visible: false },
  { blend: 'screen' },
  { tone: 'highlights' },
])('keeps the entire previous recipe when the top screen has %j', adjustment => {
  const current = parseRecipe({ version: 1, layers: [{ ...ink, ...adjustment }] });
  const { base, previous } = pressBase(current);
  expect(base).toEqual(current);
  expect(previous).toBeUndefined();
});

test('a full stack can revise the last print, but cannot discard a locked adjustment', () => {
  const current = parseRecipe({ version: 1, layers: Array(MAX_LAYERS).fill(ink), mix: 0.7 });
  expect(blockedPress(current)).toBe('');
  const { base, previous } = pressBase(current);
  expect(base.layers).toHaveLength(MAX_LAYERS - 1);
  expect(base.mix).toBe(0.7);
  expect(previous?.settings.phase).toBe(21);
  current.layers[MAX_LAYERS - 1].locked = true;
  expect(blockedPress(current)).toMatch(/remove a layer/i);
  expect(blockedPress({ ...base, mix: 0 })).toMatch(/mix/i);
});

test('a gesture stays on a valid frame if the pointer leaves the photo', () => {
  expect([-1, 0, 0.23, 0.51, 0.74, 1, 2].map(phaseAt)).toEqual([0, 0, 25, 50, 75, 100, 100]);
});

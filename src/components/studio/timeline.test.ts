import { strFromU8, unzipSync } from 'fflate';
import { origamiArchive } from '@/lib/export/pressKit';
import { PRESS_PHASES } from '@/lib/press';
import { parseRecipe, stringifyRecipe } from '@/lib/recipe';
import {
  arrangeTracks,
  canUseTimeline,
  setTrack,
  timelineAt,
  timelinePosition,
  timelineTracks,
} from '@/lib/timeline';
import { blend, Session } from './surface';
import { phasePercent, positionAt, timelinePlan, trim } from './timelinePreview';

const mask = {
  strokes: [{ mode: 'paint', radius: 0.28, softness: 0.2, opacity: 0.9, points: [[0.45, 0.34]] }],
  inverted: false,
};
const left = { x: -0.28, y: 0, scale: 1, progress: 0.5, start: 0, end: 0.5 };
const rise = { x: 0, y: -0.18, scale: 1.4, progress: 0, start: 0.5, end: 1 };
const make = () =>
  parseRecipe({
    version: 1,
    mix: 0.83,
    layers: [
      { effectId: 'invert', mask: { ...mask, motion: left } },
      { effectId: 'grayscale', mask: { ...mask, motion: left }, visible: false },
      {
        effectId: 'contrast',
        settings: { value: 35 },
        mask: { ...mask, motion: rise },
        opacity: 0,
      },
      {
        effectId: 'grayscale',
        mask: {
          ...mask,
          inverted: true,
          motion: rise,
          color: { samples: [[220, 160, 133]], tolerance: 0.34, softness: 0.51 },
        },
      },
      { effectId: 'brightness', settings: { value: 10 }, mask },
    ],
  });

test('one playhead holds, moves and releases each visible selection independently', () => {
  const source = make();
  const untouched = stringifyRecipe(source);
  expect(canUseTimeline(source)).toBe(true);
  expect(timelineTracks(source).map(t => t.index)).toEqual([0, 3, 4]);
  expect(timelinePosition(source)).toBe(0.25);
  for (const [at, first, second] of [
    [0, 0, 0],
    [0.125, 0.25, 0],
    [0.5, 1, 0],
    [0.625, 1, 0.25],
    [1, 1, 1],
  ]) {
    const frame = timelineAt(source, at);
    expect(frame.layers[0].mask!.motion).toEqual({ ...left, progress: first, at });
    expect(frame.layers[3].mask!.motion).toEqual({ ...rise, progress: second, at });
    expect(timelinePosition(parseRecipe(JSON.parse(stringifyRecipe(frame))))).toBe(at);
    for (const i of [1, 2, 4]) expect(frame.layers[i]).toBe(source.layers[i]);
    frame.layers.forEach((layer, i) => expect(layer.settings).toBe(source.layers[i].settings));
  }
  expect(stringifyRecipe(source)).toBe(untouched);
  for (const at of [NaN, -0.1, 1.1]) expect(() => timelineAt(source, at)).toThrow();
  const muted = { ...source, mix: 0 };
  expect(canUseTimeline(muted)).toBe(false);
  expect(timelineAt(muted, 1)).toBe(muted);
  expect(canUseTimeline({ ...source, layers: source.layers.slice(1, 2) })).toBe(false);
  // A visible layer can fade up from zero. Its mask stays dormant until then.
  const dark = { ...source, layers: source.layers.slice(1, 3) };
  expect(canUseTimeline(dark)).toBe(true);
  expect(timelineTracks(dark)).toHaveLength(0);
  expect(() => setTrack(source, 1, left)).toThrow();
});

test('stagger distributes only moving masks and together brings them back to one full span', () => {
  const source = make();
  const third = setTrack(source, 4, { ...rise, y: 0.44 });
  const staggered = arrangeTracks(third, true);
  const timing = (recipe: ReturnType<typeof make>) =>
    timelineTracks(recipe).map(({ motion }) => [motion?.start, motion?.end]);
  expect(timing(staggered)).toEqual([
    [0, 0.5],
    [0.25, 0.75],
    [0.5, 1],
  ]);
  expect(timing(arrangeTracks(staggered, false))).toEqual([
    [0, 1],
    [0, 1],
    [0, 1],
  ]);
  expect(timing(source)).toEqual([
    [0, 0.5],
    [0.5, 1],
    [undefined, undefined],
  ]);
  const alone = setTrack(source, 3);
  expect(alone.layers[3].mask).not.toHaveProperty('motion');
  expect(alone.layers[3].mask!.color).toBe(source.layers[3].mask!.color);
  expect(arrangeTracks(alone, true)).toBe(alone);
  expect(arrangeTracks(source, true).layers[4]).toBe(source.layers[4]);
});

test('trim and slide hold the opposite edge or span and cannot collapse a track', () => {
  const mid = { ...left, start: 0.25, end: 0.75 };
  expect(trim(mid, 'slide', -0.6)).toEqual({ ...mid, start: 0, end: 0.5 });
  expect(trim(mid, 'slide', 0.7)).toEqual({ ...mid, start: 0.5, end: 1 });
  expect(trim(mid, 'start', -0.6)).toEqual({ ...mid, start: 0 });
  expect(trim(mid, 'end', 0.5)).toEqual({ ...mid, end: 1 });
  expect(trim(mid, 'start', 1)).toEqual({ ...mid, start: 0.74 });
  expect(trim(mid, 'end', -1)).toEqual({ ...mid, end: 0.26 });
});

test('every exported timeline phase matches an independent fresh render, including masks and later effects', async () => {
  const pixels = new ImageData(29, 19);
  for (let i = 0; i < pixels.data.length; i += 4)
    pixels.data.set([i % 233, (i + 92) % 241, (i + 20) % 253, 221], i);
  const source = make();
  const both = arrangeTracks(source, true);
  const session = new Session(pixels);
  try {
    const plan = timelinePlan(session, both);
    const recipes = PRESS_PHASES.map(plan.recipeAt);
    const kit = unzipSync(
      origamiArchive(Uint8Array.of(0), recipes, pixels.width, pixels.height, 3, 'timeline')
    );
    const checks = new Set<string>();
    for (const at of [...PRESS_PHASES].reverse()) {
      const file = 'Recipes/' + String(at).padStart(3, '0') + '.json';
      const loaded = parseRecipe(JSON.parse(strFromU8(kit[file])));
      expect(timelinePosition(loaded)).toEqual(at / 100);
      const preview = await plan.renderFrame(plan.recipeAt(at));
      const direct = new Session(pixels);
      try {
        const result = await direct.render(loaded.layers);
        const bytes = blend(pixels, result.data, loaded.mix).data;
        expect(preview.data).toEqual(bytes);
        checks.add(Buffer.from(bytes).toString('base64'));
      } finally {
        direct.close();
      }
    }
    expect(checks.size).toBe(PRESS_PHASES.length);
    expect((await plan.renderFrame(plan.recipeAt(0))).data).not.toEqual(
      (await plan.renderFrame(plan.recipeAt(100))).data
    );
  } finally {
    session.close();
  }
});

test('a held menu setting switches at the exact imported key, even between playback samples', () => {
  const at = 1 / 3;
  const doc = parseRecipe({
    version: 1,
    layers: [
      {
        effectId: 'orton',
        animation: {
          at: 0,
          tracks: [
            {
              setting: 'blendMode',
              keys: [
                { at: 0, value: 0 },
                { at, value: 2 },
              ],
            },
          ],
        },
      },
    ],
  });
  const session = new Session(new ImageData(2, 2));
  const plan = timelinePlan(session, doc);
  expect(plan.recipeAt(20).layers[0].settings.blendMode).toBe(0);
  expect(plan.recipeAt(at * 100).layers[0].settings.blendMode).toBe(2);
  session.close();
});

test('all playback samples are integer percentages and fractional imported keys resolve exactly', () => {
  for (const phase of PRESS_PHASES) expect(phasePercent(phase / 100)).toBe(phase);
  for (const at of [1 / 3, 0.29, 0.55, 0.672139]) {
    const doc = parseRecipe({
      version: 1,
      layers: [
        {
          effectId: 'invert',
          animation: { at, tracks: [{ setting: '$opacity', keys: [{ at, value: 0.5 }] }] },
        },
      ],
    });
    expect(positionAt(doc, phasePercent(at))).toBe(at);
  }
});

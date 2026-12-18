import { effectsConfig } from './effects';
import {
  OPACITY,
  parameters,
  putKey,
  recordChanges,
  sampleTrack,
  setKeyTrack,
  type KeyTrack,
} from './keyframes';
import { parseRecipe, stringifyRecipe } from './recipe';
import { canUseTimeline, hasTimelineMotion, timelineAt, timelinePosition } from './timeline';

const span = (setting: string, start: number, end: number): KeyTrack => ({
  setting,
  keys: [
    { at: 0, value: start },
    { at: 1, value: end },
  ],
});
const make = (effectId: string, tracks: unknown[], at = 0) =>
  parseRecipe({ version: 1, layers: [{ effectId, animation: { at, tracks } }] });
const track = span('value', -25, 75);

test('every catalog control and layer opacity survives forward and reverse sampling, serialization and import', () => {
  for (const id of Object.keys(effectsConfig)) {
    const params = parameters(id);
    const doc = make(
      id,
      params.map(p => span(p.id, p.min, p.max))
    );
    const untouched = stringifyRecipe(doc);
    for (const at of [1, 0.375, 0, 0.5]) {
      const frame = timelineAt(doc, at);
      expect(parseRecipe(JSON.parse(stringifyRecipe(frame)))).toEqual(frame);
      expect(timelinePosition(frame)).toBe(at);
      expect(frame.layers[0].opacity).toBe(Number(at.toFixed(2)));
      if (at === 0 || at === 1)
        for (const p of params.filter(p => p.id !== OPACITY))
          expect(frame.layers[0].settings[p.id]).toBe(at ? p.max : p.min);
    }
    expect(stringifyRecipe(doc)).toBe(untouched);
  }
});
test('values are absolute at every time, eased within bounds, and palettes switch only at keys', () => {
  const doc = make('contrast', [track], 0.25);
  expect(canUseTimeline(doc)).toBe(true);
  expect(hasTimelineMotion(doc)).toBe(true);
  expect(doc.layers[0].settings.value).toBe(0);
  const param = parameters('contrast')[0];
  expect(sampleTrack({ ...track, easing: 'smooth' }, param, 0.25)).toBe(-9.37);
  expect(sampleTrack({ ...track, easing: 'hold' }, param, 0.9)).toBe(-25);
  const changes = make('gradientMap', [span('midColor', 0xff0000, 0x0000ff)], 0.5);
  expect(changes.layers[0].settings.midColor).toBe(0x800080);
  expect(
    make('orderedDithering', [span('matrixSize', 2, 8)], 0.99).layers[0].settings.matrixSize
  ).toBe(2);
  expect(hasTimelineMotion(make('invert', [span(OPACITY, 1, 1)]))).toBe(false);
});
test('changing an animated field from the still editor records one key, then removal freezes it', () => {
  const layer = make('contrast', [track], 0.5).layers[0];
  const next = recordChanges(layer, { ...layer, settings: { value: 38 } });
  expect(next.animation?.tracks[0].keys.map(k => k.value)).toEqual([-25, 38, 75]);
  const adjusted = recordChanges(next, { ...next, settings: { value: 40 } });
  expect(adjusted.animation?.tracks[0].keys.map(k => k.value)).toEqual([-25, 40, 75]);
  const frozen = setKeyTrack(adjusted, 'value', undefined, 0.75);
  expect(frozen.animation).toBeUndefined();
  expect(frozen.settings.value).toBe(57.5);
  expect(layer.settings.value).toBe(25);
});
test('rejects duplicate, malformed and oversized animation data before rendering', () => {
  for (const invalid of [
    [],
    [track, track],
    [{ ...track, noise: 1 }],
    [{ ...track, easing: 'skip' }],
    [{ ...track, keys: [] }],
    [span('bogus', 0, 1)],
    [span('value', -500, 0)],
    [span(OPACITY, 0, 1.1)],
    [{ ...track, keys: track.keys.slice().reverse() }],
    [{ ...track, keys: [track.keys[0], track.keys[0]] }],
    [{ ...track, keys: [{ at: NaN, value: 0 }] }],
  ]) {
    expect(() => make('contrast', invalid)).toThrow();
  }
  expect(() => make('posterize', [span('levels', 3.1, 8)])).toThrow(/integer/);
  expect(() => make('orderedDithering', [span('matrixSize', 2, 6)])).toThrow(/Bayer/);
  const keys = Array.from({ length: 21 }, (_, i) => ({ at: i / 20, value: i }));
  expect(() => putKey({ ...track, keys }, { at: 0.021, value: 1 })).toThrow(/21 keys/);
  expect(() => make('contrast', [{ ...track, keys: [...keys, keys[0]] }])).toThrow(/21/);
  const dense = make('contrast', [{ ...track, keys }, span(OPACITY, 0, 1)]);
  const full = dense.layers[0];
  full.animation!.tracks[1].keys = keys.map(k => ({ ...k, value: k.at }));
  expect(() => parseRecipe({ ...dense, layers: Array(64).fill(full) })).toThrow(/Timeline is full/);
});

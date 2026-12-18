import { addSample } from '@/lib/mask';
import { prepareColorRange } from '@/lib/effects/maskSelection';
import { colorSuggestions } from './toneSamples';
import { coverageFor } from './brushPreview';
import { rasterMask } from '@/lib/effects/maskRaster';
import { blank, appendPoint, draft, position, revise, startStroke, withoutSample } from './brush';

test('pointer samples are bounded, keep the release point and paint only once', () => {
  const s = startStroke(blank, 'paint', 18, 0, 50, position(-1, 0.5));
  appendPoint(s, position(0.00001, 0.5), 1, false);
  appendPoint(s, position(2, 0.5), 1, false);
  appendPoint(s, position(0.99999, 0.5), 1, true);
  expect(s.points).toEqual([
    [0, 0.5],
    [1, 0.5],
    [0.99999, 0.5],
  ]);
  const marked = { ...blank, strokes: [s] };
  expect(rasterMask(marked, 101, 101)[5100]).toBe(128);
  expect(rasterMask({ ...marked, inverted: true }, 101, 101)[5100]).toBe(127);
});

test('paint reveals even after inverting a selection, erase hides, branching drops redo', () => {
  const first = startStroke(blank, 'paint', 20, 0, 100, [0.5, 0.5]);
  const masked = { inverted: true, strokes: [first] };
  const next = startStroke(masked, 'paint', 10, 0, 100, [0.5, 0.5]);
  const reveal = { ...masked, strokes: [first, next] };
  const redo = revise(revise(draft(masked), reveal), 'undo');
  expect(redo.current).toEqual(masked);
  expect(rasterMask(redo.current, 101, 101)[5100]).toBe(0);
  expect(rasterMask(revise(redo, 'redo').current, 101, 101)[5100]).toBe(255);
  const clear = startStroke(masked, 'erase', 20, 0, 100, [0.25, 0.5]);
  const changed = revise(redo, { ...masked, strokes: [first, clear] });
  expect(changed.future).toEqual([]);
  expect(rasterMask(changed.current, 101, 101)[5075]).toBe(0);
  expect(masked.strokes).toEqual([first]);
});

test('incremental coverage matches a fresh raster after every stroke, undo, branch and copy', () => {
  const read = coverageFor(21, 31);
  const a = startStroke(blank, 'paint', 70, 85, 65, [0.5, 0.5]);
  const b = startStroke(blank, 'erase', 20, 5, 50, [0.5, 0.5]);
  const c = startStroke(blank, 'paint', 40, 10, 28, [0.8, 0.7]);
  const initial = read([a]);
  for (const strokes of [[a, b], [a, b, c], [a], [a, c], [b, c], [c], [], [a, b]]) {
    expect(read(strokes)).toEqual(rasterMask({ inverted: false, strokes }, 21, 31));
  }
  expect(initial).toEqual(rasterMask({ inverted: false, strokes: [a] }, 21, 31));
});

test('erase before the first mark starts full without consuming undo', () => {
  const full = revise(draft(blank), { start: 'erase' });
  expect(full.past).toHaveLength(0);
  const erase = startStroke(full.current, 'erase', 15, 50, 100, [0.5, 0.5]);
  const painted = revise(full, { ...full.current, strokes: [erase] });
  const undo = revise(revise(painted, { start: 'paint' }), 'undo');
  expect(undo.current).toEqual(full.current);
  expect(revise(undo, { start: 'paint' }).current).toEqual(blank);
  expect(revise(undo, 'redo').current).toEqual(painted.current);
});

test('replacing the final color preserves motion through an empty draft and tool switches', () => {
  const motion = { x: 0.2, y: -0.1, scale: 1.5, progress: 0.35 };
  const original = addSample({ ...blank, motion }, [200, 0, 0], false);
  const empty = revise(draft(original), withoutSample(original, 0));
  expect(empty.current).toEqual({ ...blank, motion });
  const erase = revise(empty, { start: 'erase' });
  expect(erase.current).toEqual({ ...blank, inverted: true, motion });
  const paint = revise(erase, { start: 'paint' });
  expect(addSample(paint.current, [1, 2, 3], false).motion).toEqual(motion);
  expect(revise(paint, 'undo').current).toEqual(original);
});

test('a single range adjustment undoes as one edit and keeps preceding swatches', () => {
  const picked = addSample(blank, [11, 44, 72], false);
  const tuned = (tolerance: number) => ({ ...picked, color: { ...picked.color!, tolerance } });
  const begin = revise(draft(picked), tuned(0.4));
  const end = revise(begin, { adjust: tuned(0.9) });
  const undo = revise(end, 'undo');
  expect(undo.current).toBe(picked);
  expect(revise(undo, 'redo').current).toEqual(tuned(0.9));
});

test('suggested colors ignore transparent pixels and never repeat a flat color', () => {
  const data = Uint8ClampedArray.of(
    255,
    255,
    255,
    0,
    40,
    50,
    60,
    180,
    40,
    50,
    60,
    255,
    1,
    2,
    3,
    255
  );
  expect(colorSuggestions({ data, width: 4, height: 1 })).toEqual([
    [1, 2, 3],
    [40, 50, 60],
  ]);
  expect(colorSuggestions({ data: data.slice(0, 4), width: 1, height: 1 })).toEqual([]);
});

test('the cached color pass plus protected strokes agrees with export after changing thresholds and undoing', () => {
  const width = 13,
    height = 9;
  const before = Uint8ClampedArray.from(
    { length: width * height * 4 },
    (_, i) => (Math.floor(i / 4) % width < 6 ? [180, 40, 20, 255] : [10, 160, 200, 255])[i % 4]
  );
  const picked = addSample(blank, [185, 40, 22], false);
  const range = prepareColorRange(picked.color!.samples, width, height, before);
  const a = startStroke(picked, 'erase', 90, 0, 99, [0.39, 0.5], 70);
  const b = startStroke(picked, 'paint', 95, 10, 90, [0.61, 0.5], 85);
  for (const tolerance of [0.05, 0.5, 1]) {
    const color = { ...picked.color!, tolerance };
    const render = coverageFor(width, height, before, range(tolerance, color.softness));
    for (const strokes of [[], [a], [a, b], [a], [], [b]]) {
      expect(render(strokes)).toEqual(
        rasterMask({ ...picked, color, strokes }, width, height, before)
      );
    }
  }
});

test('a visible strip on the right is not skipped when the sample stride divides the width', () => {
  const width = 1024,
    height = 1024;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 769; i < width; i++)
    for (let y = 0; y < height; y++) {
      const offset = (y * width + i) * 4;
      data[offset] = 255;
      data[offset + 3] = 255;
    }
  expect(colorSuggestions({ data, width, height })).toEqual([[255, 0, 0]]);
});

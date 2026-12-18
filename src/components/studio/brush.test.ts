import { coverageFor } from './brushPreview';
import { rasterMask } from '@/lib/effects/maskRaster';
import { blank, appendPoint, draft, position, revise, startStroke } from './brush';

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

import type { BrushStroke } from '../../mask';
import { applyStroke, invertCoverage, rasterMask } from '../maskRaster';

const tap: BrushStroke = {
  mode: 'paint',
  radius: 4 / 21,
  softness: 0,
  opacity: 1,
  points: [[0.5, 0.5]],
};
function draw(strokes: BrushStroke[], inverted = false, width = 41, height = 21) {
  return rasterMask({ strokes, inverted }, width, height);
}

test('a tap is round on a wide image with a selectable feather and antialiased perimeter', () => {
  const center = 10 * 41 + 20;
  const sharp = draw([tap]);
  expect([...sharp.slice(center, center + 6)]).toEqual([255, 255, 255, 255, 128, 0]);
  const soft = draw([{ ...tap, softness: 1 }]);
  expect([...soft.slice(center, center + 6)]).toEqual([255, 215, 128, 40, 0, 0]);
  for (let d = 0; d < 6; d++) {
    expect(soft[center + d]).toBe(soft[center + d * 41]);
    expect(sharp[center - d]).toBe(sharp[center - d * 41]);
  }
});

test('a continuous path has rounded caps and does not darken at repeated points or turns', () => {
  const pass: BrushStroke = {
    ...tap,
    opacity: 0.5,
    points: [
      [0.1, 0.5],
      [0.9, 0.5],
    ],
  };
  const [a, b] = pass.points;
  const pixels = draw([pass]);
  expect(draw([{ ...pass, points: [a, a, b, b, a, b] }])).toEqual(pixels);
  expect([...pixels.slice(10 * 41 + 4, 10 * 41 + 37)]).toEqual(Array(33).fill(128));
  expect(pixels[10 * 41 + 1]).toBe(128);
  expect(pixels[7 * 41 + 1]).toBeLessThan(128);
  expect(draw([{ ...tap, points: [...tap.points, ...tap.points] }])).toEqual(draw([tap]));
});

test('each later paint or erase operates on the last result. Inversion happens after the last stroke', () => {
  const paint = { ...tap, opacity: 0.5 };
  const erase: BrushStroke = { ...paint, mode: 'erase' };
  const center = 10 * 41 + 20;
  const coverage = draw([]);
  const steps = [erase, paint, paint, erase];
  const results = steps.map(stroke => {
    applyStroke(coverage, stroke, 41, 21);
    return coverage[center];
  });
  expect(results).toEqual([0, 128, 192, 96]);
  expect(coverage).toEqual(draw(steps));
  expect(draw(steps, true)).toEqual(coverage.map(c => 255 - c));
  expect(draw([], true).every(c => c === 255)).toBe(true);
});

test('live and committed inverted strokes keep half-byte rounding identical', () => {
  const coverage = draw([]);
  const half = { ...tap, opacity: 0.5 };
  applyStroke(coverage, half, 41, 21);
  invertCoverage(coverage);
  expect(coverage[10 * 41 + 20]).toBe(127);
  expect(coverage).toEqual(draw([half], true));
});

test('soft strokes scale with the image and clip across all four boundaries', () => {
  const stroke: BrushStroke = {
    ...tap,
    softness: 1,
    points: [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ],
  };
  const small = draw([stroke]);
  const large = draw([stroke], false, 123, 63);
  const matched = small.map((_, i) => large[(Math.floor(i / 41) * 3 + 1) * 123 + (i % 41) * 3 + 1]);
  expect(matched).toEqual(small);
  for (const at of [0, 40, 20 * 41, 21 * 41 - 1]) expect(small[at]).toBeGreaterThan(200);
});

test.each([
  { shape: 'crossings', softness: 0, r: 7 },
  { shape: 'crossings', softness: 0.4, r: 7 },
  { shape: 'crossings', softness: 1, r: 7 },
  { shape: 'crowded taps', softness: 1, r: 38 },
  { shape: 'parallel swipes', softness: 1, r: 38 },
])('tile clipping matches exact $shape at softness $softness', ({ shape, softness, r }) => {
  const width = 113;
  const height = 79;
  const points: BrushStroke['points'] = Array.from({ length: 35 }, (_, i) => {
    if (shape === 'crowded taps') return [0.5 + (i % 9) * 0.00001, 0.5 + (i % 7) * 0.00001];
    if (shape === 'parallel swipes') return [i % 2, 0.5 + i * 0.00001];
    return [((i * 47) % 71) / 71, ((i * i * 2) % 43) / 43];
  });
  const actual = draw([{ ...tap, points, radius: r / height, softness }], false, width, height);
  // Independent reference checks all segments at each pixel, with no spatial pruning.
  const edges = points.slice(1).map(([x, y], i) => {
    const [a, b] = points[i];
    const dx = (x - a) * width,
      dy = (y - b) * height;
    const length = Math.hypot(dx, dy);
    return { x0: a * width, y0: b * height, u: dx / length, v: dy / length, length };
  });
  const expected = actual.map((_, i) => {
    const x = (i % width) + 0.5;
    const y = Math.floor(i / width) + 0.5;
    let d = Infinity;
    for (const { x0, y0, u, v, length } of edges) {
      const s = Math.min(length, Math.max(0, (x - x0) * u + (y - y0) * v));
      d = Math.min(d, Math.hypot(x - x0 - u * s, y - y0 - v * s));
    }
    const t = Math.max(0, Math.min(1, softness ? (r - d) / (r * softness) : r + 0.5 - d));
    return 255 * t * t * (3 - 2 * t);
  });
  expect(actual).toEqual(expected);
});

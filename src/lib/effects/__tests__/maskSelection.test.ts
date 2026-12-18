import type { BrushMask, BrushStroke, ColorRange, RGB } from '../../mask';
import { PrefixRenderCache } from '../../performance/LayerPipeline';
import { renderStackInto } from '../renderStack';
import { prepareColorRange } from '../maskSelection';
import { applyStroke, colorCoverage, moveCoverage, rasterMask, sampleColor } from '../maskRaster';

const red: RGB = [255, 0, 0];
const blue: RGB = [0, 30, 200];
const exact: ColorRange = { samples: [red], tolerance: 0, softness: 1 };
const opaque = (colors: RGB[]) => new Uint8ClampedArray(colors.flatMap(rgb => [...rgb, 255]));
const stripe: BrushStroke = {
  mode: 'paint',
  radius: 0.2,
  softness: 0,
  opacity: 1,
  edge: 0.65,
  points: [
    [0.2, 0.5],
    [0.8, 0.5],
  ],
};
const pan = { x: 0.25, y: 0, scale: 1, progress: 1 };

test('color picks the pixel under the pointer, including the last row and column', () => {
  const frame = opaque([red, blue, [30, 70, 123], [125, 9, 200]]);
  expect(sampleColor(frame, 2, 2, 0, 0)).toEqual(red);
  expect(sampleColor(frame, 2, 2, 0.5, 0.49)).toEqual(blue);
  expect(sampleColor(frame, 2, 2, 0, 1)).toEqual([30, 70, 123]);
  expect(sampleColor(frame, 2, 2, 1, 1)).toEqual([125, 9, 200]);
});

test('exact match excludes hidden color and one-byte differences, and selects both samples', () => {
  const input = opaque([red, [254, 0, 0], blue, red, red]);
  input[15] = 0;
  input[19] = 43;
  expect([...colorCoverage({ ...exact, samples: [red, blue] }, 5, 1, input)]).toEqual([
    255, 0, 255, 0, 255,
  ]);
  expect(() => rasterMask({ inverted: false, color: exact, strokes: [] }, 5, 1)).toThrow(/pixels/);
  expect(() => applyStroke(new Uint8ClampedArray(5), stripe, 5, 1)).toThrow(/pixels/);
});

test('color range has a solid center, soft transition and unaffected far colors', () => {
  const values = [110, 120, 130, 140, 150, 160, 170, 180, 190];
  const source = opaque(values.map(v => [v, v, v]));
  const one: ColorRange = { samples: [[110, 110, 110]], softness: 0.9, tolerance: 0.4 };
  const two: ColorRange = { ...one, samples: [[150, 150, 150]] };
  const a = colorCoverage(one, 9, 1, source);
  const b = colorCoverage(two, 9, 1, source);
  expect(a[0]).toBe(255);
  expect(a[1]).toBeLessThan(a[0]);
  expect(a[2]).toBeLessThan(a[1]);
  expect(a[3]).toBeLessThan(a[2]);
  expect(a[3]).toBeGreaterThan(0);
  expect(a[8]).toBe(0);
  const combined = colorCoverage(
    { ...one, samples: [...one.samples, ...two.samples] },
    9,
    1,
    source
  );
  expect(combined).toEqual(a.map((v, i) => Math.max(v, b[i])));
  expect(
    colorCoverage({ ...one, softness: 0 }, 9, 1, source).every(n => n === 255 || n === 0)
  ).toBe(true);
});

test('edge protection stays connected to the first point and cannot detour outside the brush', () => {
  const width = 37,
    height = 15;
  const source = opaque(Array(width * height).fill(red));
  // The red areas connect above and below the brush. No route exists inside it.
  for (let y = 3; y <= 11; y++) source.set(blue, 4 * (18 + width * y));
  const base = 7 * width;
  const paint = new Uint8ClampedArray(width * height);
  paint[base + 9] = 255;
  applyStroke(paint, stripe, width, height, source);
  expect(paint[base + 17]).toBe(255);
  expect(paint[base + 18]).toBe(0);
  expect(paint[base + 25]).toBe(0);
  const unprotected = new Uint8ClampedArray(width * height);
  applyStroke(unprotected, { ...stripe, edge: 0 }, width, height, source);
  expect(unprotected[base + 25]).toBe(255);
  const erase = { ...stripe, mode: 'erase' as const, points: [...stripe.points].reverse() };
  applyStroke(unprotected, erase, width, height, source);
  expect(unprotected[base + 25]).toBe(0);
  expect(unprotected[base + 18]).toBe(255);
  expect(unprotected[base + 17]).toBe(255);
});

test('edge brush blocks transparent gaps, drift across a ramp and disconnected diagonal pixels', () => {
  const width = 37,
    height = 15;
  const sample = (x: number, y: number) => y * width + x;
  const source = opaque(Array(width * height).fill(red));
  const draw = () =>
    rasterMask({ inverted: false, strokes: [{ ...stripe, edge: 1 }] }, width, height, source);
  for (let y = 0; y < height; y++) source[4 * sample(12, y) + 3] = 0;
  expect(draw()[sample(13, 7)]).toBe(0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = x * 4;
      source.set([v, v, v, 255], 4 * sample(x, y));
    }
  const ramp = draw();
  expect(ramp[sample(10, 7)]).toBe(255);
  expect(ramp[sample(25, 7)]).toBe(0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      source.set((x + y) % 2 === 0 ? red : blue, 4 * sample(x, y));
    }
  const checker = draw();
  expect(checker[sample(7, 7)]).toBe(255);
  expect(checker[sample(8, 8)]).toBe(0);
});

test('uniform pixels preserve the exact brush geometry, strength and rounding', () => {
  const width = 127,
    height = 81;
  const source = opaque(Array(width * height).fill(blue));
  const input = source.slice();
  for (const points of [
    stripe.points,
    [
      [0, 0],
      [0.8, 0.5],
      [0.4, 0.3],
      [1, 1],
    ],
    [[1, 0]],
  ] as BrushStroke['points'][]) {
    const values = Uint8ClampedArray.from({ length: width * height }, (_, i) => i % 256);
    const plain = values.slice();
    const brush = { ...stripe, points, softness: 0.78, opacity: 0.37 };
    applyStroke(values, brush, width, height, source);
    applyStroke(plain, { ...brush, edge: undefined }, width, height);
    expect(values).toEqual(plain);
  }
  expect(source).toEqual(input);
});

test('a fractional shift uses zero outside the image and never wraps a row', () => {
  const mask = new Uint8ClampedArray([255, 0, 0, 155, 0, 0, 0, 0]);
  const middle = moveCoverage(mask, 4, 2, { ...pan, progress: 0.5 });
  expect([...middle]).toEqual([128, 128, 0, 78, 0, 0, 0, 0]);
  expect([...moveCoverage(mask, 4, 2, pan)]).toEqual([0, 255, 0, 0, 0, 0, 0, 0]);
  expect([...moveCoverage(mask, 4, 2, { ...pan, x: -0.25 })]).toEqual([0, 0, 155, 0, 0, 0, 0, 0]);
  expect([...moveCoverage(mask, 4, 2, { ...pan, y: 0.5 })]).toEqual([0, 0, 0, 0, 0, 255, 0, 0]);
  expect([...moveCoverage(mask, 4, 2, { ...pan, x: 0, y: -0.25 })]).toEqual([
    128, 0, 0, 78, 0, 0, 0, 0,
  ]);
  expect(moveCoverage(mask, 4, 2, { ...pan, progress: 0 })).toEqual(mask);
  expect([...mask]).toEqual([255, 0, 0, 155, 0, 0, 0, 0]);
});

test('scale at half progress is centered on the image, including odd sizes', () => {
  const mask = new Uint8ClampedArray(25);
  mask[12] = 255;
  const enlarged = moveCoverage(mask, 5, 5, { x: 0, y: 0, scale: 3, progress: 0.5 });
  expect([...enlarged.slice(10, 15)]).toEqual([0, 128, 255, 128, 0]);
  expect(enlarged[6]).toBe(64);
  expect([
    ...moveCoverage(new Uint8ClampedArray([250, 250]), 2, 1, { ...pan, x: 0, scale: 0.25 }),
  ]).toEqual([0, 0]);
});

test('sampling, strokes, travel and inversion happen in that order', () => {
  const input = opaque([blue, red, red, blue, blue, blue, blue, blue]);
  const dab: BrushStroke = {
    mode: 'erase',
    points: [[1.5 / 8, 0.5]],
    radius: 0.5,
    opacity: 1,
    softness: 0,
  };
  const add = { ...dab, mode: 'paint' as const, points: [[4.5 / 8, 0.5]] as BrushStroke['points'] };
  const mask: BrushMask = { inverted: true, color: exact, motion: pan, strokes: [dab, add] };
  expect([...rasterMask(mask, 8, 1, input)]).toEqual([255, 255, 255, 255, 0, 255, 0, 255]);
});

test('the color key samples pre-layer pixels and all selection changes invalidate the cached suffix', async () => {
  const cache = new PrefixRenderCache();
  const source = opaque([
    [0, 255, 255],
    [0, 0, 255],
    [0, 255, 255],
    [0, 0, 255],
  ]);
  const invert = { effectId: 'invert', settings: {} };
  async function render(color: ColorRange, x: number) {
    const image = { width: 4, height: 1, data: source.slice() };
    const mask = { inverted: false, strokes: [], color, motion: { ...pan, x } };
    const count = await renderStackInto(image, [invert, { ...invert, mask }], cache);
    return { count, pixels: image.data };
  }
  const yellow: RGB = [255, 255, 0];
  expect(await render(exact, 0)).toEqual({
    count: 2,
    pixels: opaque([[0, 255, 255], yellow, [0, 255, 255], yellow]),
  });
  expect((await render(exact, 0)).count).toBe(0);
  expect(await render(exact, 0.25)).toEqual({
    count: 1,
    pixels: opaque([red, [0, 0, 255], red, [0, 0, 255]]),
  });
  expect(await render({ ...exact, samples: [yellow] }, 0)).toEqual({
    count: 1,
    pixels: opaque([red, [0, 0, 255], red, [0, 0, 255]]),
  });
});

test('cached preview distances match the full-size path at every control extreme', () => {
  const width = 37,
    height = 23;
  const pixels = Uint8ClampedArray.from(
    { length: width * height * 4 },
    (_, i) => (i * 97 + (i >>> 5)) % 256
  );
  const samples = Array.from({ length: 8 }, (_, i) =>
    sampleColor(pixels, width, height, i / 7, 0.38)
  );
  const preview = prepareColorRange(samples, width, height, pixels);
  for (const tolerance of [0, 0.08, 0.24, 0.5, 1]) {
    for (const softness of [0, 0.35, 1]) {
      expect(preview(tolerance, softness)).toEqual(
        colorCoverage({ samples, tolerance, softness }, width, height, pixels)
      );
    }
  }
});

test('a stroke seeded on a boundary only changes the side under the initial pixel', () => {
  const w = 12,
    h = 9;
  const source = opaque(Array.from({ length: w * h }, (_, i) => (i % w < 6 ? red : blue)));
  const stroke: BrushStroke = {
    ...stripe,
    radius: 0.4,
    points: [
      [0.5, 0.5],
      [0, 0.5],
    ],
  };
  const selected = new Uint8ClampedArray(w * h);
  applyStroke(selected, stroke, w, h, source);
  expect(selected[4 * w + 5]).toBe(0);
  expect(selected[4 * w + 6]).toBe(255);
  const baseline = selected.slice();
  source[4 * (w * 4 + 6) + 3] = 0;
  applyStroke(selected, { ...stroke, mode: 'erase' }, w, h, source);
  expect(selected).toEqual(baseline);
  applyStroke(selected, { ...stroke, points: [[1, 1]] }, w, h, source);
  expect(selected.at(-1)).toBe(255);
});

test('a single pixel can move through either edge without copying stale samples', () => {
  const source = new Uint8ClampedArray([200]);
  expect(moveCoverage(source, 1, 1, { ...pan, x: -0.5, y: 0.5 })[0]).toBe(50);
  expect(moveCoverage(source, 1, 1, { ...pan, x: 1 })[0]).toBe(0);
});

import { zlibSync } from 'fflate';
import { type BrushMask, type GradientMask, hasSelection } from '../../mask';
import { parseLayer, parseRecipe, stringifyRecipe } from '../../recipe';
import { PrefixRenderCache } from '../../performance/LayerPipeline';
import { renderStackInto } from '../renderStack';
import { rasterMask } from '../maskRaster';

const linear: GradientMask = { kind: 'linear', x: 0.5, y: 0.5, radius: 1, angle: 0, feather: 0 };
const base: BrushMask = { inverted: false, strokes: [] };
const luma = { low: 0.4, high: 0.6, feather: 0.4 };
const gray = (...bytes: number[]) => new Uint8ClampedArray(bytes.flatMap(n => [n, n, n, 255]));

test('luminosity uses input pixels, excludes transparent samples and feathers outside the closed range', () => {
  const mask = { ...base, luma };
  const data = gray(0, 51, 102, 127, 153, 204, 255, 127);
  data[31] = 0;
  const result = rasterMask(mask, 8, 1, data);
  expect([0, 2, 3, 4, 6, 7].map(i => result[i])).toEqual([0, 255, 255, 255, 0, 0]);
  for (const i of [1, 5]) expect(Math.abs(result[i] - 127.5)).toBe(0.5);
  const exact = { ...base, luma: { low: 1, high: 1, feather: 0 } };
  expect([...rasterMask(exact, 2, 1, gray(254, 255))]).toEqual([0, 255]);
  expect(() => rasterMask(mask, 2, 1)).toThrow();
  const color = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  expect([...rasterMask({ ...mask, luma: { ...luma, feather: 0 } }, 3, 1, color)]).toEqual([
    0, 255, 0,
  ]);
});

test('a centered linear gradient respects its direction and pixel centers at every size', () => {
  const mask = { ...base, gradient: linear };
  expect([...rasterMask(mask, 5, 1)]).toEqual([0, 0, 128, 255, 255]);
  expect([...rasterMask({ ...mask, gradient: { ...linear, angle: -90 } }, 1, 5)]).toEqual([
    255, 255, 128, 0, 0,
  ]);
  const large = rasterMask(mask, 15, 3);
  expect([1, 4, 7, 10, 13].map(i => large[15 + i])).toEqual([0, 0, 128, 255, 255]);
  const soft = rasterMask({ ...mask, gradient: { ...linear, feather: 1 } }, 5, 2);
  expect([...soft.slice(0, 5)]).toEqual([0, 40, 128, 215, 255]);
});

test('round focus masks stay circular in a wide photo, bands remain parallel and inversion protects the center', () => {
  const gradient: GradientMask = { ...linear, kind: 'radial', radius: 2 / 5, feather: 1 };
  const circle = rasterMask({ ...base, gradient }, 9, 5);
  expect([...circle.slice(18, 27)]).toEqual([0, 0, 0, 128, 255, 128, 0, 0, 0]);
  expect([4, 13, 22, 31, 40].map(i => circle[i])).toEqual([0, 128, 255, 128, 0]);
  const band = rasterMask(
    { ...base, inverted: true, gradient: { ...gradient, kind: 'band' } },
    9,
    5
  );
  for (const y of [0, 1, 2, 3, 4])
    expect([...band.slice(9 * y, 9 * y + 9)]).toEqual([255, 255, 255, 127, 0, 127, 255, 255, 255]);
});

test('the subject and color union is restricted by both ranges, then refined by brush and inverted last', () => {
  const subject = {
    label: 'sky',
    width: 5,
    height: 1,
    alpha: Buffer.from(zlibSync(Uint8Array.of(255, 0, 0, 255, 0))).toString('base64'),
  };
  const data = gray(150, 120, 140, 160, 120);
  const mask: BrushMask = {
    ...base,
    strokes: [],
    subject,
    color: { samples: [[120, 120, 120]], tolerance: 0, softness: 0 },
    luma: { low: 0.4, high: 0.6, feather: 0 },
    gradient: linear,
  };
  expect([...rasterMask(mask, 5, 1, data)]).toEqual([0, 0, 0, 0, 255]);
  mask.strokes.push({ mode: 'paint', radius: 0.5, softness: 0, opacity: 1, points: [[0.1, 0.5]] });
  expect([...rasterMask({ ...mask, inverted: true }, 5, 1, data)]).toEqual([0, 255, 255, 255, 0]);
});

test('gradient and tonal edits survive recipe sharing. Malformed ranges cannot reach rendering', () => {
  const mask = { ...base, gradient: linear, luma };
  const doc = parseRecipe({ version: 1, layers: [{ effectId: 'invert', mask }] });
  expect(parseRecipe(JSON.parse(stringifyRecipe(doc))).layers[0].mask).toEqual(mask);
  expect(hasSelection({ ...base, gradient: linear })).toBe(true);
  expect(hasSelection({ ...base, luma })).toBe(true);
  for (const bad of [{ low: -1 }, { high: 1.1 }, { low: 0.8 }, { feather: NaN }, { x: 0 }])
    expect(() =>
      parseLayer({ effectId: 'invert', mask: { ...base, luma: { ...luma, ...bad } } })
    ).toThrow();
  for (const bad of [
    { x: -1 },
    { y: 1.01 },
    { angle: 181 },
    { radius: 1.51 },
    { radius: 0 },
    { kind: 'other' },
    { feather: Infinity },
    { radius: '1' },
    { unknown: true },
  ])
    expect(() =>
      parseLayer({ effectId: 'invert', mask: { ...base, gradient: { ...linear, ...bad } } })
    ).toThrow();
});

test('gradient and luminosity alone both activate a layer. A changed range invalidates cached pixels', async () => {
  const cache = new PrefixRenderCache();
  const render = async (mask: BrushMask) => {
    const image = { width: 3, height: 1, data: gray(5, 110, 240) };
    await renderStackInto(image, [{ effectId: 'invert', settings: {}, mask }], cache);
    return image.data;
  };
  expect(await render({ ...base, luma: { ...luma, feather: 0 } })).toEqual(gray(5, 145, 240));
  expect(await render({ ...base, luma: { low: 0.8, high: 1, feather: 0 } })).toEqual(
    gray(5, 110, 15)
  );
  expect(await render({ ...base, gradient: linear })).toEqual(gray(5, 128, 15));
  expect(await render({ ...base, gradient: { ...linear, angle: 180 } })).toEqual(
    gray(250, 128, 240)
  );
});

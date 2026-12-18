import { zlibSync } from 'fflate';
import { parseSubject, subjectCoverage, unionCoverage } from './subject';
import { exceedsMaskBudget, maskUsage, MAX_MASK_POINTS } from './mask';
import { parseLayer, parseRecipe, stringifyRecipe } from './recipe';
import { rasterMask } from './effects/maskRaster';
import { renderStackInto } from './effects/renderStack';
import { PrefixRenderCache } from './performance/LayerPipeline';

const encode = (pixels: number[]) =>
  Buffer.from(zlibSync(Uint8Array.from(pixels))).toString('base64');
const subject = { label: 'sky', width: 2, height: 1, alpha: encode([255, 0]) };
const mask = { inverted: false, strokes: [], subject };
const recipe = { version: 1, layers: [{ effectId: 'invert', mask }] };

test('portable shape works without inference at native and enlarged sizes, including inversion', () => {
  const copy = parseRecipe(JSON.parse(stringifyRecipe(parseRecipe(recipe))));
  const saved = copy.layers[0].mask!;
  expect(saved.subject).toEqual(subject);
  expect([...rasterMask(saved, 2, 1)]).toEqual([255, 0]);
  expect([...rasterMask({ ...saved, inverted: true }, 4, 1)]).toEqual([0, 64, 191, 255]);
  expect([
    ...rasterMask({ ...saved, motion: { x: 0.5, y: 0, scale: 1, progress: 1 } }, 2, 1),
  ]).toEqual([0, 255]);
  expect(maskUsage(copy.layers).subjectBytes).toBe(subject.alpha.length);
  expect(
    exceedsMaskBudget({ points: MAX_MASK_POINTS, subjectBytes: subject.alpha.length, strokes: 0 })
  ).toBe(true);
});

test('a shape-only layer changes its own pixels even with no painted stroke', async () => {
  const { layers } = parseRecipe(recipe);
  const frame = {
    width: 2,
    height: 1,
    data: Uint8ClampedArray.of(8, 50, 200, 255, 47, 65, 93, 255),
  };
  await renderStackInto(frame, layers, new PrefixRenderCache());
  expect([...frame.data]).toEqual([247, 205, 55, 255, 47, 65, 93, 255]);
});

test('feather preserves the count of pixels, unions picks and leaves the original shape intact', () => {
  const raw = subjectCoverage(subject, 2, 1);
  const soft = subjectCoverage({ ...subject, feather: 1 }, 2, 1);
  expect(soft[0]).toBeLessThan(255);
  expect(soft[1]).toBeGreaterThan(0);
  expect(soft[0] + soft[1]).toBe(255);
  expect([...unionCoverage(Uint8ClampedArray.of(100, 230), raw)!]).toEqual([255, 230]);
  expect([...raw]).toEqual([255, 0]);
  const picked = {
    ...mask,
    color: { samples: [[47, 65, 93] as [number, number, number]], tolerance: 0, softness: 0 },
  };
  expect([
    ...rasterMask(picked, 2, 1, Uint8ClampedArray.of(8, 50, 200, 255, 47, 65, 93, 255)),
  ]).toEqual([255, 255]);
});

test('rejects invalid dimensions, excess data, broken integrity and malformed subject shapes', () => {
  const corrupt = Buffer.from(subject.alpha, 'base64');
  corrupt[corrupt.length - 1] ^= 1;
  for (const value of [
    null,
    1,
    { ...subject, label: '  ' },
    { ...subject, width: 769 },
    { ...subject, width: 2.5 },
    { ...subject, height: 0 },
    { ...subject, width: 1 },
    { ...subject, width: 4 },
    { ...subject, alpha: '-' },
    { ...subject, alpha: 'Z'.repeat(24577) },
    { ...subject, alpha: corrupt.toString('base64') },
    { ...subject, feather: 17 },
    { ...subject, feather: -1 },
    { ...subject, url: 'file' },
  ]) {
    expect(() => parseSubject(value)).toThrow(/subject/i);
  }
});

test('timing metadata round-trips without changing local progress, rejecting invalid windows', () => {
  const path = { x: 1, y: 0, scale: 1, progress: 0.6, start: 0.2, end: 0.7, at: 0.5 };
  const layer = (patch: object) => ({
    effectId: 'invert',
    mask: { ...mask, motion: { ...path, ...patch } },
  });
  expect(parseLayer(layer({})).mask?.motion).toEqual(path);
  for (const patch of [
    { start: 0.7 },
    { start: 0.9 },
    { end: 0 },
    { at: 1.1 },
    { at: null },
    { end: NaN },
  ])
    expect(() => parseLayer(layer(patch))).toThrow();
});

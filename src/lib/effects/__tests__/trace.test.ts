import { traceEdge, traceLayers, pixelHex } from '../trace';
import { parseRecipe, MAX_LAYERS } from '../../recipe';
import { renderFullFrame } from '../../export/fullFrame';
import { LOOKS } from '../../looks/looks';

const sample = () => ({
  width: 32,
  height: 24,
  data: Uint8ClampedArray.from({ length: 32 * 24 * 4 }, (_, i) => (i % 4 === 3 ? 255 : i % 256)),
});
test('every trace step is the actual image through that layer, including opacity, hidden layers and master mix', async () => {
  const recipe = parseRecipe({
    version: 1,
    layers: [
      { effectId: 'invert', opacity: 0.4 },
      { effectId: 'brightness', visible: false },
      { effectId: 'hue', opacity: 0 },
      { effectId: 'contrast', settings: { value: 50 } },
    ],
    mix: 0.3,
  });
  const source = sample();
  const frames = await traceLayers(source, recipe);
  expect(frames).toHaveLength(6);
  expect(frames[1]).toBe(frames[2]);
  expect(frames[2]).toBe(frames[3]);
  expect(pixelHex(source, 0, 0)).toBe('#000102');
  for (let i = 0; i < frames.length; i++) {
    const expected = sample();
    await renderFullFrame(
      expected,
      i === frames.length - 1 ? recipe : { ...recipe, mix: 1, layers: recipe.layers.slice(0, i) }
    );
    expect(Buffer.from(frames[i].data).equals(Buffer.from(expected.data))).toBe(true);
  }
});
test('all built-in looks finish at the same pixels as an export', async () => {
  for (const look of LOOKS) {
    const recipe = parseRecipe({ version: 1, layers: look.layers });
    const frames = await traceLayers(sample(), recipe);
    const expected = sample();
    await renderFullFrame(expected, recipe);
    expect(Buffer.from(frames[frames.length - 1].data).equals(Buffer.from(expected.data))).toBe(
      true
    );
  }
});
test('keeps transparency visible in the color code and bounds coordinates and memory', () => {
  const input = sample();
  input.data[3] = 80;
  expect(pixelHex(input, 0, 0)).toBe('#00010250');
  expect(() => pixelHex(input, 32, 0)).toThrow();
  expect(() => pixelHex(input, 0, -1)).toThrow();
  for (let n = 0; n <= MAX_LAYERS; n++) {
    const size = traceEdge(
      parseRecipe({ version: 1, layers: Array(n).fill({ effectId: 'invert' }) })
    );
    expect(size * size * 4 * (n + 2)).toBeLessThanOrEqual(48 * 1024 * 1024);
  }
});

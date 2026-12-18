import { buildSpecs } from '../renderStack';
import { applyLayer } from '../../performance/LayerPipeline';

async function grayscale(effectId: string, settings: Record<string, number>, ramp = false) {
  const [spec] = await buildSpecs([{ effectId, settings }]);
  const data = Uint8ClampedArray.from({ length: 64 * 64 * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : ramp ? Math.round((((i >> 2) % 64) * 255) / 63) : 128
  );
  applyLayer({ width: 64, height: 64, data }, spec);
  return data;
}

test('increasing brightness monotonically lifts midgray with a neutral center', async () => {
  const values = await Promise.all(
    [-100, -25.5, 0, 25.5, 100].map(async value => {
      const data = await grayscale('brightness', { value });
      expect([...data.slice(0, 4)]).toEqual([data[0], data[0], data[0], 255]);
      return data[0];
    })
  );
  expect(values[2]).toBe(128);
  expect(values[0]).toBeLessThanOrEqual(values[1]);
  expect(values[1]).toBeLessThan(values[2]);
  expect(values[2]).toBeLessThan(values[3]);
  expect(values[3]).toBeLessThanOrEqual(values[4]);
});

test('ordered monochrome screen has two colors and threshold controls ink coverage', async () => {
  const counts = async (threshold: number) => {
    const data = await grayscale(
      'advancedDithering',
      { algorithm: 2, palette: 0, threshold, patternScale: 2, contrast: 1 },
      true
    );
    const pixels = new Set<number>();
    let left = 0,
      right = 0;
    for (let i = 0; i < data.length; i += 4) {
      pixels.add((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]);
      if (data[i] === 255) {
        if ((i >> 2) % 64 < 32) left++;
        else right++;
      }
    }
    expect(pixels).toEqual(new Set([255, -1]));
    expect(right).toBeGreaterThan(left);
    return left + right;
  };
  expect(await counts(0.75)).toBeLessThan(await counts(0.5));
});

test('a black swatch is a valid color at all three gradient stops', async () => {
  const data = await grayscale(
    'gradientMap',
    { shadowColor: 0, midColor: 0, highlightColor: 0, midpoint: 0.5, strength: 1 },
    true
  );
  expect(data.every((value, index) => (index % 4 === 3 ? value === 255 : value === 0))).toBe(true);
});

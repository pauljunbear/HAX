import { applyLayer } from '../../performance/LayerPipeline';
import { parseLayer } from '../../recipe';
import { PRESS_STYLES } from '../pressScreen';
import { buildSpecs } from '../renderStack';

const styles = PRESS_STYLES.map((name, index) => [name, index] as const);

async function print(
  style: number,
  settings: Record<string, number> = {},
  pixels = [128, 128, 128, 255],
  width = 144,
  height = 96
) {
  const [spec] = await buildSpecs([
    parseLayer({ effectId: 'pressScreen', settings: { style, density: 16, ...settings } }),
  ]);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += pixels.length) data.set(pixels, i);
  applyLayer({ width, height, data }, spec);
  return data;
}

function difference(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]);
  return sum / (a.length / 4);
}

test.each(styles)(
  '%s moves progressively, returns to the same phase and does not crossfade',
  async (_, style) => {
    const at = (phase: number) => print(style, { phase });
    const first = await at(0),
      near = await at(5),
      mid = await at(50),
      last = await at(100);
    expect(difference(mid, await at(50))).toBe(0);
    expect(difference(first, last)).toBeGreaterThan(24);
    expect(difference(first, near)).toBeLessThan(difference(first, mid) / 2);
    expect(
      difference(
        mid,
        first.map((v, i) => (v + last[i]) / 2)
      )
    ).toBeGreaterThan(24);
  }
);

test.each(styles)(
  '%s preserves hue, neutral pixels and transparency unless ink is selected',
  async (_, style) => {
    const source = [245, 130, 15, 128, 124, 124, 124, 255, 1, 2, 3, 0, 0, 255, 85, 255];
    const locked = await print(style, { keepColor: 1 }, source);
    const ink = await print(style, { keepColor: 0 }, source);
    for (const frame of [locked, ink]) {
      expect(
        frame.every((v, i) => {
          const j = i % source.length;
          return (i % 4 !== 3 && (j < 8 || j >= 12)) || v === source[j];
        })
      ).toBe(true);
    }
    // The middle hue channel stays on the same point along the min-to-max span,
    // within one byte of rounding, even where the original color reaches the gamut edge.
    expect(
      locked.every(
        (_, i) =>
          i % source.length !== 0 ||
          (locked[i] - locked[i + 2] > 30 &&
            Math.abs(locked[i + 1] - (locked[i] + locked[i + 2]) / 2) <= 1 &&
            locked[i + 4] === locked[i + 5] &&
            locked[i + 5] === locked[i + 6] &&
            locked[i + 13] - locked[i + 12] > 30 &&
            Math.abs(locked[i + 14] - (2 * locked[i + 12] + locked[i + 13]) / 3) <= 1)
      )
    ).toBe(true);
    expect(ink.some((r, i) => i % source.length === 4 && r !== ink[i + 1])).toBe(true);
  }
);

test.each(styles)(
  '%s keeps the screen in register from preview to double-size export',
  async (_, style) => {
    const proof = await print(style);
    const large = await print(style, {}, undefined, 288, 192);
    const reduced = proof.map((_, i) => {
      const j = (Math.floor(i / (144 * 4)) * 288 * 2 + (Math.floor(i / 4) % 144) * 2) * 4 + (i % 4);
      return (large[j] + large[j + 4] + large[j + 288 * 4] + large[j + 288 * 4 + 4]) / 4;
    });
    // Edges are antialiased with a different footprint at each size.
    expect(difference(proof, reduced)).toBeLessThan(12);
  }
);

test('each style draws its own pattern, preserving tone from black through white', async () => {
  const frames = [];
  for (const [, style] of styles) {
    const mid = await print(style);
    for (const other of frames) expect(difference(mid, other)).toBeGreaterThan(24);
    frames.push(mid);
    for (const tone of [0, 35, 128, 220, 255]) {
      const image = await print(style, {}, [tone, tone, tone, 255]);
      const mean = image.reduce((sum, v, i) => (i % 4 ? sum : sum + v), 0) / (image.length / 4);
      if (tone === 0 || tone === 255) expect(mean).toBe(tone);
      else expect(Math.abs(mean - tone)).toBeLessThan(6);
    }
  }
});

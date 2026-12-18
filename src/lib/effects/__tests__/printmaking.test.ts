import { applyLayer } from '../../performance/LayerPipeline';
import { parseLayer } from '../../recipe';
import { buildSpecs } from '../renderStack';

async function print(
  effectId: 'overprint' | 'linocut',
  settings: Record<string, number>,
  width: number,
  height: number,
  value: (x: number) => number,
  alpha: (x: number) => number = () => 255
) {
  const [spec] = await buildSpecs([parseLayer({ effectId, settings })]);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const gray = value(x);
    data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = gray;
    data[4 * i + 3] = alpha(x);
  }
  applyLayer({ data, width, height }, spec);
  return data;
}

test.each(['linocut', 'overprint'] as const)(
  '%s is repeatable, preserves transparency and ignores hidden color',
  async effect => {
    const render = (hidden: number) =>
      print(
        effect,
        {},
        183,
        87,
        x => (x === 70 ? hidden : 128),
        x => (x === 70 ? 0 : x === 46 ? 81 : 255)
      );
    const a = await render(5);
    const b = await render(235);
    expect(
      a.every((v, i) => {
        const x = (i >> 2) % 183;
        if (i % 4 === 3) return v === (x === 70 ? 0 : x === 46 ? 81 : 255);
        return x === 70 ? v === 5 && b[i] === 235 : v === b[i];
      })
    ).toBe(true);
  }
);

test('overlapping cyan and magenta inks leave blue on white paper, highlights stay bare', async () => {
  const settings = {
    registration: 0,
    grain: 0,
    inkColor: 0x00ffff,
    accentColor: 0xff00ff,
    paperColor: 0xffffff,
  };
  expect(Array.from(await print('overprint', settings, 2, 1, x => x * 255))).toEqual([
    0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  const mid = async (separation: number) =>
    print('overprint', { ...settings, separation }, 1, 1, () => 128);
  const key = await mid(0),
    accent = await mid(100);
  expect(accent[0]).toBeGreaterThan(key[0]);
  expect(accent[1]).toBeLessThan(key[1]);
});

test.each([120, 240])(
  'registration moves only the accent in proportion to the print size at %i px',
  async width => {
    const edge = width / 2;
    const read = async (registration: number) => {
      const data = await print(
        'overprint',
        { inkColor: 0x00ffff, accentColor: 0xff00ff, paperColor: 0xffffff, grain: 0, registration },
        width,
        1,
        x => (x < edge ? 0 : 255)
      );
      const start = (c: number) => data.findIndex((v, i) => i % 4 === c && v === 255) >> 2;
      return [start(0), start(1)];
    };
    expect(await read(100)).toEqual([edge, edge + width / 60]);
    expect(await read(-100)).toEqual([edge, edge - width / 60]);
  }
);

test('linocut exposes more stock with each pass while keeping black and white anchors', async () => {
  const settings = { inkColor: 0, paperColor: 0xffffff, density: 30 };
  const whites = [];
  for (const carving of [0, 50, 100]) {
    const data = await print('linocut', { ...settings, carving }, 240, 150, x =>
      x === 0 ? 0 : x === 239 ? 255 : 128
    );
    expect(data[0]).toBe(0);
    expect(data[4 * 239]).toBe(255);
    whites.push(data.filter((v, i) => i % 4 === 0 && v > 127).length);
  }
  expect(whites[0]).toBeLessThan(whites[1]);
  expect(whites[1]).toBeLessThan(whites[2]);
});

test('the direction and number of cuts survive doubling the print size', async () => {
  for (const size of [240, 480]) {
    const data = await print(
      'linocut',
      { inkColor: 0, paperColor: 0xffffff, density: 30, angle: 0, flow: 0 },
      size,
      size,
      () => 128
    );
    let cuts = 0;
    for (let i = 1; i < size; i++) {
      if (data[4 * i * size] > 127 && data[4 * (i - 1) * size] <= 127) cuts++;
    }
    expect(cuts).toBe(30);
  }
});

test('linocut bends cuts in response to surrounding light even at identical local tones', async () => {
  const across = async (border: number, flow: number) => {
    const data = await print(
      'linocut',
      { inkColor: 0, paperColor: 0xffffff, density: 30, flow },
      240,
      120,
      x => (x === 100 ? 128 : x < 100 ? border : 255 - border)
    );
    return data.filter((_, i) => i % (240 * 4) === 400);
  };
  const a = await across(0, 100),
    b = await across(255, 100),
    straight = await across(0, 0);
  expect(a.some((v, i) => Math.abs(v - straight[i]) > 90)).toBe(true);
  expect(a.some((v, i) => Math.abs(v - b[i]) > 90)).toBe(true);
});

test('stock grain can be disabled or raised without changing the selected paper color', async () => {
  const stock = (grain: number) =>
    print('overprint', { paperColor: 0xe3d8c1, grain }, 64, 96, () => 255);
  const clean = await stock(0);
  expect(clean.every((v, i) => v === [227, 216, 193, 255][i % 4])).toBe(true);
  const textured = await stock(80);
  expect(new Set(textured.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(8);
});

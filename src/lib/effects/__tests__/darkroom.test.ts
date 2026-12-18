import {
  createCrossScreen,
  createDyeTransfer,
  createSilverPrint,
  CROSS_SCREEN_EFFECT,
  DYE_TRANSFER_EFFECT,
  SILVER_PRINT_EFFECT,
} from '../darkroom';
import type { KonvaFilterFunction } from '../types';

function render(
  filter: KonvaFilterFunction,
  width: number,
  height: number,
  source: (x: number, y: number) => number[]
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(source(x, y), 4 * (y * width + x));
  filter({ data, width, height });
  return (x: number, y = 0) => Array.from(data.slice(4 * (y * width + x), 4 * (y * width + x) + 4));
}

const gray = (x: number) => [x, x, x, 255];

describe.each([
  { ...DYE_TRANSFER_EFFECT, create: createDyeTransfer },
  { ...SILVER_PRINT_EFFECT, create: createSilverPrint },
  { ...CROSS_SCREEN_EFFECT, create: createCrossScreen },
])('$label', ({ settings = [], create }) => {
  it('preserves transparency, ignores hidden color and matches explicit defaults', () => {
    const options = Object.fromEntries(settings.map(s => [s.id, s.defaultValue]));
    const fixture = (hidden: number) => (x: number) =>
      x === 3 ? [hidden, hidden, hidden, 0] : [46, 91, 60, x === 4 ? 124 : 255];
    const a = render(create({}), 12, 1, fixture(255));
    const b = render(create(options), 12, 1, fixture(0));
    for (let i = 0; i < 12; i++) {
      if (i === 3) expect(a(i)).toEqual([255, 255, 255, 0]);
      else expect(a(i)).toEqual(b(i));
      expect(a(i)[3]).toBe(fixture(255)(i)[3]);
    }
    expect(render(create({}), 1, 1, () => [76, 52, 39, 0])(0)).toEqual([76, 52, 39, 0]);
  });

  it('changes rendered pixels for each control, including the interior of cyclic ranges', () => {
    const fixture = (x: number, y: number) =>
      x === 24 && y === 24 ? gray(255) : [x * 3, y * 3, 85, 255];
    expect(settings).toHaveLength(5);
    const idle = settings.filter(({ id, min, max }) => {
      const low = render(create({ [id]: min }), 49, 49, fixture);
      for (const value of [max, (min + max) / 2]) {
        const other = render(create({ [id]: value }), 49, 49, fixture);
        for (let y = 0; y < 49; y++)
          for (let x = 0; x < 49; x++) {
            const sample = other(x, y);
            if (low(x, y).some((byte, index) => byte !== sample[index])) return false;
          }
      }
      return true;
    });
    expect(idle).toEqual([]);
  });
});

describe('Dye Transfer', () => {
  it('keeps the neutral ramp monotonic through both exposure extremes', () => {
    for (const exposure of [-2, 0, 2]) {
      const sample = render(createDyeTransfer({ balance: 0, exposure }), 256, 1, gray);
      for (let i = 1; i < 256; i++) {
        const [r, g, b] = sample(i);
        expect(r).toBe(g);
        expect(r).toBe(b);
        expect(r).toBeGreaterThanOrEqual(sample(i - 1)[0]);
      }
    }
  });
  it('swaps the cast on dark and light tones and responds to dye density', () => {
    const warm = render(createDyeTransfer({ balance: 75 }), 256, 1, gray);
    const cool = render(createDyeTransfer({ balance: -75 }), 256, 1, gray);
    expect(warm(46)[0]).toBeGreaterThan(cool(46)[0]);
    expect(warm(220)[0]).toBeLessThan(cool(220)[0]);
    const red = (density: number) =>
      render(createDyeTransfer({ density, balance: 0 }), 1, 1, () => [158, 112, 92, 255])(0);
    expect(red(100)[0] - red(100)[1]).toBeGreaterThan(red(0)[0] - red(0)[1]);
  });
});

describe('Silver Reversal', () => {
  it('reverses highlights around the selected flash point, independent of image width', () => {
    const sample = render(
      createSilverPrint({ pivot: 40, reversal: 100, edge: 0, tint: 0, color: 0 }),
      256,
      1,
      gray
    );
    expect(sample(102)[0]).toBeGreaterThan(245);
    expect(sample(205)[0]).toBeLessThan(sample(180)[0]);
    expect(sample(82)[0]).toBeGreaterThan(sample(31)[0]);
    expect(sample(255)).toEqual(sample(0));
  });
  it('forms a narrow line pair only at the border of two densities', () => {
    const source = (x: number) => gray(x < 5 ? 40 : 144);
    const edge = (edge: number) => render(createSilverPrint({ reversal: 0, edge }), 10, 1, source);
    const a = edge(0),
      b = edge(100);
    expect(b(4)[0]).toBeGreaterThan(a(4)[0]);
    expect(b(5)[0]).toBeLessThan(a(5)[0]);
    for (const i of [0, 3, 6, 9]) expect(b(i)).toEqual(a(i));
  });
});

describe('Cross Screen', () => {
  const point = (x: number, y: number) => gray(x === 50 && y === 50 ? 255 : 0);
  it('casts four tapered rays only from strong isolated highlights', () => {
    const sample = render(createCrossScreen({ angle: 0, reach: 20, warmth: 0 }), 101, 101, point);
    const ray = sample(55, 50);
    expect(ray[0]).toBeGreaterThan(sample(65, 50)[0]);
    expect(sample(65, 50)[0]).toBeGreaterThan(0);
    for (const coords of [
      [45, 50],
      [50, 55],
      [50, 45],
    ])
      expect(sample(coords[0], coords[1])).toEqual(ray);
    expect(sample(58, 58)).toEqual(gray(0));
    expect(sample(71, 50)).toEqual(gray(0));
    const white = render(createCrossScreen({ threshold: 10 }), 101, 101, () => gray(240));
    expect(white(0, 0)).toEqual(gray(240));
    const dim = render(createCrossScreen({ threshold: 75 }), 101, 101, (x, y) =>
      gray(point(x, y)[0] * 0.7)
    );
    expect(dim(51, 50)).toEqual(gray(0));
  });
  it('rotates without wrapping across rows and tints the radiance', () => {
    const sample = render(createCrossScreen({ angle: 45, reach: 20, warmth: 65 }), 101, 101, point);
    expect(sample(58, 58)[0]).toBeGreaterThan(sample(58, 58)[2]);
    expect(sample(58, 50)).toEqual(gray(0));
    const edge = render(createCrossScreen({ angle: 0 }), 101, 101, (x, y) => point(x + 50, y));
    expect(edge(100, 49)).toEqual(gray(0));
    expect(edge(4, 50)[0]).toBeGreaterThan(0);
  });
  it('keeps the ray profile relative to the long edge', () => {
    const axis = (size: number) =>
      render(createCrossScreen({ angle: 0, reach: 20 }), size, 40, (x, y) =>
        gray(x === size / 2 && y === 20 ? 255 : 0)
      );
    expect(axis(200)(120, 20)).toEqual(axis(600)(360, 20));
  });
});

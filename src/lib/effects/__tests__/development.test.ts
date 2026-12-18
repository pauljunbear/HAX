import { applyLayer } from '../../performance/LayerPipeline';
import { parseLayer } from '../../recipe';
import { inactiveReason } from '../activeControls';
import { createDarkroom } from '../film/development';
import { buildSpecs } from '../renderStack';

const gray = (value: number, alpha = 255) => [value, value, value, alpha];

function fixture(width = 256, at: (x: number) => number[] = gray) {
  const data = new Uint8ClampedArray(width * 4);
  for (let x = 0; x < width; x++) data.set(at(x), x * 4);
  return { data, width, height: 1 };
}

function ramp(settings: Record<string, number>) {
  const image = fixture();
  createDarkroom(settings)(image);
  return (x: number) => Array.from(image.data.slice(x * 4, x * 4 + 3));
}

test('a neutral development layer leaves a Film print unchanged, including its seed', async () => {
  const film = parseLayer({ effectId: 'unifiedFilm', settings: { seed: 171 } });
  const print = parseLayer({ effectId: 'darkroom', settings: {} });
  const neutral = { push: 0, shoulder: 0, crossover: 0, paper: 0, bloom: 0, silver: 0, seed: 766 };
  const [stock, off, empty, on] = await buildSpecs([
    film,
    { effectId: 'darkroom', settings: neutral },
    { effectId: 'darkroom', settings: {} },
    print,
  ]);
  const image = fixture(256, x => [x, 255 - x, (x * 23) % 256, x]);
  applyLayer(image, stock);
  const before = image.data.slice();
  applyLayer(image, off);
  expect(image.data).toEqual(before);
  applyLayer(image, empty);
  expect(image.data).toEqual(before);
  applyLayer(image, on);
  expect(image.data).not.toEqual(before);
  expect(() => parseLayer({ ...print, settings: { seed: 2.5 } })).toThrow(/integer/);
});

test('pushing and pulling keep the gray ramp ordered and retain bright detail', () => {
  for (const push of [-2, 0, 2]) {
    const sample = ramp({ push, shoulder: 100 });
    const tones = Array.from({ length: 256 }, (_, i) => sample(i)[0]);
    expect(tones).toEqual([...tones].sort((a, b) => a - b));
    expect(tones[255]).toBeGreaterThan(tones[240]);
    expect(tones[240]).toBeGreaterThan(tones[210]);
    expect(tones[255]).toBeLessThan(255);
  }
  expect(ramp({ push: 0.25 })(100)[0]).toBeGreaterThan(100);
  expect(ramp({ push: -0.25 })(100)[0]).toBeLessThan(100);
  expect(ramp({ shoulder: 100 })(100)).toEqual([100, 100, 100]);
  expect(ramp({ shoulder: 100 })(230)[0]).toBeLessThan(230);
});

test('crossover reverses its cast across the middle while paper tints white', () => {
  const warm = ramp({ crossover: 100 });
  const cool = ramp({ crossover: -100 });
  expect(warm(60)[0]).toBeLessThan(warm(60)[2]);
  expect(warm(200)[0]).toBeGreaterThan(warm(200)[2]);
  expect(cool(60)[0]).toBeGreaterThan(cool(60)[2]);
  expect(cool(200)[0]).toBeLessThan(cool(200)[2]);
  expect(warm(255)).toEqual([255, 255, 255]);
  const ivory = ramp({ paper: 100 })(255);
  const white = ramp({ paper: -100 })(255);
  expect(ivory[0]).toBeGreaterThan(ivory[2]);
  expect(white[0]).toBeLessThan(white[2]);
});

test.each([33, 1541])('bloom spreads only visible highlights across a %i pixel strip', width => {
  const middle = Math.floor(width / 2);
  function shine(alpha: number) {
    const image = fixture(width, x => (x === middle ? gray(255, alpha) : gray(32, 154)));
    createDarkroom({ bloom: 100 })(image);
    expect(image.data.slice(middle * 4, middle * 4 + 4)).toEqual(
      Uint8ClampedArray.from(gray(255, alpha))
    );
    expect(image.data[3]).toBe(154);
    expect(image.data[0]).toBe(32);
    return image.data[(middle + 1) * 4];
  }
  expect(shine(0)).toBe(32);
  expect(shine(128)).toBeGreaterThan(32);
  expect(shine(255)).toBeGreaterThan(shine(128));
});

test('bloom is continuous through the last partial row and column of a bright field', () => {
  const width = 769,
    height = 19;
  const { data } = fixture(width * height, () => gray(222));
  createDarkroom({ bloom: 90 })({ width, height, data });
  expect(data[0]).toBeGreaterThan(222);
  expect(data.every((v, i) => v === (i % 4 === 3 ? 255 : data[0]))).toBe(true);
});

test('hidden RGB is untouched and never leaks into neighbors, even with grain', () => {
  const point = (value: number) =>
    fixture(11, x => (x === 5 ? [value, value, 220, 0] : [28, 42, 50, 103]));
  const a = point(0),
    b = point(255);
  const filter = createDarkroom({ push: 1, bloom: 100, paper: 50, crossover: 50, silver: 80 });
  filter(a);
  filter(b);
  expect(Array.from(a.data.slice(20, 24))).toEqual([0, 0, 220, 0]);
  expect(Array.from(b.data.slice(20, 24))).toEqual([255, 255, 220, 0]);
  b.data.set([0, 0], 20);
  expect(a.data).toEqual(b.data);
  expect(a.data.filter((_, i) => i % 4 === 3)).toEqual(point(0).data.filter((_, i) => i % 4 === 3));
});

test('the grain pattern repeats on every render, falls off at the extremes and stays neutral', () => {
  const render = (seed: number, silver = 90) => {
    const image = fixture(256, x => gray(x < 64 ? 0 : x < 192 ? 128 : 255));
    createDarkroom({ silver, seed })(image);
    return image.data;
  };
  const result = render(71);
  expect(result).toEqual(render(71));
  expect(result).not.toEqual(render(72));
  expect(render(71, 0)).toEqual(render(72, 0));
  expect(inactiveReason('darkroom', 'seed', { silver: 0 })).toMatch(/grain/);
  expect(inactiveReason('darkroom', 'seed', { silver: 90 })).toBeUndefined();
  const tones = result.filter((_, i) => i % 4 === 0);
  expect(tones.slice(0, 64).every(v => v === 0)).toBe(true);
  expect(tones.slice(192).every(v => v === 255)).toBe(true);
  expect(Math.max(...tones.slice(64, 192))).toBeGreaterThan(128);
  expect(Math.min(...tones.slice(64, 192))).toBeLessThan(128);
  const grayPrint = ramp({ push: 0.5, shoulder: 32, bloom: 60, silver: 40 });
  for (let i = 0; i < 256; i++) expect(new Set(grayPrint(i)).size).toBe(1);
});

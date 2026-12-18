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

test.each([0, 1])(
  'exposure keeps the gray ramp ordered with bright detail at precision %i',
  precision => {
    for (const push of [-2, 0, 2]) {
      const sample = ramp({ precision, push, shoulder: 100 });
      const tones = Array.from({ length: 256 }, (_, i) => sample(i)[0]);
      expect(tones).toEqual([...tones].sort((a, b) => a - b));
      expect(tones[255]).toBeGreaterThan(tones[240]);
      expect(tones[240]).toBeGreaterThan(tones[210]);
      expect(tones[255]).toBeLessThan(255);
    }
    expect(ramp({ precision, push: 0.25 })(100)[0]).toBeGreaterThan(100);
    expect(ramp({ precision, push: -0.25 })(100)[0]).toBeLessThan(100);
    expect(ramp({ precision, shoulder: 100 })(100)).toEqual([100, 100, 100]);
    expect(ramp({ precision, shoulder: 100 })(230)[0]).toBeLessThan(230);
  }
);

test.each([0, 1])(
  'crossover reverses its cast and paper tints white at precision %i',
  precision => {
    const warm = ramp({ precision, crossover: 100 });
    const cool = ramp({ precision, crossover: -100 });
    expect(warm(60)[0]).toBeLessThan(warm(60)[2]);
    expect(warm(200)[0]).toBeGreaterThan(warm(200)[2]);
    expect(cool(60)[0]).toBeGreaterThan(cool(60)[2]);
    expect(cool(200)[0]).toBeLessThan(cool(200)[2]);
    expect(warm(255)).toEqual([255, 255, 255]);
    const ivory = ramp({ precision, paper: 100 })(255);
    const white = ramp({ precision, paper: -100 })(255);
    expect(ivory[0]).toBeGreaterThan(ivory[2]);
    expect(white[0]).toBeLessThan(white[2]);
  }
);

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

test.each([0, 1])('bloom covers the last partial row and column at precision %i', precision => {
  const width = 769,
    height = 19;
  const { data } = fixture(width * height, () => gray(222));
  createDarkroom({ precision, bloom: 90 })({ width, height, data });
  expect(data[0]).toBeGreaterThan(222);
  expect(data.every((v, i) => v === (i % 4 === 3 ? 255 : data[0]))).toBe(true);
});

test.each([0, 1])('hidden colors stay untouched and never leak at precision %i', precision => {
  const point = (value: number) =>
    fixture(11, x => (x === 5 ? [value, value, 220, 0] : [28, 42, 50, 103]));
  const a = point(0),
    b = point(255);
  const filter = createDarkroom({
    precision,
    push: 1,
    bloom: 100,
    paper: 50,
    crossover: 50,
    silver: 80,
  });
  filter(a);
  filter(b);
  expect(Array.from(a.data.slice(20, 24))).toEqual([0, 0, 220, 0]);
  expect(Array.from(b.data.slice(20, 24))).toEqual([255, 255, 220, 0]);
  b.data.set([0, 0], 20);
  expect(a.data).toEqual(b.data);
  expect(a.data.filter((_, i) => i % 4 === 3)).toEqual(point(0).data.filter((_, i) => i % 4 === 3));
});

test('older print recipes keep their exact output through import and replay', async () => {
  const old = {
    push: 0.75,
    shoulder: 56,
    crossover: -23,
    paper: 14,
    bloom: 43,
    silver: 39,
    seed: 154,
  };
  const image = fixture(
    6,
    x =>
      [
        gray(0),
        [27, 202, 239, 255],
        [240, 180, 60, 255],
        [251, 240, 209, 148],
        [0, 1, 2, 0],
        gray(255),
      ][x]
  );
  const layer = parseLayer({ effectId: 'darkroom', settings: old });
  expect(layer.settings.precision).toBe(0);
  const [spec] = await buildSpecs([layer]);
  applyLayer(image, spec);
  expect(Array.from(image.data)).toEqual([
    2, 2, 2, 255, 54, 220, 239, 255, 226, 196, 76, 255, 229, 226, 213, 148, 0, 1, 2, 0, 236, 238,
    237, 255,
  ]);
});

test('Fine print keeps the proportions of saturated highlights through the shoulder', async () => {
  const settings = {
    precision: 1,
    push: 1,
    shoulder: 88,
    paper: 0,
    crossover: 0,
    silver: 0,
    bloom: 0,
  };
  const layer = parseLayer({ effectId: 'darkroom', settings });
  const [spec] = await buildSpecs([JSON.parse(JSON.stringify(layer))]);
  const image = fixture(
    3,
    x =>
      [
        [240, 120, 30, 255],
        [30, 240, 120, 218],
        [120, 30, 240, 180],
      ][x]
  );
  const source = image.data.slice();
  applyLayer(image, spec);
  const peak = image.data[0];
  expect(peak).toBeLessThan(240);
  for (let i = 0; i < source.length; i++) {
    if (i % 4 === 3) expect(image.data[i]).toBe(source[i]);
    else expect(Math.abs(image.data[i] - (peak * source[i]) / 240)).toBeLessThan(1);
  }
});

test('Fine print keeps the same seeded silver pattern from proof to double-size export', () => {
  const print = (scale: number, seed: number) => {
    const width = 1200 * scale,
      height = 3 * scale;
    const { data } = fixture(width * height, () => gray(128));
    createDarkroom({ precision: 1, silver: 86, seed })({ width, height, data });
    expect(data.every((v, i) => (i % 4 === 3 ? v === 255 : v === data[i - (i % 4)]))).toBe(true);
    return data.filter((_, i) => i % 4 === 0);
  };
  const proof = print(1, 42);
  const full = print(2, 42);
  expect(proof).toEqual(print(1, 42));
  expect(proof).not.toEqual(print(1, 43));
  expect(proof.some(v => v > 140)).toBe(true);
  expect(proof.some(v => v < 116)).toBe(true);
  expect(
    proof.every((v, i) => {
      const j = 2 * (i % 1200) + Math.floor(i / 1200) * 4800;
      return Math.abs(v - (full[j] + full[j + 1] + full[j + 2400] + full[j + 2401]) / 4) <= 1;
    })
  ).toBe(true);
});

test('Fine print diffuses bright edges smoothly and weights them by opacity', () => {
  const strip = (alpha: number) => {
    const image = fixture(2400, x => (x < 1200 ? gray(32) : gray(255, alpha)));
    createDarkroom({ precision: 1, bloom: 100 })(image);
    return image.data.filter((_, i) => i % 4 === 0).slice(0, 1200);
  };
  const bright = strip(255),
    translucent = strip(128),
    hidden = strip(0);
  expect(hidden.every(v => v === 32)).toBe(true);
  expect(bright[0]).toBe(32);
  expect(bright[1170]).toBeGreaterThan(32);
  expect(bright[1199]).toBeGreaterThan(translucent[1199]);
  expect(translucent[1199]).toBeGreaterThan(32);
  expect(bright.every((v, i) => !i || (v >= bright[i - 1] && v - bright[i - 1] <= 5))).toBe(true);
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

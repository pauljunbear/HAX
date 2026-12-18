import { effectsConfig, hiddenLegacyEffects, effectCategories } from '../../effects';
import { getAllEffects } from '../categories';
import { buildSpecs } from '../renderStack';
import { applyLayer } from '../../performance/LayerPipeline';

function ramp(width = 64, height = 64) {
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : i % 4 === 0 ? i % 256 : i % 4 === 1 ? Math.floor(i / width) : (i * 13) % 256
  );
  return { data, width, height };
}

async function render(effectId: string, settings: Record<string, number>) {
  const [spec] = await buildSpecs([{ effectId, settings }]);
  const image = ramp();
  applyLayer(image, spec);
  return image.data;
}

test('Studio lists every registered nonlegacy filter once and no missing entries', () => {
  const expected = Object.keys(effectsConfig)
    .filter(id => !hiddenLegacyEffects.has(id))
    .sort();
  expect(getAllEffects().sort()).toEqual(expected);
  expect(
    Object.values(effectCategories)
      .flatMap(group => group.effects)
      .sort()
  ).toEqual(expected);
});

test('Noise is repeatable, responds to the seed and obeys its opacity setting', async () => {
  const data = await render('noise', { seed: 17 });
  expect(await render('noise', { seed: 17 })).toEqual(data);
  expect(await render('noise', { seed: 18 })).not.toEqual(data);
  expect(await render('noise', { opacity: 0 })).toEqual(ramp().data);
});

test('Halftone respects zero degrees, opacity and alpha without DOM canvases', async () => {
  expect(await render('halftone', { angle: 0 })).not.toEqual(
    await render('halftone', { angle: 45 })
  );
  expect(await render('halftone', { opacity: 0 })).toEqual(ramp().data);
  const image = ramp();
  image.data.set([45, 12, 7, 0, 3, 7, 8, 80]);
  const [spec] = await buildSpecs([{ effectId: 'halftone', settings: {} }]);
  applyLayer(image, spec);
  expect(Array.from(image.data.slice(0, 4))).toEqual([45, 12, 7, 0]);
  expect(image.data[7]).toBe(80);
});

test.each([0, 1, 2, 3, 4, 5])(
  'Dithering algorithm %i restricts output to actual palette colors',
  async algorithm => {
    const results = new Set<string>();
    for (const [palette, count] of [2, 4, 8, 16, 4, 4].entries()) {
      const data = await render('advancedDithering', { algorithm, palette });
      const colors = new Set<number>();
      for (let i = 0; i < data.length; i += 4) {
        colors.add(data[i] * 65536 + data[i + 1] * 256 + data[i + 2]);
      }
      expect(colors.size).toBe(count);
      if (palette === 0) expect(colors).toEqual(new Set([0x000000, 0xffffff]));
      if (palette === 4) expect(colors).toEqual(new Set([0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f]));
      if (palette === 5) expect(colors).toEqual(new Set([0x000000, 0x55ffff, 0xff55ff, 0xffffff]));
      results.add(Array.from(colors).sort().join());
    }
    expect(results.size).toBe(6);
  }
);

test.each([0, 1, 2, 4])(
  'Sketch %i does not invent edges on flat fields, including borders',
  async style => {
    const data = new Uint8ClampedArray(16 * 8 * 4).fill(90);
    const [spec] = await buildSpecs([{ effectId: 'unifiedSketch', settings: { style } }]);
    applyLayer({ data, width: 16, height: 8 }, spec);
    expect(data.every((value, i) => value === (i % 4 === 3 ? 90 : 255))).toBe(true);
  }
);

function transparentRamp() {
  const image = ramp();
  for (let i = 3; i < image.data.length; i += 4) {
    if (Math.floor(i / 4) % image.width >= image.width / 2) image.data[i] = 0;
  }
  return image;
}

test.each([ramp, transparentRamp])(
  'every filter offering effect opacity preserves RGBA at zero on %p',
  async makeImage => {
    const changed = [];
    const original = makeImage().data;
    for (const [id, config] of Object.entries(effectsConfig)) {
      if (!config.settings?.some(s => s.id === 'opacity' && s.min === 0)) continue;
      const defaults = Object.fromEntries(config.settings.map(s => [s.id, s.defaultValue]));
      const [spec] = await buildSpecs([{ effectId: id, settings: { ...defaults, opacity: 0 } }]);
      const image = makeImage();
      applyLayer(image, spec);
      if (image.data.some((v, i) => v !== original[i])) changed.push(id);
    }
    expect(changed).toEqual([]);
  }
);

test('Gaussian filter opacity interpolates transparency as well as color', async () => {
  async function blur(opacity: number) {
    const image = transparentRamp();
    const [spec] = await buildSpecs([
      { effectId: 'unifiedBlur', settings: { preset: 0, radius: 10, opacity } },
    ]);
    applyLayer(image, spec);
    return image.data;
  }
  const before = transparentRamp().data;
  const full = await blur(1);
  expect(full.some((v, i) => i % 4 === 3 && v !== before[i])).toBe(true);
  for (const opacity of [0.25, 0.5]) {
    const mixed = await blur(opacity);
    expect(
      mixed.every((v, i) => v === Math.round(before[i] * (1 - opacity) + full[i] * opacity))
    ).toBe(true);
  }
});

test.each([
  ['unifiedPattern', { pattern: 1 }],
  ['unifiedPattern', { pattern: 2 }],
  ['halftonePattern', { colorMode: 0 }],
  ['halftonePattern', { colorMode: 1 }],
] as const)('%s %j paints both sides of the rotated grid', async (effectId, settings) => {
  const image = ramp(160, 160);
  image.data.fill(80);
  const [spec] = await buildSpecs([{ effectId, settings: { ...settings, angle: 45 } }]);
  applyLayer(image, spec);
  function ink(startX: number, startY: number) {
    let sum = 0;
    for (let y = startY; y < startY + 48; y++) {
      for (let x = startX; x < startX + 48; x++) sum += 255 - image.data[(y * 160 + x) * 4];
    }
    return sum / (48 * 48 * 255);
  }
  const upper = ink(104, 8);
  const lower = ink(8, 104);
  expect(upper).toBeGreaterThan(0.05);
  expect(upper).toBeLessThan(0.95);
  expect(Math.abs(lower - upper)).toBeLessThan(0.08);
});

test('Temporal Echo count and offset move trails without borrowing neighboring channels', async () => {
  const data = await render('temporalEcho', { offset: 5, echoes: 2 });
  expect(await render('temporalEcho', { offset: 6, echoes: 2 })).not.toEqual(data);
  expect(await render('temporalEcho', { offset: 5, echoes: 6 })).not.toEqual(data);
  const flat = ramp();
  flat.data.forEach((_, i) => (flat.data[i] = [31, 73, 205, 255][i % 4]));
  const original = flat.data.slice();
  const [spec] = await buildSpecs([{ effectId: 'temporalEcho', settings: { offset: 5 } }]);
  applyLayer(flat, spec);
  expect(flat.data).toEqual(original);
});

test('Kaleidoscope fills image corners without adding transparent holes', async () => {
  const image = ramp(160, 100);
  const [spec] = await buildSpecs([{ effectId: 'kaleidoscope', settings: { segments: 6 } }]);
  applyLayer(image, spec);
  expect(image.data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
});

test('Dreamy is distinct from Bloom without a color shift', async () => {
  expect(await render('unifiedGlow', { preset: 0 })).not.toEqual(
    await render('unifiedGlow', { preset: 1 })
  );
});

test('Oil Painting intensity changes the strength of a fixed-radius stroke', async () => {
  const layer = (intensity: number) => render('oilPainting', { radius: 4, intensity });
  expect(await layer(0.1)).not.toEqual(await layer(2));
});

test('Iridescent Sheen preserves midtone detail and has an exact zero', async () => {
  const image = ramp();
  expect(await render('iridescentSheen', { intensity: 0 })).toEqual(image.data);
  image.data.fill(188);
  const [spec] = await buildSpecs([{ effectId: 'iridescentSheen', settings: {} }]);
  applyLayer(image, spec);
  expect(image.data[0]).toBeGreaterThan(188);
  expect(image.data[0]).toBeLessThan(255);
});

test.each([3, 5])('Warp preset %i does visible work at the default amount', async preset => {
  const original = ramp().data;
  const changed = await render('unifiedWarp', { preset });
  const mean = changed.reduce((sum, v, i) => sum + Math.abs(v - original[i]), 0) / changed.length;
  expect(mean).toBeGreaterThan(2);
});

test('Geometric honors the zero-complexity endpoint', async () => {
  const zero = await render('geometric', { complexity: 0 });
  const half = await render('geometric', { complexity: 0.5 });
  expect(zero.some((v, i) => v !== half[i])).toBe(true);
});

test('Databending maximum distortion does not divide by zero in compression blocks', async () => {
  const image = ramp(192, 128);
  image.data.fill(160);
  const [spec] = await buildSpecs([
    { effectId: 'databending', settings: { amount: 1, distortion: 1, seed: 1 } },
  ]);
  applyLayer(image, spec);
  expect(image.data.every(v => v === 160)).toBe(true);
});

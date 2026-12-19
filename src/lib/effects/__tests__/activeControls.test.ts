import { effectsConfig, FILM_STOCKS } from '../../effects';
import { applyLayer } from '../../performance/LayerPipeline';
import { parseLayer } from '../../recipe';
import { inactiveReason } from '../activeControls';
import { buildSpecs } from '../renderStack';

type Values = Record<string, number>;

// Independently varied channels, sharp edges and highlights expose controls
// that can legitimately leave a smooth or single-color ramp untouched.
const width = 48,
  height = 64;
const source = new Uint8ClampedArray(width * height * 4);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const shade = ((x >> 3) ^ (y >> 3)) & 1 ? 240 : 30;
    const rgb =
      y < 16
        ? [shade, shade, shade]
        : [(x * 7 + y * 5) % 256, (x * 13 + y * 3) % 256, (x * 17 + y * 11) % 256];
    source.set([...rgb, 255], (y * width + x) * 4);
  }
}

async function render(effectId: string, settings: Values) {
  const [spec] = await buildSpecs([parseLayer({ effectId, settings })]);
  const frame = { width, height, data: source.slice() };
  applyLayer(frame, spec);
  return frame.data;
}

async function responds(effectId: string, key: string, settings: Values) {
  const control = effectsConfig[effectId].settings!.find(s => s.id === key)!;
  const first = await render(effectId, { ...settings, [key]: control.min });
  // Include an interior point. An angle's two endpoints may describe one orientation.
  const middle =
    control.min + Math.round(((control.max - control.min) * 0.37) / control.step) * control.step;
  for (const value of [control.max, middle]) {
    const next = await render(effectId, { ...settings, [key]: value });
    if (next.some((v, i) => v !== first[i])) return true;
  }
  return false;
}

type Family = [string, string, string[]];
const families: Family[] = [
  ['unifiedSketch', 'style', ['lineWeight', 'seed']],
  ['unifiedPattern', 'pattern', ['size', 'angle']],
  ['unifiedGlitch', 'preset', ['amount', 'direction', 'blockSize', 'randomness', 'seed']],
  ['unifiedVintage', 'preset', ['scratches', 'fade']],
  [
    'unifiedWarp',
    'preset',
    ['amount', 'centerX', 'centerY', 'segments', 'radius', 'frequency', 'seed'],
  ],
  ['unifiedBlur', 'preset', ['focusX', 'focusY', 'focusSize', 'angle']],
  ['unifiedPrint', 'preset', ['colorCount', 'dotSize', 'registration', 'inkBleed']],
  ['advancedDithering', 'algorithm', ['patternScale']],
  ['engraving', 'mode', ['angle']],
  ['atkinsonDithering', 'colorMode', ['levels', 'threshold']],
  ['orderedDithering', 'colorMode', ['levels']],
  ['blueNoiseDithering', 'colorMode', ['levels']],
  ['halftonePattern', 'colorMode', ['contrast']],
];

test.each(families)('%s hints agree with the pixels in every %s', async (id, selector, keys) => {
  const mode = effectsConfig[id].settings!.find(s => s.id === selector)!;
  const mismatches: string[] = [];
  for (let index = mode.min; index <= mode.max; index += mode.step) {
    const settings = { [selector]: index };
    expect(inactiveReason(id, selector, settings)).toBeUndefined();
    for (const key of keys) {
      const hint = inactiveReason(id, key, settings);
      if ((await responds(id, key, settings)) !== (hint === undefined)) {
        mismatches.push(id + ' ' + selector + ' ' + index + ' ' + key);
      }
    }
  }
  expect(mismatches).toEqual([]);
});

test('film halation follows the stock recipe, including every monochrome stock', () => {
  for (const [preset, stock] of FILM_STOCKS.entries()) {
    const hint = inactiveReason('unifiedFilm', 'halation', { preset });
    expect(hint === undefined).toBe(Boolean(stock.halation?.intensity));
    if (hint) expect(hint).toContain('Cinestill 800T');
  }
});

const conditions: [string, string[], Values, Values][] = [
  ['clarity', ['radius', 'protectTones'], {}, { amount: -65 }],
  ['colorBalance', ['preserveLuminosity'], {}, { midCR: 50 }],
  ['splitTone', ['shadowHue', 'balance'], {}, { shadowSat: 60 }],
  ['splitTone', ['highlightHue', 'balance'], {}, { highlightSat: 60 }],
  ['hslSecondary', ['targetHue', 'range', 'softness'], {}, { satShift: 60 }],
  ['gradND', ['tintHue'], {}, { tintStrength: 40 }],
  ['gradND', ['angle', 'position', 'softness'], { exposure: 0 }, { exposure: 0, tintStrength: 50 }],
  ['frostedGlass', ['claritySize'], {}, { clarity: 70 }],
  ['bioluminescence', ['seed'], { glowIntensity: 0.6 }, { glowIntensity: 0.65 }],
  ['unifiedSketch', ['seed'], { style: 3, density: 100 }, { style: 3, density: 55 }],
  [
    'unifiedGlitch',
    ['blockSize', 'seed'],
    { preset: 4, randomness: 0 },
    { preset: 4, randomness: 1 },
  ],
  ['unifiedVintage', ['seed'], { preset: 4, grain: 0 }, { preset: 4, grain: 0, scratches: 0.6 }],
  [
    'unifiedPrint',
    ['seed'],
    { paperTexture: 0, registration: 0 },
    { paperTexture: 0, registration: 4 },
  ],
  ['risoPrint', ['seed'], { misregistration: 0 }, { misregistration: 45 }],
  ['unifiedFilm', ['seed'], { grain: 0 }, { grain: 100 }],
];

test.each(conditions)(
  '%s enables %j when its input is active',
  async (id, keys, inactive, active) => {
    for (const key of keys) {
      expect(inactiveReason(id, key, inactive)).toBeTruthy();
      expect(await responds(id, key, inactive)).toBe(false);
      expect(inactiveReason(id, key, active)).toBeUndefined();
      expect(await responds(id, key, active)).toBe(true);
    }
  }
);

test('hints use the current menu labels, including legacy color modes', () => {
  expect(inactiveReason('unifiedBlur', 'focusY', {})).toContain('Tilt Shift or Radial');
  expect(inactiveReason('unifiedSketch', 'seed', {})).toContain('Ink Wash');
  expect(inactiveReason('unifiedGlitch', 'randomness', {})).toContain('VHS or Corrupt');
  expect(inactiveReason('advancedDithering', 'patternScale', {})).toContain(
    'Ordered or Gradient noise'
  );
  expect(inactiveReason('blueNoiseDithering', 'levels', {})).toContain('Grayscale or Color');
  expect(inactiveReason('halftonePattern', 'contrast', { colorMode: 1 })).toContain('B&W');
});

test('cyclic controls and content-dependent edges remain editable', async () => {
  for (const [id, key] of [
    ['hue', 'value'],
    ['relight', 'angle'],
    ['selectiveColor', 'hue'],
    ['holographicInterference', 'phaseShift'],
    ['magneticField', 'direction'],
    ['halftone', 'angle'],
    ['chromaticAberration', 'angle'],
    ['dotScreen', 'angle'],
    ['toon', 'edgeStrength'],
    ['posterEdges', 'edgeStrength'],
    ['rgbShift', 'gOffset'],
  ]) {
    expect(inactiveReason(id, key, {})).toBeUndefined();
    expect(await responds(id, key, {})).toBe(true);
  }
});

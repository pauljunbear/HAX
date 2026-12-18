import { BLENDS, TONES, blendAdjustment, toneWeight } from '../../effects/blend';
import { PrefixRenderCache } from '../LayerPipeline';
import { parseLayer, parseRecipe } from '../../recipe';
import { renderStackInto } from '../../effects/renderStack';
import { createCanvas } from 'canvas';

test.each(BLENDS)('matches native %s on opaque RGB to within one 8-bit level', mode => {
  const ctx = createCanvas(1, 1).getContext('2d');
  let error = 0;
  for (const base of [0, 16, 63, 64, 96, 127, 128, 222, 254, 255]) {
    for (const value of [0, 17, 122, 127, 128, 183, 255]) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgb(' + [base, base, base].join(',') + ')';
      ctx.fillRect(0, 0, 1, 1);
      ctx.globalCompositeOperation = mode === 'normal' ? 'source-over' : mode;
      ctx.fillStyle = 'rgb(' + [value, value, value].join(',') + ')';
      ctx.fillRect(0, 0, 1, 1);
      const data = new Uint8ClampedArray([value, value, value, 255]);
      blendAdjustment(new Uint8ClampedArray([base, base, base, 255]), data, mode, 'all', 1);
      error = Math.max(error, Math.abs(ctx.getImageData(0, 0, 1, 1).data[0] - data[0]));
    }
  }
  expect(error).toBeLessThanOrEqual(1);
});
test('tone masks sum to one without abrupt seams or a halo outside the selected tones', () => {
  for (let y = 0; y <= 255; y++) {
    const weights = TONES.slice(1).map(t => toneWeight(t, y / 255));
    expect(weights.reduce((a, b) => a + b)).toBeCloseTo(1, 10);
    expect(Math.min(...weights)).toBeGreaterThanOrEqual(0);
    if (y)
      for (const t of TONES)
        expect(Math.abs(toneWeight(t, y / 255) - toneWeight(t, (y - 1) / 255))).toBeLessThan(0.017);
  }
  expect(toneWeight('midtones', 0.5)).toBe(1);
  expect(toneWeight('highlights', 0)).toBe(0);
  expect(toneWeight('shadows', 1)).toBe(0);
});
test('cached prefixes distinguish blend, tone and opacity. Every masked edit respects alpha', async () => {
  const cache = new PrefixRenderCache();
  const evalLayer = async (attrs: object) => {
    const layer = parseLayer({ effectId: 'invert', ...attrs });
    const frame = {
      data: new Uint8ClampedArray([0, 0, 0, 34, 255, 255, 255, 128]),
      width: 2,
      height: 1,
    };
    const n = await renderStackInto(frame, [layer], cache);
    return [n, ...frame.data];
  };
  expect(await evalLayer({})).toEqual([1, 255, 255, 255, 34, 0, 0, 0, 128]);
  expect(await evalLayer({ tone: 'shadows' })).toEqual([1, 255, 255, 255, 34, 255, 255, 255, 128]);
  expect(await evalLayer({ blend: 'multiply' })).toEqual([1, 0, 0, 0, 34, 0, 0, 0, 128]);
  expect(await evalLayer({ blend: 'screen', opacity: 0.5 })).toEqual([
    1, 128, 128, 128, 34, 255, 255, 255, 128,
  ]);
  expect(await evalLayer({ blend: 'screen', opacity: 0.5 })).toEqual([
    0, 128, 128, 128, 34, 255, 255, 255, 128,
  ]);
});
test('rejects unsupported modes and retains the original v1 format for unmasked recipes', () => {
  const base = { effectId: 'invert' };
  expect(parseLayer({ ...base, blend: 'normal', tone: 'all' })).toEqual(parseLayer(base));
  expect(() => parseLayer({ ...base, blend: 'luma' })).toThrow('blend');
  expect(() => parseLayer({ ...base, tone: 'blue' })).toThrow('tone');
  const doc = parseRecipe({ version: 1, layers: [{ ...base, tone: 'midtones', blend: 'darken' }] });
  expect(parseRecipe(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
});

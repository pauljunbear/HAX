import { effectsConfig } from '../../effects';
import type { BrushMask } from '../../mask';
import { BLENDS, TONES } from '../../effects/blend';
import { renderStackInto, type ClosureResult } from '../../effects/renderStack';
import { applyLayer, type LayerSpec, PrefixRenderCache } from '../LayerPipeline';

function dab(column: number, opacity: number): BrushMask {
  return {
    inverted: false,
    strokes: [
      {
        mode: 'paint',
        radius: 0.5,
        softness: 0,
        opacity,
        points: [[(column + 0.5) / 3, 0.5]],
      },
    ],
  };
}

function source() {
  return {
    width: 3,
    height: 1,
    data: new Uint8ClampedArray([1, 2, 3, 4, 62, 92, 173, 129, 255, 206, 194, 0]),
  };
}

test('masking mixes the already-rounded layer and the input, including alpha and every tone/blend combination', () => {
  const partial = dab(1, 0.5);
  const whole = { inverted: true, strokes: [] };
  for (const blend of BLENDS) {
    for (const tone of TONES) {
      for (const opacity of [0.37, 1]) {
        const spec: LayerSpec = {
          sig: '',
          params: {},
          blend,
          tone,
          opacity,
          filter: img => {
            img.data.fill(238);
          },
        };
        const full = source();
        applyLayer(full, spec);
        const masked = source();
        applyLayer(masked, { ...spec, mask: partial });
        expect(masked.data).toEqual(
          source().data.map((b, i) => (i >= 4 && i < 8 ? (127 * b + 128 * full.data[i]) / 255 : b))
        );
        const all = source();
        applyLayer(all, { ...spec, mask: whole });
        expect(all.data).toEqual(full.data);
      }
    }
  }
});

test('there is no expensive filter pass until some of a mask is painted', () => {
  const filter = jest.fn();
  const mask = dab(1, 1);
  mask.strokes[0].mode = 'erase';
  const spec = { sig: '', filter, params: {}, mask };
  applyLayer(source(), spec);
  expect(filter).not.toHaveBeenCalled();
  mask.inverted = true;
  applyLayer(source(), spec);
  expect(filter).toHaveBeenCalledTimes(1);
});

test('changing a stroke or inverting invalidates only its layer and later pixels', async () => {
  const cache = new PrefixRenderCache();
  const closures = new Map<string, ClosureResult>();
  const invert = { effectId: 'invert', settings: {} };
  async function evaluate(mask?: BrushMask) {
    const image = source();
    const count = await renderStackInto(
      image,
      [invert, { ...invert, mask }, invert],
      cache,
      closures
    );
    return { count, data: image.data };
  }
  const masked = dab(1, 1);
  const base = source().data;
  const inverted = base.map((v, i) => (i % 4 === 3 ? v : 255 - v));
  expect(await evaluate()).toEqual({ count: 3, data: inverted });
  expect(await evaluate(masked)).toEqual({
    count: 2,
    data: base.map((v, i) => (i >= 4 && i < 8 ? inverted[i] : v)),
  });
  expect((await evaluate(dab(1, 1))).count).toBe(0);
  masked.strokes[0].points[0][0] = 1 / 6;
  expect(await evaluate(masked)).toEqual({
    count: 2,
    data: base.map((v, i) => (i < 4 ? inverted[i] : v)),
  });
  masked.inverted = true;
  expect(await evaluate(masked)).toEqual({
    count: 2,
    data: base.map((v, i) => (i < 4 ? v : inverted[i])),
  });
  expect((await evaluate({ ...masked, strokes: [] })).data).toEqual(inverted);
  expect((await evaluate({ inverted: false, strokes: [] })).data).toEqual(base);
  expect(closures.size).toBe(1);
});

test.each(Object.keys(effectsConfig))(
  '%s changes only the painted part of a transparent frame',
  async effectId => {
    const width = 27;
    const height = 17;
    const frame = () => ({
      width,
      height,
      data: Uint8ClampedArray.from(
        { length: width * height * 4 },
        (_, i) => (i * 59 + (i >> 4)) % 256
      ),
    });
    const layer = { effectId, settings: {} };
    const full = frame();
    const masked = frame();
    const mask = dab(1, 1);
    mask.strokes[0].radius = 4.5 / height;
    const uncached = new PrefixRenderCache(0);
    await renderStackInto(full, [layer], uncached);
    await renderStackInto(masked, [{ ...layer, mask }], uncached);
    const expected = frame().data.map((value, i) => {
      const pixel = i >> 2;
      const distance = Math.hypot((pixel % width) - 13, Math.floor(pixel / width) - 8);
      const t = Math.min(1, Math.max(0, 5 - distance));
      const amount = Math.round(255 * t * t * (3 - 2 * t));
      return (value * (255 - amount) + full.data[i] * amount) / 255;
    });
    expect(masked.data).toEqual(expected);
  }
);

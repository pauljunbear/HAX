import { zlibSync } from 'fflate';
import type { BrushMask } from '../../mask';
import { BLENDS } from '../../effects/blend';
import { buildSpecs, type SerializableLayer } from '../../effects/renderStack';
import { PrefixRenderCache } from '../../performance/LayerPipeline';
import { StudioRenderer } from '../studioRenderer';

function photo() {
  const image = new ImageData(257, 3);
  for (let i = 0; i < image.width * image.height; i++) {
    image.data.set(
      [i & 255, 255 - (i & 255), (i * 37) & 255, i < 257 ? 0 : i < 514 ? 127 : 255],
      4 * i
    );
  }
  return image;
}

const effects: SerializableLayer[] = [
  { effectId: 'toneCurve', settings: { amount: 0.31 } },
  { effectId: 'contrast', settings: { value: 21 } },
  { effectId: 'brightness', settings: { value: -56 } },
  { effectId: 'exposure', settings: { exposure: 57, gamma: 87, blackPoint: 3, whitePoint: 199 } },
  { effectId: 'posterize', settings: { levels: 11, opacity: 0.61 } },
  { effectId: 'invert', settings: {} },
];
const mask: BrushMask = {
  inverted: true,
  strokes: [],
  subject: {
    label: 'Half',
    width: 1,
    height: 1,
    alpha: btoa(String.fromCharCode(...zlibSync(new Uint8Array([127])))),
  },
};

async function compare(
  layers: SerializableLayer[],
  preview = new StudioRenderer('preview'),
  cache = new PrefixRenderCache()
) {
  const specs = await buildSpecs(layers);
  const a = photo(),
    b = photo();
  new PrefixRenderCache(0).render(a, specs);
  const result = preview.render(b, specs, cache);
  expect(b.data).toEqual(a.data);
  return result;
}

test.each(BLENDS)(
  'all supported channel adjustments match ordinary CPU rendering with %s blending',
  async blend => {
    const stack = effects.map((s, i) => ({ ...s, blend, opacity: (i + 1) / 7 }));
    const result = await compare(stack);
    expect(result).toMatchObject({ engine: 'LUT', recomputed: stack.length });
  }
);

test('tonal selections, spatial effects and channel-coupled filters never run through the table', async () => {
  const layers: SerializableLayer[] = [
    { ...effects[1], tone: 'highlights', mask },
    { effectId: 'grayscale', settings: {} },
    { effectId: 'pixelate', settings: { pixelSize: 3 } },
  ];
  expect((await compare(layers)).engine).toBeUndefined();
});

test('a color mask resolves again after edits upstream, brush edits, inversion, or a move, and a cache hit skips work', async () => {
  const preview = new StudioRenderer('preview');
  const cache = new PrefixRenderCache();
  const picked: BrushMask = {
    inverted: false,
    color: { samples: [[32, 223, 160]], tolerance: 0.32, softness: 0.45 },
    strokes: [
      {
        mode: 'erase',
        radius: 0.45,
        opacity: 0.8,
        softness: 0.8,
        edge: 0.45,
        points: [[0.5, 0.8]],
      },
    ],
  };
  const recipe = (range: BrushMask, value = 0): SerializableLayer[] => [
    { effectId: 'brightness', settings: { value } },
    { ...effects[5], mask: range },
    { effectId: 'grayscale', settings: {} },
  ];
  for (const [layers, count] of [
    [recipe(picked), 3],
    [recipe(picked), 0],
    [recipe(picked, 50), 3],
    [recipe({ ...picked, inverted: true }, 50), 2],
    [recipe({ ...picked, strokes: [] }, 50), 2],
    [recipe({ ...picked, motion: { x: 0.1, y: 0, scale: 1.2, progress: 0.65 } }, 50), 2],
  ] as const) {
    expect((await compare(layers, preview, cache)).recomputed).toBe(count);
  }
});

test.each(['wrong pixels', 'no context', 'driver exception'])(
  'a failed probe (%s) keeps large partial masks on the CPU',
  async reason => {
    const render = jest.fn(() => {
      if (reason === 'driver exception') throw new Error('Device failed');
      return reason === 'no context' ? null : new ImageData(256, 256);
    });
    const preview = new StudioRenderer('preview', { render });
    const specs = await buildSpecs([{ ...effects[5], mask }]);
    const draw = () => {
      const image = new ImageData(900, 600);
      const result = preview.render(image, specs, new PrefixRenderCache());
      expect(result.engine).toBe('LUT');
      expect([...image.data.slice(0, 4)]).toEqual([128, 128, 128, 0]);
    };
    draw();
    await new Promise(resolve => setTimeout(resolve, 0));
    draw();
    expect(render).toHaveBeenCalledTimes(1);
  }
);

test('hard masks skip GPU setup and cached edits preserve exactly the CPU output', async () => {
  const render = jest.fn(() => null);
  const preview = new StudioRenderer('preview', { render });
  const hard: BrushMask = {
    inverted: false,
    strokes: [{ mode: 'paint', points: [[0.5, 0.5]], opacity: 1, softness: 0, radius: 0.5 }],
  };
  const cache = new PrefixRenderCache();
  await compare([{ ...effects[5], mask }], preview);
  preview.render(
    new ImageData(900, 600),
    await buildSpecs([{ ...effects[5], mask: hard }]),
    new PrefixRenderCache()
  );
  for (const [i, effect] of effects.entries()) {
    const layers = [effects[0], effects[1], { ...effect, mask: hard }, effects[0]];
    expect((await compare(layers, preview, cache)).recomputed).toBe(i === 0 ? 4 : 2);
    expect((await compare(layers, preview, cache)).recomputed).toBe(0);
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(render).not.toHaveBeenCalled();
});

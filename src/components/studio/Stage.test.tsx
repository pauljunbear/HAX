import { waitFor } from '@testing-library/react';
import { parseLayer } from '@/lib/recipe';
import { localStrength } from './Stage';
import { Session, blend } from './surface';

it.each(['advancedDithering', 'gradientMap', 'unifiedGlitch', 'brightness'])(
  'matches the independent render of %s at partial strengths, including alpha',
  async effectId => {
    const source = new ImageData(31, 23);
    for (let i = 0; i < source.data.length; i++) source.data[i] = (i * 73 + 17) % 256;
    const layer = parseLayer({
      effectId,
      settings: effectId === 'brightness' ? { value: 21 } : {},
    });
    expect(localStrength([layer])).toBe(true);
    const session = new Session(source);
    try {
      const full = await session.render([layer]);
      const original = full.data.slice();
      for (const opacity of [0, 0.01, 0.23, 0.5, 0.73, 0.99, 1]) {
        const rendered = await session.render([{ ...layer, opacity }]);
        for (const mix of [0, 0.62, 1]) {
          const direct = blend(source, full.data, mix, opacity);
          expect(
            Buffer.from(direct.data).equals(Buffer.from(blend(source, rendered.data, mix).data))
          ).toBe(true);
        }
      }
      expect(full.data).toEqual(original);
    } finally {
      session.close();
    }
  }
);

it('leaves masked, blended, hidden and layered edits on the full renderer', () => {
  const layer = parseLayer({ effectId: 'advancedDithering' });
  expect(localStrength([])).toBe(false);
  expect(localStrength([layer, layer])).toBe(false);
  expect(localStrength([{ ...layer, visible: false }])).toBe(false);
  expect(localStrength([{ ...layer, mask: { strokes: [], inverted: false } }])).toBe(false);
  expect(localStrength([{ ...layer, blend: 'multiply' }])).toBe(false);
  expect(localStrength([{ ...layer, tone: 'shadows' }])).toBe(false);
});

test('the same card previews the intended placement, preserving the current blend and later layers', async () => {
  const { Thumbnails, effects } = await import('./Library');
  const thumbs = new Thumbnails(new ImageData(11, 8));
  const base = {
    version: 1 as const,
    mix: 0.7,
    layers: [
      parseLayer({ effectId: 'brightness', blend: 'multiply', opacity: 0.42 }),
      parseLayer({ effectId: 'invert' }),
    ],
  };
  const choice = effects.find(c => c.id === 'advancedDithering')!;
  const render = jest.spyOn(Session.prototype, 'render');
  const canvas = document.createElement('canvas');
  try {
    thumbs.show(choice, canvas, base);
    thumbs.show(choice, canvas, base, 0);
    await waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    expect(render.mock.calls[0][0]).toEqual([...base.layers, ...choice.layers]);
    expect(render.mock.calls[1][0]).toEqual([
      { ...choice.layers[0], opacity: 0.42, blend: 'multiply' },
      base.layers[1],
    ]);
    expect(base.layers.map(l => l.effectId)).toEqual(['brightness', 'invert']);
  } finally {
    render.mockRestore();
    thumbs.close();
  }
});

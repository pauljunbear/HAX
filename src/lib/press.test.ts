import { PRESS_STYLES } from './effects/pressScreen';
import { renderStackInto } from './effects/renderStack';
import { PrefixRenderCache } from './performance/LayerPipeline';
import { pressRecipe, suggestPress } from './press';
import { MAX_LAYERS, parseRecipe } from './recipe';

function photo(tone: (x: number, y: number) => number) {
  const frame = new ImageData(128, 64);
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const value = tone(x, y);
      frame.data.set([value, value, value, 255], (y * frame.width + x) * 4);
    }
  }
  return frame;
}

const graded = photo(x => 35 + 1.45 * x);

test.each([
  ['Halftone', graded],
  ['Weave', photo(x => 96 + x / 4)],
  ['Engraving', photo(x => 10 + x / 3)],
  ['Ripple', photo(x => 250 - x / 3)],
  ['Contour', photo(x => (x < 64 ? 10 : 245))],
  ['Mezzotint', photo((x, y) => ((x + y) % 2 ? 175 : 80))],
] as const)('recommends %s for its tonal or detail profile', (name, frame) => {
  const { styles, suggestion } = suggestPress(frame, 'PRESS');
  expect(PRESS_STYLES[styles[0].style]).toBe(name);
  expect(suggestion).toContain(name);
  expect(suggestion.length).toBeLessThan(70);
  expect(styles.map(style => style.style).sort()).toEqual([0, 1, 2, 3, 4, 5]);
});

test('hidden colors do not steer a recommendation or change the source', () => {
  const frame = photo(x => (x < 16 ? 40 : 255));
  for (let i = 3; i < frame.data.length; i += 4)
    if ((i >> 2) % frame.width >= 16) frame.data[i] = 0;
  const before = frame.data.slice();
  expect(suggestPress(frame, 'PRESS').suggestion).toContain('Engraving');
  expect(frame.data).toEqual(before);
  frame.data.fill(0);
  expect(suggestPress(frame, 'PRESS').styles).toHaveLength(6);
});

test('reshuffling changes only the tuning and can be replayed', () => {
  const initial = suggestPress(graded, 'PRESS');
  const next = suggestPress(graded, 'new print');
  expect(next.styles).not.toEqual(initial.styles);
  expect(next.styles.map(s => s.style)).toEqual(initial.styles.map(s => s.style));
  expect(suggestPress(graded, 'PRESS')).toEqual(initial);
  for (const { density, angle, opacity } of [...initial.styles, ...next.styles]) {
    expect(density).toBeGreaterThanOrEqual(22);
    expect(density).toBeLessThanOrEqual(62);
    expect(angle).toBeGreaterThanOrEqual(0);
    expect(angle).toBeLessThanOrEqual(180);
    expect(opacity).toBeGreaterThanOrEqual(0.5);
    expect(opacity).toBeLessThanOrEqual(0.75);
  }
});

test('each print stays editable, preserves the base stack and produces distinct pixels', async () => {
  const base = parseRecipe({
    version: 1,
    layers: [
      { effectId: 'invert', locked: true },
      { effectId: 'contrast', visible: false },
    ],
    mix: 0.85,
  });
  const before = JSON.stringify(base);
  const prints = new Set<string>();
  const cache = new PrefixRenderCache();
  for (const entry of suggestPress(graded, 'PRESS').styles) {
    const recipe = pressRecipe(base, entry, true, 75);
    expect(recipe.mix).toBe(base.mix);
    expect(recipe.layers.slice(0, -1)).toEqual(base.layers);
    expect(recipe.layers.at(-1)).toMatchObject({
      effectId: 'pressScreen',
      opacity: entry.opacity,
      settings: {
        keepColor: 1,
        phase: 75,
        style: entry.style,
        density: entry.density,
        angle: entry.angle,
      },
    });
    const data = graded.data.slice();
    await renderStackInto(
      { width: graded.width, height: graded.height, data },
      recipe.layers,
      cache
    );
    prints.add(Buffer.from(data).toString('base64'));
  }
  expect(prints.size).toBe(6);
  expect(JSON.stringify(base)).toBe(before);
});

test('the recipe parser rejects a fractional phase, invalid style and overflowing stack', () => {
  const empty = parseRecipe({ version: 1, layers: [] });
  const style = suggestPress(graded, 'PRESS').styles[0];
  expect(() => pressRecipe(empty, style, false, 1.5)).toThrow();
  expect(() => pressRecipe(empty, { ...style, style: 6 }, true, 0)).toThrow();
  const full = parseRecipe({ version: 1, layers: Array(MAX_LAYERS).fill({ effectId: 'invert' }) });
  expect(() => pressRecipe(full, style, true, 100)).toThrow();
});

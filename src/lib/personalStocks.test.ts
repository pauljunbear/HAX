import { renderStackInto } from './effects/renderStack';
import { PrefixRenderCache } from './performance/LayerPipeline';
import { STARTER_STOCKS } from './personalStocks';
import { mixPixels, parseRecipe, stringifyRecipe, type Recipe } from './recipe';

test('each starter can be identified and saved as an editable still', () => {
  expect(STARTER_STOCKS).toHaveLength(12);
  expect(new Set(STARTER_STOCKS.map(stock => stock.id)).size).toBe(12);
  expect(new Set(STARTER_STOCKS.map(stock => stock.name.toLowerCase())).size).toBe(12);
  for (const { id, recipe } of STARTER_STOCKS) {
    expect(id).toMatch(/^film-[a-z0-9-]+$/);
    expect(recipe.layers.some(l => l.effectId === 'unifiedFilm')).toBe(true);
    expect(recipe.layers.every(l => l.visible && !l.locked && !l.mask && !l.animation)).toBe(true);
    expect(parseRecipe(JSON.parse(stringifyRecipe(recipe)))).toEqual(recipe);
  }
});

test.each(['color', 'monochrome'])('each %s comparison is distinct and repeatable', async mode => {
  const width = 64;
  const height = 40;
  const source = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const level = Math.round((255 * x) / (width - 1));
      const rgb = mode === 'color' ? [level, y * 6, 255 - level] : [level, level, level];
      source.set([...rgb, 255], 4 * (y * width + x));
    }
  }

  async function render({ layers, mix }: Recipe) {
    const data = source.slice();
    await renderStackInto({ data, width, height }, layers, new PrefixRenderCache());
    mixPixels(source, data, mix);
    return Buffer.from(data).toString('base64');
  }

  const seen = new Set([Buffer.from(source).toString('base64')]);
  for (const { recipe } of STARTER_STOCKS) {
    const pixels = await render(recipe);
    expect(seen.has(pixels)).toBe(false);
    seen.add(pixels);
    const reopened = parseRecipe(JSON.parse(stringifyRecipe(recipe)));
    expect(await render(reopened)).toBe(pixels);
    expect(await render({ ...recipe, layers: recipe.layers.slice(0, 1) })).not.toBe(pixels);
  }
});

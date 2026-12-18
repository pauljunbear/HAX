import { effectsConfig, FILM_STOCKS } from '../src/lib/effects';
import { renderStackInto } from '../src/lib/effects/renderStack';
import { LOOKS } from '../src/lib/looks/looks';
import { PrefixRenderCache } from '../src/lib/performance/LayerPipeline';
import { changes, settingLabels, variantNames } from '../src/lib/presets';
import { parseRecipe } from '../src/lib/recipe';
import { studies } from './atlasRecipes';

test('every effect, stock, look and mix has an editable example with its own local link', () => {
  const catalog = studies();
  const effects = catalog.filter(s => s.group === 'Filters' || s.group === 'Legacy');
  expect(effects.map(s => s.layers[0].effectId).sort()).toEqual(Object.keys(effectsConfig).sort());
  const looks = catalog.filter(s => s.group === 'Looks' || s.group === 'Mixes');
  expect(looks.map(s => s.title).sort()).toEqual(LOOKS.map(l => l.name).sort());
  expect(catalog.filter(s => s.group === 'Film').map(s => s.title)).toEqual(
    FILM_STOCKS.map(stock => stock.displayName ?? stock.name)
  );
  const links = new Set<string>();
  for (const { slug, layers } of catalog) {
    const recipe = parseRecipe({ version: 1, layers });
    for (let n = 1; n <= recipe.layers.length; n++) {
      const id = n === recipe.layers.length ? slug : slug + '-step-' + n;
      expect(id).toMatch(/^(mix|effect|look)-[a-z0-9-]{1,90}$/);
      expect(links.has(id)).toBe(false);
      links.add(id);
    }
  }
});

test('named preset menus match the valid numeric positions in the engine', () => {
  const labels = settingLabels();
  for (const [id, effect] of Object.entries(effectsConfig)) {
    const names = variantNames(id);
    if (effect.presetNames) expect(Object.values(names)).toContainEqual(effect.presetNames);
    for (const [key, values] of Object.entries(names)) {
      expect(effect.settings?.find(s => s.id === key)).toMatchObject({
        min: 0,
        max: values.length - 1,
        step: 1,
      });
      expect(labels[id][key].names).toEqual(values);
    }
  }
});

test('every tuned example changes pixels on a 16-by-16-by-16 RGB cube', async () => {
  const width = 64,
    height = 64;
  const source = new Uint8ClampedArray(4 * width * height);
  let offset = 0;
  for (let red = 0; red <= 255; red += 17) {
    for (let green = 0; green <= 255; green += 17) {
      for (let blue = 0; blue <= 255; blue += 17) {
        source.set([red, green, blue, 255], offset);
        offset += 4;
      }
    }
  }
  for (const [effectId, settings] of Object.entries(changes)) {
    const frame = { width, height, data: source.slice() };
    const recipe = parseRecipe({ version: 1, layers: [{ effectId, settings }] });
    await renderStackInto(frame, recipe.layers, new PrefixRenderCache());
    expect({ effectId, changed: frame.data.some((v, i) => source[i] !== v) }).toEqual({
      effectId,
      changed: true,
    });
  }
});

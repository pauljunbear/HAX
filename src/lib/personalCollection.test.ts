import { finishSettings, printLayer, type Reading } from './development';
import { renderStackInto } from './effects/renderStack';
import { PrefixRenderCache } from './performance/LayerPipeline';
import { personalCollection } from './personalCollection';
import { filmLayer, stockIssue } from './personalStocks';
import { myPrint, PROFILE_FORMAT, type PrintProfile } from './printProfile';
import { parseRecipe, stringifyRecipe } from './recipe';

const reading: Reading = {
  low: 22,
  mid: 112,
  high: 228,
  monochrome: false,
  fineDetail: false,
  reason: 'Balanced light',
};

const profile: PrintProfile = { format: PROFILE_FORMAT, scores: [2, -3, 1, -2] };

test('the three stocks travel as editable recipes with no profile or photo required to reopen', () => {
  const stocks = personalCollection(reading);
  expect(stocks.map(s => s.id)).toEqual(['film-contact', 'film-window', 'film-afterlight']);
  expect(new Set(stocks.map(s => filmLayer(s.recipe)?.settings.preset)).size).toBe(3);
  expect(stocks).toEqual(personalCollection(reading, { ...profile, scores: [0, 0, 0, 0] }));
  expect(printLayer(stocks[0].recipe)?.settings).toEqual({
    ...finishSettings('Metered', reading),
    precision: 1,
  });
  for (const { recipe } of stocks) {
    expect(stockIssue(recipe)).toBe('');
    expect(parseRecipe(JSON.parse(stringifyRecipe(recipe)))).toEqual(recipe);
    expect(recipe.layers.every(l => l.visible && !l.locked)).toBe(true);
  }
});

test('the same preferences follow each new frame without replacing the film or stacking prints', () => {
  const plain = personalCollection(reading);
  const fitted = personalCollection(reading, profile);
  const dark = personalCollection({ ...reading, mid: 32 }, profile);
  const shared = myPrint(reading, profile);
  expect(printLayer(fitted[0].recipe)?.settings).toEqual(shared);
  fitted.forEach(({ recipe }, index) => {
    expect(filmLayer(recipe)).toEqual(filmLayer(plain[index].recipe));
    expect(recipe.layers.filter(l => l.effectId === 'darkroom')).toHaveLength(1);
    const finish = printLayer(recipe)!.settings;
    expect(finish).toMatchObject({
      paper: shared.paper,
      crossover: shared.crossover,
      precision: 1,
    });
    expect(finish.push).toBeGreaterThan(printLayer(plain[index].recipe)!.settings.push);
    expect(finish.bloom).toBeGreaterThan(printLayer(plain[index].recipe)!.settings.bloom);
    expect(finish.silver).toBeLessThan(printLayer(plain[index].recipe)!.settings.silver);
    expect(printLayer(dark[index].recipe)!.settings.push).toBeGreaterThan(finish.push);
  });
});

test('full-strength votes and difficult negatives always produce legal print settings', () => {
  for (const sign of [-3, 3]) {
    for (const mid of [0, 255]) {
      for (const fineDetail of [false, true]) {
        const stocks = personalCollection(
          { ...reading, low: 0, mid, high: 255, fineDetail },
          { ...profile, scores: Array(4).fill(sign) }
        );
        const [contact, window, afterlight] = stocks.map(s => printLayer(s.recipe)!.settings);
        expect(window.push).toBeGreaterThan(contact.push);
        expect(afterlight.push).toBeLessThan(contact.push);
        expect(afterlight.silver).toBeGreaterThan(window.silver);
      }
    }
  }
});

test('a monochrome frame stays neutral even with warm paper and split tone selected', async () => {
  const width = 128,
    height = 48;
  const levels: number[] = [];
  for (const { recipe } of personalCollection({ ...reading, monochrome: true }, profile)) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const tone = 2 * (i % width);
      data.set([tone + 1, tone, tone, 255], 4 * i);
    }
    await renderStackInto({ data, width, height }, recipe.layers, new PrefixRenderCache());
    let sum = 0;
    let cast = 0;
    for (let i = 0; i < data.length; i += 4) {
      cast = Math.max(cast, Math.abs(data[i] - data[i + 1]), Math.abs(data[i] - data[i + 2]));
      sum += data[i];
    }
    expect(cast).toBe(0);
    levels.push(sum / (width * height));
  }
  const [contact, window, afterlight] = levels;
  expect(window).toBeGreaterThan(contact);
  expect(afterlight).toBeLessThan(contact);
});

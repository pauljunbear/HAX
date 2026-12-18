import { STARTER_STOCKS } from './personalStocks';
import { MAX_LAYERS, parseLayer, parseRecipe } from './recipe';
import { meterPhoto, finishSettings, PRINT_FINISHES, printLayer, setPrint } from './development';

const photo = (pixels: number[][]) => ({
  width: pixels.length,
  height: 1,
  data: new Uint8ClampedArray(pixels.flat()),
});
const mono = (v: number) => [v, v, v, 255];

test('metering ignores hidden colors and adapts to both ends of the tonal range', () => {
  const black = [0, 0, 0, 0];
  const poison = [255, 0, 255, 0];
  const meter = (clear: number[]) =>
    meterPhoto(photo([clear, mono(34), mono(42), mono(252), clear]))!;
  expect(meterPhoto(photo([poison, black]))).toBeNull();
  expect(meter(black)).toEqual(meter(poison));
  const dark = finishSettings('Metered', meter(poison));
  expect(dark).toMatchObject({ crossover: 0, paper: 0 });
  expect(dark.push).toBeGreaterThan(0);
  const bright = meterPhoto(photo([mono(210), mono(215)]))!;
  expect(finishSettings('Metered', bright).push).toBeLessThan(0);
  expect(dark.shoulder).toBeGreaterThan(finishSettings('Metered', bright).shoulder);
  const detail = meterPhoto(photo([mono(0), mono(220), mono(0), mono(220)]))!;
  const smooth = meterPhoto(photo([mono(0), mono(0), mono(0), mono(0)]))!;
  expect(detail.fineDetail).toBe(true);
  expect(smooth.fineDetail).toBe(false);
  expect(finishSettings('Metered', detail).silver).toBeLessThan(
    finishSettings('Metered', smooth).silver
  );
});
test('each finish travels as an ordinary layer and changing paper never stacks up prints', () => {
  const base = STARTER_STOCKS[2].recipe;
  const reading = meterPhoto(photo([[176, 136, 118, 255]]))!;
  let edit = base;
  for (const finish of PRINT_FINISHES) {
    const settings = finishSettings(finish, reading);
    edit = setPrint(edit, settings);
    expect(printLayer(edit)?.settings).toEqual(settings);
    expect(edit.layers.length).toBe(base.layers.length + 1);
    expect(parseRecipe(JSON.parse(JSON.stringify(edit)))).toEqual(edit);
  }
  expect(setPrint(edit, null)).toEqual(base);
});
test('locked and selective prints are protected even when another print is added', () => {
  const original = STARTER_STOCKS[0].recipe;
  for (const options of [
    { locked: true },
    { visible: false },
    { tone: 'shadows' },
    { opacity: 0 },
  ]) {
    const layer = parseLayer({ effectId: 'darkroom', ...options });
    const edited = { ...original, layers: [...original.layers, layer], mix: 0.53 };
    const next = setPrint(edited, { paper: 35 });
    expect(next.layers.at(-2)).toBe(layer);
    expect(next.mix).toBe(0.53);
    expect(setPrint(next, null)).toEqual(edited);
    expect(() => setPrint({ ...edited, layers: Array(MAX_LAYERS).fill(layer) }, {})).toThrow(
      /room/
    );
  }
});

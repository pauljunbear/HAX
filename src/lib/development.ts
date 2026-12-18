import { MAX_LAYERS, parseLayer, type Recipe } from './recipe';

export const PRINT_FINISHES = ['Metered', 'Pearl', 'Ember', 'Slate'] as const;
export type PrintFinish = (typeof PRINT_FINISHES)[number];

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;

export function meterPhoto({ data, width, height }: Pixels) {
  const histogram = new Uint32Array(256);
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 65536)));
  let samples = 0;
  let neutral = 0;
  let textured = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = 4 * (y * width + x);
      if (data[i + 3] < 128) continue;
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      const light = (54 * r + 183 * g + 19 * b + 128) >> 8;
      histogram[light]++;
      samples++;
      if (Math.max(r, g, b) - Math.min(r, g, b) <= 8) neutral++;
      if (
        x > 0 &&
        x < width - 1 &&
        data[i - 1] >= 128 &&
        data[i + 7] >= 128 &&
        Math.abs(2 * g - data[i - 3] - data[i + 5]) >= 32
      )
        textured++;
    }
  }
  if (!samples) return null;
  function percentile(p: number) {
    let remaining = Math.ceil(p * samples);
    for (let i = 0; i < 255; i++) if ((remaining -= histogram[i]) <= 0) return i;
    return 255;
  }
  const low = percentile(0.05),
    mid = percentile(0.5),
    high = percentile(0.97);
  const monochrome = neutral / samples > 0.94;
  const fineDetail = textured / samples > 0.12;
  const light =
    mid < 78
      ? 'Low light'
      : mid > 176
        ? 'High key'
        : high - low > 206
          ? 'High contrast'
          : 'Balanced light';
  const reason = [
    light,
    ...(high >= 235 ? ['bright highlights'] : []),
    ...(monochrome ? ['near monochrome'] : []),
    ...(fineDetail ? ['fine texture'] : []),
  ].join(', ');
  return { low, mid, high, monochrome, fineDetail, reason };
}

export type Reading = NonNullable<ReturnType<typeof meterPhoto>>;

export function finishSettings(finish: PrintFinish, reading: Reading) {
  const { mid, high, low, monochrome, fineDetail } = reading;
  const seed = 37;
  const precision = 0;
  switch (finish) {
    case 'Pearl':
      return {
        push: 0.25,
        shoulder: 74,
        crossover: 8,
        paper: 22,
        bloom: 42,
        silver: 10,
        seed,
        precision,
      };
    case 'Ember':
      return {
        push: 0.5,
        shoulder: 48,
        crossover: 64,
        paper: 46,
        bloom: 28,
        silver: 42,
        seed,
        precision,
      };
    case 'Slate':
      return {
        push: -0.25,
        shoulder: 18,
        crossover: -36,
        paper: -54,
        bloom: 5,
        silver: 32,
        seed,
        precision,
      };
    case 'Metered':
      return {
        push: mid < 56 ? 0.75 : mid < 96 ? 0.5 : mid > 193 ? -0.5 : mid > 159 ? -0.25 : 0,
        shoulder: Math.min(85, Math.round(18 + Math.max(0, high - 180) * 0.86)),
        crossover: monochrome ? 0 : high - low > 198 ? 14 : 32,
        paper: monochrome ? 0 : 12,
        bloom: high < 204 ? 0 : fineDetail ? 6 : 18,
        silver: fineDetail ? 4 : low < 16 ? 12 : 23,
        seed,
        precision,
      };
  }
}

export function printLayer(recipe: Recipe) {
  const last = recipe.layers.at(-1);
  return last?.effectId === 'darkroom' &&
    !last.locked &&
    last.visible &&
    last.opacity > 0 &&
    !last.animation &&
    !last.mask &&
    !last.tone &&
    !last.blend
    ? last
    : undefined;
}

export function setPrint(recipe: Recipe, settings: Record<string, number> | null) {
  const previous = printLayer(recipe);
  const layers = previous ? recipe.layers.slice(0, -1) : recipe.layers;
  if (!settings) return { ...recipe, layers };
  if (layers.length >= MAX_LAYERS)
    throw new Error('Make room for one more layer before developing.');
  const layer = parseLayer({ ...previous, effectId: 'darkroom', settings });
  return { ...recipe, layers: [...layers, layer] };
}

import { blurPlane } from '../../performance/OptimizedBlur';
import { SRGB_TO_LINEAR, linearToSrgbByte, mulberry32 } from '../color-space';
import { smoothstep } from '../glow';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from '../types';

export const DARKROOM_EFFECT: EffectConfig = {
  label: 'Darkroom Print',
  category: 'Color',
  settings: [
    {
      id: 'push',
      label: 'Push / pull (stops)',
      min: -2,
      max: 2,
      step: 0.25,
      defaultValue: 0.25,
      description: 'Push to brighten the middle tones. Pull to deepen them.',
    },
    {
      id: 'shoulder',
      label: 'Highlight shoulder',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 30,
      description: 'Soften the brightest tones while keeping detail in the whites.',
    },
    {
      id: 'crossover',
      label: 'Color crossover',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: 24,
      description: 'Cool the shadows and warm the highlights. Move left to reverse the colors.',
    },
    {
      id: 'paper',
      label: 'Paper tone',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: 18,
      description: 'Choose cool white on the left or warm ivory on the right.',
    },
    {
      id: 'bloom',
      label: 'Highlight bloom',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 20,
      description: 'Spread a soft glow around bright areas.',
    },
    {
      id: 'silver',
      label: 'Silver grain',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 16,
      description: 'Add fine monochrome grain, strongest in the middle tones.',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 9999,
      step: 1,
      defaultValue: 37,
      description: 'Change the grain pattern without changing its strength.',
    },
    {
      id: 'precision',
      label: 'Fine print',
      min: 0,
      max: 1,
      step: 1,
      defaultValue: 0,
      description: 'Preserve highlight color and match silver grain to the size of the print.',
    },
  ],
};

// Keep diffusion planes under 768 pixels per side even at export size.
function highlightBloom({ data, width, height }: KonvaImageData, amount: number, fine = false) {
  const step = Math.ceil(Math.max(width, height) / 768);
  const w = Math.ceil(width / step),
    h = Math.ceil(height / step);
  const light = new Float32Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / step) * w;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      const luma =
        0.2126 * SRGB_TO_LINEAR[data[i]] +
        0.7152 * SRGB_TO_LINEAR[data[i + 1]] +
        0.0722 * SRGB_TO_LINEAR[data[i + 2]];
      if (luma > 0.43) {
        light[row + Math.floor(x / step)] += smoothstep(0.43, 0.95, luma) * data[i + 3];
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const rows = Math.min(step, height - y * step);
    for (let x = 0; x < w; x++) {
      const area = rows * Math.min(step, width - x * step);
      light[y * w + x] *= (0.48 * amount) / (255 * area);
    }
  }
  const scratch = new Float32Array(light.length);
  const edge = Math.max(w, h);
  if (fine) {
    const halo = new Float32Array(light.length);
    blurPlane(light, halo, scratch, w, h, Math.max(1.8, edge * 0.011));
    blurPlane(light, light, scratch, w, h, Math.max(0.8, edge * 0.003));
    for (let i = 0; i < light.length; i++) light[i] = 0.65 * light[i] + 0.35 * halo[i];
  } else {
    blurPlane(light, light, scratch, w, h, Math.max(1, edge * 0.008));
  }
  if (step === 1) return (x: number, y: number) => light[y * w + x];

  return (x: number, y: number) => {
    const u = Math.max(0, (x + 0.5) / step - 0.5);
    const v = Math.max(0, (y + 0.5) / step - 0.5);
    const left = Math.floor(u),
      top = Math.floor(v);
    const i = top * w + left;
    const j = top + 1 < h ? i + w : i;
    const dx = left + 1 < w ? 1 : 0;
    const a = light[i] + (light[i + dx] - light[i]) * (u - left);
    const b = light[j] + (light[j + dx] - light[j]) * (u - left);
    return a + (b - a) * (v - top);
  };
}

// A 1,200 px proof samples each grain cell at its center, the mean of the
// four 2,400 px samples. Below proof size, attenuate subpixel texture.
function silverField(width: number, height: number, strength: number, seed: number) {
  const size = Math.max(width, height) / 1200;
  const step = Math.min(1, 1 / size);
  const amplitude = strength * Math.min(1, size);
  const random = mulberry32(seed);
  let upper = new Float32Array(Math.ceil(width * step) + 1);
  let lower = new Float32Array(upper.length);
  let row = -2;
  return (x: number, y: number) => {
    const v = (y + 0.5) * step;
    while (row < Math.floor(v)) {
      const next = upper;
      upper = lower;
      lower = next;
      for (let i = 0; i < lower.length; i++) lower[i] = random() + random() - 1;
      row++;
    }
    const u = (x + 0.5) * step;
    const i = Math.floor(u);
    const a = upper[i] + (upper[i + 1] - upper[i]) * (u - i);
    const b = lower[i] + (lower[i + 1] - lower[i]) * (u - i);
    return amplitude * (a + (b - a) * (v - row));
  };
}

function finePrint({
  push,
  shoulder,
  crossover,
  paper,
  bloom,
  silver,
  seed,
}: Record<string, number>): KonvaFilterFunction {
  const gain = 2 ** push;
  // Roll off the brightest channel and apply its gain to all three. A separate
  // shoulder on each channel would rotate the hue of saturated highlights.
  const scale = SRGB_TO_LINEAR.map((linear, peak) => {
    if (!peak) return 1;
    const exposed = (gain * linear) / (1 + (gain - 1) * linear);
    const value = exposed <= 0.0031308 ? exposed * 12.92 : 1.055 * exposed ** (1 / 2.4) - 0.055;
    const rolled = value - 0.005 * shoulder * Math.max(0, value - 0.54) ** 2;
    return (255 * rolled) / peak;
  });
  const tint = Math.abs(paper) / 100;
  const red = paper < 0 ? 1 - 0.105 * tint : 1;
  const green = 1 - 0.035 * tint;
  const blue = paper > 0 ? 1 - 0.13 * tint : 1;

  return image => {
    const { width, height, data } = image;
    if (!width || !height) return;
    const glow = bloom ? highlightBloom(image, bloom / 100, true) : null;
    const noise = silver ? silverField(width, height, silver, seed) : null;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        if (!data[i + 3]) continue;
        const factor = scale[Math.max(data[i], data[i + 1], data[i + 2])];
        let r = data[i] * factor;
        let g = data[i + 1] * factor;
        let b = data[i + 2] * factor;
        const tone = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const split = 0.01 * crossover * (2 * tone - 1);
        const toe = 0.04 * tint * (1 - smoothstep(0, 0.26, tone));
        const veil = toe + (glow ? glow(x, y) * (1 - toe) : 0);
        r += 0.78 * split * r * (1 - r / 255);
        g -= 0.1 * split * g * (1 - g / 255);
        b -= 0.9 * split * b * (1 - b / 255);
        r = (r + veil * (255 - r)) * red;
        g = (g + veil * (255 - g)) * green;
        b = (b + veil * (255 - b)) * blue;
        let grain = 0;
        if (noise) {
          const room = Math.min(r, g, b, 255 - Math.max(r, g, b));
          grain = noise(x, y) * Math.min(4 * tone * (1 - tone), room / silver);
        }
        data[i] = r + grain;
        data[i + 1] = g + grain;
        data[i + 2] = b + grain;
      }
    }
  };
}

export function createDarkroom({
  push = 0,
  shoulder = 0,
  crossover = 0,
  paper = 0,
  bloom = 0,
  silver = 0,
  seed = 37,
  precision = 0,
}: Record<string, number>): KonvaFilterFunction {
  if (!push && !shoulder && !crossover && !paper && !bloom && !silver) return () => {};
  if (precision === 1) return finePrint({ push, shoulder, crossover, paper, bloom, silver, seed });

  const gain = 2 ** push;
  const tint = Math.abs(paper) / 100;
  const curve = (cast: number, absorption: number) =>
    SRGB_TO_LINEAR.map(linear => {
      const exposed = (gain * linear) / (1 + (gain - 1) * linear);
      const value = linearToSrgbByte(exposed) / 255;
      const rolled = value - 0.0065 * shoulder * Math.max(0, value - 0.55) ** 2;
      const split = 0.01 * crossover * cast * rolled * (1 - rolled) * (2 * rolled - 1);
      const print = rolled + split;
      const toe = 0.04 * tint * (1 - smoothstep(0, 0.26, print));
      return 255 * (print + toe) * (1 - tint * absorption);
    });
  const red = curve(0.78, paper < 0 ? 0.105 : 0);
  const green = curve(-0.1, 0.035);
  const blue = curve(-0.9, paper > 0 ? 0.13 : 0);

  return image => {
    const { data, width, height } = image;
    if (!width || !height) return;
    const glow = bloom ? highlightBloom(image, bloom / 100) : null;
    const random = mulberry32(Math.floor(seed));
    const previous = silver ? new Float32Array(width) : null;
    for (let y = 0; y < height; y++) {
      let left = 0;
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        let grain = 0;
        if (previous) {
          const sample = random() - 0.5;
          grain = silver * (0.61 * sample + 0.22 * (left + previous[x]));
          previous[x] = left = sample;
        }
        if (!data[i + 3]) continue;
        let r = red[data[i]],
          g = green[data[i + 1]],
          b = blue[data[i + 2]];
        if (glow) {
          const halo = glow(x, y);
          r += (255 - r) * halo;
          g += (255 - g) * halo;
          b += (255 - b) * halo;
        }
        const tone = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        grain *= 4 * tone * (1 - tone);
        data[i] = r + grain;
        data[i + 1] = g + grain;
        data[i + 2] = b + grain;
      }
    }
  };
}

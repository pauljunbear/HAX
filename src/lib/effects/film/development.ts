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
  ],
};

// Bin the highlight energy before blurring. Even at export size, only two
// single-channel planes with a long edge of at most 768 pixels are needed.
function highlightBloom({ data, width, height }: KonvaImageData, amount: number) {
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
  blurPlane(
    light,
    light,
    new Float32Array(light.length),
    w,
    h,
    Math.max(1, Math.max(w, h) * 0.008)
  );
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

export function createDarkroom({
  push = 0,
  shoulder = 0,
  crossover = 0,
  paper = 0,
  bloom = 0,
  silver = 0,
  seed = 37,
}: Record<string, number>): KonvaFilterFunction {
  if (!push && !shoulder && !crossover && !paper && !bloom && !silver) return () => {};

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

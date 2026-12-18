import { SRGB_TO_LINEAR, linearToSrgbByte } from './color-space';
import { smoothstep } from './glow';
import type { EffectConfig, KonvaFilterFunction } from './types';

const dye = { exposure: 0, contrast: 55, density: 65, balance: 45, fade: 16 };
export const DYE_TRANSFER_EFFECT: EffectConfig = {
  label: 'Dye Transfer',
  category: 'Color',
  settings: [
    {
      id: 'exposure',
      label: 'Exposure (EV)',
      min: -2,
      max: 2,
      step: 0.01,
      defaultValue: dye.exposure,
      description: 'Light reaching the three dye records, in stops.',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: dye.contrast,
      description: 'Steepen the middle of the print curve.',
    },
    {
      id: 'density',
      label: 'Dye density',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: dye.density,
      description: 'Increase separation between neighboring colors.',
    },
    {
      id: 'balance',
      label: 'Color balance',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: dye.balance,
      description: 'Warm shadows and cool highlights. Move left to reverse the cast.',
    },
    {
      id: 'fade',
      label: 'Black lift',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: dye.fade,
      description: 'Lift the darkest ink without bleaching the paper.',
    },
  ],
};

export function createDyeTransfer({
  exposure = dye.exposure,
  contrast = dye.contrast,
  density = dye.density,
  balance = dye.balance,
  fade = dye.fade,
}: Record<string, number>): KonvaFilterFunction {
  // A sigmoid in log exposure keeps the toe and shoulder smooth beyond a one-stop push.
  const scale = 2 ** exposure / 0.205;
  const slope = 0.77 + contrast * 0.007;
  const black = 0.015 + fade * 0.0024;
  const curve = SRGB_TO_LINEAR.map(linear => {
    const power = (linear * scale) ** slope;
    return black + ((1.04 - black) * power) / (1 + power);
  });
  const strength = density / 100;
  const cast = balance / 100;
  return ({ data }) => {
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const r = curve[data[i]],
        g = curve[data[i + 1]],
        b = curve[data[i + 2]];
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const split = cast * (0.5 - y) * (0.14 + y * (1 - y));
      // Difference terms keep neutral grays neutral at zero cast.
      data[i] = 255 * (y + (r - y) * (0.74 + 0.73 * strength) + 0.15 * strength * (b - g) + split);
      data[i + 1] =
        255 * (y + (g - y) * (0.74 + 0.64 * strength) + 0.08 * strength * (r - b) - 0.18 * split);
      data[i + 2] =
        255 * (y + (b - y) * (0.74 + 0.8 * strength) + 0.15 * strength * (g - r) - 1.18 * split);
    }
  };
}

const screen = { threshold: 76, reach: 12, angle: 30, intensity: 65, warmth: 28 };
export const CROSS_SCREEN_EFFECT: EffectConfig = {
  label: 'Cross Screen',
  category: 'Special FX',
  settings: [
    {
      id: 'threshold',
      label: 'Highlight threshold',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: screen.threshold,
      description: 'Only bright points above this tone can cast rays.',
    },
    {
      id: 'reach',
      label: 'Ray length (%)',
      min: 1,
      max: 30,
      step: 1,
      defaultValue: screen.reach,
      description: 'Length of each arm as a percentage of the long edge.',
    },
    {
      id: 'angle',
      label: 'Angle (°)',
      min: 0,
      max: 90,
      step: 1,
      defaultValue: screen.angle,
      description: 'Rotate the two perpendicular streaks.',
    },
    {
      id: 'intensity',
      label: 'Intensity',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: screen.intensity,
      description: 'Brightness of light scattered from glints.',
    },
    {
      id: 'warmth',
      label: 'Warmth',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: screen.warmth,
      description: 'Shift the rays from cool blue through neutral to amber.',
    },
  ],
};

export function createCrossScreen({
  threshold = screen.threshold,
  reach = screen.reach,
  angle = screen.angle,
  intensity = screen.intensity,
  warmth = screen.warmth,
}: Record<string, number>): KonvaFilterFunction {
  const minimum = SRGB_TO_LINEAR[Math.round(threshold * 2.55)];
  const tint = warmth * 0.007;
  const radians = (angle * Math.PI) / 180;
  return ({ width, height, data }) => {
    if (!width || !height || !intensity || minimum === 1) return;
    const longest = Math.max(width, height);
    // One candidate per small neighborhood bounds the number of rays and separates
    // tiny specular sources from broad, equally bright skies and sheets of paper.
    const cell = Math.max(1, Math.round(longest / 148));
    const columns = Math.ceil(width / cell),
      rows = Math.ceil(height / cell);
    const peaks = new Float32Array(rows * columns);
    const positions = new Uint32Array(peaks.length);
    const averages = new Float32Array(peaks.length);
    for (let cy = 0; cy < rows; cy++) {
      const endY = Math.min(height, (cy + 1) * cell);
      for (let cx = 0; cx < columns; cx++) {
        const endX = Math.min(width, (cx + 1) * cell);
        const bin = cy * columns + cx;
        let peak = 0,
          sum = 0;
        for (let y = cy * cell; y < endY; y++) {
          for (let x = cx * cell; x < endX; x++) {
            const i = 4 * (y * width + x);
            const light =
              ((0.2126 * SRGB_TO_LINEAR[data[i]] +
                0.7152 * SRGB_TO_LINEAR[data[i + 1]] +
                0.0722 * SRGB_TO_LINEAR[data[i + 2]]) *
                data[i + 3]) /
              255;
            sum += light;
            if (light > peak) {
              peak = light;
              positions[bin] = y * width + x;
            }
          }
        }
        peaks[bin] = peak;
        averages[bin] = sum / ((endX - cx * cell) * (endY - cy * cell));
      }
    }
    const radius = (longest * reach) / 100;
    const beam = longest / 930;
    const rays = new Float32Array(width * height);
    const dx = Math.cos(radians),
      dy = Math.sin(radians);
    function scatter(x: number, y: number, ux: number, uy: number, energy: number) {
      // Step along the dominant axis and split each sample between adjacent rows.
      const horizontal = Math.abs(ux) >= Math.abs(uy);
      const step = horizontal ? Math.abs(ux) : Math.abs(uy);
      const run = radius * step;
      for (let j = -Math.floor(run); j <= Math.floor(run); j++) {
        const t = Math.abs(j) / run;
        const light = (energy * (1 - t) ** 3) / (1 + 6 * t);
        const core = Math.max(1, beam * (1 + 1.8 / (1 + 24 * t)));
        const feather = core * 3;
        const col = x + (j * ux) / step,
          row = y + (j * uy) / step;
        const along = Math.round(horizontal ? col : row);
        if (along < 0 || along >= (horizontal ? width : height)) continue;
        const across = horizontal ? row : col;
        const end = Math.min(Math.ceil(across + feather), horizontal ? height : width);
        for (let k = Math.max(0, Math.floor(across - feather) + 1); k < end; k++) {
          const index = horizontal ? k * width + along : along * width + k;
          const d = (across - k) / core;
          const hot = Math.max(0, 1 - d * d);
          const haze = Math.max(0, 1 - (d * d) / 9);
          rays[index] += light * (hot * hot + 0.17 * haze * haze * haze);
        }
      }
    }
    for (let c = 0; c < peaks.length; c++) {
      const peak = peaks[c];
      if (peak <= minimum) continue;
      const row = Math.floor(c / columns),
        col = c % columns;
      let sum = 0,
        count = 0,
        highest = true;
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
        for (let x = Math.max(0, col - 1); x <= Math.min(columns - 1, col + 1); x++) {
          const neighbor = y * columns + x;
          if (peak < peaks[neighbor] || (peak === peaks[neighbor] && neighbor < c)) highest = false;
          sum += averages[neighbor];
          count++;
        }
      }
      if (!highest) continue;
      const energy =
        intensity *
        0.01 *
        smoothstep(minimum, 1, peak) *
        smoothstep(0.16, 0.84, peak - sum / count);
      if (!energy) continue;
      const x = positions[c] % width,
        y = Math.floor(positions[c] / width);
      scatter(x, y, dx, dy, energy);
      scatter(x, y, -dy, dx, energy);
    }
    for (let i = 0; i < rays.length; i++) {
      if (!rays[i] || !data[4 * i + 3]) continue;
      const light = Math.min(1, rays[i]);
      for (let ch = 0; ch < 3; ch++) {
        const j = 4 * i + ch;
        const base = SRGB_TO_LINEAR[data[j]];
        data[j] = linearToSrgbByte(base + (1 - base) * light * (1 + tint * (1 - ch)));
      }
    }
  };
}

const silver = { pivot: 58, reversal: 90, edge: 55, tint: -28, color: 12 };
export const SILVER_PRINT_EFFECT: EffectConfig = {
  label: 'Silver Reversal',
  category: 'Color',
  settings: [
    {
      id: 'pivot',
      label: 'Flash point',
      min: 10,
      max: 90,
      step: 1,
      defaultValue: silver.pivot,
      description: 'Tone at which highlights begin turning dark.',
    },
    {
      id: 'reversal',
      label: 'Reversal',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: silver.reversal,
      description: 'Strength of the reversed highlight tones.',
    },
    {
      id: 'edge',
      label: 'Edge lines',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: silver.edge,
      description: 'Outline transitions between light and dark emulsion.',
    },
    {
      id: 'tint',
      label: 'Toning',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: silver.tint,
      description: 'Move from steel blue through silver to sepia.',
    },
    {
      id: 'color',
      label: 'Original color',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: silver.color,
      description: 'Restore colors from the photograph.',
    },
  ],
};

export function createSilverPrint({
  pivot = silver.pivot,
  reversal = silver.reversal,
  edge = silver.edge,
  tint = silver.tint,
  color = silver.color,
}: Record<string, number>): KonvaFilterFunction {
  const split = pivot / 100;
  const amount = reversal / 100;
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const value = i / 255;
    const folded = value < split ? value / split : (1 - value) / (1 - split);
    table[i] = value * (1 - amount) + folded * amount;
  }
  return ({ data, width, height }) => {
    const tones = new Uint8ClampedArray(width * height);
    for (let i = 0; i < tones.length; i++) {
      tones[i] = 0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2];
    }
    const radius = Math.max(1, Math.round(Math.max(width, height) / 700));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x,
          j = 4 * i;
        if (!data[j + 3]) continue;
        const luma = tones[i];
        const left = x >= radius ? i - radius : i;
        const right = x + radius < width ? i + radius : i;
        const up = y >= radius ? i - radius * width : i;
        const down = y + radius < height ? i + radius * width : i;
        const contrast =
          ((tones[left] - luma) * data[4 * left + 3] +
            (tones[right] - luma) * data[4 * right + 3] +
            (tones[up] - luma) * data[4 * up + 3] +
            (tones[down] - luma) * data[4 * down + 3]) /
          (4 * 255 * 255);
        const tone = Math.max(0, Math.min(1, table[luma] + contrast * edge * 0.022));
        const ink = 255 * (0.015 + 0.97 * tone);
        const toneCast = tint * 1.55 * tone * (1 - tone);
        data[j] = ink + toneCast + ((data[j] - luma) * color) / 100;
        data[j + 1] = ink - 0.08 * toneCast + ((data[j + 1] - luma) * color) / 100;
        data[j + 2] = ink - 1.45 * toneCast + ((data[j + 2] - luma) * color) / 100;
      }
    }
  };
}

import { effectsConfig } from './effects';
import { ASCII_CHARSET_NAMES, ASCII_COLOR_NAMES } from './effects/ascii';
import { DITHER_ALGORITHM_NAMES, DITHER_PALETTE_NAMES } from './effects/dithering';
import { ENGRAVING_MODE_NAMES, ENGRAVING_PALETTES } from './effects/engraving';
import {
  PIXEL_SORT_DIRECTION_NAMES,
  PIXEL_SORT_KEY_NAMES,
  PIXEL_SORT_ORDER_NAMES,
} from './effects/pixelSort';
import { RISO_PALETTES, RISO_SCREEN_NAMES } from './effects/risograph';

type Settings = Record<string, number>;

/** Tuned examples for the gallery. Applying these leaves the engine defaults intact. */
export const changes: Record<string, Settings> = {
  brightness: { value: 17 },
  contrast: { value: 26 },
  saturation: { value: 73 },
  hue: { value: 115 },
  clarity: { amount: 63 },
  exposure: { exposure: -105 },
  colorBalance: { shadowCR: -42, shadowYB: 36, highCR: 32, highYB: -36 },
  splitTone: { shadowSat: 52, highlightSat: 46 },
  hslSecondary: { targetHue: 0, range: 50, hueShift: 114, satShift: 40 },
  channelMixer: { rFromR: 0, rFromB: 100, bFromR: 100, bFromB: 0 },
  colorTemperature: { temperature: 68, tint: 12 },
  cellular: { threshold: 0.4, cellSize: 4, iterations: 1, opacity: 0.75 },
};

export const modes: Record<string, Record<string, string[]>> = {
  unifiedMono: { tone: ['Gray', 'Sepia', 'Cyan', 'Cool', 'Warm'] },
  unifiedPattern: { pattern: ['Dots', 'Screen', 'Dither', 'Stipple'] },
  advancedDithering: {
    algorithm: DITHER_ALGORITHM_NAMES,
    palette: DITHER_PALETTE_NAMES,
  },
  risoPrint: {
    palette: RISO_PALETTES.map(p => p.name),
    screen: RISO_SCREEN_NAMES,
  },
  asciiArt: {
    charset: ASCII_CHARSET_NAMES,
    colorMode: ASCII_COLOR_NAMES,
  },
  pixelCascade: {
    direction: PIXEL_SORT_DIRECTION_NAMES,
    sortBy: PIXEL_SORT_KEY_NAMES,
    reverse: PIXEL_SORT_ORDER_NAMES,
  },
  engraving: {
    mode: ENGRAVING_MODE_NAMES,
    palette: ENGRAVING_PALETTES.map(p => p.name),
  },
  heatmap: { gradientType: ['Rainbow', 'Inferno', 'Grayscale', 'Viridis'] },
  orton: { blendMode: ['Screen', 'Overlay', 'Soft Light'] },
  doubleExposure: { blendMode: ['Screen', 'Multiply', 'Overlay'] },
  fractalNoise: { blendMode: ['Overlay', 'Multiply', 'Screen', 'Add', 'Normal', 'Difference'] },
};

export function variantNames(id: string): Record<string, string[]> {
  const config = effectsConfig[id];
  const variants = { ...modes[id] };
  if (config?.presetNames) {
    const key = config.settings?.find(s => s.id === 'preset' || s.id === 'style')?.id;
    if (key) variants[key] = config.presetNames;
  }
  return variants;
}

export function settingLabels(): Record<
  string,
  Record<string, { label: string; names?: string[] }>
> {
  return Object.fromEntries(
    Object.entries(effectsConfig).map(([id, config]) => {
      const names = variantNames(id);
      return [
        id,
        Object.fromEntries(
          (config.settings ?? []).map(({ id: key, label }) => [
            key,
            { label: label.split(' (0=')[0], names: names[key] },
          ])
        ),
      ];
    })
  );
}

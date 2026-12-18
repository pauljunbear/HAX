import { blurPlane } from '../performance/OptimizedBlur';
import { mulberry32 } from './color-space';
import { smoothstep } from './glow';
import type { EffectConfig, EffectSetting, KonvaFilterFunction, KonvaImageData } from './types';

const overprint = {
  inkColor: 0x132856,
  accentColor: 0xff532c,
  paperColor: 0xfff2d1,
  separation: 55,
  registration: 14,
  grain: 24,
};
const linocut = {
  inkColor: 0x172523,
  paperColor: 0xf7eace,
  density: 96,
  angle: 27,
  flow: 53,
  carving: 50,
};

function color(id: string, name: string, defaultValue: number): EffectSetting {
  return { id, label: name + ' (Hex#)', min: 0, max: 0xffffff, defaultValue, step: 1 };
}

export const OVERPRINT_EFFECT: EffectConfig = {
  label: 'Overprint',
  category: 'Texture',
  settings: [
    color('inkColor', 'Key ink', overprint.inkColor),
    color('accentColor', 'Accent ink', overprint.accentColor),
    color('paperColor', 'Paper', overprint.paperColor),
    {
      id: 'separation',
      label: 'Separation',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: overprint.separation,
      description: 'Shift midtones from the key plate to the accent plate.',
    },
    {
      id: 'registration',
      label: 'Registration',
      min: -100,
      max: 100,
      step: 1,
      defaultValue: overprint.registration,
      description: 'Move the accent plate left or right. Zero aligns the inks.',
    },
    { id: 'grain', label: 'Paper grain', min: 0, max: 100, step: 1, defaultValue: overprint.grain },
  ],
};
export const LINOCUT_EFFECT: EffectConfig = {
  label: 'Linocut',
  category: 'Texture',
  settings: [
    color('inkColor', 'Ink', linocut.inkColor),
    color('paperColor', 'Paper', linocut.paperColor),
    {
      id: 'density',
      label: 'Density',
      min: 24,
      max: 200,
      step: 1,
      defaultValue: linocut.density,
      description: 'Number of cuts across the long edge.',
    },
    { id: 'angle', label: 'Angle (°)', min: -90, max: 90, step: 1, defaultValue: linocut.angle },
    {
      id: 'flow',
      label: 'Flow',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: linocut.flow,
      description: 'Bend the cuts along shapes in the image.',
    },
    {
      id: 'carving',
      label: 'Carving',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: linocut.carving,
      description: 'Widen each cut to reveal more paper.',
    },
  ],
};

function channels(hex: number) {
  return [hex >> 16, (hex >> 8) & 255, hex & 255];
}

const fibers = Float32Array.from({ length: 256 * 256 }, mulberry32(822));
function fiber(x: number, y: number) {
  return fibers[((y & 255) << 8) | (x & 255)] - 0.5;
}

function tone(data: Uint8ClampedArray, i: number) {
  return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
}

export function createOverprint({
  inkColor = overprint.inkColor,
  accentColor = overprint.accentColor,
  paperColor = overprint.paperColor,
  separation = overprint.separation,
  registration = overprint.registration,
  grain = overprint.grain,
}: Record<string, number>): KonvaFilterFunction {
  const key = channels(inkColor).map(x => 1 - x / 255);
  const accent = channels(accentColor).map(x => 1 - x / 255);
  const paper = channels(paperColor);
  const split = 0.63 - separation * 0.004;
  return ({ data, width, height }) => {
    const edge = Math.max(width, height);
    const scale = 1000 / edge;
    const shift = (registration * edge) / 6000;
    const offset = Math.floor(-shift);
    const fraction = -shift - offset;
    const keyPlate = new Float32Array(width);
    const spotPlate = new Float32Array(width);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = 4 * (row + x);
        if (!data[i + 3]) {
          spotPlate[x] = 0;
          continue;
        }
        const value = tone(data, i);
        const warmth = (data[i] - data[i + 2]) / 255;
        const level = value + 0.31 * warmth;
        const dark = 1 - smoothstep(0.02, 0.26, value);
        keyPlate[x] = 1 - smoothstep(split - 0.2, split + 0.13, level);
        const tint = smoothstep(split - 0.14, split + 0.065, level);
        const open = 1 - smoothstep(0.5, 0.94, value - 0.18 * warmth);
        spotPlate[x] = dark + (1 - dark) * tint * open;
      }
      for (let x = 0; x < width; x++) {
        const i = 4 * (row + x);
        if (!data[i + 3]) continue;
        const left = Math.min(width - 1, Math.max(0, x + offset));
        const right = Math.min(width - 1, Math.max(0, x + offset + 1));
        const spot = spotPlate[left] + fraction * (spotPlate[right] - spotPlate[left]);
        const rough =
          ((fiber((x + 0.5) * scale, (y + 0.5) * scale) +
            0.55 * fiber(0.43 * x * scale, 1.61 * y * scale)) *
            grain) /
          100;
        const tooth = Math.max(-0.5, Math.min(0.5, rough));
        const k = keyPlate[x] + 2 * keyPlate[x] * (1 - keyPlate[x]) * tooth;
        const a = spot + 2 * spot * (1 - spot) * tooth;
        for (let c = 0; c < 3; c++) {
          data[i + c] = paper[c] * (1 - key[c] * k) * (1 - accent[c] * a) * (1 - 0.18 * tooth);
        }
      }
    }
  };
}

// Bound the contour map by the number of cuts. At export sizes it stays small
// while each full-resolution pixel still controls how much ink is left behind.
function contourMap({ data, width, height }: KonvaImageData, step: number) {
  const w = Math.ceil(width / step),
    h = Math.ceil(height / step);
  const values = new Float32Array(w * h),
    weights = new Float32Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / step) * w;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const p = row + Math.floor(x / step);
      values[p] += tone(data, i) * data[i + 3];
      weights[p] += data[i + 3];
    }
  }
  for (let p = 0; p < values.length; p++) values[p] = weights[p] ? values[p] / weights[p] : 1;
  blurPlane(values, values, weights, w, h, 2.8);
  return (x: number, y: number) => {
    const u = Math.min(w - 1, Math.max(0, (x + 0.5) / step - 0.5));
    const v = Math.min(h - 1, Math.max(0, (y + 0.5) / step - 0.5));
    const x0 = Math.floor(u),
      y0 = Math.floor(v);
    const i = y0 * w + x0;
    const j = y0 + 1 < h ? i + w : i;
    const right = x0 + 1 < w ? 1 : 0;
    const a = values[i] + (values[i + right] - values[i]) * (u - x0);
    const b = values[j] + (values[j + right] - values[j]) * (u - x0);
    return a + (b - a) * (v - y0);
  };
}

export function createLinocut({
  inkColor = linocut.inkColor,
  paperColor = linocut.paperColor,
  density = linocut.density,
  angle = linocut.angle,
  flow = linocut.flow,
  carving = linocut.carving,
}: Record<string, number>): KonvaFilterFunction {
  const ink = channels(inkColor),
    paper = channels(paperColor);
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad),
    s = Math.sin(rad);
  const lift = (carving - 50) * 0.006;
  return image => {
    const { data, width, height } = image;
    const pitch = Math.max(width, height) / density;
    const guide = contourMap(image, Math.max(1, pitch / 3));
    const strength = smoothstep(1.25, 4, pitch);
    const fade = Math.min(1, 1.3 / pitch);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        if (!data[i + 3]) continue;
        const u = ((x + 0.5) * c + (y + 0.5) * s) / pitch;
        const v = ((y + 0.5) * c - (x + 0.5) * s) / pitch;
        const level = tone(data, i);
        const relief = guide(x, y);
        const toneCut = smoothstep(
          0.02,
          0.98,
          level + (level - relief) * 0.54 + 4 * level * (1 - level) * lift
        );
        const noise = fiber(((x + 0.5) * 12) / pitch, ((y + 0.5) * 12) / pitch);
        const wave = Math.sin(u * 0.28 + v * 0.33) + 0.32 * Math.sin(u * 0.89 - v * 0.52);
        const line = v + flow * (0.043 * relief + 0.0065 * wave) + noise * 0.07;
        const blade = Math.round(line);
        const t = u * 0.19 + blade * 0.37;
        const j = Math.floor(t);
        const left = fiber(j, blade);
        const pressure = left + (fiber(j + 1, blade) - left) * smoothstep(0, 1, t - j);
        const white = toneCut + 1.65 * pressure * toneCut * (1 - toneCut);
        const rank = Math.abs(line - blade) * 2;
        const cut = smoothstep(-fade, fade, white - rank);
        const coverage =
          white + strength * (cut - white) * Math.min(1, white / fade, (1 - white) / fade);
        for (let a = 0; a < 3; a++) data[i + a] = ink[a] + (paper[a] - ink[a]) * coverage;
      }
    }
  };
}

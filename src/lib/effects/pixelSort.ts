import { finite } from './color-space';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const PIXEL_SORT_DIRECTION_NAMES = ['Down', 'Up', 'Right', 'Diagonal'];
export const PIXEL_SORT_KEY_NAMES = ['Luminance', 'Color Hue', 'Chroma', 'Warmth'];
export const PIXEL_SORT_ORDER_NAMES = ['Dark to Light', 'Light to Dark'];

export const PIXEL_CASCADE_EFFECT: EffectConfig = {
  label: 'Pixel Sort',
  category: 'Special FX',
  settings: [
    {
      id: 'direction',
      label: 'Direction (0=Down, 1=Up, 2=Right, 3=Diagonal)',
      min: 0,
      max: 3,
      defaultValue: 0,
      step: 1,
      description: 'Direction pixel intervals streak across the image',
    },
    {
      id: 'sortBy',
      label: 'Sort By (0=Luminance, 1=Color Hue, 2=Chroma, 3=Warmth)',
      min: 0,
      max: 3,
      defaultValue: 0,
      step: 1,
      description: 'Attribute used to order pixels within each interval',
    },
    {
      id: 'lowThreshold',
      label: 'Shadow Cutoff',
      min: 0,
      max: 1,
      defaultValue: 0.34,
      step: 0.01,
      description: 'Lower luminance bound below which pixels stay anchored',
    },
    {
      id: 'highThreshold',
      label: 'Highlight Cutoff',
      min: 0,
      max: 1,
      defaultValue: 0.78,
      step: 0.01,
      description: 'Upper luminance bound above which pixels stay anchored',
    },
    {
      id: 'spanLimit',
      label: 'Max Streak (%)',
      min: 5,
      max: 100,
      defaultValue: 24,
      step: 1,
      description: 'Maximum length of each sorted streak as a share of the edge',
    },
    {
      id: 'edgeBreak',
      label: 'Edge Break',
      min: 0,
      max: 100,
      defaultValue: 42,
      step: 1,
      description: 'Stop streaks at sharp subject contours to keep silhouettes legible',
    },
    {
      id: 'reverse',
      label: 'Order (0=Dark to Light, 1=Light to Dark)',
      min: 0,
      max: 1,
      defaultValue: 1,
      step: 1,
      description: 'Sort intervals from dark to light or light to dark',
    },
  ],
};

function sortKey(r: number, g: number, b: number, mode: number): number {
  if (mode === 0) return 0.299 * r + 0.587 * g + 0.114 * b;
  if (mode === 3) return r - b + 255;
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const delta = max - min;
  if (mode === 2) return max === 0 ? 0 : (delta / max) * 255;
  if (delta === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / delta) % 6;
  else if (max === g) h = (b - r) / delta + 2;
  else h = (r - g) / delta + 4;
  return (h * 60 + 360) % 360;
}

function buildEdgeMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number
): Uint8Array | null {
  if (strength <= 0) return null;
  const n = width * height;
  const luma = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p << 2;
    luma[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
  }
  const mask = new Uint8Array(n);
  // Higher edgeBreak => lower gradient threshold so more contours stop streaks.
  const cutoff = 0.72 - (strength / 100) * 0.58;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = row + x;
      const gx = luma[p + 1] - luma[p - 1];
      const gy = luma[p + width] - luma[p - width];
      if (Math.abs(gx) + Math.abs(gy) > cutoff) mask[p] = 1;
    }
  }
  return mask;
}

export function createPixelCascade(settings: Record<string, number>): KonvaFilterFunction {
  const direction = Math.max(0, Math.min(3, Math.floor(finite(settings.direction, 0))));
  const sortBy = Math.max(0, Math.min(3, Math.floor(finite(settings.sortBy, 0))));
  const lowRaw = Math.max(0, Math.min(1, finite(settings.lowThreshold, 0.34)));
  const highRaw = Math.max(0, Math.min(1, finite(settings.highThreshold, 0.78)));
  const low = Math.min(lowRaw, highRaw);
  const high = Math.max(lowRaw, highRaw);
  const spanFraction = Math.max(0.05, Math.min(1, finite(settings.spanLimit, 24) / 100));
  const edgeBreak = Math.max(0, Math.min(100, finite(settings.edgeBreak, 42)));
  const reverse = finite(settings.reverse, 1) >= 0.5;

  return ({ data, width, height }) => {
    if (high - low <= 0.001) return;
    const edgeMask = buildEdgeMask(data, width, height, edgeBreak);
    const maxLine = Math.max(width, height);
    const maxSpan = Math.max(2, Math.floor(maxLine * spanFraction));

    const lineIndices = new Int32Array(maxLine);
    const spanOrder = new Int32Array(maxLine);
    const spanKeys = new Float32Array(maxLine);
    const spanRgba = new Uint8ClampedArray(maxLine * 4);

    const sortLine = (length: number) => {
      let start = -1;
      const flush = (end: number) => {
        const count = end - start;
        if (count > 1) {
          for (let k = 0; k < count; k++) {
            const p = lineIndices[start + k];
            const off = p << 2;
            spanOrder[k] = k;
            spanRgba[k << 2] = data[off];
            spanRgba[(k << 2) + 1] = data[off + 1];
            spanRgba[(k << 2) + 2] = data[off + 2];
            spanRgba[(k << 2) + 3] = data[off + 3];
            spanKeys[k] = sortKey(data[off], data[off + 1], data[off + 2], sortBy);
          }
          const sub = spanOrder.subarray(0, count);
          sub.sort(
            reverse ? (a, b) => spanKeys[b] - spanKeys[a] : (a, b) => spanKeys[a] - spanKeys[b]
          );
          for (let k = 0; k < count; k++) {
            const dst = lineIndices[start + k] << 2;
            const src = sub[k] << 2;
            data[dst] = spanRgba[src];
            data[dst + 1] = spanRgba[src + 1];
            data[dst + 2] = spanRgba[src + 2];
            data[dst + 3] = spanRgba[src + 3];
          }
        }
        start = -1;
      };

      for (let pos = 0; pos < length; pos++) {
        const p = lineIndices[pos];
        const off = p << 2;
        const alpha = data[off + 3];
        const luma = (0.299 * data[off] + 0.587 * data[off + 1] + 0.114 * data[off + 2]) / 255;
        const blocked = alpha === 0 || (edgeMask !== null && edgeMask[p] === 1);
        const inside = !blocked && luma >= low && luma <= high;

        if (inside) {
          if (start === -1) start = pos;
          else if (pos - start >= maxSpan) {
            flush(pos);
            start = pos;
          }
        } else if (start !== -1) {
          flush(pos);
        }
      }
      if (start !== -1) flush(length);
    };

    if (direction === 0 || direction === 1) {
      // Vertical Down (0) or Up (1)
      for (let x = 0; x < width; x++) {
        if (direction === 0) {
          for (let y = 0; y < height; y++) lineIndices[y] = y * width + x;
        } else {
          for (let y = 0; y < height; y++) lineIndices[y] = (height - 1 - y) * width + x;
        }
        sortLine(height);
      }
    } else if (direction === 2) {
      // Horizontal Right
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) lineIndices[x] = row + x;
        sortLine(width);
      }
    } else {
      // 45-degree Diagonal
      for (let startX = 0; startX < width; startX++) {
        let len = 0;
        for (let x = startX, y = 0; x < width && y < height; x++, y++) {
          lineIndices[len++] = y * width + x;
        }
        sortLine(len);
      }
      for (let startY = 1; startY < height; startY++) {
        let len = 0;
        for (let x = 0, y = startY; x < width && y < height; x++, y++) {
          lineIndices[len++] = y * width + x;
        }
        sortLine(len);
      }
    }
  };
}

import { maskPixel } from './maskSelection';

function contrast(rgba: Uint8ClampedArray, from: number, to: number) {
  const r = rgba[from] - rgba[to];
  const g = rgba[from + 1] - rgba[to + 1];
  const b = rgba[from + 2] - rgba[to + 2];
  const a = rgba[from + 3] - rgba[to + 3];
  return 2 * r * r + 4 * g * g + 3 * b * b + 9 * a * a;
}

// Store the final byte and membership separately. Even an already-painted pixel
// can bridge two parts of a stroke, but no path may detour outside the brush.
export function edgeStroke(
  before: Uint8ClampedArray,
  coverage: Uint8ClampedArray,
  width: number,
  height: number,
  left: number,
  top: number,
  span: number,
  rows: number,
  seed: [number, number],
  strength: number
) {
  const size = span * rows;
  const available = new Uint8Array(size);
  const values = new Uint8ClampedArray(size);
  const origin = top * width + left;
  const seedX = maskPixel(seed[0], width) - left;
  const seedY = maskPixel(seed[1], height) - top;
  const first = seedY * span + seedX;
  const anchor = (origin + seedY * width + seedX) * 4;
  // Stop at sharp neighboring boundaries, and also stop gradual drift from
  // the starting color across a blurred edge. Contrast weights sum to nine.
  const limit = 8 + 247 * (1 - strength) ** 2;
  const boundary = 9 * limit * limit;
  const drift = 9 * boundary;

  function commit() {
    if (!available[first] || !before[anchor + 3]) return;
    let wave = [first];
    let next: number[] = [];
    let count = 1;
    let queued = 0;
    available[first] = 0;
    function enqueue(i: number, from: number, to: number) {
      if (!available[i] || !before[to + 3]) return;
      if (contrast(before, from, to) > boundary || contrast(before, anchor, to) > drift) return;
      available[i] = 0;
      next[queued++] = i;
    }
    // Reuse only two wave fronts, no recursion or per-pixel queue allocation.
    while (count) {
      queued = 0;
      for (let k = 0; k < count; k++) {
        const i = wave[k];
        const x = i % span;
        const pixel = origin + ((i - x) / span) * width + x;
        const j = 4 * pixel;
        coverage[pixel] = values[i];
        if (x > 0) enqueue(i - 1, j, j - 4);
        if (x + 1 < span) enqueue(i + 1, j, j + 4);
        if (i >= span) enqueue(i - span, j, j - 4 * width);
        if (i + span < size) enqueue(i + span, j, j + 4 * width);
      }
      const previous = wave;
      wave = next;
      next = previous;
      count = queued;
    }
  }
  return { available, values, commit };
}

import type { PipelineImage } from '@/lib/performance/LayerPipeline';
import type { RGB } from '@/lib/mask';

// Fixed quantiles of the input's visible tones. Return real photo samples, never interpolated values.
export function toneSamples(frame: PipelineImage) {
  const { width, height, data } = frame;
  const samples: number[] = [];
  const pixels = width * height;
  const count = Math.min(pixels, 4096);
  // One pixel per interval. Rotate the offset by the golden ratio to avoid
  // repeatedly hitting the same columns on power-of-two images.
  const step = (Math.sqrt(5) - 1) / 2;
  for (let k = 0; k < count; k++) {
    const start = Math.floor((k * pixels) / count);
    const end = Math.floor(((k + 1) * pixels) / count);
    const i = start + Math.floor(((k * step) % 1) * (end - start));
    if (data[4 * i + 3]) samples.push(i);
  }
  const luma = (i: number) => 3 * data[4 * i] + 6 * data[4 * i + 1] + data[4 * i + 2];
  samples.sort((a, b) => luma(a) - luma(b));
  return samples.length
    ? [0.03, 0.25, 0.5, 0.75, 0.97].map(n => samples[Math.floor(n * samples.length)])
    : [];
}

export function colorSuggestions({ data, width, height }: PipelineImage): RGB[] {
  const unique = new Map<number, RGB>();
  for (const i of toneSamples({ data, width, height })) {
    const j = i * 4;
    const [r, g, b] = [data[j], data[j + 1], data[j + 2]];
    unique.set((r << 16) | (g << 8) | b, [r, g, b]);
  }
  return [...unique.values()];
}

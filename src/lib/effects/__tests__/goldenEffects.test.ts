import { effectsConfig } from '../../effects';
import { buildSpecs } from '../renderStack';
import { applyLayer } from '../../performance/LayerPipeline';

type Img = { data: Uint8ClampedArray; width: number; height: number };

function makeTestImage(w = 24, h = 24): Img {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = Math.round((x * 255) / (w - 1)); // R ramp →
      data[i + 1] = Math.round((y * 255) / (h - 1)); // G ramp ↓
      data[i + 2] = Math.round(((x + y) * 255) / (w + h - 2)); // B diagonal
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

function fnv1a(data: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

describe('golden-image regression harness', () => {
  test('effect output signatures are stable', async () => {
    const signatures: Record<string, string> = {};
    for (const effectId of Object.keys(effectsConfig).sort()) {
      const settings = Object.fromEntries(
        (effectsConfig[effectId].settings ?? []).map(s => [s.id, s.defaultValue])
      );
      const specs = await buildSpecs([{ effectId, settings }]);
      expect(specs.map(s => s.effectId)).toEqual([effectId]);
      const image = makeTestImage();
      applyLayer(image, specs[0]);
      signatures[effectId] =
        `${image.width}x${image.height}:${image.data.length}:${fnv1a(image.data)}`;
    }
    expect(signatures).toMatchSnapshot('effect-signatures');
  });
});

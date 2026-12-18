import { zlibSync } from 'fflate';
import { parseRecipe } from '../recipe';
import { StudioRenderer } from '../webgl/studioRenderer';
import type { GpuPass } from '../webgl/WebGL2Renderer';
import type { PipelineImage } from '../performance/LayerPipeline';
import { renderFullFrame } from './fullFrame';

// A deterministic stand-in can disappear between two uploads. Real WebGL2
// output is checked by comparing browser exports to CPU on the same photo.
function driver(failAt?: number) {
  const sizes: number[] = [];
  const render = (frame: PipelineImage, [pass]: GpuPass[]) => {
    sizes.push(frame.data.byteLength);
    if (failAt === sizes.length) return null;
    const { coverage, lut } = pass;
    if (!coverage || !lut) throw new Error('Expected a masked byte transfer');
    const result = new ImageData(frame.width, frame.height);
    const input = frame.data;
    for (let i = 0; i < input.length; i += 4) {
      const base = input[i + 3] ? 0 : 256;
      const k = coverage[i / 4] / 255;
      for (let j = i; j < i + 3; j++)
        result.data[j] = input[j] * (1 - k) + lut[input[j] + base] * k;
      result.data[i + 3] = input[i + 3];
    }
    return result;
  };
  return { sizes, render };
}

const grade = parseRecipe({
  version: 1,
  mix: 0.65,
  layers: [
    { effectId: 'invert', opacity: 0.7 },
    {
      effectId: 'toneCurve',
      settings: { amount: 0.35 },
      blend: 'overlay',
      opacity: 0.91,
      mask: {
        inverted: false,
        strokes: [],
        subject: {
          label: 'Sky',
          width: 3,
          height: 1,
          alpha: btoa(String.fromCharCode(...zlibSync(Uint8Array.of(40, 127, 194)))),
        },
      },
    },
  ],
});

test('one-shot export bounds each upload and finishes an interrupted photo without double-applying pixels', async () => {
  // This size crosses tile and scanline boundaries and leaves a partial last row.
  const width = 2201,
    height = 1001;
  const bytes = new Uint8ClampedArray(4 * width * height);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + (i >> 8)) & 255;
  const source = () => ({ width, height, data: bytes.slice() });
  const reference = source();
  await renderFullFrame(reference, grade);
  const expected = Buffer.from(reference.data.buffer);
  for (const failAt of [undefined, 3]) {
    const gl = driver(failAt);
    const image = source();
    const engine = await renderFullFrame(image, grade, new StudioRenderer('export', gl));
    expect(engine).toBe('WebGL2');
    expect(gl.sizes.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...gl.sizes)).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(expected.equals(Buffer.from(image.data.buffer))).toBe(true);
  }
});

test('the original bypasses rendering at zero mix and a spatial layer keeps its CPU path', async () => {
  const image = new ImageData(72, 48);
  image.data.fill(41);
  const gl = driver();
  const renderer = new StudioRenderer('export', gl);
  expect(await renderFullFrame(image, { ...grade, mix: 0 }, renderer)).toBeUndefined();
  expect(image.data.every(byte => byte === 41)).toBe(true);
  const pixelate = parseRecipe({
    version: 1,
    layers: [{ effectId: 'pixelate', settings: { pixelSize: 3 } }],
  });
  expect(await renderFullFrame(image, pixelate, renderer)).toBeUndefined();
  expect(gl.sizes).toHaveLength(0);
});

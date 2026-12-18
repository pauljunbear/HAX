import { buildSpecs } from '../../effects/renderStack';
import { applyLayer } from '../../performance/LayerPipeline';
import { buildGpuPass } from '../gpuEffects';
import { WebGL2Renderer } from '../WebGL2Renderer';

// Exercise every input byte once per channel, including partially transparent colors.
function ramp() {
  const image = new ImageData(256, 1);
  for (let value = 0; value <= 255; value++) {
    image.data.set([value, 255 - value, (value * 37) % 256, (value * 73) % 256], value * 4);
  }
  return image;
}

const cases: [string, Record<string, number>][] = [
  ['brightness', { value: 65 }],
  ['brightness', { value: -70 }],
  ['exposure', { exposure: 95, gamma: 74, blackPoint: 23, whitePoint: 197 }],
  ['exposure', { exposure: -120, gamma: 140, blackPoint: 5, whitePoint: 251 }],
];
test.each(cases)(
  '%s shader table matches direct CPU dispatch for %j',
  async (effectId, settings) => {
    const [spec] = await buildSpecs([{ effectId, settings }]);
    const table = buildGpuPass(effectId, spec.params, spec.settings)?.lut;
    expect(table).toHaveLength(256);
    const image = ramp();
    const source = image.data.slice();
    applyLayer(image, spec);
    expect(image.data.some((value, i) => value !== source[i])).toBe(true);
    expect(
      image.data.every((value, i) => value === (i % 4 === 3 ? source[i] : table![source[i]]))
    ).toBe(true);
  }
);

// Capture only shader inputs. These tests do not emulate WebGL readback.
test.each([
  ['hue', 53],
  ['hue', 257],
  ['contrast', 49],
  ['contrast', -55],
] as const)('%s shader parameters reproduce CPU channel math at %i', async (effectId, value) => {
  const [spec] = await buildSpecs([{ effectId, settings: { value } }]);
  const pass = buildGpuPass(effectId, spec.params, spec.settings)!;
  const slots: Record<string, WebGLUniformLocation> = { u_m: {}, u_l: {}, u_adjust: {} };
  const values = new Map<WebGLUniformLocation, number>();
  const matrix: number[] = [];
  const uniforms: Partial<WebGL2RenderingContext> = {
    getUniformLocation: (_, name) => slots[name] ?? null,
    uniform1f: (location, n) => {
      if (location) values.set(location, n);
    },
    uniformMatrix3fv: (location, transpose, entries) => {
      expect(location).toBe(slots.u_m);
      expect(transpose).toBe(false);
      matrix.push(...Array.from(entries));
    },
  };
  pass.setUniforms!(uniforms as WebGL2RenderingContext, {});
  const image = ramp();
  const input = image.data.slice();
  applyLayer(image, spec);
  const predicted = input.slice();
  if (effectId === 'hue') {
    expect(matrix).toHaveLength(9);
    const offset = values.get(slots.u_l)!;
    for (let i = 0; i < input.length; i += 4)
      for (let c = 0; c < 3; c++) {
        predicted[i + c] =
          input[i] * matrix[c] +
          input[i + 1] * matrix[c + 3] +
          input[i + 2] * matrix[c + 6] +
          offset;
      }
  } else {
    const adjust = values.get(slots.u_adjust)!;
    for (let i = 0; i < input.length; i++)
      if (i % 4 !== 3) predicted[i] = (input[i] - 127.5) * adjust + 127.5;
  }
  expect(predicted).toEqual(image.data);
});

test('a blocked context returns the original source untouched for CPU fallback', async () => {
  const getContext = jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(() => {
      throw new DOMException('GPU unavailable', 'SecurityError');
    });
  try {
    const renderer = new WebGL2Renderer();
    const source = ramp();
    expect(renderer.render(source, [])).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
    expect(renderer.render(source, [buildGpuPass('invert', {})!])).toBeNull();
    expect(renderer.isSupported()).toBe(false);
    expect(getContext).toHaveBeenCalledTimes(1);
    expect(source.data).toEqual(ramp().data);
    const [spec] = await buildSpecs([{ effectId: 'invert', settings: {} }]);
    applyLayer(source, spec);
    expect(Array.from(source.data.slice(4, 8))).toEqual([254, 1, 218, 73]);
  } finally {
    getContext.mockRestore();
  }
});

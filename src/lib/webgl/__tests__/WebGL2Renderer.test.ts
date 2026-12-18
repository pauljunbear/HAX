import { WebGL2Renderer } from '../WebGL2Renderer';
import { buildGpuPass } from '../gpuEffects';
import { renderStackInto } from '../../effects/renderStack';
import { PrefixRenderCache } from '../../performance/LayerPipeline';

function resources() {
  const live = new Set<symbol>();
  return {
    live,
    allocate: jest.fn((): symbol | null => {
      const handle = Symbol();
      live.add(handle);
      return handle;
    }),
    release: jest.fn((handle: symbol) => live.delete(handle)),
  };
}

// Record GL commands and handle lifetimes at the driver boundary. The driver
// never supplies synthetic pixels. Pixel equivalence needs a browser context.
function driver() {
  const buffers = resources();
  const textures = resources();
  const framebuffers = resources();
  const programs = resources();
  const shaders = resources();
  let active = 0;
  const units = new Map<number, symbol>();
  let output: symbol;
  const draws: Array<{ source?: symbol; destination: symbol; lut?: symbol }> = [];
  const gl = {
    TEXTURE0: 0,
    TEXTURE1: 1,
    TEXTURE2: 2,
    NO_ERROR: 0,
    isContextLost: jest.fn(() => false),
    getError: jest.fn(() => 0),
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER: 0x8d40,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    pixelStorei: jest.fn(),
    disable: jest.fn(),
    createBuffer: buffers.allocate,
    deleteBuffer: buffers.release,
    bindBuffer: jest.fn(),
    bufferData: jest.fn(),
    createVertexArray: jest.fn((): symbol | null => Symbol()),
    bindVertexArray: jest.fn(),
    enableVertexAttribArray: jest.fn(),
    vertexAttribPointer: jest.fn(),
    viewport: jest.fn(),
    createTexture: textures.allocate,
    deleteTexture: textures.release,
    createFramebuffer: framebuffers.allocate,
    deleteFramebuffer: framebuffers.release,
    createShader: shaders.allocate,
    deleteShader: shaders.release,
    createProgram: programs.allocate,
    deleteProgram: programs.release,
    shaderSource: jest.fn(),
    compileShader: jest.fn(),
    getShaderParameter: jest.fn(() => true),
    getShaderInfoLog: jest.fn(() => 'invalid fragment'),
    attachShader: jest.fn(),
    bindAttribLocation: jest.fn(),
    linkProgram: jest.fn(),
    getProgramParameter: jest.fn(() => true),
    getProgramInfoLog: jest.fn(() => 'invalid program'),
    useProgram: jest.fn(),
    bindFramebuffer: jest.fn(),
    framebufferTexture2D: jest.fn((_target, _attachment, _kind, destination: symbol) => {
      output = destination;
    }),
    checkFramebufferStatus: jest.fn(() => 0x8cd5),
    activeTexture: jest.fn((unit: number) => {
      active = unit;
    }),
    bindTexture: jest.fn((_target, tex: symbol) => {
      units.set(active, tex);
    }),
    texParameteri: jest.fn(),
    texImage2D: jest.fn(),
    getUniformLocation: jest.fn((_program, name: string): string | null =>
      name === 'u_resolution' ? null : name
    ),
    uniform1i: jest.fn(),
    uniform1f: jest.fn(),
    uniform2f: jest.fn(),
    drawArrays: jest.fn(() => {
      draws.push({ source: units.get(0), destination: output, lut: units.get(1) });
    }),
    readPixels: jest.fn((): void => {
      throw new DOMException('Readback unavailable', 'InvalidStateError');
    }),
  };
  const context = jest.fn(() => gl);
  Object.defineProperty(window, 'OffscreenCanvas', {
    configurable: true,
    value: class {
      getContext = context;
    },
  });
  function expectFrameReleased() {
    expect(textures.live.size).toBe(0);
    expect(framebuffers.live.size).toBe(0);
    expect(gl.bindFramebuffer).toHaveBeenLastCalledWith(gl.FRAMEBUFFER, null);
  }
  return { gl, context, buffers, draws, expectFrameReleased, programs, shaders };
}

const previous = Object.getOwnPropertyDescriptor(window, 'OffscreenCanvas');
const invert = buildGpuPass('invert', {})!;
const brightness = buildGpuPass('brightness', {}, { value: 35 })!;
const contrast = buildGpuPass('contrast', { contrast: 15 })!;
let source: ImageData;
let renderer: WebGL2Renderer;
let device: ReturnType<typeof driver>;

beforeEach(() => {
  source = new ImageData(new Uint8ClampedArray([64, 128, 12, 73, 13, 51, 189, 255]), 2, 1);
  renderer = new WebGL2Renderer();
  device = driver();
});

afterEach(() => {
  jest.restoreAllMocks();
  if (previous) Object.defineProperty(window, 'OffscreenCanvas', previous);
  else Reflect.deleteProperty(window, 'OffscreenCanvas');
});

test('a failed readback leaves the source intact and ready for actual CPU fallback', async () => {
  const { gl, context, expectFrameReleased } = device;
  const input = source.data.slice();
  expect(renderer.isSupported()).toBe(true);
  expect(renderer.render(source, [invert])).toBeNull();
  expect(context).toHaveBeenCalledTimes(1);
  expect(gl.readPixels).toHaveBeenCalledTimes(1);
  expectFrameReleased();
  expect(source.data).toEqual(input);
  await renderStackInto(source, [{ effectId: 'invert', settings: {} }], new PrefixRenderCache());
  expect([...source.data]).toEqual([191, 127, 243, 73, 242, 204, 66, 255]);
});

test('multi-pass commands alternate the two frame textures and keep both LUT uploads on the second unit', () => {
  const { gl, draws, expectFrameReleased } = device;
  const exposure = buildGpuPass('exposure', {}, { exposure: -80 })!;
  renderer.render(source, [brightness, contrast, exposure]);
  expect(draws).toHaveLength(3);
  const [a, b, c, d] = gl.createTexture.mock.results.map(result => result.value);
  expect(draws[0]).toEqual({ source: a, destination: b, lut: c });
  expect(draws[1]).toMatchObject({ source: b, destination: a });
  expect(draws[2]).toEqual({ source: a, destination: b, lut: d });
  expect(gl.framebufferTexture2D.mock.calls.at(-1)?.[3]).toBe(b);
  expect(gl.uniform1i).toHaveBeenCalledWith('u_lut', 1);
  expect(gl.uniform1f).toHaveBeenCalledWith('u_adjust', 1.15 ** 2);
  expect(gl.texImage2D.mock.calls[0][8]).toBe(source.data);
  expect(gl.texImage2D.mock.calls[1][8]).toBeNull();
  for (const [i, pass] of [brightness, exposure].entries()) {
    const bytes = gl.texImage2D.mock.calls[i + 2][8];
    expect(bytes).toHaveLength(256 * 4);
    expect(
      bytes.every(
        (v: number, j: number) => v === (j % 4 === 3 ? 255 : pass.lut![Math.floor(j / 4)])
      )
    ).toBe(true);
  }
  expect(gl.readPixels).toHaveBeenCalledTimes(1);
  expect(gl.linkProgram).toHaveBeenCalledTimes(2);
  expectFrameReleased();
});

test.each(['input', 'output', 'framebuffer', 'lookup', 'incomplete', 'draw'] as const)(
  'a failed %s operation releases every temporary allocation',
  failure => {
    const { gl, expectFrameReleased } = device;
    const image = source.data.slice();
    if (failure === 'input') gl.createTexture.mockReturnValueOnce(null);
    if (failure === 'output')
      gl.createTexture
        .mockImplementationOnce(gl.createTexture.getMockImplementation()!)
        .mockReturnValueOnce(null);
    if (failure === 'framebuffer') gl.createFramebuffer.mockReturnValueOnce(null);
    if (failure === 'lookup') {
      const allocate = gl.createTexture.getMockImplementation()!;
      gl.createTexture
        .mockImplementationOnce(allocate)
        .mockImplementationOnce(allocate)
        .mockReturnValueOnce(null);
    }
    if (failure === 'incomplete') gl.checkFramebufferStatus.mockReturnValueOnce(0x8cd6);
    if (failure === 'draw')
      gl.drawArrays.mockImplementationOnce(() => {
        throw new Error('Context lost');
      });
    expect(renderer.render(source, [brightness])).toBeNull();
    expect(gl.readPixels).not.toHaveBeenCalled();
    expectFrameReleased();
    expect(source.data).toEqual(image);
    // Fresh work may reuse the context after a transient allocation failure.
    renderer.render(source, [invert]);
    expect(gl.readPixels).toHaveBeenCalledTimes(1);
    expectFrameReleased();
  }
);

test('an unsuccessful link leaves no cached program and the next attempt recompiles', () => {
  const { gl, programs, shaders, expectFrameReleased } = device;
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  gl.getProgramParameter.mockReturnValueOnce(false);
  expect(renderer.render(source, [invert])).toBeNull();
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('link failed'), 'invalid program');
  expect(programs.live.size).toBe(0);
  expect(shaders.live.size).toBe(0);
  expect(gl.drawArrays).not.toHaveBeenCalled();
  expectFrameReleased();
  renderer.render(source, [invert, invert]);
  expect(gl.drawArrays).toHaveBeenCalledTimes(2);
  expect(gl.linkProgram).toHaveBeenCalledTimes(2);
  expectFrameReleased();
});

test('optimized-out uniforms are optional and the resolution receives source dimensions', () => {
  const { gl, expectFrameReleased } = device;
  gl.getUniformLocation.mockImplementation((_program, name) =>
    name === 'u_resolution' ? name : null
  );
  renderer.render(source, [brightness]);
  expect(gl.uniform1i).not.toHaveBeenCalled();
  expect(gl.uniform2f).toHaveBeenCalledWith('u_resolution', 2, 1);
  expect(gl.drawArrays).toHaveBeenCalledTimes(1);
  expectFrameReleased();
});

test.each(['shader allocation', 'fragment compilation', 'program allocation'])(
  'a failed %s frees all shader handles',
  failure => {
    const { gl, shaders, expectFrameReleased } = device;
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    if (failure === 'shader allocation') gl.createShader.mockReturnValueOnce(null);
    if (failure === 'fragment compilation')
      gl.getShaderParameter.mockReturnValueOnce(true).mockReturnValueOnce(false);
    if (failure === 'program allocation') gl.createProgram.mockReturnValueOnce(null);
    expect(renderer.render(source, [invert])).toBeNull();
    if (failure === 'fragment compilation')
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining('compile failed'),
        'invalid fragment'
      );
    expect(gl.drawArrays).not.toHaveBeenCalled();
    expectFrameReleased();
    expect(shaders.live.size).toBe(0);
  }
);

test.each(['buffer', 'geometry upload', 'vertex array'])(
  'failed %s setup stays disabled and releases partial geometry',
  failure => {
    const { gl, buffers, context } = device;
    if (failure === 'buffer') gl.createBuffer.mockReturnValueOnce(null);
    if (failure === 'vertex array') gl.createVertexArray.mockReturnValueOnce(null);
    if (failure === 'geometry upload')
      gl.bufferData.mockImplementationOnce(() => {
        throw new Error('GPU unavailable');
      });
    expect(renderer.isSupported()).toBe(false);
    expect(renderer.isSupported()).toBe(false);
    expect(renderer.render(source, [invert])).toBeNull();
    expect(context).toHaveBeenCalledTimes(1);
    expect(gl.createTexture).not.toHaveBeenCalled();
    expect(buffers.live.size).toBe(0);
  }
);

test.each(['input upload', 'LUT upload', 'shader compilation', 'program link'])(
  'a thrown %s releases partially initialized GPU resources',
  failure => {
    const { gl, shaders, programs, expectFrameReleased } = device;
    const unavailable = () => {
      throw new DOMException('Driver failure', 'InvalidStateError');
    };
    if (failure === 'input upload') gl.texImage2D.mockImplementationOnce(unavailable);
    if (failure === 'LUT upload')
      gl.texImage2D
        .mockReturnValueOnce(undefined)
        .mockReturnValueOnce(undefined)
        .mockImplementationOnce(unavailable);
    if (failure === 'shader compilation') gl.compileShader.mockImplementationOnce(unavailable);
    if (failure === 'program link') gl.linkProgram.mockImplementationOnce(unavailable);
    expect(renderer.render(source, [brightness])).toBeNull();
    expect(gl.drawArrays).not.toHaveBeenCalled();
    expectFrameReleased();
    expect(shaders.live.size).toBe(0);
    // The LUT uploads only after the complete program is cached.
    expect(programs.live.size).toBe(failure === 'LUT upload' ? 1 : 0);
  }
);

test.each(['context loss', 'GL error'])(
  'masked pass rejects silent %s and releases both extra textures',
  kind => {
    const { gl, expectFrameReleased } = device;
    gl.readPixels.mockReturnValueOnce(undefined);
    if (kind === 'context loss') gl.isContextLost.mockReturnValueOnce(true);
    else gl.getError.mockReturnValueOnce(0x0505);
    const lut = new Uint8ClampedArray(512);
    const coverage = new Uint8ClampedArray([0, 127]);
    const original = source.data.slice();
    expect(renderer.render(source, [{ ...brightness, lut, coverage }])).toBeNull();
    expect(gl.readPixels).toHaveBeenCalledTimes(1);
    expect(gl.uniform1i).toHaveBeenCalledWith('u_mask', 2);
    expect(gl.texImage2D.mock.calls[2][8]).toBe(lut);
    expect(gl.texImage2D.mock.calls[3][8]).toBe(coverage);
    expectFrameReleased();
    expect(source.data).toEqual(original);
  }
);

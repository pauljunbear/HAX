import { GpuStage, sliceTileMask, type GpuLayerSpec } from '../GpuStage';
import { AnalysisAtlas } from '../atlasPass';
import {
  createLutTexture,
  createSingleChannelR8Texture,
  createStageTexture,
  probeFloatFboSupport,
} from '../fboPool';

function tracker() {
  const live = new Set<symbol>();
  return {
    live,
    alloc: jest.fn((): symbol => {
      const h = Symbol();
      live.add(h);
      return h;
    }),
    free: jest.fn((h: symbol | null) => {
      if (h) live.delete(h);
    }),
  };
}

interface PrecisionMockOpts {
  extensions?: string[];
  floatFboComplete?: boolean;
  floatProbeError?: number;
  throwOnFloatTex?: boolean;
  supportsColorSpaceProp?: boolean;
  throwOnColorSpaceSet?: boolean;
  maxTexSize?: number;
}

function createPrecisionMockCanvas(opts: PrecisionMockOpts = {}) {
  const {
    extensions = ['EXT_color_buffer_float', 'OES_texture_float_linear'],
    floatFboComplete = true,
    floatProbeError = 0,
    throwOnFloatTex = false,
    supportsColorSpaceProp = false,
    throwOnColorSpaceSet = false,
    maxTexSize = 2048,
  } = opts;

  const buffers = tracker();
  const textures = tracker();
  const framebuffers = tracker();
  const programs = tracker();
  const shaders = tracker();
  const vaos = tracker();

  const texFormats = new Map<symbol, { internalFmt: number; type: number; w: number; h: number }>();
  const uploadedMasks: Array<{ w: number; h: number; bytes: Uint8ClampedArray }> = [];
  const readPixelsFormats: Array<{ internalFmt: number | undefined; w: number; h: number }> = [];

  let boundTex: symbol | null = null;
  let attachedTex: symbol | null = null;
  let pendingError = 0;

  const glBase = {
    TEXTURE0: 0,
    TEXTURE1: 1,
    TEXTURE2: 2,
    TEXTURE3: 3,
    TEXTURE4: 4,
    TEXTURE5: 5,
    TEXTURE6: 6,
    TEXTURE7: 7,
    TEXTURE8: 8,
    TEXTURE9: 9,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    REPEAT: 0x2901,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    RGBA16F: 0x881a,
    RED: 0x1903,
    R8: 0x8229,
    UNSIGNED_BYTE: 0x1401,
    HALF_FLOAT: 0x140b,
    FLOAT: 0x1406,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    TRIANGLES: 0x0004,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    NO_ERROR: 0,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_ALIGNMENT: 0x0cf5,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    DITHER: 0x0bd0,

    isContextLost: jest.fn(() => false),
    getError: jest.fn(() => {
      const e = pendingError;
      pendingError = 0;
      return e;
    }),
    getExtension: jest.fn((name: string) => {
      if (name === 'WEBGL_lose_context') return { loseContext: jest.fn() };
      return extensions.includes(name) ? {} : null;
    }),
    getParameter: jest.fn((p: number) => (p === 0x0d33 ? maxTexSize : 0)),
    pixelStorei: jest.fn(),
    disable: jest.fn(),
    createBuffer: buffers.alloc,
    deleteBuffer: buffers.free,
    bindBuffer: jest.fn(),
    bufferData: jest.fn(),
    createVertexArray: vaos.alloc,
    deleteVertexArray: vaos.free,
    bindVertexArray: jest.fn(),
    enableVertexAttribArray: jest.fn(),
    vertexAttribPointer: jest.fn(),
    createFramebuffer: framebuffers.alloc,
    deleteFramebuffer: framebuffers.free,
    bindFramebuffer: jest.fn(),
    framebufferTexture2D: jest.fn((_t, _a, _tt, tex: symbol | null) => {
      attachedTex = tex;
    }),
    checkFramebufferStatus: jest.fn(() => {
      const info = attachedTex ? texFormats.get(attachedTex) : undefined;
      if (info && info.internalFmt === 0x881a && !floatFboComplete) {
        return 0x8cd6;
      }
      return 0x8cd5;
    }),
    viewport: jest.fn(),
    createTexture: textures.alloc,
    deleteTexture: jest.fn((tex: symbol | null) => {
      if (tex) {
        texFormats.delete(tex);
        textures.free(tex);
      }
    }),
    activeTexture: jest.fn(),
    bindTexture: jest.fn((_t, tex: symbol | null) => {
      boundTex = tex;
    }),
    texParameteri: jest.fn(),
    texImage2D: jest.fn(
      (
        _t: number,
        _lvl: number,
        internalFmt: number,
        w: number,
        h: number,
        _b: number,
        _fmt: number,
        type: number,
        pixels: Uint8ClampedArray | Uint8Array | null
      ) => {
        if (internalFmt === 0x881a && throwOnFloatTex) {
          throw new Error('Driver rejected RGBA16F texture');
        }
        if (internalFmt === 0x881a && floatProbeError !== 0 && w === 2 && h === 2) {
          pendingError = floatProbeError;
        }
        if (boundTex) {
          texFormats.set(boundTex, { internalFmt, type, w, h });
        }
        if (internalFmt === 0x8229 && pixels instanceof Uint8ClampedArray) {
          uploadedMasks.push({ w, h, bytes: new Uint8ClampedArray(pixels) });
        }
      }
    ),
    createShader: shaders.alloc,
    deleteShader: shaders.free,
    shaderSource: jest.fn(),
    compileShader: jest.fn(),
    getShaderParameter: jest.fn(() => true),
    getShaderInfoLog: jest.fn(() => ''),
    createProgram: programs.alloc,
    deleteProgram: programs.free,
    attachShader: jest.fn(),
    bindAttribLocation: jest.fn(),
    linkProgram: jest.fn(),
    getProgramParameter: jest.fn(() => true),
    getProgramInfoLog: jest.fn(() => ''),
    useProgram: jest.fn(),
    getUniformLocation: jest.fn((_prog, name: string) => name),
    uniform1i: jest.fn(),
    uniform1f: jest.fn(),
    uniform2f: jest.fn(),
    uniform3f: jest.fn(),
    uniform4f: jest.fn(),
    uniform3fv: jest.fn(),
    uniformMatrix3fv: jest.fn(),
    drawArrays: jest.fn(),
    finish: jest.fn(),
    readPixels: jest.fn((_x, _y, w: number, h: number, _fmt, _type, dst: Uint8ClampedArray) => {
      const info = attachedTex ? texFormats.get(attachedTex) : undefined;
      readPixelsFormats.push({ internalFmt: info?.internalFmt, w, h });
      // Enforce real WebGL2 spec: readPixels UNSIGNED_BYTE on RGBA16F fails with INVALID_OPERATION
      if (info?.internalFmt === 0x881a) {
        pendingError = 0x0502;
        return;
      }
      for (let i = 0; i < dst.length; i += 4) {
        dst[i] = 110;
        dst[i + 1] = 130;
        dst[i + 2] = 150;
        dst[i + 3] = 255;
      }
    }),
  };

  let csValue = 'srgb';
  if (supportsColorSpaceProp) {
    Object.defineProperty(glBase, 'drawingBufferColorSpace', {
      configurable: true,
      enumerable: true,
      get: () => csValue,
      set: (v: string) => {
        if (throwOnColorSpaceSet) throw new Error('Color space rejected');
        csValue = v;
      },
    });
  }

  const canvas = {
    width: 1,
    height: 1,
    getContext: jest.fn(() => glBase),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    gl: glBase,
    texFormats,
    uploadedMasks,
    readPixelsFormats,
    expectAllReleased: () => {
      expect(buffers.live.size).toBe(0);
      expect(textures.live.size).toBe(0);
      expect(framebuffers.live.size).toBe(0);
      expect(programs.live.size).toBe(0);
      expect(shaders.live.size).toBe(0);
      expect(vaos.live.size).toBe(0);
    },
  };
}

function makeSampleImage(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = Math.round((x / Math.max(1, w - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
      data[i + 2] = 96;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('WebGL2 16-bit RGBA16F precision & fallback', () => {
  test('enables rgba16f when EXT_color_buffer_float passes 2x2 FBO completeness probe and resolves readPixels via RGBA8', async () => {
    const mock = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_float', 'OES_texture_float_linear'],
      floatFboComplete: true,
    });
    const stage = new GpuStage(mock.canvas);
    expect(stage.isSupported()).toBe(true);
    expect(stage.getPrecision()).toBe('rgba16f');

    const src = makeSampleImage(32, 24);
    expect(stage.setSource(src)).toBe(true);

    const res = await stage.renderStack(
      [
        { sig: 'c1', effectId: 'contrast', settings: { value: -75 } },
        { sig: 'c2', effectId: 'contrast', settings: { value: 75 } },
      ],
      { mix: 1 }
    );
    expect(res).not.toBeNull();
    expect(res!.gpuLayers).toBe(2);

    // Intermediate FBO textures must have been allocated as RGBA16F + HALF_FLOAT
    const allocatedFloatTargets = Array.from(mock.texFormats.values()).filter(
      t => t.internalFmt === 0x881a && t.type === 0x140b
    );
    expect(allocatedFloatTargets.length).toBeGreaterThan(0);

    // readPixels must resolve through an RGBA8 target (NEVER directly from RGBA16F!)
    const px = stage.readPixels();
    expect(px).not.toBeNull();
    expect(px!.width).toBe(32);
    expect(px!.height).toBe(24);
    expect(mock.readPixelsFormats).toEqual([{ internalFmt: 0x8058, w: 32, h: 24 }]);

    stage.dispose();
    mock.expectAllReleased();
  });

  test('supports EXT_color_buffer_half_float fallback extension for rgba16f', () => {
    const mock = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_half_float'],
      floatFboComplete: true,
    });
    const stage = new GpuStage(mock.canvas);
    expect(stage.getPrecision()).toBe('rgba16f');
    stage.dispose();
    mock.expectAllReleased();
  });

  test('falls back cleanly to rgba8 when extension missing, FBO incomplete, GL error, or texImage2D throws', () => {
    const noExt = createPrecisionMockCanvas({ extensions: [] });
    const stageNoExt = new GpuStage(noExt.canvas);
    expect(stageNoExt.getPrecision()).toBe('rgba8');
    stageNoExt.dispose();
    noExt.expectAllReleased();

    const incomplete = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_float'],
      floatFboComplete: false,
    });
    const stageIncomplete = new GpuStage(incomplete.canvas);
    expect(stageIncomplete.getPrecision()).toBe('rgba8');
    stageIncomplete.dispose();
    incomplete.expectAllReleased();

    const glErr = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_float'],
      floatProbeError: 0x0502,
    });
    const stageErr = new GpuStage(glErr.canvas);
    expect(stageErr.getPrecision()).toBe('rgba8');
    stageErr.dispose();
    glErr.expectAllReleased();

    const throws = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_float'],
      throwOnFloatTex: true,
    });
    const stageThrows = new GpuStage(throws.canvas);
    expect(stageThrows.getPrecision()).toBe('rgba8');
    stageThrows.dispose();
    throws.expectAllReleased();

    // Direct probe guard when createTexture returns null
    const nullTexGl = {
      ...noExt.gl,
      getExtension: () => ({}),
      createTexture: () => null,
    } as unknown as WebGL2RenderingContext;
    expect(probeFloatFboSupport(nullTexGl)).toBe('rgba8');
  });

  test('configures optional Display-P3 drawingBufferColorSpace safely', () => {
    const p3Mock = createPrecisionMockCanvas({ supportsColorSpaceProp: true });
    const stageP3 = new GpuStage(p3Mock.canvas, { colorSpace: 'display-p3' });
    expect(stageP3.getColorSpace()).toBe('display-p3');
    stageP3.dispose();
    p3Mock.expectAllReleased();

    const throwingMock = createPrecisionMockCanvas({
      supportsColorSpaceProp: true,
      throwOnColorSpaceSet: true,
    });
    const stageThrow = new GpuStage(throwingMock.canvas, { colorSpace: 'display-p3' });
    expect(stageThrow.isSupported()).toBe(true);
    expect(stageThrow.getColorSpace()).toBe('srgb');
    stageThrow.dispose();
    throwingMock.expectAllReleased();

    const defaultMock = createPrecisionMockCanvas({ supportsColorSpaceProp: true });
    const stageDefault = new GpuStage(defaultMock.canvas);
    expect(stageDefault.getColorSpace()).toBe('srgb');
    stageDefault.dispose();
    defaultMock.expectAllReleased();
  });
});

describe('Per-tile mask slicing & masked tiled export', () => {
  test('sliceTileMask copies exact sub-rects and clamps out-of-bounds boundaries', () => {
    const w = 8;
    const h = 6;
    const mask = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        mask[y * w + x] = y * 10 + x;
      }
    }

    const interior = sliceTileMask(mask, w, h, w, h, 2, 1, 4, 3);
    expect(interior.length).toBe(12);
    expect(Array.from(interior)).toEqual([12, 13, 14, 15, 22, 23, 24, 25, 32, 33, 34, 35]);

    const clamped = sliceTileMask(mask, w, h, w, h, -1, 0, 3, 2);
    expect(Array.from(clamped)).toEqual([0, 0, 1, 10, 10, 11]);

    // Invalid inputs return zero-filled array safely
    expect(Array.from(sliceTileMask(new Uint8ClampedArray(2), 4, 4, 4, 4, 0, 0, 2, 2))).toEqual([
      0, 0, 0, 0,
    ]);
  });

  test('sliceTileMask bilinearly resamples mismatched mask resolution seamlessly across adjacent tiles', () => {
    // 4x4 linear horizontal ramp mask mapped onto a 16x16 full-res source
    const mw = 4;
    const mh = 4;
    const mask = new Uint8ClampedArray(mw * mh);
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        mask[y * mw + x] = Math.round((x / (mw - 1)) * 255);
      }
    }

    const full = sliceTileMask(mask, mw, mh, 16, 16, 0, 0, 16, 16);
    // Split horizontally into two overlapping padded tiles: [0..10) and [6..16)
    const leftTile = sliceTileMask(mask, mw, mh, 16, 16, 0, 0, 10, 16);
    const rightTile = sliceTileMask(mask, mw, mh, 16, 16, 6, 0, 10, 16);

    // Every overlapping pixel in columns 6..9 must match full-frame resampling identically (0 seam)
    for (let y = 0; y < 16; y++) {
      for (let x = 6; x < 10; x++) {
        const fullVal = full[y * 16 + x];
        expect(leftTile[y * 10 + x]).toBe(fullVal);
        expect(rightTile[y * 10 + (x - 6)]).toBe(fullVal);
      }
    }
    // Left edge is 0 and right edge is 255
    expect(full[0]).toBe(0);
    expect(full[15]).toBe(255);
  });

  test('renderTiledExport slices mismatched-resolution mask per padded tile with maskKey and zero leaks', async () => {
    const mock = createPrecisionMockCanvas({
      extensions: ['EXT_color_buffer_float'],
      floatFboComplete: true,
    });
    const stage = new GpuStage(mock.canvas);
    const src = makeSampleImage(80, 64);

    // Half-resolution 40x32 mask (left half = 0, right half = 255)
    const mw = 40;
    const mh = 32;
    const halfResMask = new Uint8ClampedArray(mw * mh);
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        halfResMask[y * mw + x] = x >= 20 ? 255 : 0;
      }
    }

    const layers: GpuLayerSpec[] = [
      {
        sig: 'inv1',
        effectId: 'invert',
        settings: {},
        mask: halfResMask,
        maskWidth: mw,
        maskHeight: mh,
        maskKey: 7,
      },
    ];

    const out = await stage.renderTiledExport(src, layers, {
      mix: 1,
      maxTileSize: 48,
      apron: 8,
    });
    expect(out).not.toBeNull();
    expect(out!.width).toBe(80);
    expect(out!.height).toBe(64);

    // innerStep = 48 - 16 = 32 => ceil(80/32)=3 cols x ceil(64/32)=2 rows = 6 tiles
    expect(mock.uploadedMasks).toHaveLength(6);
    for (const m of mock.uploadedMasks) {
      expect(m.w).toBeLessThanOrEqual(48);
      expect(m.h).toBeLessThanOrEqual(48);
      expect(m.bytes.length).toBe(m.w * m.h);
    }
    // Top-left tile (x in [0..40)) should be all 0 on its far-left column;
    // Top-right tile (x in [56..80)) should be all 255!
    expect(mock.uploadedMasks[0].bytes[0]).toBe(0);
    expect(mock.uploadedMasks[2].bytes[0]).toBe(255);

    // Every readPixels call in RGBA16F mode resolved cleanly via RGBA8
    expect(mock.readPixelsFormats.length).toBe(6);
    for (const r of mock.readPixelsFormats) {
      expect(r.internalFmt).toBe(0x8058);
    }

    stage.dispose();
    mock.expectAllReleased();
  });
});

describe('fboPool & AnalysisAtlas helpers', () => {
  test('createLutTexture, createSingleChannelR8Texture, and AnalysisAtlas handle edge cases cleanly', () => {
    const mock = createPrecisionMockCanvas();
    const gl = mock.gl as unknown as WebGL2RenderingContext;

    expect(createLutTexture(gl, new Uint8ClampedArray(10))).toBeNull();
    const lut1d = createLutTexture(gl, new Uint8ClampedArray(256));
    expect(lut1d).not.toBeNull();
    gl.deleteTexture(lut1d);

    const lut2d = createLutTexture(gl, new Uint8ClampedArray(512));
    expect(lut2d).not.toBeNull();
    gl.deleteTexture(lut2d);

    const r8 = createSingleChannelR8Texture(gl, 8, 8, new Uint8ClampedArray(64));
    expect(r8).not.toBeNull();
    gl.deleteTexture(r8);

    const atlas = new AnalysisAtlas();
    const dummyInput = createStageTexture(gl, 8, 8, null, 'rgba16f')!;
    expect(atlas.ensure(gl, dummyInput, 0, 8, null, 'rgba16f', () => true)).toBe(false);
    expect(atlas.ensure(gl, dummyInput, 8, 8, null, 'rgba16f', () => true)).toBe(true);
    // Second call with identical inputTex hits cache immediately without drawing
    const drawSpy = jest.fn(() => true);
    expect(atlas.ensure(gl, dummyInput, 8, 8, null, 'rgba16f', drawSpy)).toBe(true);
    expect(drawSpy).not.toHaveBeenCalled();

    atlas.dispose(gl);
    gl.deleteTexture(dummyInput);
    mock.expectAllReleased();
  });

  test('handles WebGL2 init failure, empty active layers, shader compile failure, and LRU prefix eviction cleanly', async () => {
    // 1. WebGL2 context unavailable
    const noGlCanvas = { width: 1, height: 1, getContext: jest.fn(() => null) } as unknown as HTMLCanvasElement;
    const unsupported = new GpuStage(noGlCanvas);
    expect(unsupported.isSupported()).toBe(false);
    expect(unsupported.getPrecision()).toBe('rgba8');
    expect(unsupported.setSource(makeSampleImage(4, 4))).toBe(false);
    expect(await unsupported.renderStack([], { mix: 1 })).toBeNull();
    unsupported.dispose();

    // 2. Empty active layers -> gpu-blit fast path, plus >8 prefix cache entries triggering LRU eviction
    const mock = createPrecisionMockCanvas({ extensions: ['EXT_color_buffer_float'] });
    const stage = new GpuStage(mock.canvas);
    expect(stage.setSource(makeSampleImage(16, 16))).toBe(true);

    const emptyRes = await stage.renderStack(
      [{ sig: 'hidden', effectId: 'invert', settings: {}, visible: false }],
      { mix: 1 }
    );
    expect(emptyRes?.path).toBe('gpu-blit');
    expect(emptyRes?.gpuLayers).toBe(0);

    // Push 10 distinct single-layer renders to exercise MAX_PREFIX_CACHE (8) eviction
    for (let k = 0; k < 10; k++) {
      const r = await stage.renderStack(
        [{ sig: `c${k}`, effectId: 'contrast', settings: { value: k * 5 } }],
        { mix: 1 }
      );
      expect(r).not.toBeNull();
    }

    // CPU layer without cpuFallback skips gracefully
    const noCb = await stage.renderStack(
      [{ sig: 'cpu1', effectId: 'threadLoom', settings: { mode: 0, threads: 100 } }],
      { mix: 1 }
    );
    expect(noCb?.cpuLayers).toBe(1);

    stage.dispose();
    mock.expectAllReleased();

    // 3. Shader compile failure logs warning and cleans up shader handle
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const failMock = createPrecisionMockCanvas();
      failMock.gl.getShaderParameter.mockReturnValue(false);
      const failStage = new GpuStage(failMock.canvas);
      expect(failStage.setSource(makeSampleImage(8, 8))).toBe(true);
      const res = await failStage.renderStack(
        [{ sig: 'f1', effectId: 'invert', settings: {} }],
        { mix: 1 }
      );
      expect(res).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      failStage.dispose();
      failMock.expectAllReleased();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

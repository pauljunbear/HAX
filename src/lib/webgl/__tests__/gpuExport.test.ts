import { GpuStage, type GpuLayerSpec, type GpuThumbPreset } from '../GpuStage';
import { ATLAS_LUMA_FRAG, buildGpuEffectPasses } from '../gpuShaderLibrary';
import { TURING_PALETTES } from '../../effects/turingPrint';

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

function createExportMockCanvas(maxTexSize = 2048) {
  const buffers = tracker();
  const textures = tracker();
  const framebuffers = tracker();
  const programs = tracker();
  const shaders = tracker();
  const vaos = tracker();
  const shaderByProgram = new Map<symbol, string>();
  const srcByShader = new Map<symbol, string>();
  let activeProgram: symbol | null = null;
  let drawCount = 0;
  let atlasLumaDraws = 0;
  const tileUploads: Array<{ w: number; h: number }> = [];
  let lastReadW = 0;
  let lastReadH = 0;
  const uploadedPixels = new Map<symbol, Uint8ClampedArray>();
  let boundTex: symbol | null = null;
  let attachedTex: symbol | null = null;

  const loseContext = jest.fn();
  const getExtension = jest.fn((name: string) =>
    name === 'WEBGL_lose_context' ? { loseContext } : null
  );

  const gl = {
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
    RED: 0x1903,
    R8: 0x8229,
    UNSIGNED_BYTE: 0x1401,
    FLOAT: 0x1406,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    TRIANGLES: 0x0004,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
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
    getError: jest.fn(() => 0),
    getExtension,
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
    checkFramebufferStatus: jest.fn(() => 0x8cd5),
    viewport: jest.fn(),
    createTexture: textures.alloc,
    deleteTexture: jest.fn((t: symbol | null) => {
      if (t) {
        uploadedPixels.delete(t);
        textures.free(t);
      }
    }),
    activeTexture: jest.fn(),
    bindTexture: jest.fn((_t, tex: symbol | null) => {
      boundTex = tex;
    }),
    texParameteri: jest.fn(),
    texImage2D: jest.fn(
      (
        _t,
        _lvl,
        internalFmt: number,
        w: number,
        h: number,
        _b,
        _fmt,
        _type,
        pixels: Uint8ClampedArray | Uint8Array | null
      ) => {
        if (
          pixels &&
          internalFmt === 0x8058 &&
          !(w === 256 && h === 256) &&
          !(w === 32 && h === 32)
        ) {
          tileUploads.push({ w, h });
          if (boundTex) uploadedPixels.set(boundTex, new Uint8ClampedArray(pixels));
        }
      }
    ),
    createShader: shaders.alloc,
    deleteShader: shaders.free,
    shaderSource: jest.fn((sh: symbol, src: string) => {
      srcByShader.set(sh, src);
    }),
    compileShader: jest.fn(),
    getShaderParameter: jest.fn(() => true),
    getShaderInfoLog: jest.fn(() => ''),
    createProgram: programs.alloc,
    deleteProgram: programs.free,
    attachShader: jest.fn((prog: symbol, sh: symbol) => {
      const s = srcByShader.get(sh);
      if (s && s.includes('float linY = luma709(')) {
        shaderByProgram.set(prog, ATLAS_LUMA_FRAG);
      }
    }),
    bindAttribLocation: jest.fn(),
    linkProgram: jest.fn(),
    getProgramParameter: jest.fn(() => true),
    getProgramInfoLog: jest.fn(() => ''),
    useProgram: jest.fn((prog: symbol | null) => {
      activeProgram = prog;
    }),
    getUniformLocation: jest.fn((_prog, name: string) => name),
    uniform1i: jest.fn(),
    uniform1f: jest.fn(),
    uniform2f: jest.fn(),
    uniform3f: jest.fn(),
    uniform4f: jest.fn(),
    uniform3fv: jest.fn(),
    uniformMatrix3fv: jest.fn(),
    drawArrays: jest.fn(() => {
      drawCount++;
      if (activeProgram && shaderByProgram.get(activeProgram) === ATLAS_LUMA_FRAG) {
        atlasLumaDraws++;
      }
    }),
    finish: jest.fn(),
    readPixels: jest.fn((_x, _y, w: number, h: number, _fmt, _type, dst: Uint8ClampedArray) => {
      lastReadW = w;
      lastReadH = h;
      const src = attachedTex ? uploadedPixels.get(attachedTex) : undefined;
      if (src && src.length === dst.length) {
        dst.set(src);
        return;
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          dst[i] = x & 255;
          dst[i + 1] = y & 255;
          dst[i + 2] = 180;
          dst[i + 3] = 255;
        }
      }
    }),
  };

  const canvas = {
    width: 1,
    height: 1,
    getContext: jest.fn(() => gl),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    gl,
    loseContext,
    tileUploads,
    getLiveTextureCount: () => textures.live.size,
    getDrawCount: () => drawCount,
    getAtlasLumaDraws: () => atlasLumaDraws,
    getLastReadSize: () => ({ w: lastReadW, h: lastReadH }),
    resetCounters: () => {
      drawCount = 0;
      atlasLumaDraws = 0;
      tileUploads.length = 0;
      gl.readPixels.mockClear();
    },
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

function makeGradientImage(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = Math.round((x / Math.max(1, w - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
      data[i + 2] = (x + y) & 255;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('GpuStage tiled export & batch thumbnail renderer', () => {
  test('renderTiledExport handles single-tile fast path (32x24) with mix=0.5 and zero leaks', async () => {
    const mock = createExportMockCanvas(2048);
    const stage = new GpuStage(mock.canvas);
    const src = makeGradientImage(32, 24);
    const layers: GpuLayerSpec[] = [
      { sig: 'c1', effectId: 'contrast', settings: { value: 30 } },
      { sig: 'v1', effectId: 'vignette', settings: { amount: 0.4, falloff: 0.5 } },
    ];

    const out = await stage.renderTiledExport(src, layers, { mix: 0.5 });
    expect(out).not.toBeNull();
    expect(out!.width).toBe(32);
    expect(out!.height).toBe(24);
    expect(out!.data.length).toBe(32 * 24 * 4);
    // Single-tile path uploads source once (32x24) and reads once (32x24).
    expect(mock.tileUploads).toEqual([{ w: 32, h: 24 }]);
    expect(mock.getLastReadSize()).toEqual({ w: 32, h: 24 });
    expect(mock.gl.readPixels).toHaveBeenCalledTimes(1);

    // mix=0 returns right-side-up original source pixels verbatim (no Y-flip).
    const origOut = await stage.renderTiledExport(src, layers, { mix: 0 });
    expect(origOut).not.toBeNull();
    expect(Array.from(origOut!.data.slice(0, 16))).toEqual(Array.from(src.data.slice(0, 16)));
    const lastRow = 23 * 32 * 4;
    expect(Array.from(origOut!.data.slice(lastRow, lastRow + 16))).toEqual(
      Array.from(src.data.slice(lastRow, lastRow + 16))
    );

    stage.dispose();
    mock.expectAllReleased();
  });

  test('renderTiledExport splits 100x80 into overlapping tiles (maxTileSize=64, apron=8) with exact dimensions and zero leaks', async () => {
    const mock = createExportMockCanvas(2048);
    const stage = new GpuStage(mock.canvas);
    const src = makeGradientImage(100, 80);
    const mask = new Uint8ClampedArray(100 * 80).fill(255);
    const layers: GpuLayerSpec[] = [
      { sig: 'cl1', effectId: 'clarity', settings: { amount: 40, radius: 20 }, mask },
    ];

    // innerStep = 64 - 2*8 = 48 => grid of ceil(100/48)=3 cols x ceil(80/48)=2 rows = 6 tiles
    const out = await stage.renderTiledExport(src, layers, {
      mix: 0,
      maxTileSize: 64,
      apron: 8,
    });
    expect(out).not.toBeNull();
    expect(out!.width).toBe(100);
    expect(out!.height).toBe(80);
    expect(mock.tileUploads.length).toBe(6);
    for (const up of mock.tileUploads) {
      expect(up.w).toBeLessThanOrEqual(64);
      expect(up.h).toBeLessThanOrEqual(64);
    }
    // Every pixel matches original right-side-up source when mix=0 (proving inner apron cropping & zero Y-flip).
    expect(Array.from(out!.data)).toEqual(Array.from(src.data));

    // Also test mix=1 multi-tile path produces non-null exact output and releases all resources.
    mock.resetCounters();
    const outFull = await stage.renderTiledExport(src, layers, {
      mix: 1,
      maxTileSize: 64,
      apron: 8,
    });
    expect(outFull).not.toBeNull();
    expect(outFull!.width).toBe(100);
    expect(outFull!.height).toBe(80);
    expect(mock.tileUploads.length).toBe(6);
    expect(mock.gl.readPixels).toHaveBeenCalledTimes(6);

    stage.dispose();
    expect(mock.loseContext).toHaveBeenCalledTimes(1);
    mock.expectAllReleased();
  });

  test('renderTiledExport enforces TILE_SAFE_GPU_EFFECTS allowlist unconditionally and releases export cache textures', async () => {
    const mock = createExportMockCanvas(2048);
    const stage = new GpuStage(mock.canvas);
    const src = makeGradientImage(100, 80);

    // Non-allowlisted effect must return null even when caller passes maxTileSize.
    const unsafeOut = await stage.renderTiledExport(
      src,
      [{ sig: 'r1', effectId: 'risoPrint', settings: { palette: 1 } }],
      { mix: 1, maxTileSize: 64, apron: 8 }
    );
    expect(unsafeOut).toBeNull();
    expect(mock.tileUploads.length).toBe(0);

    // Single-tile export clears prefixCache / rawCache in finally so giant textures aren't retained.
    const singleOut = await stage.renderTiledExport(
      makeGradientImage(32, 24),
      [
        { sig: 'c1', effectId: 'contrast', settings: { value: 20 } },
        { sig: 'c2', effectId: 'saturation', settings: { value: 15 } },
      ],
      { mix: 1 }
    );
    expect(singleOut).not.toBeNull();
    // Only source(1) + atlas(4) + static fiber(1) + blueNoise(1) = 7 textures remain live (no prefix/raw cache!).
    expect(mock.getLiveTextureCount()).toBe(7);

    stage.dispose();
    expect(mock.loseContext).toHaveBeenCalledTimes(1);
    mock.expectAllReleased();
  });
  test('renderThumbBatch uploads source & builds Analysis Atlas ONCE across 4 presets and handles CPU-only fallback', async () => {
    const mock = createExportMockCanvas(2048);
    const stage = new GpuStage(mock.canvas);
    const src = makeGradientImage(64, 48);

    const presets: GpuThumbPreset[] = [
      { id: 'clarity-pop', layers: [{ sig: 'p1', effectId: 'clarity', settings: { amount: 60 } }] },
      { id: 'riso-ink', layers: [{ sig: 'p2', effectId: 'risoPrint', settings: { palette: 1 } }] },
      {
        id: 'cpu-string-art',
        layers: [{ sig: 'p3', effectId: 'threadLoom', settings: { mode: 0, threads: 400 } }],
      },
      {
        id: 'turing-coral',
        layers: [{ sig: 'p4', effectId: 'turingPrint', settings: { style: 0, palette: 1 } }],
        mix: 0.8,
      },
    ];

    const results = await stage.renderThumbBatch(src, presets);
    expect(results).not.toBeNull();
    expect(results!.length).toBe(4);
    expect(results![0]?.id).toBe('clarity-pop');
    expect(results![0]?.image.width).toBe(64);
    expect(results![0]?.image.height).toBe(48);
    expect(results![1]?.id).toBe('riso-ink');
    expect(results![2]).toBeNull(); // CPU-only threadLoom mode 0 returns null for selective fallback
    expect(results![3]?.id).toBe('turing-coral');
    expect(results![3]?.image.width).toBe(64);
    expect(results![3]?.image.height).toBe(48);

    // Source uploaded exactly ONCE, Analysis Atlas built exactly ONCE across all presets!
    expect(mock.tileUploads).toEqual([{ w: 64, h: 48 }]);
    expect(mock.getAtlasLumaDraws()).toBe(1);
    expect(mock.gl.readPixels).toHaveBeenCalledTimes(3);

    stage.dispose();
    mock.expectAllReleased();
  });
});

describe('Upgraded GPU shader regressions', () => {
  test('DCT Sculptor supports u_blockScale (0->1, 1->2, 2->4), bolder Frequency Carve, and exact identity early-out', () => {
    const s0 = buildGpuEffectPasses('dctSculptor', { blockScale: 0 }, { width: 64, height: 64 })!;
    const s1 = buildGpuEffectPasses('dctSculptor', {}, { width: 64, height: 64 })!;
    const s2 = buildGpuEffectPasses('dctSculptor', { blockScale: 2 }, { width: 64, height: 64 })!;

    expect(s0.passes[0].uniforms?.u_blockScale).toBe(1.0);
    expect(s1.passes[0].uniforms?.u_blockScale).toBe(2.0);
    expect(s2.passes[0].uniforms?.u_blockScale).toBe(4.0);
    expect(s1.passes[0].frag).toContain('uniform float u_blockScale;');
    expect(s1.passes[0].frag).toContain('u_strength <= 0.001 && u_chromaCrush <= 0.001');
    expect(s1.passes[0].frag).toContain('float carveCut = max(0.4, cut * 0.65);');
  });

  test('Turing Print derives palettes from CPU TURING_PALETTES and uses 4-tap bilinear resolve', () => {
    const accentVectors = new Set<string>();
    for (let pal = 0; pal <= 4; pal++) {
      const plan = buildGpuEffectPasses(
        'turingPrint',
        { style: 0, palette: pal, scale: 2 },
        { width: 64, height: 64 }
      )!;
      const resolve = plan.passes.at(-1)!;
      expect(resolve.frag).toContain('uniform vec3 u_accent;');
      expect(resolve.frag).toContain('kmRgbToKS(');
      expect(resolve.frag).toContain('kmSpectralToSrgb(');
      expect(resolve.frag).toContain('sampleFieldBilinear(');
      expect(resolve.frag).toContain('textureSize(u_tex, 0)');
      expect(resolve.frag).toContain('smoothstep(0.45, 0.55, clamp(field');
      const cpuPal = TURING_PALETTES[pal];
      const ink = resolve.uniforms?.u_ink as Float32Array;
      const acc = resolve.uniforms?.u_accent as Float32Array;
      expect(ink[0]).toBeCloseTo(cpuPal.ink[0] / 255, 5);
      expect(ink[1]).toBeCloseTo(cpuPal.ink[1] / 255, 5);
      expect(ink[2]).toBeCloseTo(cpuPal.ink[2] / 255, 5);
      expect(acc[0]).toBeCloseTo((cpuPal.accent ?? cpuPal.ink)[0] / 255, 5);
      expect(acc[1]).toBeCloseTo((cpuPal.accent ?? cpuPal.ink)[1] / 255, 5);
      expect(acc[2]).toBeCloseTo((cpuPal.accent ?? cpuPal.ink)[2] / 255, 5);
      accentVectors.add(
        Array.from(acc)
          .map(v => v.toFixed(2))
          .join(',')
      );
    }
    expect(accentVectors.size).toBe(5);
  });

  test('Refractive Glass uses cylindrical sin/asin optics, rim shading, and diagonal-scaled circular frost blur', () => {
    const plan = buildGpuEffectPasses(
      'refractiveGlass',
      { mode: 0, frost: 35 },
      { width: 64, height: 64 }
    )!;
    const frag = plan.passes[0].frag;
    expect(frag).toContain('asin(');
    expect(frag).toContain('sin(theta');
    expect(frag).toContain('rimShade');
    expect(frag).toContain('frostRad = min(length(u_resolution) * 0.012 * u_frost, 48.0)');
    expect(frag).toContain('for (int i = 0; i < 8; i++)');
  });

  test('Blind Deboss aligns debossSign with CPU and Thin-Film clamps Airy OPD to 6400nm', () => {
    const deboss = buildGpuEffectPasses('blindDeboss', { material: 0 }, { width: 64, height: 64 })!;
    expect(deboss.passes[0].frag).toContain('u_material == 0 ? -1.0 : 1.0');

    const film = buildGpuEffectPasses('thinFilm', { mode: 0 }, { width: 64, height: 64 })!;
    expect(film.passes[0].frag).toContain('clamp(opdNm, 0.0, 6400.0)');
  });
});

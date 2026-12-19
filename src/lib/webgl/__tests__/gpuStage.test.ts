import { GpuStage, type GpuLayerSpec } from '../GpuStage';
import {
  ATLAS_TENSOR_RESOLVE_FRAG,
  GPU_SHADER_EFFECTS,
  buildGpuEffectPasses,
  isGpuShaderEffect,
} from '../gpuShaderLibrary';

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

function createMockCanvas() {
  const buffers = tracker();
  const textures = tracker();
  const framebuffers = tracker();
  const programs = tracker();
  const shaders = tracker();
  const vaos = tracker();
  const compiledSources: string[] = [];
  let drawCount = 0;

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
    NO_ERROR: 0,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_ALIGNMENT: 0x0cf5,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    DITHER: 0x0bd0,

    isContextLost: jest.fn(() => false),
    getError: jest.fn(() => 0),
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
    framebufferTexture2D: jest.fn(),
    checkFramebufferStatus: jest.fn(() => 0x8cd5),
    viewport: jest.fn(),
    createTexture: textures.alloc,
    deleteTexture: textures.free,
    activeTexture: jest.fn(),
    bindTexture: jest.fn(),
    texParameteri: jest.fn(),
    texImage2D: jest.fn(),
    createShader: shaders.alloc,
    deleteShader: shaders.free,
    shaderSource: jest.fn((_sh, src: string) => {
      compiledSources.push(src);
    }),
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
    drawArrays: jest.fn(() => {
      drawCount++;
    }),
    finish: jest.fn(),
    readPixels: jest.fn((_x, _y, _w, _h, _fmt, _type, dst: Uint8ClampedArray) => {
      for (let i = 0; i < dst.length; i += 4) {
        dst[i] = 120;
        dst[i + 1] = 140;
        dst[i + 2] = 160;
        dst[i + 3] = 255;
      }
    }),
  };

  const canvas = {
    width: 1,
    height: 1,
    getContext: jest.fn(() => gl),
  } as unknown as HTMLCanvasElement;

  const getDrawCount = () => drawCount;
  const resetDrawCount = () => {
    drawCount = 0;
  };
  const expectAllReleased = () => {
    expect(buffers.live.size).toBe(0);
    expect(textures.live.size).toBe(0);
    expect(framebuffers.live.size).toBe(0);
    expect(programs.live.size).toBe(0);
    expect(shaders.live.size).toBe(0);
    expect(vaos.live.size).toBe(0);
  };

  return {
    canvas,
    gl,
    compiledSources,
    getDrawCount,
    resetDrawCount,
    expectAllReleased,
    textures,
    programs,
  };
}

function makeTestImage(w = 64, h = 48): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = Math.round((x / Math.max(1, w - 1)) * 255);
      data[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('gpuShaderLibrary', () => {
  test('registers at least 24 GPU effects including all hero remasters & flagship engines', () => {
    expect(GPU_SHADER_EFFECTS.size).toBeGreaterThanOrEqual(24);
    const required = [
      'invert',
      'sepia',
      'contrast',
      'hue',
      'exposure',
      'brightness',
      'saturation',
      'posterize',
      'threshold',
      'vignette',
      'gradientMap',
      'heatmap',
      'unifiedMono',
      'colorTemperature',
      'splitTone',
      'clarity',
      'risoPrint',
      'engraving',
      'oilPainting',
      'watercolor',
      'voronoi',
      'stainedGlass',
      'linocut',
      'overprint',
      'advancedDithering',
      'unifiedPattern',
      'refractiveGlass',
      'thinFilm',
      'blindDeboss',
      'turingPrint',
      'altDarkroom',
      'dctSculptor',
      'threadLoom',
    ];
    for (const id of required) {
      expect(GPU_SHADER_EFFECTS.has(id)).toBe(true);
    }
  });

  test('every registered GPU effect produces valid GLSL ES 3.00 fragment shaders', () => {
    for (const id of GPU_SHADER_EFFECTS) {
      const settings: Record<string, number> =
        id === 'advancedDithering'
          ? { algorithm: 2, palette: 4 }
          : id === 'threadLoom'
            ? { mode: 2 }
            : {};
      const plan = buildGpuEffectPasses(id, settings, { width: 128, height: 96 });
      expect(plan).not.toBeNull();
      expect(plan!.passes.length).toBeGreaterThan(0);

      for (const pass of plan!.passes) {
        expect(pass.frag.startsWith('#version 300 es')).toBe(true);
        expect(pass.frag).toContain('out vec4 outColor;');
        expect(pass.frag).toContain('void main()');
        expect(pass.frag).toContain('uniform sampler2D u_tex;');
        expect(pass.frag).not.toContain('gl_FragColor');
        expect(pass.frag).not.toContain('texture2D(');
        expect(pass.frag).not.toMatch(/\bvarying\s+/);
        expect(pass.frag).not.toMatch(/\battribute\s+/);
        const opens = (pass.frag.match(/\{/g) ?? []).length;
        const closes = (pass.frag.match(/\}/g) ?? []).length;
        expect(opens).toBe(closes);
      }
    }
  });

  test('structure tensor resolve shader computes tangent eigenvector (-b, a - l2)', () => {
    expect(ATLAS_TENSOR_RESOLVE_FRAG).toContain('vec2(-b, a - l2)');
    expect(ATLAS_TENSOR_RESOLVE_FRAG).toContain('vec2(c - l2, -b)');
  });

  test('hybrid modes cleanly return null for sequential / Radon CPU solvers', () => {
    // Error diffusion modes (Floyd-Steinberg=0, Atkinson=1, Stucki=3, Sierra=4, Serpentine=7)
    for (const algo of [0, 1, 3, 4, 7]) {
      expect(isGpuShaderEffect('advancedDithering', { algorithm: algo, palette: 0 })).toBe(false);
      expect(
        buildGpuEffectPasses(
          'advancedDithering',
          { algorithm: algo, palette: 0 },
          { width: 64, height: 64 }
        )
      ).toBeNull();
    }
    // Adaptive photo palettes (6, 7)
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 2, palette: 6 })).toBe(false);
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 6, palette: 7 })).toBe(false);
    // Ordered Bayer (2) & Blue Noise (6) with fixed palettes 0..5 run on GPU
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 2, palette: 4 })).toBe(true);
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 6, palette: 5 })).toBe(true);

    // String Art Thread Loom (0, 1) -> CPU Radon chord solver
    expect(isGpuShaderEffect('threadLoom', { mode: 0 })).toBe(false);
    expect(isGpuShaderEffect('threadLoom', { mode: 1 })).toBe(false);
    // Op-Art Moiré (2, 3) -> GPU
    expect(isGpuShaderEffect('threadLoom', { mode: 2 })).toBe(true);
    expect(isGpuShaderEffect('threadLoom', { mode: 3 })).toBe(true);
  });

  test('voronoi and stainedGlass build full multi-pass JFA plans (init + ceil(log2(maxDim)) + resolve)', () => {
    const voronoi = buildGpuEffectPasses(
      'voronoi',
      { numPoints: 80 },
      { width: 256, height: 192 }
    )!;
    expect(voronoi.passes.length).toBe(1 + Math.ceil(Math.log2(256)) + 1);
    expect(voronoi.passes[0].id).toBe('jfa-init');
    expect(voronoi.passes.at(-1)?.id).toBe('voronoi-resolve');

    const glass = buildGpuEffectPasses(
      'stainedGlass',
      { cellSize: 20 },
      { width: 128, height: 128 }
    )!;
    expect(glass.passes.length).toBe(1 + Math.ceil(Math.log2(128)) + 1);
    expect(glass.passes.at(-1)?.id).toBe('stained-glass-resolve');
  });
});

describe('GpuStage', () => {
  test('zero-readback GPU stack + prefix cache reuse + clean dispose (zero GL leaks)', async () => {
    const mock = createMockCanvas();
    const stage = new GpuStage(mock.canvas);
    expect(stage.isSupported()).toBe(true);

    const src = makeTestImage(64, 48);
    expect(stage.setSource(src)).toBe(true);

    const stack: GpuLayerSpec[] = [
      { sig: 'l1', effectId: 'clarity', settings: { amount: 45, radius: 30, protectTones: 50 } },
      { sig: 'l2', effectId: 'risoPrint', settings: { palette: 4, screen: 0, dotSize: 5 } },
    ];

    mock.resetDrawCount();
    const r1 = await stage.renderStack(stack, { mix: 1 });
    expect(r1).not.toBeNull();
    expect(r1!.gpuLayers).toBe(2);
    expect(r1!.cpuLayers).toBe(0);
    expect(r1!.path).toBe('gpu-zero-readback');
    expect(mock.gl.readPixels).not.toHaveBeenCalled();
    const initialDraws = mock.getDrawCount();
    expect(initialDraws).toBeGreaterThanOrEqual(3); // 2 layers + blit

    // Changing only global mix / split / held triggers ONLY 1 blit draw (zero effect re-runs!)
    mock.resetDrawCount();
    const rMix = await stage.renderStack(stack, { mix: 0.5, split: 0.4, held: false });
    expect(rMix!.gpuLayers).toBe(0);
    expect(rMix!.cachedHits).toBe(2);
    expect(rMix!.path).toBe('gpu-cache-composite');
    expect(mock.getDrawCount()).toBe(1);
    expect(mock.gl.readPixels).not.toHaveBeenCalled();

    // Changing opacity/blend/tone on the top layer reuses the cached raw effect output
    mock.resetDrawCount();
    const rOpacity = await stage.renderStack(
      [stack[0], { ...stack[1], opacity: 0.6, blend: 'multiply', tone: 'midtones' }],
      { mix: 1 }
    );
    expect(rOpacity!.gpuLayers).toBe(0);
    expect(rOpacity!.cachedHits).toBe(2); // l1 prefix + l2 raw effect
    expect(mock.getDrawCount()).toBe(2); // composite + blit only
    expect(mock.gl.readPixels).not.toHaveBeenCalled();

    // Editing layer 2 only recomputes layer 2 (layer 1 is a prefix hit!)
    mock.resetDrawCount();
    const rEdit = await stage.renderStack(
      [stack[0], { sig: 'l2b', effectId: 'engraving', settings: { mode: 1, palette: 0 } }],
      { mix: 1 }
    );
    expect(rEdit!.gpuLayers).toBe(1);
    expect(rEdit!.cachedHits).toBe(1);
    expect(mock.gl.readPixels).not.toHaveBeenCalled();

    // Re-uploading a new source + disposing leaves ZERO live WebGL resources
    expect(stage.setSource(makeTestImage(32, 32))).toBe(true);
    stage.dispose();
    mock.expectAllReleased();
  });

  test('executes hybrid CPU fallback cleanly and resumes remaining layers on GPU', async () => {
    const mock = createMockCanvas();
    const stage = new GpuStage(mock.canvas);
    expect(stage.setSource(makeTestImage(32, 24))).toBe(true);

    const cpuFallback = jest.fn(async (img: { data: Uint8ClampedArray }) => {
      img.data[0] = 255;
    });

    const stack: GpuLayerSpec[] = [
      { sig: 'g1', effectId: 'contrast', settings: { value: 20 } },
      { sig: 'c1', effectId: 'threadLoom', settings: { mode: 0, threads: 300 } }, // CPU Radon
      { sig: 'g2', effectId: 'vignette', settings: { amount: 0.4, falloff: 0.5 } },
    ];

    const res = await stage.renderStack(stack, { mix: 1, cpuFallback });
    expect(res).not.toBeNull();
    expect(res!.gpuLayers).toBe(2);
    expect(res!.cpuLayers).toBe(1);
    expect(res!.path).toBe('hybrid-gpu-cpu');
    expect(cpuFallback).toHaveBeenCalledTimes(1);
    expect(mock.gl.readPixels).toHaveBeenCalledTimes(1);

    stage.dispose();
    mock.expectAllReleased();
  });

  test('handles multi-pass JFA & Gray-Scott PDE plans and export-only readPixels with zero leaks', async () => {
    const mock = createMockCanvas();
    const stage = new GpuStage(mock.canvas);
    expect(stage.setSource(makeTestImage(32, 32))).toBe(true);

    const res = await stage.renderStack(
      [
        { sig: 'v1', effectId: 'voronoi', settings: { numPoints: 24, showLines: 1, seed: 3 } },
        { sig: 't1', effectId: 'turingPrint', settings: { style: 0, scale: 2, iterations: 24 } },
      ],
      { mix: 1 }
    );
    expect(res).not.toBeNull();
    expect(res!.gpuLayers).toBe(2);
    expect(mock.gl.readPixels).not.toHaveBeenCalled();

    const exported = stage.readPixels();
    expect(exported).not.toBeNull();
    expect(exported!.width).toBe(32);
    expect(exported!.height).toBe(32);
    expect(mock.gl.readPixels).toHaveBeenCalledTimes(1);

    stage.dispose();
    mock.expectAllReleased();
  });

  test('aborts cleanly without leaking textures if disposed or source changes during async cpuFallback', async () => {
    const mock = createMockCanvas();
    const stage = new GpuStage(mock.canvas);
    expect(stage.setSource(makeTestImage(16, 16))).toBe(true);

    const stack: GpuLayerSpec[] = [
      { sig: 'c1', effectId: 'threadLoom', settings: { mode: 0, threads: 200 } },
    ];

    const resDispose = await stage.renderStack(stack, {
      mix: 1,
      cpuFallback: async () => {
        stage.dispose();
      },
    });
    expect(resDispose).toBeNull();
    mock.expectAllReleased();

    // Also test photo switch (sourceGen mismatch) mid-fallback
    const mock2 = createMockCanvas();
    const stage2 = new GpuStage(mock2.canvas);
    expect(stage2.setSource(makeTestImage(16, 16))).toBe(true);
    const resSwitch = await stage2.renderStack(stack, {
      mix: 1,
      cpuFallback: async () => {
        stage2.setSource(makeTestImage(24, 24));
      },
    });
    expect(resSwitch).toBeNull();
    stage2.dispose();
    mock2.expectAllReleased();
  });

  test('refreshes Analysis Atlas for Layer 2+ atlas-dependent effects and hashes mask bytes', async () => {
    const mock = createMockCanvas();
    const stage = new GpuStage(mock.canvas);
    expect(stage.setSource(makeTestImage(32, 32))).toBe(true);
    const drawsAfterSource = mock.getDrawCount();
    expect(drawsAfterSource).toBe(0); // lazy atlas: zero draws on setSource() until an atlas-using layer runs

    mock.resetDrawCount();
    await stage.renderStack(
      [
        { sig: 'i1', effectId: 'invert', settings: {} },
        { sig: 'cl1', effectId: 'clarity', settings: { amount: 40, radius: 20 } },
      ],
      { mix: 1 }
    );
    // Expected: invert(1) + copy(1) + refreshed atlas(10) + clarity(1) + copy(1) + blit(1) = 15 draws
    expect(mock.getDrawCount()).toBe(15);

    // Mask bytes without maskSig must invalidate prefix cache when contents change
    const maskA = new Uint8ClampedArray(32 * 32).fill(255);
    const maskB = new Uint8ClampedArray(32 * 32).fill(255);
    maskB[10] = 0;

    const rMaskA = await stage.renderStack(
      [{ sig: 'm1', effectId: 'contrast', settings: { value: 25 }, mask: maskA }],
      { mix: 1 }
    );
    expect(rMaskA!.gpuLayers).toBe(1);

    mock.resetDrawCount();
    const rMaskB = await stage.renderStack(
      [{ sig: 'm1', effectId: 'contrast', settings: { value: 25 }, mask: maskB }],
      { mix: 1 }
    );
    // Misses prefixCache (mask bytes hashed differently!) and re-composites (2 draws: composite + blit),
    // while still reusing rawCache for the unchanged contrast pass.
    expect(rMaskB!.gpuLayers).toBe(0);
    expect(rMaskB!.cachedHits).toBe(1);
    expect(mock.getDrawCount()).toBe(2);

    stage.dispose();
    mock.expectAllReleased();
  });

  test('audited shader regressions: unitary DCT + mode 2, bounded engraving, Turing ridges, exact KM matrices', () => {
    const dct = buildGpuEffectPasses(
      'dctSculptor',
      { mode: 2, strength: 60 },
      { width: 64, height: 64 }
    )!;
    expect(dct.passes[0].frag).toContain('vec4 dct4(');
    expect(dct.passes[0].frag).toContain('float idct4At(');
    expect(dct.passes[0].frag).toContain('u_mode == 2');
    expect(dct.passes[0].frag).not.toContain('coeffY *= 0.5 * alphaU * alphaV');

    const eng = buildGpuEffectPasses('engraving', { mode: 1 }, { width: 64, height: 64 })!;
    expect(eng.passes[0].frag).not.toContain('atan(flow.y, flow.x)');
    expect(eng.passes[0].frag).toContain('float bend = dot(flow, vec2(-s0, c0))');

    const turing = buildGpuEffectPasses(
      'turingPrint',
      { style: 0, scale: 2 },
      { width: 64, height: 64 }
    )!;
    expect(turing.passes.at(-1)?.frag).toContain('smoothstep(0.45, 0.55, clamp(field');

    const riso = buildGpuEffectPasses('risoPrint', { palette: 4 }, { width: 64, height: 64 })!;
    expect(riso.passes[0].frag).toContain('0.053974');
    expect(riso.passes[0].frag).toContain('0.694101');
  });
});

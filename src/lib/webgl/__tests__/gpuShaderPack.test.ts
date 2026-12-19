import { effectsConfig } from '../../effects';
import { GpuStage } from '../GpuStage';
import {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  GPU_SHADER_EFFECTS,
  QUAD_VERT_SHADER,
  buildGpuEffectPasses,
  isGpuShaderEffect,
} from '../gpuShaderLibrary';

const GPU_STAGE_INT_UNIFORMS = new Set([
  'u_type',
  'u_tone',
  'u_inkCount',
  'u_splitMode',
  'u_screen',
  'u_mode',
  'u_showLines',
  'u_algorithm',
  'u_paletteCount',
  'u_mono',
  'u_pattern',
  'u_colorMode',
  'u_material',
  'u_usePhotoInk',
  'u_process',
  'u_blend',
  'u_hasMask',
  'u_held',
  'u_passIndex',
]);

function defaultSettingsFor(effectId: string): Record<string, number> {
  const cfg = effectsConfig[effectId];
  if (!cfg?.settings) return {};
  const out: Record<string, number> = {};
  for (const s of cfg.settings) {
    out[s.id] = s.defaultValue;
  }
  return out;
}

describe('Wave 4 GPU Shader Pack', () => {
  test('registers 53 GPU shader effects (>= 49) and never touches frozen unifiedFilm', () => {
    expect(GPU_SHADER_EFFECTS.size).toBeGreaterThanOrEqual(49);
    expect(GPU_SHADER_EFFECTS.size).toBe(53);
    expect(GPU_SHADER_EFFECTS.has('unifiedFilm')).toBe(false);
    expect(isGpuShaderEffect('unifiedFilm', { preset: 0 })).toBe(false);

    const wave4Additions = [
      'duotone',
      'grayscale',
      'blackAndWhite',
      'unifiedPrint',
      'halftone',
      'cutout',
      'proMist',
      'noise',
      'bloom',
      'unifiedGlow',
      'orton',
      'chromaticAberration',
      'unifiedBlur',
      'anaglyph',
      'unifiedGlitch',
      'unifiedWarp',
      'rgbShift',
      'scanLines',
      'swirl',
      'kaleidoscope',
    ];
    for (const id of wave4Additions) {
      expect(GPU_SHADER_EFFECTS.has(id)).toBe(true);
    }
  });

  test('covers all 9 Quiet Canvas landing fan cards (8/9 default GPU + advancedDithering GPU modes)', () => {
    const landingFanCards = [
      'unifiedGlitch',
      'linocut',
      'gradientMap',
      'unifiedPrint',
      'advancedDithering',
      'heatmap',
      'unifiedPattern',
      'cutout',
      'unifiedWarp',
    ];

    for (const id of landingFanCards) {
      expect(GPU_SHADER_EFFECTS.has(id)).toBe(true);
      const defaults = defaultSettingsFor(id);
      if (id === 'advancedDithering') {
        // Default algorithm is 1 (Atkinson error diffusion -> sequential CPU),
        // while ordered/gradient/blue-noise algorithms run on GPU across all fixed palettes.
        expect(isGpuShaderEffect(id, defaults)).toBe(false);
        for (const algo of [2, 5, 6]) {
          for (const pal of [0, 1, 2, 3, 4, 5, 8, 9, 10, 11]) {
            const s = { ...defaults, algorithm: algo, palette: pal };
            expect(isGpuShaderEffect(id, s)).toBe(true);
            const plan = buildGpuEffectPasses(id, s, { width: 256, height: 192 });
            expect(plan).not.toBeNull();
            expect(plan!.passes).toHaveLength(1);
          }
        }
      } else {
        expect(isGpuShaderEffect(id, defaults)).toBe(true);
        const plan = buildGpuEffectPasses(id, defaults, { width: 256, height: 192 });
        expect(plan).not.toBeNull();
        expect(plan!.passes.length).toBeGreaterThan(0);
      }
    }
  });

  test('unifiedGlitch accelerates presets 0..5 on GPU and cleanly gates preset 6 (pixelSort) to CPU', () => {
    for (let preset = 0; preset <= 5; preset++) {
      const settings = { preset, intensity: 0.7, amount: 12, direction: 2, blockSize: 8 };
      expect(isGpuShaderEffect('unifiedGlitch', settings)).toBe(true);
      const plan = buildGpuEffectPasses('unifiedGlitch', settings, { width: 320, height: 240 });
      expect(plan).not.toBeNull();
      expect(plan!.passes[0].uniforms?.u_mode).toBe(preset);
    }
    expect(isGpuShaderEffect('unifiedGlitch', { preset: 6 })).toBe(false);
    expect(buildGpuEffectPasses('unifiedGlitch', { preset: 6 }, { width: 320, height: 240 })).toBeNull();
  });

  test('multi-pass separable Gaussian and all sub-modes of unifiedBlur / unifiedPrint / unifiedWarp / unifiedGlow / orton', () => {
    // Gaussian blur with opacity=1 uses separable 2-pass H+V
    const sepBlur = buildGpuEffectPasses(
      'unifiedBlur',
      { preset: 0, radius: 18, opacity: 1 },
      { width: 256, height: 256 }
    )!;
    expect(sepBlur.passes.map(p => p.id)).toEqual(['unified-blur-h', 'unified-blur-v']);
    expect(Array.from(sepBlur.passes[0].uniforms!.u_dir as Float32Array)).toEqual([1, 0]);
    expect(Array.from(sepBlur.passes[1].uniforms!.u_dir as Float32Array)).toEqual([0, 1]);

    // Gaussian blur with opacity < 1 uses single-pass so Layer 1+ retains exact inputTex
    const partialBlur = buildGpuEffectPasses(
      'unifiedBlur',
      { preset: 0, radius: 18, opacity: 0.5 },
      { width: 256, height: 256 }
    )!;
    expect(partialBlur.passes.map(p => p.id)).toEqual(['unified-blur']);

    for (const preset of [1, 2, 3, 4]) {
      const plan = buildGpuEffectPasses(
        'unifiedBlur',
        { preset, radius: 12, focusX: 0.4, focusY: 0.6, focusSize: 0.25, angle: 30 },
        { width: 256, height: 192 }
      )!;
      expect(plan.passes).toHaveLength(1);
      expect(plan.passes[0].uniforms?.u_mode).toBe(preset);
    }

    for (const preset of [0, 1, 2, 3, 4]) {
      expect(
        buildGpuEffectPasses('unifiedPrint', { preset }, { width: 128, height: 128 })?.passes[0]
          .uniforms?.u_mode
      ).toBe(preset);
      expect(
        buildGpuEffectPasses('unifiedGlow', { preset }, { width: 128, height: 128 })?.passes[0]
          .uniforms?.u_mode
      ).toBe(preset);
    }

    for (const preset of [0, 1, 2, 3, 4, 5, 6, 7]) {
      expect(
        buildGpuEffectPasses('unifiedWarp', { preset }, { width: 128, height: 128 })?.passes[0]
          .uniforms?.u_mode
      ).toBe(preset);
    }

    for (const blendMode of [0, 1, 2]) {
      expect(
        buildGpuEffectPasses('orton', { blendMode }, { width: 128, height: 128 })?.passes[0]
          .uniforms?.u_mode
      ).toBe(blendMode);
    }
  });

  test('every shader respects GpuStage integer uniform contracts and clamps NaN / out-of-range inputs', () => {
    const infraShaders = [
      COPY_FRAG,
      BLIT_TO_SCREEN_FRAG,
      ATLAS_LUMA_FRAG,
      ATLAS_BLUR_FRAG,
      ATLAS_TENSOR_RAW_FRAG,
      ATLAS_TENSOR_RESOLVE_FRAG,
      COMPOSITE_FRAG,
    ];
    expect(QUAD_VERT_SHADER.startsWith('#version 300 es')).toBe(true);
    for (const frag of infraShaders) {
      expect(frag.startsWith('#version 300 es')).toBe(true);
    }

    for (const id of GPU_SHADER_EFFECTS) {
      const baseSettings: Record<string, number> =
        id === 'advancedDithering'
          ? { algorithm: 2, palette: 8 }
          : id === 'threadLoom'
            ? { mode: 2 }
            : defaultSettingsFor(id);

      const extremeSettings: Record<string, number> = { ...baseSettings };
      for (const k of Object.keys(extremeSettings)) {
        if (k !== 'algorithm' && k !== 'palette' && k !== 'mode' && k !== 'preset') {
          extremeSettings[k] = Number.NaN;
        }
      }

      for (const settings of [baseSettings, extremeSettings]) {
        const plan = buildGpuEffectPasses(id, settings, { width: 128, height: 96 });
        expect(plan).not.toBeNull();

        for (const pass of plan!.passes) {
          // Verify every `uniform int` name in GLSL is handled as uniform1i by GpuStage
          const intUniformMatches = pass.frag.matchAll(/uniform\s+int\s+(\w+)\s*;/g);
          for (const m of intUniformMatches) {
            expect(GPU_STAGE_INT_UNIFORMS.has(m[1])).toBe(true);
          }

          // Verify every uniform value is finite (no NaN / Infinity)
          if (pass.uniforms) {
            for (const val of Object.values(pass.uniforms)) {
              if (typeof val === 'number') {
                expect(Number.isFinite(val)).toBe(true);
              } else {
                for (let i = 0; i < val.length; i++) {
                  expect(Number.isFinite(val[i])).toBe(true);
                }
              }
            }
          }
        }
      }
    }
  });

  test('GpuStage executes a representative multi-layer Wave 4 stack with zero readback and zero leaks', async () => {
    const live = new Set<symbol>();
    const alloc = () => {
      const s = Symbol();
      live.add(s);
      return s;
    };
    const free = (s: symbol | null) => {
      if (s) live.delete(s);
    };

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
      isContextLost: () => false,
      getError: () => 0,
      pixelStorei: jest.fn(),
      disable: jest.fn(),
      createBuffer: alloc,
      deleteBuffer: free,
      bindBuffer: jest.fn(),
      bufferData: jest.fn(),
      createVertexArray: alloc,
      deleteVertexArray: free,
      bindVertexArray: jest.fn(),
      enableVertexAttribArray: jest.fn(),
      vertexAttribPointer: jest.fn(),
      createFramebuffer: alloc,
      deleteFramebuffer: free,
      bindFramebuffer: jest.fn(),
      framebufferTexture2D: jest.fn(),
      checkFramebufferStatus: () => 0x8cd5,
      viewport: jest.fn(),
      createTexture: alloc,
      deleteTexture: free,
      activeTexture: jest.fn(),
      bindTexture: jest.fn(),
      texParameteri: jest.fn(),
      texImage2D: jest.fn(),
      createShader: alloc,
      deleteShader: free,
      shaderSource: jest.fn(),
      compileShader: jest.fn(),
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      createProgram: alloc,
      deleteProgram: free,
      attachShader: jest.fn(),
      bindAttribLocation: jest.fn(),
      linkProgram: jest.fn(),
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      useProgram: jest.fn(),
      getUniformLocation: (_p: unknown, name: string) => name,
      uniform1i: jest.fn(),
      uniform1f: jest.fn(),
      uniform2f: jest.fn(),
      uniform3f: jest.fn(),
      uniform4f: jest.fn(),
      uniform3fv: jest.fn(),
      uniformMatrix3fv: jest.fn(),
      drawArrays: jest.fn(),
      readPixels: jest.fn(),
    };

    const canvas = { width: 1, height: 1, getContext: () => gl } as unknown as HTMLCanvasElement;
    const stage = new GpuStage(canvas);
    const data = new Uint8ClampedArray(32 * 32 * 4).fill(128);
    expect(stage.setSource({ width: 32, height: 32, data })).toBe(true);

    const res = await stage.renderStack(
      [
        { sig: 'w1', effectId: 'proMist', settings: { strength: 50, size: 40 } },
        { sig: 'w2', effectId: 'unifiedGlitch', settings: { preset: 0, amount: 8 } },
        { sig: 'w3', effectId: 'unifiedPrint', settings: { preset: 1, dotSize: 6 } },
        { sig: 'w4', effectId: 'unifiedBlur', settings: { preset: 0, radius: 8 } },
        { sig: 'w5', effectId: 'cutout', settings: { levels: 6, edgeStrength: 0.6 } },
        { sig: 'w6', effectId: 'unifiedWarp', settings: { preset: 1, amount: 0.5 } },
      ],
      { mix: 1 }
    );
    expect(res).not.toBeNull();
    expect(res!.gpuLayers).toBe(6);
    expect(res!.cpuLayers).toBe(0);
    expect(res!.path).toBe('gpu-zero-readback');
    expect(gl.readPixels).not.toHaveBeenCalled();

    stage.dispose();
    expect(live.size).toBe(0);
  });
});

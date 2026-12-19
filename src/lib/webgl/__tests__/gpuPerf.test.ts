import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GpuStage, type GpuLayerSpec } from '../GpuStage';
import { LightLeakFilter } from '../../effects/lightLeakEffect';
import { OrtonFilter } from '../../effects/ortonEffect';
import { SmartSharpenFilter } from '../../effects/smartSharpenEffect';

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

function createPerfMockCanvas() {
  const buffers = tracker();
  const textures = tracker();
  const framebuffers = tracker();
  const programs = tracker();
  const shaders = tracker();
  const vaos = tracker();
  const uploadedMasks: Array<{
    internalFmt: number;
    w: number;
    h: number;
    bytes: Uint8ClampedArray;
  }> = [];
  const uniform1iCalls: Array<{ name: string; value: number }> = [];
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
    texImage2D: jest.fn(
      (
        _target: number,
        _level: number,
        internalFmt: number,
        w: number,
        h: number,
        _border: number,
        _fmt: number,
        _type: number,
        pixels: Uint8ClampedArray | Uint8Array | null
      ) => {
        if (internalFmt === 0x8229 && pixels instanceof Uint8ClampedArray) {
          uploadedMasks.push({ internalFmt, w, h, bytes: new Uint8ClampedArray(pixels) });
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
    uniform1i: jest.fn((name: string, value: number) => {
      uniform1iCalls.push({ name, value });
    }),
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
        dst[i] = 100;
        dst[i + 1] = 120;
        dst[i + 2] = 140;
        dst[i + 3] = 255;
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
    uploadedMasks,
    uniform1iCalls,
    getLiveTextureCount: () => textures.live.size,
    getDrawCount: () => drawCount,
    resetCounters: () => {
      drawCount = 0;
      uploadedMasks.length = 0;
      uniform1iCalls.length = 0;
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

function makeSample(w = 32, h = 24): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = (x * 7 + 20) & 255;
      data[i + 1] = (y * 9 + 40) & 255;
      data[i + 2] = ((x ^ y) * 11) & 255;
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, w, h);
}

describe('GPU performance optimizations', () => {
  test('Analysis Atlas is allocated and built lazily only on first usesAtlas=true pass and reused', async () => {
    const mock = createPerfMockCanvas();
    const stage = new GpuStage(mock.canvas);
    const src = makeSample(32, 24);

    expect(stage.setSource(src)).toBe(true);
    // Zero draw calls during setSource(); only sourceTex lives until shaders declare atlas/fiber/blueNoise.
    expect(mock.getDrawCount()).toBe(0);
    expect(mock.getLiveTextureCount()).toBe(1);

    // Non-atlas effect stack must NOT allocate or run the 10-pass Analysis Atlas, fiber, or blueNoise.
    const nonAtlas: GpuLayerSpec[] = [
      { sig: 'c1', effectId: 'contrast', settings: { value: 25 } },
      { sig: 's1', effectId: 'saturation', settings: { value: 15 } },
    ];
    const rNonAtlas = await stage.renderStack(nonAtlas, { mix: 1 });
    expect(rNonAtlas?.gpuLayers).toBe(2);
    // 2 * (effect + copy) + blit = 5 draws, zero atlas passes.
    expect(mock.getDrawCount()).toBe(5);
    // source(1) + prefix(2) + raw(1) = 4 (no atlas/fiber/blueNoise textures).
    expect(mock.getLiveTextureCount()).toBe(4);

    // First atlas-using effect on sourceTex builds the 10-pass atlas lazily (no fiber/blueNoise for clarity).
    mock.resetCounters();
    const rAtlas1 = await stage.renderStack(
      [{ sig: 'cl1', effectId: 'clarity', settings: { amount: 45, radius: 20 } }],
      { mix: 1 }
    );
    expect(rAtlas1?.gpuLayers).toBe(1);
    // atlas(10) + clarity(1) + copy(1) + blit(1) = 13 draws.
    expect(mock.getDrawCount()).toBe(13);
    // Adds 4 atlas textures + 1 prefix texture (rawCache replaced) = 9 live textures (still no fiber/blueNoise).
    expect(mock.getLiveTextureCount()).toBe(9);

    // Subsequent atlas-using effect (risoPrint uses fiber + blueNoise) REUSES the built atlas (0 atlas draws)
    // and lazily uploads fiberTex + blueNoiseTex once.
    mock.resetCounters();
    const rAtlas2 = await stage.renderStack(
      [{ sig: 'cl2', effectId: 'risoPrint', settings: { palette: 1, screen: 0 } }],
      { mix: 1 }
    );
    expect(rAtlas2?.gpuLayers).toBe(1);
    // risoPrint(1) + copy(1) + blit(1) = 3 draws.
    expect(mock.getDrawCount()).toBe(3);
    expect(mock.getLiveTextureCount()).toBe(12); // +1 fiber +1 blueNoise +1 prefix

    stage.dispose();
    mock.expectAllReleased();
  });

  test('masked GPU layer uploads R8 mask to TEXTURE8 and invalidates prefix cache on maskSig change while reusing rawCache', async () => {
    const mock = createPerfMockCanvas();
    const stage = new GpuStage(mock.canvas);
    const src = makeSample(16, 12);
    expect(stage.setSource(src)).toBe(true);

    const halfMask = new Uint8ClampedArray(16 * 12);
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 16; x++) {
        halfMask[y * 16 + x] = x >= 8 ? 255 : 0;
      }
    }

    const r1 = await stage.renderStack(
      [
        {
          sig: 'm1',
          effectId: 'invert',
          settings: {},
          mask: halfMask,
          maskSig: 'm:1:16x12',
        },
      ],
      { mix: 1 }
    );
    expect(r1?.gpuLayers).toBe(1);
    expect(r1?.cpuLayers).toBe(0);
    expect(mock.uploadedMasks).toHaveLength(1);
    expect(mock.uploadedMasks[0].internalFmt).toBe(0x8229); // gl.R8
    expect(mock.uploadedMasks[0].w).toBe(16);
    expect(mock.uploadedMasks[0].h).toBe(12);
    expect(Array.from(mock.uploadedMasks[0].bytes.slice(0, 16))).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255,
    ]);
    expect(mock.uniform1iCalls).toContainEqual({ name: 'u_mask', value: 8 });
    expect(mock.uniform1iCalls).toContainEqual({ name: 'u_hasMask', value: 1 });

    // Updating maskSig re-composites with the new mask while reusing raw effect output.
    const flippedMask = new Uint8ClampedArray(halfMask).map(v => 255 - v);
    mock.resetCounters();
    const r2 = await stage.renderStack(
      [
        {
          sig: 'm1',
          effectId: 'invert',
          settings: {},
          mask: flippedMask,
          maskSig: 'm:2:16x12',
        },
      ],
      { mix: 1 }
    );
    expect(r2?.gpuLayers).toBe(0);
    expect(r2?.cachedHits).toBe(1);
    expect(mock.getDrawCount()).toBe(2); // composite + blit only
    expect(mock.uploadedMasks).toHaveLength(1);
    expect(mock.uploadedMasks[0].bytes[0]).toBe(255);
    expect(mock.uploadedMasks[0].bytes[8]).toBe(0);

    stage.dispose();
    mock.expectAllReleased();
  });

  test('legacy Konva filter modules have zero runtime konva imports and still run deterministically', () => {
    for (const file of [
      'src/lib/effects/lightLeakEffect.ts',
      'src/lib/effects/ortonEffect.ts',
      'src/lib/effects/smartSharpenEffect.ts',
    ]) {
      const code = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(code).not.toMatch(/^\s*import\s+Konva\s+from\s+['"]konva['"]/m);
      expect(code).toMatch(/^\s*import\s+type\s+Konva\s+from\s+['"]konva['"]/m);
    }

    const base = makeSample(16, 12);

    const leakA = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    const leakB = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    LightLeakFilter.call({ lightLeakIntensity: () => 0.7 }, leakA);
    LightLeakFilter.call({ lightLeakIntensity: () => 0.7 }, leakB);
    expect(Array.from(leakA.data)).toEqual(Array.from(leakB.data));
    expect(Array.from(leakA.data)).not.toEqual(Array.from(base.data));

    const ortonA = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    const ortonB = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    OrtonFilter.call({ ortonIntensity: () => 0.6, ortonBlurRadius: () => 3 }, ortonA);
    OrtonFilter.call({ ortonIntensity: () => 0.6, ortonBlurRadius: () => 3 }, ortonB);
    expect(Array.from(ortonA.data)).toEqual(Array.from(ortonB.data));
    expect(Array.from(ortonA.data)).not.toEqual(Array.from(base.data));

    const sharpA = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    const sharpB = new ImageData(new Uint8ClampedArray(base.data), 16, 12);
    SmartSharpenFilter.call({ smartSharpenAmount: () => 1.2 }, sharpA);
    SmartSharpenFilter.call({ smartSharpenAmount: () => 1.2 }, sharpB);
    expect(Array.from(sharpA.data)).toEqual(Array.from(sharpB.data));
    expect(Array.from(sharpA.data)).not.toEqual(Array.from(base.data));
  });
});

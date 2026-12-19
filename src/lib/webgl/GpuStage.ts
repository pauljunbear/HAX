/**
 * GpuStage.ts — Persistent, zero-readback WebGL2 live preview stage.
 *
 * Lifecycle:
 *   1. `setSource(image)` uploads the source photo ONCE. Static 256x256 paper
 *      fiber and 32x32 blue-noise textures (pixel buffers cached at module
 *      level) and the 3-pass GPU Analysis Atlas (Linear Luma, Separable
 *      Gaussian Blurs, Smoothed Structure Tensor) are allocated and uploaded
 *      lazily only when a shader pass actually requires them.
 *   2. `renderStack(layers, options)` executes GPU-accelerated layers via
 *      `gpuShaderLibrary.ts` into a pooled LRU prefix FBO cache (up to 8 layer
 *      textures). Changing layer `k` only recomputes `[k..N]`. Changing global
 *      `mix`, `split`, or `held` runs only a single screen blit directly to the
 *      default framebuffer (`null`) with ZERO `gl.readPixels`!
 *      Changing `opacity`, `blend`, or `tone` on the top layer reuses the
 *      cached raw effect output and runs only the GPU composite + screen blit.
 *   3. Hybrid CPU fallback: if a layer cannot be accelerated on GPU (e.g.
 *      sequential error diffusion or Radon String Art), GpuStage seamlessly
 *      reads back the current FBO, invokes `options.cpuFallback`, re-uploads,
 *      and continues remaining layers on GPU.
 *   4. `readPixels()` is exposed strictly for export and verification tests.
 *   5. `dispose()` releases every WebGL buffer, texture, FBO, VAO, and program.
 */

import { getPaperFiberTile } from '../effects/pigment';
import { BLUE_NOISE_SIZE, blueNoiseAt } from '../effects/dithering';
import type { BlendMode, Tone } from '../effects/blend';
import type { PipelineImage } from '../performance/LayerPipeline';
import {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  BLEND_MODE_INDEX,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  QUAD_VERT_SHADER,
  TONE_RANGE_INDEX,
  buildGpuEffectPasses,
  isGpuShaderEffect,
  type GpuStagePass,
  type GpuUniformValue,
} from './gpuShaderLibrary';

export interface GpuLayerSpec {
  sig: string;
  effectId: string;
  settings: Record<string, number>;
  text?: string;
  visible?: boolean;
  opacity?: number;
  blend?: BlendMode;
  tone?: Tone;
  /** Optional full-size single-channel coverage mask (length = width * height). */
  mask?: Uint8ClampedArray;
  /** Optional stable signature for `mask` so cache invalidates when strokes change. */
  maskSig?: string;
}

export interface GpuRenderOptions {
  mix: number;
  split?: number;
  held?: boolean;
  cpuFallback?: (img: PipelineImage, layer: GpuLayerSpec) => Promise<void> | void;
}

export interface GpuRenderResult {
  renderedMs: number;
  gpuLayers: number;
  cpuLayers: number;
  cachedHits: number;
  path: string;
}

export interface GpuTiledExportOptions {
  mix: number;
  maxTileSize?: number;
  apron?: number;
  cpuFallback?: GpuRenderOptions['cpuFallback'];
}

export interface GpuThumbPreset {
  id: string;
  layers: GpuLayerSpec[];
  mix?: number;
}

const MAX_PREFIX_CACHE = 8;

let CACHED_FIBER_BYTES: Uint8Array | null = null;
let CACHED_BLUE_NOISE_BYTES: Uint8Array | null = null;

function getFiberBytes(): Uint8Array {
  if (CACHED_FIBER_BYTES) return CACHED_FIBER_BYTES;
  const fiber = getPaperFiberTile(); // 256x256 in [-1, 1]
  const rgba = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < fiber.length; i++) {
    const b = Math.max(0, Math.min(255, Math.round((fiber[i] * 0.5 + 0.5) * 255)));
    rgba[i * 4] = b;
    rgba[i * 4 + 1] = b;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  CACHED_FIBER_BYTES = rgba;
  return rgba;
}

function getBlueNoiseBytes(): Uint8Array {
  if (CACHED_BLUE_NOISE_BYTES) return CACHED_BLUE_NOISE_BYTES;
  const S = BLUE_NOISE_SIZE;
  const rgba = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const b = Math.max(0, Math.min(255, Math.round(blueNoiseAt(x, y) * 255)));
      const o = (y * S + x) * 4;
      rgba[o] = b;
      rgba[o + 1] = b;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  CACHED_BLUE_NOISE_BYTES = rgba;
  return rgba;
}

interface CachedTex {
  key: string;
  tex: WebGLTexture;
  width: number;
  height: number;
}

interface RawEffectCache {
  key: string;
  tex: WebGLTexture;
  width: number;
  height: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function stableSettingsSig(settings: Record<string, number>): string {
  const keys = Object.keys(settings).sort();
  let out = '';
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    out += `${k}=${settings[k]};`;
  }
  return out;
}

function effectOnlyKey(prevSig: string, layer: GpuLayerSpec): string {
  const txt = layer.text ? `|txt:${layer.text}` : '';
  return `${prevSig}|fx:${layer.effectId}|${stableSettingsSig(layer.settings)}${txt}`;
}

function hashMaskBytes(mask: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  const len = mask.length;
  // Hash every byte on small masks, or dense stride including endpoints on huge masks.
  const step = len <= 65536 ? 1 : Math.max(1, Math.floor(len / 32768));
  for (let i = 0; i < len; i += step) {
    h ^= mask[i];
    h = Math.imul(h, 0x01000193);
  }
  if (len > 0 && step > 1) {
    h ^= mask[len - 1];
    h = Math.imul(h, 0x01000193);
  }
  return `m:${len}:${(h >>> 0).toString(16)}`;
}

function layerCompositeKey(prevSig: string, layer: GpuLayerSpec): string {
  const op = layer.opacity ?? 1;
  const blend = layer.blend ?? 'normal';
  const tone = layer.tone ?? 'all';
  const txt = layer.text ? `|txt:${layer.text}` : '';
  const mSig = layer.mask ? (layer.maskSig ?? hashMaskBytes(layer.mask)) : '';
  return `${prevSig}|${layer.sig}|${layer.effectId}|${stableSettingsSig(layer.settings)}${txt}|o:${op}|b:${blend}|t:${tone}|${mSig}`;
}

export class GpuStage {
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private gl: WebGL2RenderingContext | null = null;
  private failed = false;
  private disposed = false;

  private quad: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private fbo: WebGLFramebuffer | null = null;

  private programs = new Map<string, WebGLProgram>();
  private uniformLocs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();

  private width = 0;
  private height = 0;
  private atlasDiagOverride: number | null = null;
  private sourceGen = 0;

  private sourceTex: WebGLTexture | null = null;
  private atlasSourceTex: WebGLTexture | null = null;
  private atlasLumaTex: WebGLTexture | null = null;
  private atlasBlur1Tex: WebGLTexture | null = null;
  private atlasBlur2Tex: WebGLTexture | null = null;
  private atlasTensorTex: WebGLTexture | null = null;
  private fiberTex: WebGLTexture | null = null;
  private blueNoiseTex: WebGLTexture | null = null;

  // Prefix FBO LRU cache (up to 8 cumulative layer outputs)
  private prefixCache: CachedTex[] = [];
  // Cached raw effect output for the topmost edited layer so opacity/blend/tone skip effect passes
  private rawCache: RawEffectCache | null = null;
  // Last texture blitted to the default framebuffer (for export/test readPixels)
  private finalTex: WebGLTexture | null = null;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
  }

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.disposed || this.failed) return null;
    if (this.gl) return this.gl;
    try {
      const gl = this.canvas.getContext('webgl2', {
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
        antialias: false,
        failIfMajorPerformanceCaveat: false,
      }) as WebGL2RenderingContext | null;
      if (!gl) {
        this.failed = true;
        return null;
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.DITHER);

      const quad = gl.createBuffer();
      if (!quad) throw new Error('GPU quad buffer allocation failed');
      let vao: WebGLVertexArrayObject | null = null;
      let fbo: WebGLFramebuffer | null = null;
      try {
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        vao = gl.createVertexArray();
        if (!vao) throw new Error('GPU VAO allocation failed');
        fbo = gl.createFramebuffer();
        if (!fbo) throw new Error('GPU FBO allocation failed');

        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        this.quad = quad;
        this.vao = vao;
        this.fbo = fbo;
        this.gl = gl;
        return gl;
      } catch (err) {
        gl.deleteBuffer(quad);
        if (vao) gl.deleteVertexArray(vao);
        if (fbo) gl.deleteFramebuffer(fbo);
        throw err;
      }
    } catch {
      this.failed = true;
      return null;
    }
  }

  isSupported(): boolean {
    return this.ensureContext() !== null;
  }

  canAccelerateLayer(layer: { effectId: string; settings: Record<string, number> }): boolean {
    return isGpuShaderEffect(layer.effectId, layer.settings);
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    let ok = false;
    try {
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      ok = Boolean(gl.getShaderParameter(sh, gl.COMPILE_STATUS));
      if (!ok) console.warn('GpuStage shader compile failed:', gl.getShaderInfoLog(sh));
      return ok ? sh : null;
    } finally {
      if (!ok) gl.deleteShader(sh);
    }
  }

  private getProgram(gl: WebGL2RenderingContext, frag: string): WebGLProgram | null {
    const cached = this.programs.get(frag);
    if (cached) return cached;
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, QUAD_VERT_SHADER);
    if (!vs) return null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;
    try {
      fs = this.compileShader(gl, gl.FRAGMENT_SHADER, frag);
      if (!fs) return null;
      prog = gl.createProgram();
      if (!prog) return null;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.bindAttribLocation(prog, 0, 'a_pos');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.warn('GpuStage program link failed:', gl.getProgramInfoLog(prog));
        return null;
      }
      this.programs.set(frag, prog);
      this.uniformLocs.set(prog, new Map());
      return prog;
    } finally {
      gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog && !this.programs.has(frag)) gl.deleteProgram(prog);
    }
  }

  private loc(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    name: string
  ): WebGLUniformLocation | null {
    let map = this.uniformLocs.get(prog);
    if (!map) {
      map = new Map();
      this.uniformLocs.set(prog, map);
    }
    if (map.has(name)) return map.get(name) ?? null;
    const l = gl.getUniformLocation(prog, name);
    map.set(name, l);
    return l;
  }

  private createTexture(
    gl: WebGL2RenderingContext,
    w: number,
    h: number,
    pixels: Uint8Array | Uint8ClampedArray | null,
    opts?: { singleChannel?: boolean; repeat?: boolean; nearest?: boolean }
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    try {
      const wrap = opts?.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      const filter = opts?.nearest ? gl.NEAREST : gl.LINEAR;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        opts?.singleChannel ? gl.R8 : gl.RGBA8,
        w,
        h,
        0,
        opts?.singleChannel ? gl.RED : gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      );
      return tex;
    } catch (err) {
      gl.deleteTexture(tex);
      throw err;
    }
  }

  private makeLutTexture(gl: WebGL2RenderingContext, lut: Uint8ClampedArray): WebGLTexture | null {
    if (!lut.length || lut.length % 256 !== 0) return null;
    if (lut.length > 256) {
      return this.createTexture(gl, 256, lut.length / 256, lut, {
        singleChannel: true,
        nearest: true,
      });
    }
    const rgba = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = lut[i] ?? 0;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    return this.createTexture(gl, 256, 1, rgba, { nearest: true });
  }

  private ensureFiberTex(gl: WebGL2RenderingContext): boolean {
    if (this.fiberTex) return true;
    gl.activeTexture(gl.TEXTURE5);
    this.fiberTex = this.createTexture(gl, 256, 256, getFiberBytes(), { repeat: true });
    gl.activeTexture(gl.TEXTURE0);
    return this.fiberTex !== null;
  }

  private ensureBlueNoiseTex(gl: WebGL2RenderingContext): boolean {
    if (this.blueNoiseTex) return true;
    const S = BLUE_NOISE_SIZE;
    gl.activeTexture(gl.TEXTURE6);
    this.blueNoiseTex = this.createTexture(gl, S, S, getBlueNoiseBytes(), {
      repeat: true,
      nearest: true,
    });
    gl.activeTexture(gl.TEXTURE0);
    return this.blueNoiseTex !== null;
  }

  private setUniformValue(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    name: string,
    value: GpuUniformValue
  ): void {
    const location = this.loc(gl, prog, name);
    if (!location) return;
    if (typeof value === 'number') {
      // Integer uniforms must use uniform1i; float uniforms use uniform1f.
      if (
        name === 'u_type' ||
        name === 'u_tone' ||
        name === 'u_inkCount' ||
        name === 'u_splitMode' ||
        name === 'u_screen' ||
        name === 'u_mode' ||
        name === 'u_showLines' ||
        name === 'u_algorithm' ||
        name === 'u_paletteCount' ||
        name === 'u_mono' ||
        name === 'u_pattern' ||
        name === 'u_colorMode' ||
        name === 'u_material' ||
        name === 'u_usePhotoInk' ||
        name === 'u_process' ||
        name === 'u_blend' ||
        name === 'u_hasMask' ||
        name === 'u_held' ||
        name === 'u_passIndex'
      ) {
        gl.uniform1i(location, value | 0);
      } else {
        gl.uniform1f(location, value);
      }
      return;
    }
    const arr = value instanceof Float32Array ? value : new Float32Array(value);
    if (name === 'u_m' && arr.length === 9) {
      gl.uniformMatrix3fv(location, false, arr);
    } else if (name === 'u_palette') {
      gl.uniform3fv(location, arr);
    } else if (arr.length === 2) {
      gl.uniform2f(location, arr[0], arr[1]);
    } else if (arr.length === 3) {
      gl.uniform3f(location, arr[0], arr[1], arr[2]);
    } else if (arr.length === 4) {
      gl.uniform4f(location, arr[0], arr[1], arr[2], arr[3]);
    }
  }

  private drawPass(
    gl: WebGL2RenderingContext,
    frag: string,
    srcTex: WebGLTexture,
    dstTex: WebGLTexture | null,
    w: number,
    h: number,
    pass?: Partial<GpuStagePass>,
    passIndex = 0,
    lutTex?: WebGLTexture | null,
    maskTex?: WebGLTexture | null,
    baseTexOverride?: WebGLTexture | null
  ): boolean {
    const prog = this.getProgram(gl, frag);
    if (!prog) return false;
    gl.useProgram(prog);
    gl.bindVertexArray(this.vao);

    if (dstTex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstTex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, w, h);

    // Bind standard samplers
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    const uTex = this.loc(gl, prog, 'u_tex');
    if (uTex) gl.uniform1i(uTex, 0);

    if (this.atlasLumaTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasLumaTex);
      const l = this.loc(gl, prog, 'u_atlasLuma');
      if (l) gl.uniform1i(l, 1);
    }
    if (this.atlasTensorTex) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTensorTex);
      const l = this.loc(gl, prog, 'u_atlasTensor');
      if (l) gl.uniform1i(l, 2);
    }
    if (this.atlasBlur1Tex) {
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasBlur1Tex);
      const l = this.loc(gl, prog, 'u_atlasBlur1');
      if (l) gl.uniform1i(l, 3);
    }
    if (this.atlasBlur2Tex) {
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasBlur2Tex);
      const l = this.loc(gl, prog, 'u_atlasBlur2');
      if (l) gl.uniform1i(l, 4);
    }
    if (this.fiberTex) {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.fiberTex);
      const l = this.loc(gl, prog, 'u_fiberTex');
      if (l) gl.uniform1i(l, 5);
    }
    if (this.blueNoiseTex) {
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, this.blueNoiseTex);
      const l = this.loc(gl, prog, 'u_blueNoiseTex');
      if (l) gl.uniform1i(l, 6);
    }
    if (lutTex) {
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      const l = this.loc(gl, prog, 'u_lut');
      if (l) gl.uniform1i(l, 7);
    }
    if (maskTex) {
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, maskTex);
      const l = this.loc(gl, prog, 'u_mask');
      if (l) gl.uniform1i(l, 8);
    }
    const baseTex = baseTexOverride ?? this.sourceTex;
    if (baseTex) {
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, baseTex);
      const l = this.loc(gl, prog, 'u_baseTex');
      if (l) gl.uniform1i(l, 9);
    }

    const uRes = this.loc(gl, prog, 'u_resolution');
    if (uRes) gl.uniform2f(uRes, w, h);
    const uPass = this.loc(gl, prog, 'u_passIndex');
    if (uPass) gl.uniform1i(uPass, passIndex);

    if (pass?.uniforms) {
      for (const [name, value] of Object.entries(pass.uniforms)) {
        this.setUniformValue(gl, prog, name, value);
      }
    }
    if (pass?.setUniforms) {
      pass.setUniforms(gl, prog);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  private clearSourceTextures(gl: WebGL2RenderingContext): void {
    const deleteIf = (t: WebGLTexture | null) => {
      if (t) gl.deleteTexture(t);
    };
    deleteIf(this.sourceTex);
    deleteIf(this.atlasLumaTex);
    deleteIf(this.atlasBlur1Tex);
    deleteIf(this.atlasBlur2Tex);
    deleteIf(this.atlasTensorTex);
    this.sourceTex = null;
    this.atlasSourceTex = null;
    this.atlasLumaTex = null;
    this.atlasBlur1Tex = null;
    this.atlasBlur2Tex = null;
    this.atlasTensorTex = null;
    this.clearPrefixCache(gl);
    this.finalTex = null;
  }

  private clearPrefixCache(gl: WebGL2RenderingContext): void {
    for (const entry of this.prefixCache) {
      gl.deleteTexture(entry.tex);
    }
    this.prefixCache = [];
    if (this.rawCache) {
      gl.deleteTexture(this.rawCache.tex);
      this.rawCache = null;
    }
    this.atlasSourceTex = null;
  }

  /**
   * Compute (or refresh) the 3-pass GPU Analysis Atlas from `inputTex`:
   *  - Linear & perceptual luma (`atlasLumaTex`)
   *  - Small-radius separable Gaussian blur (`atlasBlur1Tex`)
   *  - Large-radius separable Gaussian blur (`atlasBlur2Tex`)
   *  - Smoothed Scharr structure tensor (`atlasTensorTex`)
   */
  private buildAnalysisAtlas(gl: WebGL2RenderingContext, inputTex: WebGLTexture): boolean {
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) return false;

    const allocated: WebGLTexture[] = [];
    const ensureTex = (existing: WebGLTexture | null): WebGLTexture | null => {
      if (existing) return existing;
      const t = this.createTexture(gl, w, h, null);
      if (t) allocated.push(t);
      return t;
    };

    gl.activeTexture(gl.TEXTURE0);
    const luma = ensureTex(this.atlasLumaTex);
    const blur1 = ensureTex(this.atlasBlur1Tex);
    const blur2 = ensureTex(this.atlasBlur2Tex);
    const tensor = ensureTex(this.atlasTensorTex);
    if (!luma || !blur1 || !blur2 || !tensor) {
      for (const t of allocated) gl.deleteTexture(t);
      return false;
    }
    this.atlasLumaTex = luma;
    this.atlasBlur1Tex = blur1;
    this.atlasBlur2Tex = blur2;
    this.atlasTensorTex = tensor;

    let tmpTex: WebGLTexture | null = null;
    try {
      gl.activeTexture(gl.TEXTURE0);
      tmpTex = this.createTexture(gl, w, h, null);
      if (!tmpTex) return false;

      // Pass 1: Linear + perceptual luma
      if (!this.drawPass(gl, ATLAS_LUMA_FRAG, inputTex, this.atlasLumaTex, w, h)) {
        return false;
      }

      // Pass 2a: Small separable blur (u_atlasBlur1)
      const diag = this.atlasDiagOverride ?? Math.hypot(w, h);
      const stepSmall = Math.max(1, diag * 0.0022);
      const stepLarge = Math.max(3, diag * 0.012);

      if (
        !this.drawPass(gl, ATLAS_BLUR_FRAG, this.atlasLumaTex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: stepSmall },
        }) ||
        !this.drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.atlasBlur1Tex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: stepSmall },
        })
      ) {
        return false;
      }

      // Pass 2b: Large separable blur (u_atlasBlur2)
      if (
        !this.drawPass(gl, ATLAS_BLUR_FRAG, this.atlasBlur1Tex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: stepLarge },
        }) ||
        !this.drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.atlasBlur2Tex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: stepLarge },
        })
      ) {
        return false;
      }

      // Pass 3: Smoothed Scharr structure tensor (raw -> blur -> eigenvector resolve)
      if (
        !this.drawPass(gl, ATLAS_TENSOR_RAW_FRAG, this.atlasLumaTex, this.atlasTensorTex, w, h) ||
        !this.drawPass(gl, ATLAS_BLUR_FRAG, this.atlasTensorTex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: Math.max(1, diag * 0.0018) },
        }) ||
        !this.drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.atlasTensorTex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: Math.max(1, diag * 0.0018) },
        }) ||
        !this.drawPass(gl, ATLAS_TENSOR_RESOLVE_FRAG, this.atlasTensorTex, tmpTex, w, h) ||
        !this.drawPass(gl, COPY_FRAG, tmpTex, this.atlasTensorTex, w, h)
      ) {
        return false;
      }

      this.atlasSourceTex = inputTex;
      return true;
    } finally {
      if (tmpTex) gl.deleteTexture(tmpTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  /**
   * Upload source image ONCE. The 3-pass GPU Analysis Atlas (luma, small/large
   * separable Gaussian blurs, smoothed Scharr structure tensor) is allocated
   * and computed lazily inside `runGpuPlan()` only when a layer needs it.
   */
  setSource(source: { width: number; height: number; data: Uint8ClampedArray }): boolean {
    const gl = this.ensureContext();
    if (!gl) return false;
    const { width: w, height: h, data } = source;
    if (w <= 0 || h <= 0 || data.length !== w * h * 4) return false;

    this.sourceGen++;
    this.clearSourceTextures(gl);
    this.width = w;
    this.height = h;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;

    try {
      gl.activeTexture(gl.TEXTURE0);
      this.sourceTex = this.createTexture(gl, w, h, data);
      if (!this.sourceTex) {
        this.clearSourceTextures(gl);
        return false;
      }

      this.atlasSourceTex = null;
      this.finalTex = this.sourceTex;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return true;
    } catch {
      this.clearSourceTextures(gl);
      return false;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  private findPrefix(key: string): WebGLTexture | null {
    const idx = this.prefixCache.findIndex(e => e.key === key);
    if (idx === -1) return null;
    const [hit] = this.prefixCache.splice(idx, 1);
    this.prefixCache.push(hit);
    return hit.tex;
  }

  private storePrefix(gl: WebGL2RenderingContext, key: string, tex: WebGLTexture): void {
    const existing = this.prefixCache.findIndex(e => e.key === key);
    if (existing !== -1) {
      const old = this.prefixCache.splice(existing, 1)[0];
      if (old.tex !== tex) gl.deleteTexture(old.tex);
    }
    this.prefixCache.push({ key, tex, width: this.width, height: this.height });
    while (this.prefixCache.length > MAX_PREFIX_CACHE) {
      const oldest = this.prefixCache.shift()!;
      if (oldest.tex !== this.finalTex && oldest.tex !== tex) {
        if (this.atlasSourceTex === oldest.tex) this.atlasSourceTex = null;
        gl.deleteTexture(oldest.tex);
      } else {
        // Keep currently referenced texture alive by rotating back to end once.
        this.prefixCache.push(oldest);
        break;
      }
    }
  }

  private runGpuPlan(
    gl: WebGL2RenderingContext,
    inputTex: WebGLTexture,
    layer: GpuLayerSpec
  ): WebGLTexture | null {
    const plan = buildGpuEffectPasses(layer.effectId, layer.settings, {
      width: this.width,
      height: this.height,
    });
    if (!plan || plan.passes.length === 0) return null;

    // Lazily upload static noise/fiber textures only when a shader declares them.
    if (plan.usesFiber && !this.ensureFiberTex(gl)) return null;
    if (plan.usesBlueNoise && !this.ensureBlueNoiseTex(gl)) return null;

    // Refresh the GPU Analysis Atlas whenever an atlas-dependent layer runs
    // on pixels modified by a prior layer (prevents stale Layer-0 blurs/normals).
    if (plan.usesAtlas && inputTex !== this.atlasSourceTex) {
      if (!this.buildAnalysisAtlas(gl, inputTex)) return null;
    }

    const w = this.width;
    const h = this.height;
    let outTex: WebGLTexture | null = null;
    let ppA: WebGLTexture | null = null;
    let ppB: WebGLTexture | null = null;
    let scaledA: WebGLTexture | null = null;
    let scaledB: WebGLTexture | null = null;
    let scaledW = 0;
    let scaledH = 0;

    try {
      outTex = this.createTexture(gl, w, h, null);
      if (!outTex) return null;

      if (plan.passes.length === 1) {
        const pass = plan.passes[0];
        let lutTex: WebGLTexture | null = null;
        try {
          if (pass.lut) {
            gl.activeTexture(gl.TEXTURE7);
            lutTex = this.makeLutTexture(gl, pass.lut);
            if (!lutTex) {
              gl.deleteTexture(outTex);
              return null;
            }
          }
          const ok = this.drawPass(gl, pass.frag, inputTex, outTex, w, h, pass, 0, lutTex);
          if (!ok) {
            gl.deleteTexture(outTex);
            return null;
          }
          return outTex;
        } finally {
          if (lutTex) gl.deleteTexture(lutTex);
        }
      }

      // Multi-pass plan (e.g. JFA Voronoi / Stained Glass, Gray-Scott Turing Print).
      ppA = this.createTexture(gl, w, h, null);
      ppB = this.createTexture(gl, w, h, null);
      if (!ppA || !ppB) {
        gl.deleteTexture(outTex);
        return null;
      }

      let curTex = inputTex;
      let flip = false;
      for (let i = 0; i < plan.passes.length; i++) {
        const pass = plan.passes[i];
        const isLast = i === plan.passes.length - 1;
        const needNearest = pass.id.startsWith('jfa-') || pass.id.startsWith('turing-');
        const pScale = pass.scale ?? 1;
        const pw = Math.max(8, Math.round(w * pScale));
        const ph = Math.max(8, Math.round(h * pScale));

        let dst: WebGLTexture;
        if (isLast) {
          dst = outTex;
        } else if (pScale < 0.999) {
          if (!scaledA || !scaledB || scaledW !== pw || scaledH !== ph) {
            if (scaledA) gl.deleteTexture(scaledA);
            if (scaledB) gl.deleteTexture(scaledB);
            scaledW = pw;
            scaledH = ph;
            scaledA = this.createTexture(gl, pw, ph, null, { nearest: needNearest });
            scaledB = this.createTexture(gl, pw, ph, null, { nearest: needNearest });
            if (!scaledA || !scaledB) {
              gl.deleteTexture(outTex);
              return null;
            }
          }
          dst = flip ? scaledB : scaledA;
        } else {
          dst = flip ? ppB : ppA;
        }

        // Ensure NEAREST filtering on packed-int targets (JFA / Gray-Scott).
        if (needNearest && !isLast) {
          gl.bindTexture(gl.TEXTURE_2D, dst);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }

        const src = pass.useLayerInput ? inputTex : curTex;
        if (needNearest && !pass.useLayerInput && src !== inputTex) {
          gl.bindTexture(gl.TEXTURE_2D, src);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }

        let lutTex: WebGLTexture | null = null;
        try {
          if (pass.lut) {
            gl.activeTexture(gl.TEXTURE7);
            lutTex = this.makeLutTexture(gl, pass.lut);
            if (!lutTex) {
              gl.deleteTexture(outTex);
              return null;
            }
          }
          const baseOverride =
            pass.id === 'voronoi-resolve' ||
            pass.id === 'stained-glass-resolve' ||
            pass.id === 'turing-resolve' ||
            pass.id.startsWith('turing-step-')
              ? inputTex
              : null;
          const ok = this.drawPass(
            gl,
            pass.frag,
            src,
            dst,
            pw,
            ph,
            pass,
            i,
            lutTex,
            null,
            baseOverride
          );
          if (!ok) {
            gl.deleteTexture(outTex);
            return null;
          }
        } finally {
          if (lutTex) gl.deleteTexture(lutTex);
        }

        curTex = dst;
        flip = !flip;
      }

      return outTex;
    } catch {
      if (outTex) gl.deleteTexture(outTex);
      return null;
    } finally {
      if (ppA) gl.deleteTexture(ppA);
      if (ppB) gl.deleteTexture(ppB);
      if (scaledA) gl.deleteTexture(scaledA);
      if (scaledB) gl.deleteTexture(scaledB);
    }
  }

  private compositeLayer(
    gl: WebGL2RenderingContext,
    beforeTex: WebGLTexture,
    afterTex: WebGLTexture,
    dstTex: WebGLTexture,
    layer: GpuLayerSpec
  ): boolean {
    const blend = BLEND_MODE_INDEX[layer.blend ?? 'normal'] ?? 0;
    const tone = TONE_RANGE_INDEX[layer.tone ?? 'all'] ?? 0;
    const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
    let maskTex: WebGLTexture | null = null;
    try {
      if (layer.mask && layer.mask.length === this.width * this.height) {
        gl.activeTexture(gl.TEXTURE8);
        maskTex = this.createTexture(gl, this.width, this.height, layer.mask, {
          singleChannel: true,
        });
        if (!maskTex) return false;
      }
      const prog = this.getProgram(gl, COMPOSITE_FRAG);
      if (!prog) return false;
      gl.useProgram(prog);
      gl.bindVertexArray(this.vao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstTex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
      gl.viewport(0, 0, this.width, this.height);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, beforeTex);
      const uTex = this.loc(gl, prog, 'u_tex');
      if (uTex) gl.uniform1i(uTex, 0);

      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, afterTex);
      const uAfter = this.loc(gl, prog, 'u_baseTex');
      if (uAfter) gl.uniform1i(uAfter, 9);

      if (maskTex) {
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_2D, maskTex);
        const uMask = this.loc(gl, prog, 'u_mask');
        if (uMask) gl.uniform1i(uMask, 8);
      }

      const uBlend = this.loc(gl, prog, 'u_blend');
      if (uBlend) gl.uniform1i(uBlend, blend);
      const uTone = this.loc(gl, prog, 'u_tone');
      if (uTone) gl.uniform1i(uTone, tone);
      const uOpacity = this.loc(gl, prog, 'u_opacity');
      if (uOpacity) gl.uniform1f(uOpacity, opacity);
      const uHasMask = this.loc(gl, prog, 'u_hasMask');
      if (uHasMask) gl.uniform1i(uHasMask, maskTex ? 1 : 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    } finally {
      if (maskTex) gl.deleteTexture(maskTex);
    }
  }

  private blitToScreen(
    gl: WebGL2RenderingContext,
    tex: WebGLTexture,
    options: GpuRenderOptions
  ): boolean {
    if (!this.sourceTex) return false;
    const split = options.split ?? 0;
    const held = options.held ? 1 : 0;
    const ok = this.drawPass(gl, BLIT_TO_SCREEN_FRAG, tex, null, this.width, this.height, {
      uniforms: {
        u_mix: Math.max(0, Math.min(1, options.mix)),
        u_split: Math.max(0, Math.min(1, split)),
        u_held: held,
      },
    });
    if (ok) this.finalTex = tex;
    return ok;
  }

  private readTexPixels(gl: WebGL2RenderingContext, tex: WebGLTexture): Uint8ClampedArray | null {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    const out = new Uint8ClampedArray(this.width * this.height * 4);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;
    return out;
  }

  /**
   * Render the layer stack directly to the canvas default framebuffer.
   * ZERO `gl.readPixels` when all active layers are GPU-accelerated!
   */
  async renderStack(
    layers: GpuLayerSpec[],
    options: GpuRenderOptions
  ): Promise<GpuRenderResult | null> {
    const gl = this.ensureContext();
    if (!gl || !this.sourceTex || this.width <= 0 || this.height <= 0) return null;

    const t0 = nowMs();
    const active = layers.filter(l => l.visible !== false && (l.opacity ?? 1) > 0);
    if (active.length === 0) {
      if (!this.blitToScreen(gl, this.sourceTex, options)) return null;
      return {
        renderedMs: nowMs() - t0,
        gpuLayers: 0,
        cpuLayers: 0,
        cachedHits: 0,
        path: 'gpu-blit',
      };
    }

    let prevSig = `src:${this.width}x${this.height}`;
    let curTex = this.sourceTex;
    let gpuLayers = 0;
    let cpuLayers = 0;
    let cachedHits = 0;

    for (let i = 0; i < active.length; i++) {
      const layer = active[i];
      const nextSig = layerCompositeKey(prevSig, layer);
      const cached = this.findPrefix(nextSig);
      if (cached) {
        curTex = cached;
        prevSig = nextSig;
        cachedHits++;
        continue;
      }

      const needsComposite =
        (layer.blend ?? 'normal') !== 'normal' ||
        (layer.tone ?? 'all') !== 'all' ||
        (layer.opacity ?? 1) < 1 ||
        Boolean(layer.mask);

      if (this.canAccelerateLayer(layer)) {
        const fxKey = effectOnlyKey(prevSig, layer);
        let rawTex: WebGLTexture | null =
          this.rawCache && this.rawCache.key === fxKey ? this.rawCache.tex : null;
        const reusedRaw = Boolean(rawTex);

        if (!rawTex) {
          rawTex = this.runGpuPlan(gl, curTex, layer);
          if (!rawTex) return null;
          // Save topmost raw effect texture so opacity/blend/tone drags skip effect passes.
          if (this.rawCache && this.rawCache.tex !== rawTex) {
            gl.deleteTexture(this.rawCache.tex);
          }
          this.rawCache = { key: fxKey, tex: rawTex, width: this.width, height: this.height };
        } else {
          cachedHits++;
        }

        if (needsComposite) {
          const compTex = this.createTexture(gl, this.width, this.height, null);
          if (!compTex) return null;
          if (!this.compositeLayer(gl, curTex, rawTex, compTex, layer)) {
            gl.deleteTexture(compTex);
            return null;
          }
          this.storePrefix(gl, nextSig, compTex);
          curTex = compTex;
        } else {
          // Copy rawTex ownership into prefix cache (rawCache keeps its own ref only if distinct).
          const stored = this.createTexture(gl, this.width, this.height, null);
          if (!stored) return null;
          if (!this.drawPass(gl, COPY_FRAG, rawTex, stored, this.width, this.height)) {
            gl.deleteTexture(stored);
            return null;
          }
          this.storePrefix(gl, nextSig, stored);
          curTex = stored;
        }
        if (!reusedRaw) gpuLayers++;
      } else {
        // Hybrid CPU fallback for sequential / Radon effects.
        if (!options.cpuFallback) {
          prevSig = nextSig;
          cpuLayers++;
          continue;
        }
        const pixels = this.readTexPixels(gl, curTex);
        if (!pixels) return null;
        const gen = this.sourceGen;
        const img: PipelineImage = { width: this.width, height: this.height, data: pixels };
        await options.cpuFallback(img, layer);
        if (this.disposed || this.gl !== gl || gl.isContextLost() || gen !== this.sourceGen) {
          return null;
        }
        gl.activeTexture(gl.TEXTURE0);
        const uploaded = this.createTexture(gl, this.width, this.height, img.data);
        if (!uploaded) return null;
        if (needsComposite) {
          const compTex = this.createTexture(gl, this.width, this.height, null);
          if (!compTex) {
            gl.deleteTexture(uploaded);
            return null;
          }
          const ok = this.compositeLayer(gl, curTex, uploaded, compTex, layer);
          gl.deleteTexture(uploaded);
          if (!ok) {
            gl.deleteTexture(compTex);
            return null;
          }
          this.storePrefix(gl, nextSig, compTex);
          curTex = compTex;
        } else {
          this.storePrefix(gl, nextSig, uploaded);
          curTex = uploaded;
        }
        cpuLayers++;
      }

      prevSig = nextSig;
    }

    if (!this.blitToScreen(gl, curTex, options)) return null;
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;

    const path =
      cpuLayers > 0
        ? 'hybrid-gpu-cpu'
        : gpuLayers === 0 && cachedHits > 0
          ? 'gpu-cache-composite'
          : 'gpu-zero-readback';

    return {
      renderedMs: nowMs() - t0,
      gpuLayers,
      cpuLayers,
      cachedHits,
      path,
    };
  }

  private readMixedRawPixels(gl: WebGL2RenderingContext, mix: number): Uint8ClampedArray | null {
    if (!this.finalTex || !this.sourceTex || this.width <= 0 || this.height <= 0) return null;
    const m = Math.max(0, Math.min(1, mix));
    if (m <= 0.0001) return this.readTexPixels(gl, this.sourceTex);
    if (m >= 0.9999 || this.finalTex === this.sourceTex) {
      return this.readTexPixels(gl, this.finalTex);
    }
    let mixTex: WebGLTexture | null = null;
    try {
      mixTex = this.createTexture(gl, this.width, this.height, null);
      if (!mixTex) return null;
      const ok = this.compositeLayer(gl, this.sourceTex, this.finalTex, mixTex, {
        sig: '__export_mix',
        effectId: '',
        settings: {},
        opacity: m,
        blend: 'normal',
        tone: 'all',
      });
      if (!ok) return null;
      return this.readTexPixels(gl, mixTex);
    } finally {
      if (mixTex) gl.deleteTexture(mixTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  /**
   * Export/test-only pixel readback. Never called during live GPU previews.
   */
  readPixels(): ImageData | null {
    const gl = this.gl;
    if (!gl || !this.finalTex || this.width <= 0 || this.height <= 0) return null;
    const pixels = this.readTexPixels(gl, this.finalTex);
    if (!pixels) return null;
    return new ImageData(pixels, this.width, this.height);
  }

  /**
   * Full-resolution tiled GPU export guaranteeing 100% GPU preview == Export
   * pixel parity up to 48MP without exceeding `gl.MAX_TEXTURE_SIZE`.
   *
   * - Single-tile fast path when `width <= maxTileSize && height <= maxTileSize`.
   * - Multi-tile overlapping apron path (default `apron = 64`) copying ONLY
   *   the interior non-apron region for zero visible tile seams.
   * - Applies `options.mix` cleanly in FBO space (no Y-flip inversion).
   * - Releases all temporary textures/FBOs in `finally` (zero GPU leaks).
   */
  async renderTiledExport(
    source: { width: number; height: number; data: Uint8ClampedArray },
    layers: GpuLayerSpec[],
    options: GpuTiledExportOptions
  ): Promise<ImageData | null> {
    const gl = this.ensureContext();
    if (!gl) return null;
    const { width: w, height: h, data } = source;
    if (w <= 0 || h <= 0 || data.length !== w * h * 4) return null;

    const rawMax =
      typeof gl.getParameter === 'function' && typeof gl.MAX_TEXTURE_SIZE === 'number'
        ? Number(gl.getParameter(gl.MAX_TEXTURE_SIZE))
        : 4096;
    const glMax = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 4096;
    // Modern GPUs support 8192-16384px textures, letting up to 48MP exports run in ONE
    // seamless full-frame pass without slicing global-coordinate effects.
    const maxTile = Math.max(
      16,
      Math.min(glMax, Math.floor(options.maxTileSize ?? Math.min(8192, glMax)))
    );
    const mix = Math.max(0, Math.min(1, options.mix));

    try {
      // Single-tile fast path (zero slicing overhead, 0.000 seam delta).
      if (w <= maxTile && h <= maxTile) {
        if (!this.setSource(source)) return null;
        const res = await this.renderStack(layers, {
          mix,
          cpuFallback: options.cpuFallback,
        });
        if (!res || this.disposed || this.gl !== gl) return null;
        const raw = this.readMixedRawPixels(gl, mix);
        if (!raw) return null;
        return new ImageData(raw, w, h);
      }

      // If real auto-tiling is required (image exceeds maxTile), ONLY allow an explicit
      // allowlist of tile-safe effects unconditionally so global-coordinate / phase /
      // wide-reach effects never introduce visible tile-border seams.
      const TILE_SAFE_GPU_EFFECTS = new Set([
        'invert',
        'sepia',
        'contrast',
        'hue',
        'exposure',
        'brightness',
        'saturation',
        'posterize',
        'threshold',
        'gradientMap',
        'heatmap',
        'unifiedMono',
        'colorTemperature',
        'splitTone',
        'clarity',
        'oilPainting',
        'thinFilm',
      ]);
      if (layers.some(l => l.visible !== false && !TILE_SAFE_GPU_EFFECTS.has(l.effectId))) {
        return null;
      }

      // Multi-tile overlapping apron path.
      this.atlasDiagOverride = Math.hypot(w, h);
      const apron = Math.max(0, Math.min(Math.floor(maxTile / 4), Math.floor(options.apron ?? 64)));
      const innerStep = Math.max(1, maxTile - 2 * apron);
      const outData = new Uint8ClampedArray(w * h * 4);
      const hasFullMask = layers.some(l => l.mask && l.mask.length === w * h);

      for (let iy = 0; iy < h; iy += innerStep) {
        const innerY0 = iy;
        const innerY1 = Math.min(h, iy + innerStep);
        const tileY0 = Math.max(0, innerY0 - apron);
        const tileY1 = Math.min(h, innerY1 + apron);
        const th = tileY1 - tileY0;

        for (let ix = 0; ix < w; ix += innerStep) {
          const innerX0 = ix;
          const innerX1 = Math.min(w, ix + innerStep);
          const tileX0 = Math.max(0, innerX0 - apron);
          const tileX1 = Math.min(w, innerX1 + apron);
          const tw = tileX1 - tileX0;

          const tileData = new Uint8ClampedArray(tw * th * 4);
          for (let row = 0; row < th; row++) {
            const srcOff = ((tileY0 + row) * w + tileX0) * 4;
            tileData.set(data.subarray(srcOff, srcOff + tw * 4), row * tw * 4);
          }

          const tileLayers = hasFullMask
            ? layers.map(l => {
                if (!l.mask || l.mask.length !== w * h) return l;
                const maskSlice = new Uint8ClampedArray(tw * th);
                for (let row = 0; row < th; row++) {
                  const mOff = (tileY0 + row) * w + tileX0;
                  maskSlice.set(l.mask.subarray(mOff, mOff + tw), row * tw);
                }
                return {
                  ...l,
                  mask: maskSlice,
                  maskSig: `${l.maskSig ?? ''}:t${tileX0},${tileY0},${tw},${th}`,
                };
              })
            : layers;

          if (!this.setSource({ width: tw, height: th, data: tileData })) return null;
          const res = await this.renderStack(tileLayers, {
            mix,
            cpuFallback: options.cpuFallback,
          });
          if (!res || this.disposed || this.gl !== gl) return null;

          const tilePixels = this.readMixedRawPixels(gl, mix);
          if (!tilePixels) return null;

          const innerW = innerX1 - innerX0;
          const innerH = innerY1 - innerY0;
          const offX = innerX0 - tileX0;
          const offY = innerY0 - tileY0;
          for (let row = 0; row < innerH; row++) {
            const srcOff = ((offY + row) * tw + offX) * 4;
            const dstOff = ((innerY0 + row) * w + innerX0) * 4;
            outData.set(tilePixels.subarray(srcOff, srcOff + innerW * 4), dstOff);
          }
        }
      }

      return new ImageData(outData, w, h);
    } finally {
      this.atlasDiagOverride = null;
      if (!this.disposed && this.gl === gl) {
        this.clearPrefixCache(gl);
        this.finalTex = this.sourceTex;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }
  }

  /**
   * Instant batch thumbnail renderer for the 16-up GPU Directions Wall.
   *
   * Uploads `source` and builds the 3-pass GPU Analysis Atlas ONCE, then renders
   * each GPU-compatible preset into an FBO and reads back its compact `ImageData`.
   * Presets containing any active non-GPU (CPU-only) layer return `null` at that
   * index so the caller can fall back cleanly for only those tiles.
   */
  async renderThumbBatch(
    source: { width: number; height: number; data: Uint8ClampedArray },
    presets: ReadonlyArray<GpuThumbPreset>
  ): Promise<Array<{ id: string; image: ImageData } | null> | null> {
    const gl = this.ensureContext();
    if (!gl) return null;
    const { width: w, height: h, data } = source;
    if (w <= 0 || h <= 0 || data.length !== w * h * 4) return null;

    if (!this.setSource(source)) return null;

    const results: Array<{ id: string; image: ImageData } | null> = new Array(presets.length).fill(
      null
    );

    // Run presets that keep the shared source atlas intact first, then any
    // multi-layer preset that modifies pixels before an atlas-dependent layer.
    const gpuIndicesFirst: number[] = [];
    const gpuIndicesLate: number[] = [];
    for (let i = 0; i < presets.length; i++) {
      const preset = presets[i];
      const active = preset.layers.filter(l => l.visible !== false && (l.opacity ?? 1) > 0);
      if (!active.every(l => this.canAccelerateLayer(l))) {
        results[i] = null;
        continue;
      }
      const needsLateAtlas = active.some((l, idx) => {
        if (idx === 0) return false;
        const plan = buildGpuEffectPasses(l.effectId, l.settings, { width: w, height: h });
        return Boolean(plan?.usesAtlas);
      });
      if (needsLateAtlas) gpuIndicesLate.push(i);
      else gpuIndicesFirst.push(i);
    }

    const order = gpuIndicesFirst.concat(gpuIndicesLate);
    try {
      for (const i of order) {
        if (this.disposed || this.gl !== gl) return null;
        const preset = presets[i];
        const mix = Math.max(0, Math.min(1, preset.mix ?? 1));
        const res = await this.renderStack(preset.layers, { mix });
        if (!res || this.disposed || this.gl !== gl) {
          results[i] = null;
          continue;
        }
        const raw = this.readMixedRawPixels(gl, mix);
        results[i] = raw ? { id: preset.id, image: new ImageData(raw, w, h) } : null;
      }
      return results;
    } finally {
      this.atlasDiagOverride = null;
      if (!this.disposed && this.gl === gl) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    }
  }

  /** Flush pending GL commands (used by GPU benchmarks for accurate timings). */
  finish(): void {
    this.gl?.finish();
  }

  /** Release every WebGL texture, framebuffer, program, buffer, and VAO. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sourceGen++;
    const gl = this.gl;
    if (gl) {
      this.clearSourceTextures(gl);
      if (this.fiberTex) gl.deleteTexture(this.fiberTex);
      if (this.blueNoiseTex) gl.deleteTexture(this.blueNoiseTex);
      this.fiberTex = null;
      this.blueNoiseTex = null;
      for (const prog of this.programs.values()) {
        gl.deleteProgram(prog);
      }
      this.programs.clear();
      this.uniformLocs.clear();
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
      if (this.quad) gl.deleteBuffer(this.quad);
      if (this.vao) gl.deleteVertexArray(this.vao);
      this.fbo = null;
      this.quad = null;
      this.vao = null;
      const loseExt = gl.getExtension?.('WEBGL_lose_context') as
        | { loseContext?: () => void }
        | null
        | undefined;
      loseExt?.loseContext?.();
    }
    this.gl = null;
  }
}

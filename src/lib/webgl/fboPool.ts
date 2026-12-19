import { BLUE_NOISE_SIZE, blueNoiseAt } from '../effects/dithering';
import { getPaperFiberTile } from '../effects/pigment';
import type { BlendMode, Tone } from '../effects/blend';
import { QUAD_VERT_SHADER, type GpuStagePass, type GpuUniformValue } from './gpuShaderLibrary';

export type GpuPrecision = 'rgba16f' | 'rgba8';
export type GpuColorSpace = 'srgb' | 'display-p3';

export interface GpuLayerMaskFields {
  sig: string;
  effectId: string;
  settings: Record<string, number>;
  text?: string;
  visible?: boolean;
  opacity?: number;
  blend?: BlendMode;
  tone?: Tone;
  mask?: Uint8ClampedArray;
  maskWidth?: number;
  maskHeight?: number;
  maskKey?: number;
  maskSig?: string;
}

export interface StageTextureOptions {
  singleChannel?: boolean;
  repeat?: boolean;
  nearest?: boolean;
  forceRgba8?: boolean;
}

export interface CachedTextureEntry {
  key: string;
  tex: WebGLTexture;
  width: number;
  height: number;
}

export interface Webgl2StageContext {
  gl: WebGL2RenderingContext;
  quad: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  fbo: WebGLFramebuffer;
  precision: GpuPrecision;
  colorSpace: GpuColorSpace;
}

const MAX_PREFIX_CACHE = 8;

const INT_UNIFORMS = new Set([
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

export const TILE_SAFE_GPU_EFFECTS = new Set([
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

let CACHED_FIBER_BYTES: Uint8Array | null = null;
let CACHED_BLUE_NOISE_BYTES: Uint8Array | null = null;

export function getFiberBytes(): Uint8Array {
  if (CACHED_FIBER_BYTES) return CACHED_FIBER_BYTES;
  const fiber = getPaperFiberTile();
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

export function getBlueNoiseBytes(): Uint8Array {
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

/**
 * Probe WebGL2 half-float color buffer renderability with a real 2x2 RGBA16F
 * framebuffer completeness check so partial/broken drivers cleanly fall back to RGBA8.
 */
export function probeFloatFboSupport(gl: WebGL2RenderingContext): GpuPrecision {
  if (
    typeof gl.getExtension !== 'function' ||
    typeof gl.RGBA16F !== 'number' ||
    typeof gl.HALF_FLOAT !== 'number'
  ) {
    return 'rgba8';
  }

  const hasColorBufferFloat = Boolean(
    gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
  );
  if (!hasColorBufferFloat) return 'rgba8';

  gl.getExtension('OES_texture_float_linear');

  let probeTex: WebGLTexture | null = null;
  let probeFbo: WebGLFramebuffer | null = null;
  try {
    probeTex = gl.createTexture();
    probeFbo = gl.createFramebuffer();
    if (!probeTex || !probeFbo) return 'rgba8';

    gl.bindTexture(gl.TEXTURE_2D, probeTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 2, 2, 0, gl.RGBA, gl.HALF_FLOAT, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, probeFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probeTex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    const err = typeof gl.getError === 'function' ? gl.getError() : gl.NO_ERROR;
    return status === gl.FRAMEBUFFER_COMPLETE && err === gl.NO_ERROR ? 'rgba16f' : 'rgba8';
  } catch {
    return 'rgba8';
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (probeFbo) gl.deleteFramebuffer(probeFbo);
    if (probeTex) gl.deleteTexture(probeTex);
  }
}

export function initWebgl2StageContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  requestedColorSpace: GpuColorSpace
): Webgl2StageContext | null {
  try {
    const gl = canvas.getContext('webgl2', {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
      failIfMajorPerformanceCaveat: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) return null;

    let colorSpace: GpuColorSpace = 'srgb';
    if (requestedColorSpace === 'display-p3' && 'drawingBufferColorSpace' in gl) {
      try {
        const glCs = gl as WebGL2RenderingContext & { drawingBufferColorSpace: string };
        glCs.drawingBufferColorSpace = 'display-p3';
        if (glCs.drawingBufferColorSpace === 'display-p3') {
          colorSpace = 'display-p3';
        }
      } catch {
        colorSpace = 'srgb';
      }
    }

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.DITHER);

    const quad = gl.createBuffer();
    if (!quad) return null;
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

      const precision = probeFloatFboSupport(gl);
      return { gl, quad, vao, fbo, precision, colorSpace };
    } catch {
      gl.deleteBuffer(quad);
      if (vao) gl.deleteVertexArray(vao);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }
  } catch {
    return null;
  }
}

export function createStageTexture(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  pixels: Uint8Array | Uint8ClampedArray | null,
  precision: GpuPrecision = 'rgba8',
  opts?: StageTextureOptions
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

    if (opts?.singleChannel) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, pixels);
    } else if (pixels === null && precision === 'rgba16f' && !opts?.forceRgba8) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }
    return tex;
  } catch (err) {
    gl.deleteTexture(tex);
    throw err;
  }
}

export function createSingleChannelR8Texture(
  gl: WebGL2RenderingContext,
  w: number,
  h: number,
  pixels: Uint8Array | Uint8ClampedArray | null,
  opts?: { repeat?: boolean; nearest?: boolean }
): WebGLTexture | null {
  return createStageTexture(gl, w, h, pixels, 'rgba8', {
    singleChannel: true,
    repeat: opts?.repeat,
    nearest: opts?.nearest,
  });
}

export function createLutTexture(
  gl: WebGL2RenderingContext,
  lut: Uint8ClampedArray
): WebGLTexture | null {
  if (!lut.length || lut.length % 256 !== 0) return null;
  if (lut.length > 256) {
    return createSingleChannelR8Texture(gl, 256, lut.length / 256, lut, { nearest: true });
  }
  const rgba = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = lut[i] ?? 0;
    rgba[i * 4] = v;
    rgba[i * 4 + 1] = v;
    rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  return createStageTexture(gl, 256, 1, rgba, 'rgba8', { nearest: true, forceRgba8: true });
}

export class ShaderProgramCache {
  private programs = new Map<string, WebGLProgram>();
  private uniformLocs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();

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

  getProgram(gl: WebGL2RenderingContext, frag: string): WebGLProgram | null {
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

  loc(gl: WebGL2RenderingContext, prog: WebGLProgram, name: string): WebGLUniformLocation | null {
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

  bindSampler(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    unit: number,
    tex: WebGLTexture | null,
    name: string
  ): void {
    if (!tex) return;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const l = this.loc(gl, prog, name);
    if (l) gl.uniform1i(l, unit);
  }

  setUniformValue(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    name: string,
    value: GpuUniformValue
  ): void {
    const location = this.loc(gl, prog, name);
    if (!location) return;
    if (typeof value === 'number') {
      if (INT_UNIFORMS.has(name)) gl.uniform1i(location, value | 0);
      else gl.uniform1f(location, value);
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

  dispose(gl: WebGL2RenderingContext): void {
    for (const prog of this.programs.values()) {
      gl.deleteProgram(prog);
    }
    this.programs.clear();
    this.uniformLocs.clear();
  }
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

export function effectOnlyKey(prevSig: string, layer: GpuLayerMaskFields): string {
  const txt = layer.text ? `|txt:${layer.text}` : '';
  return `${prevSig}|fx:${layer.effectId}|${stableSettingsSig(layer.settings)}${txt}`;
}

function hashMaskBytes(mask: Uint8ClampedArray): string {
  let h = 0x811c9dc5;
  const len = mask.length;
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

export function layerMaskSignature(layer: GpuLayerMaskFields): string {
  if (!layer.mask) return '';
  if (layer.maskSig !== undefined) return layer.maskSig;
  if (layer.maskKey !== undefined) {
    return `mk:${layer.maskKey}:${layer.maskWidth ?? ''}x${layer.maskHeight ?? ''}`;
  }
  return hashMaskBytes(layer.mask);
}

export function layerCompositeKey(prevSig: string, layer: GpuLayerMaskFields): string {
  const op = layer.opacity ?? 1;
  const blend = layer.blend ?? 'normal';
  const tone = layer.tone ?? 'all';
  const txt = layer.text ? `|txt:${layer.text}` : '';
  const mSig = layerMaskSignature(layer);
  return `${prevSig}|${layer.sig}|${layer.effectId}|${stableSettingsSig(layer.settings)}${txt}|o:${op}|b:${blend}|t:${tone}|${mSig}`;
}

export function resolveLayerMaskDims(
  layer: GpuLayerMaskFields,
  fallbackW: number,
  fallbackH: number
): { width: number; height: number } | null {
  if (!layer.mask || layer.mask.length === 0) return null;
  if (
    layer.maskWidth &&
    layer.maskHeight &&
    layer.maskWidth > 0 &&
    layer.maskHeight > 0 &&
    layer.mask.length === layer.maskWidth * layer.maskHeight
  ) {
    return { width: layer.maskWidth, height: layer.maskHeight };
  }
  if (layer.mask.length === fallbackW * fallbackH) {
    return { width: fallbackW, height: fallbackH };
  }
  return null;
}

/**
 * Slice or bilinearly resample a full-frame coverage mask for a padded tile sub-rect
 * `(tileX, tileY, tileW, tileH)` in source pixel space.
 */
export function sliceTileMask(
  mask: Uint8ClampedArray,
  maskWidth: number,
  maskHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  tileX: number,
  tileY: number,
  tileW: number,
  tileH: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(tileW * tileH);
  if (
    maskWidth <= 0 ||
    maskHeight <= 0 ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    tileW <= 0 ||
    tileH <= 0 ||
    mask.length < maskWidth * maskHeight
  ) {
    return out;
  }

  if (maskWidth === sourceWidth && maskHeight === sourceHeight) {
    for (let row = 0; row < tileH; row++) {
      const sy = Math.max(0, Math.min(maskHeight - 1, tileY + row));
      if (tileX >= 0 && tileX + tileW <= maskWidth) {
        const off = sy * maskWidth + tileX;
        out.set(mask.subarray(off, off + tileW), row * tileW);
      } else {
        for (let col = 0; col < tileW; col++) {
          const sx = Math.max(0, Math.min(maskWidth - 1, tileX + col));
          out[row * tileW + col] = mask[sy * maskWidth + sx];
        }
      }
    }
    return out;
  }

  const maxMx = maskWidth - 1;
  const maxMy = maskHeight - 1;
  for (let row = 0; row < tileH; row++) {
    const v = (tileY + row + 0.5) / sourceHeight;
    const my = Math.max(0, Math.min(maxMy, v * maskHeight - 0.5));
    const y0 = Math.floor(my);
    const y1 = Math.min(maxMy, y0 + 1);
    const fy = my - y0;
    const row0 = y0 * maskWidth;
    const row1 = y1 * maskWidth;
    const outRow = row * tileW;

    for (let col = 0; col < tileW; col++) {
      const u = (tileX + col + 0.5) / sourceWidth;
      const mx = Math.max(0, Math.min(maxMx, u * maskWidth - 0.5));
      const x0 = Math.floor(mx);
      const x1 = Math.min(maxMx, x0 + 1);
      const fx = mx - x0;

      const top = mask[row0 + x0] * (1 - fx) + mask[row0 + x1] * fx;
      const bot = mask[row1 + x0] * (1 - fx) + mask[row1 + x1] * fx;
      out[outRow + col] = Math.round(top * (1 - fy) + bot * fy);
    }
  }
  return out;
}

export function extractRgbaTile(
  data: Uint8ClampedArray,
  srcW: number,
  tileX: number,
  tileY: number,
  tileW: number,
  tileH: number
): Uint8ClampedArray {
  const tileData = new Uint8ClampedArray(tileW * tileH * 4);
  for (let row = 0; row < tileH; row++) {
    const srcOff = ((tileY + row) * srcW + tileX) * 4;
    tileData.set(data.subarray(srcOff, srcOff + tileW * 4), row * tileW * 4);
  }
  return tileData;
}

export function blitTileInnerRgba(
  tilePixels: Uint8ClampedArray,
  tileW: number,
  outData: Uint8ClampedArray,
  dstW: number,
  offX: number,
  offY: number,
  innerX: number,
  innerY: number,
  innerW: number,
  innerH: number
): void {
  for (let row = 0; row < innerH; row++) {
    const srcOff = ((offY + row) * tileW + offX) * 4;
    const dstOff = ((innerY + row) * dstW + innerX) * 4;
    outData.set(tilePixels.subarray(srcOff, srcOff + innerW * 4), dstOff);
  }
}

export function buildTileLayersForRect(
  layers: readonly GpuLayerMaskFields[],
  sourceW: number,
  sourceH: number,
  tileX: number,
  tileY: number,
  tileW: number,
  tileH: number
): GpuLayerMaskFields[] {
  return layers.map(l => {
    const dims = resolveLayerMaskDims(l, sourceW, sourceH);
    if (!l.mask || !dims) return l;
    const maskSlice = sliceTileMask(l.mask, dims.width, dims.height, sourceW, sourceH, tileX, tileY, tileW, tileH);
    return {
      ...l,
      mask: maskSlice,
      maskWidth: tileW,
      maskHeight: tileH,
      maskSig: `${layerMaskSignature(l)}:t${tileX},${tileY},${tileW},${tileH}`,
    };
  });
}

export interface MultiPassPlanRunner {
  allocTargetTex: (
    gl: WebGL2RenderingContext,
    w: number,
    h: number,
    opts?: StageTextureOptions
  ) => WebGLTexture | null;
  releaseTex: (gl: WebGL2RenderingContext, tex: WebGLTexture | null) => void;
  drawPass: (
    gl: WebGL2RenderingContext,
    frag: string,
    srcTex: WebGLTexture,
    dstTex: WebGLTexture | null,
    w: number,
    h: number,
    pass?: Partial<GpuStagePass>,
    passIndex?: number,
    lutTex?: WebGLTexture | null,
    maskTex?: WebGLTexture | null,
    baseTexOverride?: WebGLTexture | null
  ) => boolean;
}

/**
 * Execute a single- or multi-pass GPU shader plan with ping-pong FBO targets
 * and guaranteed cleanup of all intermediate and LUT textures.
 */
export function runMultiPassPlan(
  gl: WebGL2RenderingContext,
  inputTex: WebGLTexture,
  w: number,
  h: number,
  passes: readonly GpuStagePass[],
  runner: MultiPassPlanRunner
): WebGLTexture | null {
  let outTex: WebGLTexture | null = null;
  let ppA: WebGLTexture | null = null;
  let ppB: WebGLTexture | null = null;
  let scaledA: WebGLTexture | null = null;
  let scaledB: WebGLTexture | null = null;
  let scaledW = 0;
  let scaledH = 0;

  try {
    outTex = runner.allocTargetTex(gl, w, h);
    if (!outTex) return null;

    if (passes.length === 1) {
      const pass = passes[0];
      let lutTex: WebGLTexture | null = null;
      try {
        if (pass.lut) {
          gl.activeTexture(gl.TEXTURE7);
          lutTex = createLutTexture(gl, pass.lut);
          if (!lutTex) {
            runner.releaseTex(gl, outTex);
            return null;
          }
        }
        if (!runner.drawPass(gl, pass.frag, inputTex, outTex, w, h, pass, 0, lutTex)) {
          runner.releaseTex(gl, outTex);
          return null;
        }
        return outTex;
      } finally {
        if (lutTex) gl.deleteTexture(lutTex);
      }
    }

    ppA = runner.allocTargetTex(gl, w, h);
    ppB = runner.allocTargetTex(gl, w, h);
    if (!ppA || !ppB) {
      runner.releaseTex(gl, outTex);
      return null;
    }

    let curTex = inputTex;
    let flip = false;
    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i];
      const isLast = i === passes.length - 1;
      const needNearest = pass.id.startsWith('jfa-') || pass.id.startsWith('turing-');
      const pScale = pass.scale ?? 1;
      const pw = Math.max(8, Math.round(w * pScale));
      const ph = Math.max(8, Math.round(h * pScale));

      let dst: WebGLTexture;
      if (isLast) {
        dst = outTex;
      } else if (pScale < 0.999) {
        if (!scaledA || !scaledB || scaledW !== pw || scaledH !== ph) {
          runner.releaseTex(gl, scaledA);
          runner.releaseTex(gl, scaledB);
          scaledW = pw;
          scaledH = ph;
          scaledA = runner.allocTargetTex(gl, pw, ph, { nearest: needNearest });
          scaledB = runner.allocTargetTex(gl, pw, ph, { nearest: needNearest });
          if (!scaledA || !scaledB) {
            runner.releaseTex(gl, outTex);
            return null;
          }
        }
        dst = flip ? scaledB : scaledA;
      } else {
        dst = flip ? ppB : ppA;
      }

      const src = pass.useLayerInput ? inputTex : curTex;
      if (needNearest) {
        if (!isLast) {
          gl.bindTexture(gl.TEXTURE_2D, dst);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        if (!pass.useLayerInput && src !== inputTex) {
          gl.bindTexture(gl.TEXTURE_2D, src);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
      }

      let lutTex: WebGLTexture | null = null;
      try {
        if (pass.lut) {
          gl.activeTexture(gl.TEXTURE7);
          lutTex = createLutTexture(gl, pass.lut);
          if (!lutTex) {
            runner.releaseTex(gl, outTex);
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
        if (!runner.drawPass(gl, pass.frag, src, dst, pw, ph, pass, i, lutTex, null, baseOverride)) {
          runner.releaseTex(gl, outTex);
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
    runner.releaseTex(gl, outTex);
    return null;
  } finally {
    runner.releaseTex(gl, ppA);
    runner.releaseTex(gl, ppB);
    runner.releaseTex(gl, scaledA);
    runner.releaseTex(gl, scaledB);
  }
}

export class PrefixTexturePool {
  private entries: CachedTextureEntry[] = [];
  private rawEntry: CachedTextureEntry | null = null;

  findPrefix(key: string): WebGLTexture | null {
    const idx = this.entries.findIndex(e => e.key === key);
    if (idx === -1) return null;
    const [hit] = this.entries.splice(idx, 1);
    this.entries.push(hit);
    return hit.tex;
  }

  storePrefix(
    gl: WebGL2RenderingContext,
    key: string,
    tex: WebGLTexture,
    width: number,
    height: number,
    pinnedTex: WebGLTexture | null,
    onDelete?: (tex: WebGLTexture) => void
  ): void {
    const existing = this.entries.findIndex(e => e.key === key);
    if (existing !== -1) {
      const old = this.entries.splice(existing, 1)[0];
      if (old.tex !== tex) {
        onDelete?.(old.tex);
        gl.deleteTexture(old.tex);
      }
    }
    this.entries.push({ key, tex, width, height });
    while (this.entries.length > MAX_PREFIX_CACHE) {
      const oldest = this.entries.shift()!;
      if (oldest.tex !== pinnedTex && oldest.tex !== tex) {
        onDelete?.(oldest.tex);
        gl.deleteTexture(oldest.tex);
      } else {
        this.entries.push(oldest);
        break;
      }
    }
  }

  getRaw(key: string): WebGLTexture | null {
    return this.rawEntry && this.rawEntry.key === key ? this.rawEntry.tex : null;
  }

  setRaw(
    gl: WebGL2RenderingContext,
    key: string,
    tex: WebGLTexture,
    width: number,
    height: number,
    onDelete?: (tex: WebGLTexture) => void
  ): void {
    if (this.rawEntry && this.rawEntry.tex !== tex) {
      onDelete?.(this.rawEntry.tex);
      gl.deleteTexture(this.rawEntry.tex);
    }
    this.rawEntry = { key, tex, width, height };
  }

  clear(gl: WebGL2RenderingContext, onDelete?: (tex: WebGLTexture) => void): void {
    for (const entry of this.entries) {
      onDelete?.(entry.tex);
      gl.deleteTexture(entry.tex);
    }
    this.entries = [];
    if (this.rawEntry) {
      onDelete?.(this.rawEntry.tex);
      gl.deleteTexture(this.rawEntry.tex);
      this.rawEntry = null;
    }
  }
}

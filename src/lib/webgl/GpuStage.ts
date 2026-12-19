/**
 * GpuStage.ts — Persistent, zero-readback WebGL2 live preview & tiled export stage.
 *
 * Uses 16-bit half-float (`RGBA16F`) intermediate FBOs when hardware supports
 * renderable half-float color buffers, automatically falling back to `RGBA8`,
 * and resolves through an 8-bit `RGBA8` target exclusively during `readPixels()`.
 */

import { BLUE_NOISE_SIZE } from '../effects/dithering';
import type { PipelineImage } from '../performance/LayerPipeline';
import { AnalysisAtlas } from './atlasPass';
import {
  PrefixTexturePool,
  ShaderProgramCache,
  TILE_SAFE_GPU_EFFECTS,
  blitTileInnerRgba,
  buildTileLayersForRect,
  createSingleChannelR8Texture,
  createStageTexture,
  effectOnlyKey,
  extractRgbaTile,
  getBlueNoiseBytes,
  getFiberBytes,
  initWebgl2StageContext,
  layerCompositeKey,
  resolveLayerMaskDims,
  runMultiPassPlan,
  sliceTileMask,
  type GpuColorSpace,
  type GpuLayerMaskFields,
  type GpuPrecision,
  type StageTextureOptions,
} from './fboPool';
import {
  BLEND_MODE_INDEX,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  TONE_RANGE_INDEX,
  buildGpuEffectPasses,
  isGpuShaderEffect,
  type GpuStagePass,
} from './gpuShaderLibrary';

export { sliceTileMask, type GpuPrecision };

export interface GpuStageOptions {
  colorSpace?: GpuColorSpace;
}

export type GpuLayerSpec = GpuLayerMaskFields;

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

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class GpuStage {
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly requestedColorSpace: GpuColorSpace;
  private activeColorSpace: GpuColorSpace = 'srgb';
  private precision: GpuPrecision = 'rgba8';
  private gl: WebGL2RenderingContext | null = null;
  private failed = false;
  private disposed = false;

  private quad: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private floatTextures = new Set<WebGLTexture>();

  private width = 0;
  private height = 0;
  private atlasDiagOverride: number | null = null;
  private sourceGen = 0;

  private sourceTex: WebGLTexture | null = null;
  private fiberTex: WebGLTexture | null = null;
  private blueNoiseTex: WebGLTexture | null = null;
  private finalTex: WebGLTexture | null = null;

  private readonly programs = new ShaderProgramCache();
  private readonly atlas = new AnalysisAtlas();
  private readonly pool = new PrefixTexturePool();

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, options?: GpuStageOptions) {
    this.canvas = canvas;
    this.requestedColorSpace = options?.colorSpace === 'display-p3' ? 'display-p3' : 'srgb';
  }

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.disposed || this.failed) return null;
    if (this.gl) return this.gl;
    const ctx = initWebgl2StageContext(this.canvas, this.requestedColorSpace);
    if (!ctx) {
      this.failed = true;
      return null;
    }
    this.gl = ctx.gl;
    this.quad = ctx.quad;
    this.vao = ctx.vao;
    this.fbo = ctx.fbo;
    this.precision = ctx.precision;
    this.activeColorSpace = ctx.colorSpace;
    return ctx.gl;
  }

  isSupported(): boolean {
    return this.ensureContext() !== null;
  }

  getPrecision(): GpuPrecision {
    this.ensureContext();
    return this.precision;
  }

  getColorSpace(): GpuColorSpace {
    this.ensureContext();
    return this.activeColorSpace;
  }

  canAccelerateLayer(layer: { effectId: string; settings: Record<string, number> }): boolean {
    return isGpuShaderEffect(layer.effectId, layer.settings);
  }

  private allocTargetTex(
    gl: WebGL2RenderingContext,
    w: number,
    h: number,
    opts?: StageTextureOptions
  ): WebGLTexture | null {
    const tex = createStageTexture(gl, w, h, null, this.precision, opts);
    if (tex && this.precision === 'rgba16f' && !opts?.singleChannel && !opts?.forceRgba8) {
      this.floatTextures.add(tex);
    }
    return tex;
  }

  private releaseTex(gl: WebGL2RenderingContext, tex: WebGLTexture | null): void {
    if (!tex) return;
    this.floatTextures.delete(tex);
    this.atlas.invalidateSource(tex);
    gl.deleteTexture(tex);
  }

  private ensureFiberTex(gl: WebGL2RenderingContext): boolean {
    if (this.fiberTex) return true;
    gl.activeTexture(gl.TEXTURE5);
    this.fiberTex = createStageTexture(gl, 256, 256, getFiberBytes(), 'rgba8', { repeat: true });
    gl.activeTexture(gl.TEXTURE0);
    return this.fiberTex !== null;
  }

  private ensureBlueNoiseTex(gl: WebGL2RenderingContext): boolean {
    if (this.blueNoiseTex) return true;
    const S = BLUE_NOISE_SIZE;
    gl.activeTexture(gl.TEXTURE6);
    this.blueNoiseTex = createStageTexture(gl, S, S, getBlueNoiseBytes(), 'rgba8', {
      repeat: true,
      nearest: true,
    });
    gl.activeTexture(gl.TEXTURE0);
    return this.blueNoiseTex !== null;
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
    const prog = this.programs.getProgram(gl, frag);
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

    const atlas = this.atlas.getTextures();
    this.programs.bindSampler(gl, prog, 0, srcTex, 'u_tex');
    this.programs.bindSampler(gl, prog, 1, atlas.luma, 'u_atlasLuma');
    this.programs.bindSampler(gl, prog, 2, atlas.tensor, 'u_atlasTensor');
    this.programs.bindSampler(gl, prog, 3, atlas.blur1, 'u_atlasBlur1');
    this.programs.bindSampler(gl, prog, 4, atlas.blur2, 'u_atlasBlur2');
    this.programs.bindSampler(gl, prog, 5, this.fiberTex, 'u_fiberTex');
    this.programs.bindSampler(gl, prog, 6, this.blueNoiseTex, 'u_blueNoiseTex');
    this.programs.bindSampler(gl, prog, 7, lutTex ?? null, 'u_lut');
    this.programs.bindSampler(gl, prog, 8, maskTex ?? null, 'u_mask');
    this.programs.bindSampler(gl, prog, 9, baseTexOverride ?? this.sourceTex, 'u_baseTex');

    const uRes = this.programs.loc(gl, prog, 'u_resolution');
    if (uRes) gl.uniform2f(uRes, w, h);
    const uPass = this.programs.loc(gl, prog, 'u_passIndex');
    if (uPass) gl.uniform1i(uPass, passIndex);

    if (pass?.uniforms) {
      for (const [name, value] of Object.entries(pass.uniforms)) {
        this.programs.setUniformValue(gl, prog, name, value);
      }
    }
    pass?.setUniforms?.(gl, prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  private clearSourceTextures(gl: WebGL2RenderingContext): void {
    this.releaseTex(gl, this.sourceTex);
    this.sourceTex = null;
    this.atlas.dispose(gl);
    this.clearPrefixCache(gl);
    this.floatTextures.clear();
    this.finalTex = null;
  }

  private clearPrefixCache(gl: WebGL2RenderingContext): void {
    this.pool.clear(gl, tex => {
      this.floatTextures.delete(tex);
      this.atlas.invalidateSource(tex);
    });
    this.atlas.invalidateSource();
  }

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
      this.sourceTex = createStageTexture(gl, w, h, data, 'rgba8');
      if (!this.sourceTex) {
        this.clearSourceTextures(gl);
        return false;
      }
      this.finalTex = this.sourceTex;
      return true;
    } catch {
      this.clearSourceTextures(gl);
      return false;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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

    if (plan.usesFiber && !this.ensureFiberTex(gl)) return null;
    if (plan.usesBlueNoise && !this.ensureBlueNoiseTex(gl)) return null;
    if (plan.usesAtlas) {
      const ok = this.atlas.ensure(
        gl,
        inputTex,
        this.width,
        this.height,
        this.atlasDiagOverride,
        this.precision,
        (ctx, frag, src, dst, w, h, pass) => this.drawPass(ctx, frag, src, dst, w, h, pass)
      );
      if (!ok) return null;
    }

    return runMultiPassPlan(gl, inputTex, this.width, this.height, plan.passes, {
      allocTargetTex: (ctx, w, h, opts) => this.allocTargetTex(ctx, w, h, opts),
      releaseTex: (ctx, tex) => this.releaseTex(ctx, tex),
      drawPass: (ctx, frag, src, dst, w, h, pass, idx, lut, mask, base) =>
        this.drawPass(ctx, frag, src, dst, w, h, pass, idx, lut, mask, base),
    });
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
      const maskDims = resolveLayerMaskDims(layer, this.width, this.height);
      if (layer.mask && maskDims) {
        gl.activeTexture(gl.TEXTURE8);
        maskTex = createSingleChannelR8Texture(gl, maskDims.width, maskDims.height, layer.mask);
        if (!maskTex) return false;
      }
      return this.drawPass(
        gl,
        COMPOSITE_FRAG,
        beforeTex,
        dstTex,
        this.width,
        this.height,
        {
          uniforms: {
            u_blend: blend,
            u_tone: tone,
            u_opacity: opacity,
            u_hasMask: maskTex ? 1 : 0,
          },
        },
        0,
        null,
        maskTex,
        afterTex
      );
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
    const ok = this.drawPass(gl, BLIT_TO_SCREEN_FRAG, tex, null, this.width, this.height, {
      uniforms: {
        u_mix: Math.max(0, Math.min(1, options.mix)),
        u_split: Math.max(0, Math.min(1, options.split ?? 0)),
        u_held: options.held ? 1 : 0,
      },
    });
    if (ok) this.finalTex = tex;
    return ok;
  }

  private readTexPixels(gl: WebGL2RenderingContext, tex: WebGLTexture): Uint8ClampedArray | null {
    let readTarget = tex;
    let resolveTex: WebGLTexture | null = null;
    try {
      if (this.precision === 'rgba16f' && this.floatTextures.has(tex)) {
        resolveTex = createStageTexture(gl, this.width, this.height, null, 'rgba8', {
          forceRgba8: true,
        });
        if (!resolveTex) return null;
        if (!this.drawPass(gl, COPY_FRAG, tex, resolveTex, this.width, this.height)) {
          return null;
        }
        readTarget = resolveTex;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, readTarget, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      const out = new Uint8ClampedArray(this.width * this.height * 4);
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;
      return out;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (resolveTex) gl.deleteTexture(resolveTex);
    }
  }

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
      return { renderedMs: nowMs() - t0, gpuLayers: 0, cpuLayers: 0, cachedHits: 0, path: 'gpu-blit' };
    }

    let prevSig = `src:${this.width}x${this.height}`;
    let curTex = this.sourceTex;
    let gpuLayers = 0;
    let cpuLayers = 0;
    let cachedHits = 0;
    const onEvict = (tex: WebGLTexture) => {
      this.floatTextures.delete(tex);
      this.atlas.invalidateSource(tex);
    };

    for (let i = 0; i < active.length; i++) {
      const layer = active[i];
      const nextSig = layerCompositeKey(prevSig, layer);
      const cached = this.pool.findPrefix(nextSig);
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
        let rawTex = this.pool.getRaw(fxKey);
        const reusedRaw = Boolean(rawTex);
        if (!rawTex) {
          rawTex = this.runGpuPlan(gl, curTex, layer);
          if (!rawTex) return null;
          this.pool.setRaw(gl, fxKey, rawTex, this.width, this.height, onEvict);
        } else {
          cachedHits++;
        }

        const dstTex = this.allocTargetTex(gl, this.width, this.height);
        if (!dstTex) return null;
        const ok = needsComposite
          ? this.compositeLayer(gl, curTex, rawTex, dstTex, layer)
          : this.drawPass(gl, COPY_FRAG, rawTex, dstTex, this.width, this.height);
        if (!ok) {
          this.releaseTex(gl, dstTex);
          return null;
        }
        this.pool.storePrefix(gl, nextSig, dstTex, this.width, this.height, this.finalTex, onEvict);
        curTex = dstTex;
        if (!reusedRaw) gpuLayers++;
      } else {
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
        const uploaded = createStageTexture(gl, this.width, this.height, img.data, 'rgba8');
        if (!uploaded) return null;
        if (needsComposite) {
          const compTex = this.allocTargetTex(gl, this.width, this.height);
          if (!compTex) {
            gl.deleteTexture(uploaded);
            return null;
          }
          const ok = this.compositeLayer(gl, curTex, uploaded, compTex, layer);
          gl.deleteTexture(uploaded);
          if (!ok) {
            this.releaseTex(gl, compTex);
            return null;
          }
          this.pool.storePrefix(gl, nextSig, compTex, this.width, this.height, this.finalTex, onEvict);
          curTex = compTex;
        } else {
          this.pool.storePrefix(gl, nextSig, uploaded, this.width, this.height, this.finalTex, onEvict);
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

    return { renderedMs: nowMs() - t0, gpuLayers, cpuLayers, cachedHits, path };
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
      mixTex = this.allocTargetTex(gl, this.width, this.height);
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
      this.releaseTex(gl, mixTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  readPixels(): ImageData | null {
    const gl = this.gl;
    if (!gl || !this.finalTex || this.width <= 0 || this.height <= 0) return null;
    const pixels = this.readTexPixels(gl, this.finalTex);
    return pixels ? new ImageData(pixels, this.width, this.height) : null;
  }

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
    const maxTile = Math.max(
      16,
      Math.min(glMax, Math.floor(options.maxTileSize ?? Math.min(8192, glMax)))
    );
    const mix = Math.max(0, Math.min(1, options.mix));

    try {
      if (w <= maxTile && h <= maxTile) {
        if (!this.setSource(source)) return null;
        const res = await this.renderStack(layers, { mix, cpuFallback: options.cpuFallback });
        if (!res || this.disposed || this.gl !== gl) return null;
        const raw = this.readMixedRawPixels(gl, mix);
        return raw ? new ImageData(raw, w, h) : null;
      }

      if (layers.some(l => l.visible !== false && !TILE_SAFE_GPU_EFFECTS.has(l.effectId))) {
        return null;
      }

      this.atlasDiagOverride = Math.hypot(w, h);
      const apron = Math.max(0, Math.min(Math.floor(maxTile / 4), Math.floor(options.apron ?? 64)));
      const innerStep = Math.max(1, maxTile - 2 * apron);
      const outData = new Uint8ClampedArray(w * h * 4);
      const hasAnyMask = layers.some(l => resolveLayerMaskDims(l, w, h) !== null);

      for (let iy = 0; iy < h; iy += innerStep) {
        const innerY1 = Math.min(h, iy + innerStep);
        const tileY0 = Math.max(0, iy - apron);
        const th = Math.min(h, innerY1 + apron) - tileY0;

        for (let ix = 0; ix < w; ix += innerStep) {
          const innerX1 = Math.min(w, ix + innerStep);
          const tileX0 = Math.max(0, ix - apron);
          const tw = Math.min(w, innerX1 + apron) - tileX0;
          const tileData = extractRgbaTile(data, w, tileX0, tileY0, tw, th);

          const tileLayers = hasAnyMask
            ? buildTileLayersForRect(layers, w, h, tileX0, tileY0, tw, th)
            : layers;

          if (!this.setSource({ width: tw, height: th, data: tileData })) return null;
          const res = await this.renderStack(tileLayers, { mix, cpuFallback: options.cpuFallback });
          if (!res || this.disposed || this.gl !== gl) return null;

          const tilePixels = this.readMixedRawPixels(gl, mix);
          if (!tilePixels) return null;

          blitTileInnerRgba(
            tilePixels,
            tw,
            outData,
            w,
            ix - tileX0,
            iy - tileY0,
            ix,
            iy,
            innerX1 - ix,
            innerY1 - iy
          );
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

  async renderThumbBatch(
    source: { width: number; height: number; data: Uint8ClampedArray },
    presets: ReadonlyArray<GpuThumbPreset>
  ): Promise<Array<{ id: string; image: ImageData } | null> | null> {
    const gl = this.ensureContext();
    if (!gl) return null;
    const { width: w, height: h, data } = source;
    if (w <= 0 || h <= 0 || data.length !== w * h * 4) return null;
    if (!this.setSource(source)) return null;

    const results: Array<{ id: string; image: ImageData } | null> = new Array(presets.length).fill(null);
    const gpuIndicesFirst: number[] = [];
    const gpuIndicesLate: number[] = [];
    for (let i = 0; i < presets.length; i++) {
      const active = presets[i].layers.filter(l => l.visible !== false && (l.opacity ?? 1) > 0);
      if (!active.every(l => this.canAccelerateLayer(l))) continue;
      const needsLateAtlas = active.some((l, idx) => {
        if (idx === 0) return false;
        return Boolean(buildGpuEffectPasses(l.effectId, l.settings, { width: w, height: h })?.usesAtlas);
      });
      (needsLateAtlas ? gpuIndicesLate : gpuIndicesFirst).push(i);
    }

    try {
      for (const i of gpuIndicesFirst.concat(gpuIndicesLate)) {
        if (this.disposed || this.gl !== gl) return null;
        const preset = presets[i];
        const mix = Math.max(0, Math.min(1, preset.mix ?? 1));
        const res = await this.renderStack(preset.layers, { mix });
        if (!res || this.disposed || this.gl !== gl) continue;
        const raw = this.readMixedRawPixels(gl, mix);
        results[i] = raw ? { id: preset.id, image: new ImageData(raw, w, h) } : null;
      }
      return results;
    } finally {
      this.atlasDiagOverride = null;
      if (!this.disposed && this.gl === gl) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  finish(): void {
    this.gl?.finish();
  }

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
      this.programs.dispose(gl);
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

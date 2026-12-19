import {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  COPY_FRAG,
  type GpuStagePass,
} from './gpuShaderLibrary';
import { createStageTexture, type GpuPrecision } from './fboPool';

export interface AtlasTextures {
  luma: WebGLTexture | null;
  blur1: WebGLTexture | null;
  blur2: WebGLTexture | null;
  tensor: WebGLTexture | null;
}

export type AtlasDrawPassFn = (
  gl: WebGL2RenderingContext,
  frag: string,
  srcTex: WebGLTexture,
  dstTex: WebGLTexture | null,
  w: number,
  h: number,
  pass?: Partial<GpuStagePass>
) => boolean;

/**
 * Lazy 3-pass WebGL2 Analysis Atlas builder and cache:
 *  1. Linear + perceptual luma (`luma`)
 *  2. Small & large separable Gaussian blurs (`blur1`, `blur2`)
 *  3. Smoothed Scharr structure tensor (`tensor`)
 */
export class AnalysisAtlas {
  private sourceTex: WebGLTexture | null = null;
  private lumaTex: WebGLTexture | null = null;
  private blur1Tex: WebGLTexture | null = null;
  private blur2Tex: WebGLTexture | null = null;
  private tensorTex: WebGLTexture | null = null;

  getTextures(): Readonly<AtlasTextures> {
    return {
      luma: this.lumaTex,
      blur1: this.blur1Tex,
      blur2: this.blur2Tex,
      tensor: this.tensorTex,
    };
  }

  invalidateSource(deletedTex?: WebGLTexture): void {
    if (!deletedTex || this.sourceTex === deletedTex) {
      this.sourceTex = null;
    }
  }

  ensure(
    gl: WebGL2RenderingContext,
    inputTex: WebGLTexture,
    w: number,
    h: number,
    diagOverride: number | null,
    precision: GpuPrecision,
    drawPass: AtlasDrawPassFn
  ): boolean {
    if (this.sourceTex === inputTex && this.lumaTex && this.blur1Tex && this.blur2Tex && this.tensorTex) {
      return true;
    }
    if (w <= 0 || h <= 0) return false;

    const allocated: WebGLTexture[] = [];
    const ensureTex = (existing: WebGLTexture | null): WebGLTexture | null => {
      if (existing) return existing;
      const t = createStageTexture(gl, w, h, null, precision);
      if (t) allocated.push(t);
      return t;
    };

    gl.activeTexture(gl.TEXTURE0);
    const luma = ensureTex(this.lumaTex);
    const blur1 = ensureTex(this.blur1Tex);
    const blur2 = ensureTex(this.blur2Tex);
    const tensor = ensureTex(this.tensorTex);
    if (!luma || !blur1 || !blur2 || !tensor) {
      for (const t of allocated) gl.deleteTexture(t);
      return false;
    }
    this.lumaTex = luma;
    this.blur1Tex = blur1;
    this.blur2Tex = blur2;
    this.tensorTex = tensor;

    let tmpTex: WebGLTexture | null = null;
    try {
      gl.activeTexture(gl.TEXTURE0);
      tmpTex = createStageTexture(gl, w, h, null, precision);
      if (!tmpTex) return false;

      if (!drawPass(gl, ATLAS_LUMA_FRAG, inputTex, this.lumaTex, w, h)) {
        return false;
      }

      const diag = diagOverride ?? Math.hypot(w, h);
      const stepSmall = Math.max(1, diag * 0.0022);
      const stepLarge = Math.max(3, diag * 0.012);

      if (
        !drawPass(gl, ATLAS_BLUR_FRAG, this.lumaTex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: stepSmall },
        }) ||
        !drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.blur1Tex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: stepSmall },
        })
      ) {
        return false;
      }

      if (
        !drawPass(gl, ATLAS_BLUR_FRAG, this.blur1Tex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: stepLarge },
        }) ||
        !drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.blur2Tex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: stepLarge },
        })
      ) {
        return false;
      }

      const tensorStep = Math.max(1, diag * 0.0018);
      if (
        !drawPass(gl, ATLAS_TENSOR_RAW_FRAG, this.lumaTex, this.tensorTex, w, h) ||
        !drawPass(gl, ATLAS_BLUR_FRAG, this.tensorTex, tmpTex, w, h, {
          uniforms: { u_dir: [1, 0], u_step: tensorStep },
        }) ||
        !drawPass(gl, ATLAS_BLUR_FRAG, tmpTex, this.tensorTex, w, h, {
          uniforms: { u_dir: [0, 1], u_step: tensorStep },
        }) ||
        !drawPass(gl, ATLAS_TENSOR_RESOLVE_FRAG, this.tensorTex, tmpTex, w, h) ||
        !drawPass(gl, COPY_FRAG, tmpTex, this.tensorTex, w, h)
      ) {
        return false;
      }

      this.sourceTex = inputTex;
      return true;
    } finally {
      if (tmpTex) gl.deleteTexture(tmpTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  dispose(gl: WebGL2RenderingContext): void {
    if (this.lumaTex) gl.deleteTexture(this.lumaTex);
    if (this.blur1Tex) gl.deleteTexture(this.blur1Tex);
    if (this.blur2Tex) gl.deleteTexture(this.blur2Tex);
    if (this.tensorTex) gl.deleteTexture(this.tensorTex);
    this.sourceTex = null;
    this.lumaTex = null;
    this.blur1Tex = null;
    this.blur2Tex = null;
    this.tensorTex = null;
  }
}

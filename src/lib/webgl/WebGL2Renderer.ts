/**
 * WebGL2Renderer - GPU effect chain via fragment shaders.
 *
 * Uploads an ImageData to a texture, runs a chain of fragment-shader passes
 * with ping-pong framebuffers, and reads the result back to an ImageData. One
 * upload + one readback for the whole chain, so a stack of GPU effects avoids
 * the per-effect main-thread pixel loops.
 *
 * Safe by construction: every entry point returns null on any failure (no GL2,
 * shader compile error, lost context), and the caller falls back to the CPU
 * pipeline. Position-independent colour effects are verified byte-for-byte
 * against their CPU counterparts in the headless-Chrome harness before they are
 * allowed into the GPU set.
 */

import type { PipelineImage } from '../performance/LayerPipeline';

export interface GpuPass {
  /** Fragment shader source (GLSL ES 3.00). Must define `out vec4 outColor`. */
  frag: string;
  /** Set uniforms for this pass (program is already in use). */
  setUniforms?: (gl: WebGL2RenderingContext, program: WebGLProgram) => void;
  /**
   * Optional byte→byte lookup table with 256 entries per row, uploaded as a 256-wide
   * texture and bound to sampler `u_lut` on unit 1. The shader samples it with
   * NEAREST at `(c*255+0.5)/256`, reading the exact CPU LUT entry — so any
   * effect expressed as a per-channel byte LUT (exposure, tone curves, film
   * characteristic curves) is GPU-rendered BYTE-IDENTICALLY to the CPU.
   */
  lut?: Uint8ClampedArray;
  /** Full-size, single-channel coverage. Never premultiplied into the source. */
  coverage?: Uint8ClampedArray;
}

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG_HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 outColor;
`;

export class WebGL2Renderer {
  private gl: WebGL2RenderingContext | null = null;
  private quad: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private programs = new Map<string, WebGLProgram>();
  private failed = false;

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.gl) return this.gl;
    if (this.failed) return null;
    try {
      const canvas: HTMLCanvasElement | OffscreenCanvas =
        typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(1, 1)
          : document.createElement('canvas');
      const gl = canvas.getContext('webgl2', {
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        antialias: false,
        failIfMajorPerformanceCaveat: true,
      }) as WebGL2RenderingContext | null;
      if (!gl) {
        this.failed = true;
        return null;
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.DITHER);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

      const quad = gl.createBuffer();
      if (!quad) throw new Error('GPU geometry allocation failed');
      try {
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        const vao = gl.createVertexArray();
        if (!vao) throw new Error('GPU vertex array allocation failed');
        this.vao = vao;
        this.quad = quad;
        this.gl = gl;
        return gl;
      } catch (error) {
        gl.deleteBuffer(quad);
        throw error;
      }
    } catch {
      this.failed = true;
      return null;
    }
  }

  isSupported(): boolean {
    return this.ensureContext() !== null;
  }

  private compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    let compiled = false;
    try {
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      compiled = gl.getShaderParameter(sh, gl.COMPILE_STATUS);
      if (!compiled) console.warn('GPU shader compile failed:', gl.getShaderInfoLog(sh));
      return compiled ? sh : null;
    } finally {
      if (!compiled) gl.deleteShader(sh);
    }
  }

  private program(gl: WebGL2RenderingContext, frag: string): WebGLProgram | null {
    const cached = this.programs.get(frag);
    if (cached) return cached;
    const vs = this.compile(gl, gl.VERTEX_SHADER, VERT);
    if (!vs) return null;
    let fs: WebGLShader | null = null;
    let prog: WebGLProgram | null = null;
    try {
      fs = this.compile(gl, gl.FRAGMENT_SHADER, frag);
      if (!fs) return null;
      prog = gl.createProgram();
      if (!prog) return null;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.bindAttribLocation(prog, 0, 'a_pos');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.warn('GPU program link failed:', gl.getProgramInfoLog(prog));
        return null;
      }
      this.programs.set(frag, prog);
      return prog;
    } finally {
      gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog && !this.programs.has(frag)) gl.deleteProgram(prog);
    }
  }

  private makeTexture(
    gl: WebGL2RenderingContext,
    w: number,
    h: number,
    pixels: Uint8Array | Uint8ClampedArray | null,
    singleChannel = false
  ): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        singleChannel ? gl.R8 : gl.RGBA8,
        w,
        h,
        0,
        singleChannel ? gl.RED : gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      );
      return tex;
    } catch (error) {
      gl.deleteTexture(tex);
      throw error;
    }
  }

  /** One or more byte LUTs, sampled at integer texels. */
  private makeLutTexture(gl: WebGL2RenderingContext, lut: Uint8ClampedArray): WebGLTexture | null {
    if (lut.length % 256 || !lut.length) return null;
    if (lut.length > 256) return this.makeTexture(gl, 256, lut.length / 256, lut, true);
    const rgba = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = lut[i] ?? 0;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    return this.makeTexture(gl, 256, 1, rgba);
  }

  /**
   * Run the pass chain over `source`. Returns a NEW ImageData, or null if GPU
   * is unavailable / anything fails (caller falls back to CPU). The caller may
   * copy result.data back into the source.
   */
  render(source: PipelineImage, passes: GpuPass[]): ImageData | null {
    if (passes.length === 0) return null;
    const gl = this.ensureContext();
    if (!gl) return null;
    const w = source.width;
    const h = source.height;

    let texA: WebGLTexture | null = null;
    let texB: WebGLTexture | null = null;
    let fbo: WebGLFramebuffer | null = null;
    let lutTex: WebGLTexture | null = null;
    let maskTex: WebGLTexture | null = null;
    try {
      texA = this.makeTexture(gl, w, h, source.data);
      texB = this.makeTexture(gl, w, h, null);
      fbo = gl.createFramebuffer();
      if (!texA || !texB || !fbo) return null;

      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.viewport(0, 0, w, h);

      let src = texA;
      let dst = texB;
      for (const pass of passes) {
        const prog = this.program(gl, pass.frag);
        if (!prog) return null;
        gl.useProgram(prog);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, src);
        const uTex = gl.getUniformLocation(prog, 'u_tex');
        if (uTex) gl.uniform1i(uTex, 0);
        const uRes = gl.getUniformLocation(prog, 'u_resolution');
        if (uRes) gl.uniform2f(uRes, w, h);
        if (pass.setUniforms) pass.setUniforms(gl, prog);
        if (pass.lut) {
          // Switch to unit 1 BEFORE creating the LUT texture — makeLutTexture binds
          // on the active unit, and binding on unit 0 would clobber the source.
          gl.activeTexture(gl.TEXTURE1);
          lutTex = this.makeLutTexture(gl, pass.lut);
          if (!lutTex) return null;
          const uLut = gl.getUniformLocation(prog, 'u_lut');
          if (uLut) gl.uniform1i(uLut, 1);
          gl.activeTexture(gl.TEXTURE0);
        }
        if (pass.coverage) {
          if (pass.coverage.length !== w * h) return null;
          gl.activeTexture(gl.TEXTURE2);
          maskTex = this.makeTexture(gl, w, h, pass.coverage, true);
          if (!maskTex) return null;
          gl.uniform1i(gl.getUniformLocation(prog, 'u_mask'), 2);
          gl.activeTexture(gl.TEXTURE0);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (maskTex) {
          gl.deleteTexture(maskTex);
          maskTex = null;
        }
        if (lutTex) {
          gl.deleteTexture(lutTex);
          lutTex = null;
        }
        const t = src;
        src = dst;
        dst = t;
      }

      // src now holds the final result; read it back.
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, 0);
      const out = new Uint8ClampedArray(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null;
      return new ImageData(out, w, h);
    } catch {
      return null;
    } finally {
      if (texA) gl.deleteTexture(texA);
      if (texB) gl.deleteTexture(texB);
      if (lutTex) gl.deleteTexture(lutTex);
      if (maskTex) gl.deleteTexture(maskTex);
      if (fbo) gl.deleteFramebuffer(fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  /** Build a complete fragment shader from a body that computes `vec3 effect(vec3 c)`. */
  static colorFrag(body: string, uniforms = ''): string {
    return `${FRAG_HEADER}${uniforms}
vec3 effect(vec3 c) {
${body}
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  outColor = vec4(clamp(effect(src.rgb), 0.0, 1.0), src.a);
}`;
  }
}

let singleton: WebGL2Renderer | null = null;
export function getWebGL2Renderer(): WebGL2Renderer {
  if (!singleton) singleton = new WebGL2Renderer();
  return singleton;
}

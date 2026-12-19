/**
 * gpuShaderLibrary.ts — Multi-pass GLSL ES 3.00 fragment shader library for GpuStage.
 *
 * Shared uniforms bound automatically by GpuStage (every shader declares only what it uses):
 *   u_tex          (unit 0) current pass input texture (or previous layer output)
 *   u_resolution   (vec2)   working texture dimensions in pixels
 *   u_atlasLuma    (unit 1) .r = linear Rec.709 luma, .g = perceptual sRGB luma
 *   u_atlasTensor  (unit 2) .rg = encoded edge tangent (tx*0.5+0.5, ty*0.5+0.5),
 *                           .b = coherence [0..1], .a = gradMag [0..1]
 *   u_atlasBlur1   (unit 3) small-scale separable Gaussian blur of linear luma (.r)
 *   u_atlasBlur2   (unit 4) large-scale separable Gaussian blur of linear luma (.r)
 *   u_fiberTex     (unit 5) 256x256 seamless cotton-rag paper fiber heightmap (.r in [0..1])
 *   u_blueNoiseTex (unit 6) 32x32 Void-and-Cluster blue noise threshold tile (.r in [0..1])
 *   u_lut          (unit 7) optional 256x1 byte lookup table (NEAREST)
 *   u_baseTex      (unit 9) original source photo texture (unmodified)
 *   u_passIndex    (int)    0-based index of the active pass within the effect plan
 *
 * Design notes:
 * - All intermediate render targets use RGBA8 so every shader runs reliably on
 *   stock WebGL2 without requiring EXT_color_buffer_float.
 * - Multi-pass JFA (voronoi, stainedGlass) packs exact integer seed coordinates
 *   as 16-bit hi/lo pairs into RGBA8 (accurate up to 65534px).
 * - Multi-pass Gray-Scott PDE (turingPrint) packs U and V concentrations as
 *   16-bit fixed-point pairs into RGBA8 (.rg = U, .ba = V).
 */

import { buildExposureLUT } from '../effects/pro/exposure';
import { makeExposureLUT, finite } from '../effects/color-space';
import { RISO_PALETTES } from '../effects/risograph';
import { ENGRAVING_PALETTES } from '../effects/engraving';
import { DITHER_FIXED_PALETTES } from '../effects/dithering';
import { TURING_PALETTES } from '../effects/turingPrint';
import type { BlendMode, Tone } from '../effects/blend';

export interface GpuAtlasContext {
  width: number;
  height: number;
}

export type GpuUniformValue = number | Float32Array | Int32Array | number[];

export interface GpuStagePass {
  /** Human-readable pass identifier for profiling and cache diagnostics. */
  id: string;
  /** GLSL ES 3.00 fragment shader source. Must declare `out vec4 outColor`. */
  frag: string;
  /** Uniform values applied after binding standard stage samplers. */
  uniforms?: Record<string, GpuUniformValue>;
  /** Optional 256-entry byte LUT uploaded to unit 7 (`u_lut`) with NEAREST filtering. */
  lut?: Uint8ClampedArray;
  /** Optional custom uniform binder called once program is active. */
  setUniforms?: (gl: WebGL2RenderingContext, program: WebGLProgram) => void;
  /** When true, bind the incoming layer texture to `u_tex` instead of the prior pass output. */
  useLayerInput?: boolean;
  /** When true, run at `scale` fraction of the working resolution (for PDE / blur speedups). */
  scale?: number;
}

export interface GpuEffectPlan {
  effectId: string;
  passes: GpuStagePass[];
  usesAtlas: boolean;
  usesFiber: boolean;
  usesBlueNoise: boolean;
}

export const BLEND_MODE_INDEX: Record<BlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  'soft-light': 4,
  'hard-light': 5,
  darken: 6,
  lighten: 7,
  difference: 8,
  exclusion: 9,
};

export const TONE_RANGE_INDEX: Record<Tone, number> = {
  all: 0,
  shadows: 1,
  midtones: 2,
  highlights: 3,
};

// ── Shared Vertex & Utility Shaders ──────────────────────────────────────────

export const QUAD_VERT_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_resolution;
out vec4 outColor;
`;

const GLSL_COLOR_UTILS = `
vec3 srgbToLinear(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 l) {
  l = clamp(l, 0.0, 1.0);
  return mix(l * 12.92, 1.055 * pow(max(l, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), l));
}
float luma601(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}
float luma709(vec3 l) {
  return dot(l, vec3(0.2126, 0.7152, 0.0722));
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
`;

// Exact invertible 6-band Moore-Penrose Kubelka-Munk spectral matrices matching src/lib/effects/pigment.ts
const GLSL_KM_SPECTRAL = `
void kmRgbToKS(vec3 srgb, out vec3 ksLo, out vec3 ksHi) {
  vec3 l = srgbToLinear(srgb);
  vec3 rLo = clamp(vec3(
    dot(l, vec3(0.06, 0.02, 0.92)),
    dot(l, vec3(0.02, 0.24, 0.74)),
    dot(l, vec3(0.02, 0.70, 0.28))
  ), 0.0005, 0.9995);
  vec3 rHi = clamp(vec3(
    dot(l, vec3(0.28, 0.70, 0.02)),
    dot(l, vec3(0.78, 0.20, 0.02)),
    dot(l, vec3(0.95, 0.03, 0.02))
  ), 0.0005, 0.9995);
  ksLo = (1.0 - rLo) * (1.0 - rLo) / (2.0 * rLo);
  ksHi = (1.0 - rHi) * (1.0 - rHi) / (2.0 * rHi);
}
vec3 kmKSToReflectance(vec3 ks) {
  vec3 k = max(ks, vec3(0.0));
  return 1.0 + k - sqrt(k * k + 2.0 * k);
}
vec3 kmSpectralToSrgb(vec3 rLo, vec3 rHi) {
  vec3 lin = vec3(
    dot(rLo, vec3(0.053974, -0.035359, -0.165837)) + dot(rHi, vec3(0.009212, 0.487668, 0.650342)),
    dot(rLo, vec3(-0.265654, 0.048553, 0.708195)) + dot(rHi, vec3(0.716476, 0.015398, -0.222968)),
    dot(rLo, vec3(0.694101, 0.491422, 0.005713)) + dot(rHi, vec3(-0.186789, -0.029041, 0.024594))
  );
  return linearToSrgb(lin);
}
vec3 kmMixPigment(vec3 a, vec3 b, float t) {
  vec3 aLo, aHi, bLo, bHi;
  kmRgbToKS(a, aLo, aHi);
  kmRgbToKS(b, bLo, bHi);
  return kmSpectralToSrgb(
    kmKSToReflectance(mix(aLo, bLo, t)),
    kmKSToReflectance(mix(aHi, bHi, t))
  );
}
`;

// ── Analysis Atlas & Stage Infrastructure Shaders ────────────────────────────

export const COPY_FRAG = `${HEADER}
void main() {
  outColor = texture(u_tex, v_uv);
}`;

/** Blit a texture to the default framebuffer (flip Y so row 0 is top of canvas). */
export const BLIT_TO_SCREEN_FRAG = `${HEADER}
uniform sampler2D u_baseTex;
uniform float u_mix;
uniform float u_split;
uniform int u_held;
void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec4 orig = texture(u_baseTex, uv);
  if (u_held == 1) {
    outColor = orig;
    return;
  }
  vec4 proc = texture(u_tex, uv);
  vec4 mixed = mix(orig, proc, clamp(u_mix, 0.0, 1.0));
  if (u_split > 0.001 && u_split < 0.999) {
    float edge = abs(uv.x - u_split);
    if (uv.x < u_split) {
      outColor = orig;
    } else {
      outColor = mixed;
    }
    if (edge < 1.25 / max(1.0, u_resolution.x)) {
      outColor = vec4(1.0, 1.0, 1.0, 1.0);
    }
  } else {
    outColor = mixed;
  }
}`;

/** Pass 1 of Analysis Atlas: linear Rec.709 luminance (.r) + perceptual sRGB luma (.g). */
export const ATLAS_LUMA_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
void main() {
  vec4 s = texture(u_tex, v_uv);
  float linY = luma709(srgbToLinear(s.rgb));
  float gamY = luma601(s.rgb);
  outColor = vec4(linY, gamY, s.a, 1.0);
}`;

/** Separable 9-tap Gaussian blur used to populate u_atlasBlur1 and u_atlasBlur2. */
export const ATLAS_BLUR_FRAG = `${HEADER}
uniform vec2 u_dir;
uniform float u_step;
void main() {
  vec2 d = u_dir * (u_step / max(vec2(1.0), u_resolution));
  vec4 sum = texture(u_tex, v_uv) * 0.227027;
  sum += texture(u_tex, clamp(v_uv + d * 1.384615, 0.0, 1.0)) * 0.316216;
  sum += texture(u_tex, clamp(v_uv - d * 1.384615, 0.0, 1.0)) * 0.316216;
  sum += texture(u_tex, clamp(v_uv + d * 3.230769, 0.0, 1.0)) * 0.070270;
  sum += texture(u_tex, clamp(v_uv - d * 3.230769, 0.0, 1.0)) * 0.070270;
  outColor = sum;
}`;

/** Smoothed 2D Scharr structure tensor: .rg = tangent encoded, .b = coherence, .a = gradMag. */
export const ATLAS_TENSOR_RAW_FRAG = `${HEADER}
void main() {
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float tl = texture(u_tex, clamp(v_uv + vec2(-px.x, -px.y), 0.0, 1.0)).r;
  float tc = texture(u_tex, clamp(v_uv + vec2(0.0, -px.y), 0.0, 1.0)).r;
  float tr = texture(u_tex, clamp(v_uv + vec2(px.x, -px.y), 0.0, 1.0)).r;
  float ml = texture(u_tex, clamp(v_uv + vec2(-px.x, 0.0), 0.0, 1.0)).r;
  float mr = texture(u_tex, clamp(v_uv + vec2(px.x, 0.0), 0.0, 1.0)).r;
  float bl = texture(u_tex, clamp(v_uv + vec2(-px.x, px.y), 0.0, 1.0)).r;
  float bc = texture(u_tex, clamp(v_uv + vec2(0.0, px.y), 0.0, 1.0)).r;
  float br = texture(u_tex, clamp(v_uv + vec2(px.x, px.y), 0.0, 1.0)).r;
  float gx = (3.0 * tr + 10.0 * mr + 3.0 * br - (3.0 * tl + 10.0 * ml + 3.0 * bl)) / 16.0;
  float gy = (3.0 * bl + 10.0 * bc + 3.0 * br - (3.0 * tl + 10.0 * tc + 3.0 * tr)) / 16.0;
  // Scale up to use full RGBA8 dynamic range (clamped safely to [0..1]).
  float jxx = clamp(gx * gx * 12.0, 0.0, 1.0);
  float jyy = clamp(gy * gy * 12.0, 0.0, 1.0);
  float jxy = clamp(gx * gy * 12.0 * 0.5 + 0.5, 0.0, 1.0);
  outColor = vec4(jxx, jyy, jxy, 1.0);
}`;

export const ATLAS_TENSOR_RESOLVE_FRAG = `${HEADER}
void main() {
  vec3 j = texture(u_tex, v_uv).rgb;
  float a = j.r;
  float c = j.g;
  float b = (j.b - 0.5) * 2.0;
  float trace = a + c;
  float diff = a - c;
  float disc = sqrt(max(0.0, diff * diff + 4.0 * b * b));
  float l1 = 0.5 * (trace + disc);
  float l2 = max(0.0, 0.5 * (trace - disc));
  // Eigenvector of smaller eigenvalue l2: (-b, a - l2), fallback (c - l2, -b)
  vec2 tanVec = vec2(-b, a - l2);
  float n = length(tanVec);
  if (n < 1e-5) {
    tanVec = vec2(c - l2, -b);
    n = length(tanVec);
  }
  if (n < 1e-5) {
    tanVec = vec2(1.0, 0.0);
  } else {
    tanVec /= n;
    if (tanVec.x < 0.0 || (abs(tanVec.x) < 1e-5 && tanVec.y < 0.0)) {
      tanVec = -tanVec;
    }
  }
  float coherence = trace > 1e-5 ? clamp(disc / (trace + 1e-5), 0.0, 1.0) : 0.0;
  float gradMag = clamp(sqrt(l1) * 1.4, 0.0, 1.0);
  outColor = vec4(tanVec * 0.5 + 0.5, coherence, gradMag);
}`;

/**
 * Full W3C Compositing & Blending Level 1 + 4 Tone Ranges + Optional Mask.
 * Reads `u_tex` (before layer) and `u_baseTex` (after layer output).
 */
export const COMPOSITE_FRAG = `${HEADER}
uniform sampler2D u_baseTex;
uniform sampler2D u_mask;
uniform int u_blend;
uniform int u_tone;
uniform float u_opacity;
uniform int u_hasMask;

float blendOverlay(float a, float b) {
  return a <= 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
}
float blendSoftLight(float a, float b) {
  if (b <= 0.5) return a - (1.0 - 2.0 * b) * a * (1.0 - a);
  float light = a <= 0.25 ? ((16.0 * a - 12.0) * a + 4.0) * a : sqrt(max(0.0, a));
  return a + (2.0 * b - 1.0) * (light - a);
}
float blendChannel(float a, float b, int mode) {
  if (mode == 0) return b;
  if (mode == 1) return a * b;
  if (mode == 2) return 1.0 - (1.0 - a) * (1.0 - b);
  if (mode == 3) return blendOverlay(a, b);
  if (mode == 4) return blendSoftLight(a, b);
  if (mode == 5) return blendOverlay(b, a);
  if (mode == 6) return min(a, b);
  if (mode == 7) return max(a, b);
  if (mode == 8) return abs(a - b);
  return a + b - 2.0 * a * b;
}
float toneWeight(int tone, float luma) {
  if (tone == 0) return 1.0;
  float shadow = 1.0 - smoothstep(0.1, 0.5, luma);
  if (tone == 1) return shadow;
  float highlight = smoothstep(0.5, 0.9, luma);
  if (tone == 3) return highlight;
  return max(0.0, 1.0 - shadow - highlight);
}
void main() {
  vec4 before = texture(u_tex, v_uv);
  vec4 after = texture(u_baseTex, v_uv);
  float luma = dot(before.rgb, vec3(0.299, 0.587, 0.114));
  float amount = u_opacity * toneWeight(u_tone, luma);
  if (u_hasMask == 1) {
    amount *= texture(u_mask, v_uv).r;
  }
  vec3 target = vec3(
    blendChannel(before.r, after.r, u_blend),
    blendChannel(before.g, after.g, u_blend),
    blendChannel(before.b, after.b, u_blend)
  );
  vec3 outRgb = mix(before.rgb, target, amount);
  float outA = mix(before.a, after.a, amount);
  outColor = vec4(clamp(outRgb, 0.0, 1.0), clamp(outA, 0.0, 1.0));
}`;

// ── Helper Builders ──────────────────────────────────────────────────────────

function hexToRgb01(hex: number): [number, number, number] {
  const h = Math.max(0, Math.min(0xffffff, Math.round(hex)));
  return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
}

function rgb255To01(rgb: readonly [number, number, number]): [number, number, number] {
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
}

function colorFrag(body: string, uniforms = ''): string {
  return `${HEADER}${GLSL_COLOR_UTILS}${uniforms}
vec3 effect(vec3 c) {
${body}
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  outColor = vec4(clamp(effect(src.rgb), 0.0, 1.0), src.a);
}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ── 1. Core Color / Tone Shaders ─────────────────────────────────────────────

const LUT_FRAG = colorFrag(
  `return vec3(
    texture(u_lut, vec2((c.r * 255.0 + 0.5) / 256.0, 0.5)).r,
    texture(u_lut, vec2((c.g * 255.0 + 0.5) / 256.0, 0.5)).r,
    texture(u_lut, vec2((c.b * 255.0 + 0.5) / 256.0, 0.5)).r
  );`,
  `uniform sampler2D u_lut;`
);

const INVERT_FRAG = colorFrag(`return 1.0 - c;`);

const SEPIA_FRAG = colorFrag(`return vec3(
  dot(c, vec3(0.393, 0.769, 0.189)),
  dot(c, vec3(0.349, 0.686, 0.168)),
  dot(c, vec3(0.272, 0.534, 0.131))
);`);

const CONTRAST_FRAG = colorFrag(`return (c - 0.5) * u_adjust + 0.5;`, `uniform float u_adjust;`);

const SATURATION_FRAG = colorFrag(
  `float l = luma601(c);
   return vec3(l) + (c - vec3(l)) * u_factor;`,
  `uniform float u_factor;`
);

const HSL_FRAG = colorFrag(
  `return u_m * c + vec3(u_l / 255.0);`,
  `uniform mat3 u_m;\nuniform float u_l;`
);

const POSTERIZE_FRAG = colorFrag(
  `float stepN = max(1.0, u_levels - 1.0);
   vec3 q = floor(c * stepN + 0.5) / stepN;
   return mix(c, q, u_opacity);`,
  `uniform float u_levels;\nuniform float u_opacity;`
);

const THRESHOLD_FRAG = colorFrag(
  `float l = luma601(c);
   vec3 bw = vec3(l >= u_thresh ? 1.0 : 0.0);
   return mix(c, bw, u_opacity);`,
  `uniform float u_thresh;\nuniform float u_opacity;`
);

const VIGNETTE_FRAG = `${HEADER}
uniform float u_amount;
uniform float u_falloff;
void main() {
  vec4 src = texture(u_tex, v_uv);
  vec2 d = (v_uv - 0.5) * 2.0;
  float maxDist = sqrt(2.0) * max(0.05, u_falloff);
  float normD = length(d) / maxDist;
  float factor = clamp(1.0 - normD, 0.0, 1.0);
  float mult = factor * u_amount + (1.0 - u_amount);
  outColor = vec4(clamp(src.rgb * mult, 0.0, 1.0), src.a);
}`;

const GRADIENT_MAP_FRAG = colorFrag(
  `float l = luma601(c);
   vec3 mapped;
   if (l < u_midpoint) {
     mapped = mix(u_shadow, u_mid, l / max(0.01, u_midpoint));
   } else {
     mapped = mix(u_mid, u_hi, (l - u_midpoint) / max(0.01, 1.0 - u_midpoint));
   }
   return mix(c, mapped, u_strength);`,
  `uniform vec3 u_shadow;
   uniform vec3 u_mid;
   uniform vec3 u_hi;
   uniform float u_midpoint;
   uniform float u_strength;`
);

const HEATMAP_FRAG = colorFrag(
  `float v = clamp(luma601(c), 0.0, 1.0);
   if (u_type == 2) return vec3(v);
   if (u_type == 1) {
     vec3 c0 = vec3(0.0, 0.0, 4.0/255.0);
     vec3 c1 = vec3(59.0, 18.0, 77.0)/255.0;
     vec3 c2 = vec3(144.0, 41.0, 49.0)/255.0;
     vec3 c3 = vec3(218.0, 87.0, 4.0)/255.0;
     vec3 c4 = vec3(252.0, 175.0, 62.0)/255.0;
     if (v < 0.25) return mix(c0, c1, v * 4.0);
     if (v < 0.50) return mix(c1, c2, (v - 0.25) * 4.0);
     if (v < 0.75) return mix(c2, c3, (v - 0.50) * 4.0);
     return mix(c3, c4, (v - 0.75) * 4.0);
   }
   if (u_type == 3) {
     vec3 c0 = vec3(68.0, 1.0, 84.0)/255.0;
     vec3 c1 = vec3(59.0, 82.0, 139.0)/255.0;
     vec3 c2 = vec3(33.0, 145.0, 140.0)/255.0;
     vec3 c3 = vec3(94.0, 201.0, 98.0)/255.0;
     vec3 c4 = vec3(253.0, 231.0, 37.0)/255.0;
     if (v < 0.25) return mix(c0, c1, v * 4.0);
     if (v < 0.50) return mix(c1, c2, (v - 0.25) * 4.0);
     if (v < 0.75) return mix(c2, c3, (v - 0.50) * 4.0);
     return mix(c3, c4, (v - 0.75) * 4.0);
   }
   vec3 r0 = vec3(0.0, 0.0, 1.0);
   vec3 r1 = vec3(0.0, 1.0, 1.0);
   vec3 r2 = vec3(0.0, 1.0, 0.0);
   vec3 r3 = vec3(1.0, 1.0, 0.0);
   vec3 r4 = vec3(1.0, 0.0, 0.0);
   if (v < 0.25) return mix(r0, r1, v * 4.0);
   if (v < 0.50) return mix(r1, r2, (v - 0.25) * 4.0);
   if (v < 0.75) return mix(r2, r3, (v - 0.50) * 4.0);
   return mix(r3, r4, (v - 0.75) * 4.0);`,
  `uniform int u_type;`
);

const UNIFIED_MONO_FRAG = colorFrag(
  `float l = luma709(srgbToLinear(c));
   float g = linearToSrgb(vec3(l)).r;
   g = clamp((g - 0.5) * u_contrast + 0.5 + u_brightness, 0.0, 1.0);
   vec3 tinted = vec3(g);
   if (u_tone == 1) tinted = vec3(g * 1.07, g * 0.94, g * 0.78);
   else if (u_tone == 2) tinted = vec3(g * 0.72, g * 0.96, g * 1.12);
   else if (u_tone == 3) tinted = vec3(g * 0.88, g * 0.97, g * 1.09);
   else if (u_tone == 4) tinted = vec3(g * 1.08, g * 0.98, g * 0.84);
   return mix(c, clamp(tinted, 0.0, 1.0), u_intensity);`,
  `uniform int u_tone;
   uniform float u_intensity;
   uniform float u_contrast;
   uniform float u_brightness;`
);

const COLOR_TEMP_FRAG = colorFrag(
  `vec3 lin = srgbToLinear(c);
   float yIn = luma709(lin);
   vec3 nlin = lin * u_gains;
   float yOut = luma709(nlin);
   if (yOut > 1e-6) nlin *= (yIn / yOut);
   return linearToSrgb(nlin);`,
  `uniform vec3 u_gains;`
);

const SPLIT_TONE_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform vec3 u_shadowRgb;
uniform vec3 u_hiRgb;
uniform float u_shadowSat;
uniform float u_hiSat;
uniform float u_pivot;
float bayer4(vec2 p) {
  int x = int(mod(p.x, 4.0));
  int y = int(mod(p.y, 4.0));
  int idx = y * 4 + x;
  int v = 0;
  if (idx == 1) v = 8; else if (idx == 2) v = 2; else if (idx == 3) v = 10;
  else if (idx == 4) v = 12; else if (idx == 5) v = 4; else if (idx == 6) v = 14; else if (idx == 7) v = 6;
  else if (idx == 8) v = 3; else if (idx == 9) v = 11; else if (idx == 10) v = 1; else if (idx == 11) v = 9;
  else if (idx == 12) v = 15; else if (idx == 13) v = 7; else if (idx == 14) v = 13; else if (idx == 15) v = 5;
  return (float(v) + 0.5) / 16.0 - 0.5;
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || (u_shadowSat <= 0.0 && u_hiSat <= 0.0)) { outColor = src; return; }
  float luma = luma601(src.rgb);
  float lr = luma <= 0.0 ? 0.0 : (luma >= 1.0 ? 1.0 : (luma < u_pivot ? 0.5 * luma / u_pivot : 0.5 + 0.5 * (luma - u_pivot) / (1.0 - u_pivot)));
  float sa = smoothstep(0.0, 1.0, 1.0 - lr) * u_shadowSat;
  float ha = smoothstep(0.0, 1.0, lr) * u_hiSat;
  vec3 nr = mix(src.rgb, u_shadowRgb, sa);
  nr = mix(nr, u_hiRgb, ha);
  nr += vec3(luma - luma601(nr));
  float act = min(1.0, sa + ha);
  nr += bayer4(gl_FragCoord.xy) * act / 255.0;
  outColor = vec4(clamp(nr, 0.0, 1.0), src.a);
}`;

// ── 2. Heavy Spatial & Graphic Remaster Shaders ──────────────────────────────

const CLARITY_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasLuma;
uniform sampler2D u_atlasBlur1;
uniform sampler2D u_atlasBlur2;
uniform float u_gain;
uniform float u_blurMix;
uniform float u_protect;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || abs(u_gain) < 1e-5) { outColor = src; return; }
  vec3 lin = srgbToLinear(src.rgb);
  float Y = luma709(lin);
  float base = mix(texture(u_atlasBlur1, v_uv).r, texture(u_atlasBlur2, v_uv).r, u_blurMix);
  float detail = Y - base;
  float Yd = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722));
  float tent = 1.0 - abs(2.0 * Yd - 1.0);
  float bump = tent * tent * (3.0 - 2.0 * tent);
  float mask = 1.0 - u_protect * (1.0 - bump);
  float newY = max(0.0, Y + u_gain * detail * mask);
  vec3 outLin = Y > 1e-6 ? lin * (newY / Y) : lin + vec3(newY);
  outColor = vec4(linearToSrgb(outLin), src.a);
}`;

const RISO_PRINT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_KM_SPECTRAL}
uniform sampler2D u_fiberTex;
uniform sampler2D u_blueNoiseTex;
uniform vec3 u_paper;
uniform vec3 u_ink0;
uniform vec3 u_ink1;
uniform vec3 u_ink2;
uniform vec2 u_off1;
uniform vec2 u_off2;
uniform vec3 u_angles;
uniform int u_inkCount;
uniform int u_splitMode;
uniform int u_screen;
uniform float u_dotSize;
uniform float u_paperGrain;
uniform float u_contrast;

vec3 risoSeparate(vec3 srgb) {
  vec3 c = clamp((srgb - 0.5) * u_contrast + 0.5, 0.0, 1.0);
  float luma = luma601(c);
  if (u_splitMode == 2) {
    // Under-color removal + lifted Magenta/Yellow plate contrast so 3-color CMY
    // renders crisp whites, vivid warm reds/yellows, and lush emerald greens
    // instead of a cool-cyan wash.
    vec3 cmy = clamp((1.0 - c - 0.04) / 0.96, 0.0, 1.0);
    float neu = min(cmy.r, min(cmy.g, cmy.b));
    float shadow = smoothstep(0.35, 0.92, neu);
    float cp = clamp((cmy.r - neu * 0.58) * 1.12 + neu * 0.34 + shadow * 0.22, 0.0, 1.0);
    float mp = clamp((cmy.g - neu * 0.42) * 1.32 + neu * 0.46 + shadow * 0.26, 0.0, 1.0);
    float yp = clamp((cmy.b - neu * 0.46) * 1.34 + neu * 0.36 + shadow * 0.20, 0.0, 1.0);
    float total = cp + mp + yp;
    float lim = total > 2.25 ? 2.25 / total : 1.0;
    return vec3(cp, mp, yp) * lim;
  }
  if (u_splitMode == 1) {
    float warmth = clamp((c.r - c.b) * 0.85 + 0.42, 0.0, 1.0);
    float dark = 1.0 - smoothstep(0.06, 0.64, luma);
    float acc = (1.0 - smoothstep(0.28, 0.94, luma)) * (0.35 + 0.65 * warmth);
    return vec3(clamp(dark * 1.05, 0.0, 1.0), clamp(acc * 1.08, 0.0, 1.0), 0.0);
  }
  float warmth = clamp((c.r - c.b) * 0.9 + 0.5, 0.0, 1.0);
  float dens = 1.0 - smoothstep(0.03, 0.95, luma);
  float deep = 1.0 - smoothstep(0.05, 0.34, luma);
  return vec3(
    clamp(deep * 0.92 + dens * (1.0 - warmth * 0.72), 0.0, 1.0),
    clamp(deep * 0.58 + dens * (0.28 + warmth * 0.78), 0.0, 1.0),
    0.0
  );
}

float screenCoverage(vec2 px, float angleDeg, float density, float pitch, float aa, float tooth, int idx) {
  if (u_screen == 1) {
    vec2 bnUv = (px + vec2(float(idx) * 11.0, float(idx) * 7.0)) / max(1.0, pitch * 0.32) / 32.0;
    float bn = texture(u_blueNoiseTex, fract(bnUv)).r;
    return smoothstep(bn - 0.14, bn + 0.14, density + tooth * 0.45);
  }
  float rad = radians(angleDeg);
  float cs = cos(rad), sn = sin(rad);
  vec2 rot = vec2(px.x * cs + px.y * sn, px.y * cs - px.x * sn) / pitch;
  if (u_screen == 2) {
    float distLine = abs(rot.y - floor(rot.y + 0.5)) * 2.0;
    float target = clamp(density + tooth * 0.35, 0.0, 1.0);
    return 1.0 - smoothstep(target - aa, target + aa, distLine);
  }
  vec2 g = fract(rot) - 0.5;
  float dist = length(g) * 1.42;
  float radius = sqrt(clamp(density + tooth * 0.32, 0.0, 1.0));
  return 1.0 - smoothstep(radius - aa, radius + aa, dist);
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float edge = max(u_resolution.x, u_resolution.y);
  float pitch = max(1.8, u_dotSize * max(0.45, edge / 1000.0));
  float aa = min(0.42, 1.05 / pitch);
  vec2 px = v_uv * u_resolution;
  vec2 fUv = px * (1000.0 / max(1.0, edge)) / 256.0;
  float f1 = texture(u_fiberTex, fract(fUv * 1.15)).r * 2.0 - 1.0;
  float f2 = texture(u_fiberTex, fract(fUv * vec2(0.47, 1.83))).r * 2.0 - 1.0;
  float tooth = (f1 + 0.55 * f2) * u_paperGrain * 0.17;

  float d0 = risoSeparate(src.rgb).x;
  float d1 = risoSeparate(texture(u_tex, clamp(v_uv - u_off1 / u_resolution, 0.0, 1.0)).rgb).y;
  float d2 = u_inkCount >= 3 ? risoSeparate(texture(u_tex, clamp(v_uv - u_off2 / u_resolution, 0.0, 1.0)).rgb).z : 0.0;

  vec3 pLo, pHi, k0Lo, k0Hi, k1Lo, k1Hi, k2Lo, k2Hi;
  kmRgbToKS(u_paper, pLo, pHi);
  kmRgbToKS(u_ink0, k0Lo, k0Hi);
  kmRgbToKS(u_ink1, k1Lo, k1Hi);
  kmRgbToKS(u_ink2, k2Lo, k2Hi);

  float load0 = d0 > 0.004 ? clamp(screenCoverage(px, u_angles.x, d0, pitch, aa, tooth, 0) * (0.9 + tooth * 0.45), 0.0, 1.2) : 0.0;
  float load1 = d1 > 0.004 ? clamp(screenCoverage(px, u_angles.y, d1, pitch, aa, tooth, 1) * (0.9 + tooth * 0.45), 0.0, 1.2) : 0.0;
  float load2 = (u_inkCount >= 3 && d2 > 0.004) ? clamp(screenCoverage(px, u_angles.z, d2, pitch, aa, tooth, 2) * (0.9 + tooth * 0.45), 0.0, 1.2) : 0.0;

  vec3 ksLo = pLo + (k0Lo * load0 + k1Lo * load1 + k2Lo * load2) * 0.92;
  vec3 ksHi = pHi + (k0Hi * load0 + k1Hi * load1 + k2Hi * load2) * 0.92;
  float shift = 1.0 - tooth * 0.14;
  vec3 outRgb = kmSpectralToSrgb(kmKSToReflectance(ksLo) * shift, kmKSToReflectance(ksHi) * shift);
  outColor = vec4(clamp(outRgb, 0.0, 1.0), src.a);
}`;

const ENGRAVING_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasTensor;
uniform sampler2D u_atlasBlur1;
uniform sampler2D u_fiberTex;
uniform sampler2D u_blueNoiseTex;
uniform vec3 u_ink;
uniform vec3 u_paper;
uniform int u_mode;
uniform float u_density;
uniform float u_angle;
uniform float u_contrast;
uniform float u_paperGrain;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float edge = max(u_resolution.x, u_resolution.y);
  float pitch = max(1.5, edge / u_density);
  float aa = min(0.45, 1.15 / pitch);
  vec2 px = v_uv * u_resolution;
  float rawTone = clamp((luma601(src.rgb) - 0.5) * u_contrast + 0.5, 0.0, 1.0);
  float darkness = 1.0 - rawTone;
  float rag = (texture(u_fiberTex, fract(px * (1.3 * 1000.0 / max(1.0, edge)) / 256.0)).r - 0.5) * u_paperGrain * 0.28;

  vec4 ten = texture(u_atlasTensor, v_uv);
  vec2 flow = normalize((ten.rg * 2.0 - 1.0) + vec2(1e-4, 0.0));
  float baseRad = radians(u_angle);
  float c0 = cos(baseRad), s0 = sin(baseRad);
  float c2 = cos(baseRad - 1.0472), s2 = sin(baseRad - 1.0472);
  float c3 = cos(baseRad + 1.0472), s3 = sin(baseRad + 1.0472);
  // Bounded local contour deflection relative to the fixed burin axis — zero
  // origin-centered dv/d(theta) phase explosion or sign-flip seams far from (0,0).
  float bend = dot(flow, vec2(-s0, c0)) * ten.b * 0.42;
  float cov = 0.0;

  if (u_mode == 0) {
    float stippleStep = max(0.6, pitch * 0.22);
    float bn = texture(u_blueNoiseTex, fract(px / stippleStep / 32.0)).r;
    float shaped = pow(clamp(darkness + rag * 0.5, 0.0, 1.0), 0.92);
    cov = smoothstep(bn - 0.08, bn + 0.08, shaped);
  } else if (u_mode == 1) {
    float relief = texture(u_atlasBlur1, v_uv).r;
    float u = (px.x * c0 + px.y * s0) / pitch;
    float v = (px.y * c0 - px.x * s0) / pitch;
    float wave = sin(u * 0.34) * 0.14 + relief * 1.45 + bend + rag * 0.18;
    float d1 = abs(fract(v + wave + 0.5) - 0.5) * 2.0;
    float w1 = clamp(darkness * 1.18 + rag * 0.22, 0.0, 1.0);
    cov = 1.0 - smoothstep(w1 - aa, w1 + aa, d1);
    if (darkness > 0.56) {
      float v2 = (px.y * c2 - px.x * s2) / (pitch * 1.18) + bend * 0.6;
      float d2 = abs(fract(v2 + 0.5) - 0.5) * 2.0;
      float w2 = clamp((darkness - 0.56) * 2.1, 0.0, 1.0);
      cov = max(cov, (1.0 - smoothstep(w2 - aa, w2 + aa, d2)) * 0.92);
    }
  } else {
    float relief = texture(u_atlasBlur1, v_uv).r;
    float jitter = rag * 0.24 + relief * 0.55 + bend * 0.5;
    float v1 = (px.y * c0 - px.x * s0) / pitch + jitter;
    float w1 = clamp((darkness - 0.08) * 1.25, 0.0, 1.0);
    cov = 1.0 - smoothstep(w1 - aa, w1 + aa, abs(fract(v1 + 0.5) - 0.5) * 2.0);
    if (darkness > 0.36) {
      float v2 = (px.y * c2 - px.x * s2) / (pitch * 1.05) - jitter * 0.7;
      float w2 = clamp((darkness - 0.36) * 1.45, 0.0, 1.0);
      cov = max(cov, 1.0 - smoothstep(w2 - aa, w2 + aa, abs(fract(v2 + 0.5) - 0.5) * 2.0));
    }
    if (darkness > 0.66) {
      float v3 = (px.y * c3 - px.x * s3) / (pitch * 0.95) + jitter * 0.5;
      float w3 = clamp((darkness - 0.66) * 2.1, 0.0, 1.0);
      cov = max(cov, 1.0 - smoothstep(w3 - aa, w3 + aa, abs(fract(v3 + 0.5) - 0.5) * 2.0));
    }
  }
  vec3 paperShaded = u_paper * (1.0 - rag * 0.16);
  outColor = vec4(clamp(mix(paperShaded, u_ink, cov), 0.0, 1.0), src.a);
}`;

const OIL_PAINTING_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasTensor;
uniform float u_radius;
uniform float u_intensity;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec4 ten = texture(u_atlasTensor, v_uv);
  vec2 t = normalize((ten.rg * 2.0 - 1.0) + vec2(1e-4, 0.0));
  vec2 n = vec2(-t.y, t.x);
  float aniso = ten.b;
  float stretch = 1.0 + aniso * 1.35;
  float squash = 1.0 / (1.0 + aniso * 0.65);
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float rad = max(1.0, u_radius);

  vec3 bestMean = src.rgb;
  float bestVar = 1e9;
  for (int q = 0; q < 4; q++) {
    float sx = (q == 0 || q == 2) ? -1.0 : 1.0;
    float sy = (q < 2) ? -1.0 : 1.0;
    vec3 m = vec3(0.0);
    vec3 m2 = vec3(0.0);
    float cnt = 0.0;
    for (int iy = 0; iy < 3; iy++) {
      for (int ix = 0; ix < 3; ix++) {
        float fu = (float(ix) + 0.5) / 3.0 * rad * sx * stretch;
        float fv = (float(iy) + 0.5) / 3.0 * rad * sy * squash;
        vec2 off = (t * fu + n * fv) * px;
        vec3 col = texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb;
        m += col;
        m2 += col * col;
        cnt += 1.0;
      }
    }
    m /= cnt;
    vec3 v = max(vec3(0.0), m2 / cnt - m * m);
    float variance = dot(v, vec3(0.299, 0.587, 0.114));
    if (variance < bestVar) {
      bestVar = variance;
      bestMean = m;
    }
  }
  vec3 painted = mix(src.rgb, bestMean, clamp(u_intensity * 0.72, 0.0, 1.0));
  outColor = vec4(clamp(mix(src.rgb, painted, u_opacity), 0.0, 1.0), src.a);
}`;

const WATERCOLOR_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_KM_SPECTRAL}
uniform sampler2D u_atlasTensor;
uniform sampler2D u_atlasBlur1;
uniform sampler2D u_fiberTex;
uniform float u_intensity;
uniform float u_edges;
uniform float u_texture;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float r = 1.5 + u_intensity * 3.5;
  vec3 sum = vec3(0.0);
  float wSum = 0.0;
  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      vec2 off = vec2(float(dx), float(dy)) * r * 0.5 * px;
      vec3 c = texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb;
      float dCol = length(c - src.rgb);
      float w = exp(-(float(dx * dx + dy * dy)) * 0.25 - dCol * dCol * 18.0);
      sum += c * w;
      wSum += w;
    }
  }
  vec3 wash = sum / max(1e-5, wSum);
  float luma = luma601(wash);
  float edgeMag = texture(u_atlasTensor, v_uv).a;
  float fiber = texture(u_fiberTex, fract(v_uv * u_resolution / 256.0)).r * 2.0 - 1.0;

  // Wet-edge backrun darkening where pigment pools at wash boundaries.
  float wetEdge = smoothstep(0.08, 0.45, edgeMag) * u_edges;
  vec3 paper = vec3(0.97, 0.95, 0.90);
  vec3 pigment = kmMixPigment(paper, wash, clamp(0.68 + u_intensity * 0.28, 0.0, 1.0));
  // Subtle granulation in paper valleys.
  float gran = 1.0 + fiber * u_texture * (0.14 + 0.12 * (1.0 - luma));
  pigment = pigment * gran * (1.0 - wetEdge * 0.42);
  vec3 finalRgb = mix(src.rgb, pigment, u_opacity);
  outColor = vec4(clamp(finalRgb, 0.0, 1.0), src.a);
}`;

// JFA Seed Encoding into RGBA8 (exact 16-bit integer pixel coords up to 65534)
const GLSL_JFA_PACK = `
const float JFA_EMPTY = 65535.0;
vec4 packCoord(vec2 c) {
  vec2 cc = clamp(floor(c + 0.5), 0.0, 65534.0);
  return vec4(
    floor(cc.x / 256.0) / 255.0,
    mod(cc.x, 256.0) / 255.0,
    floor(cc.y / 256.0) / 255.0,
    mod(cc.y, 256.0) / 255.0
  );
}
vec2 unpackCoord(vec4 p) {
  vec4 b = floor(p * 255.0 + 0.5);
  return vec2(b.x * 256.0 + b.y, b.z * 256.0 + b.w);
}
bool isSeedValid(vec2 c) {
  return c.x < 65534.5 && c.y < 65534.5;
}
`;

const JFA_INIT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_JFA_PACK}
uniform sampler2D u_atlasTensor;
uniform float u_cellSize;
uniform float u_seed;
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec2 cell = floor(px / u_cellSize);
  vec2 rnd = hash22(cell + vec2(u_seed * 1.37, u_seed * 2.91));
  vec2 site = (cell + 0.18 + rnd * 0.64) * u_cellSize;
  // Slightly push seed sites away from high-gradient edges so lead lines hug silhouettes.
  vec2 siteUv = clamp(site / max(vec2(1.0), u_resolution), 0.0, 1.0);
  float edge = texture(u_atlasTensor, siteUv).a;
  if (edge > 0.35) {
    site = (cell + 0.5) * u_cellSize;
  }
  vec2 spx = floor(site);
  if (distance(px, spx) <= 0.75) {
    outColor = packCoord(spx);
  } else {
    outColor = vec4(1.0, 1.0, 1.0, 1.0);
  }
}`;

const JFA_STEP_FRAG = `${HEADER}
${GLSL_JFA_PACK}
uniform float u_step;
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec2 bestSeed = vec2(JFA_EMPTY);
  float bestDist = 1e12;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 suv = clamp((px + 0.5 + vec2(float(dx), float(dy)) * u_step) / max(vec2(1.0), u_resolution), 0.0, 1.0);
      vec2 cand = unpackCoord(texture(u_tex, suv));
      if (isSeedValid(cand)) {
        vec2 diff = cand - px;
        float d2 = dot(diff, diff);
        if (d2 < bestDist) {
          bestDist = d2;
          bestSeed = cand;
        }
      }
    }
  }
  outColor = isSeedValid(bestSeed) ? packCoord(bestSeed) : vec4(1.0, 1.0, 1.0, 1.0);
}`;

const VORONOI_RESOLVE_FRAG = `${HEADER}
${GLSL_JFA_PACK}
uniform sampler2D u_baseTex;
uniform int u_showLines;
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec2 seed = unpackCoord(texture(u_tex, v_uv));
  vec2 seedUv = isSeedValid(seed) ? clamp((seed + 0.5) / max(vec2(1.0), u_resolution), 0.0, 1.0) : v_uv;
  vec4 cellCol = texture(u_baseTex, seedUv);
  if (u_showLines == 1) {
    vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
    vec2 sR = unpackCoord(texture(u_tex, clamp(v_uv + vec2(inv.x, 0.0), 0.0, 1.0)));
    vec2 sD = unpackCoord(texture(u_tex, clamp(v_uv + vec2(0.0, inv.y), 0.0, 1.0)));
    bool border = distance(seed, sR) > 1.0 || distance(seed, sD) > 1.0;
    if (border) {
      outColor = vec4(vec3(0.06), cellCol.a);
      return;
    }
  }
  outColor = cellCol;
}`;

const STAINED_GLASS_RESOLVE_FRAG = `${HEADER}
${GLSL_JFA_PACK}
uniform sampler2D u_baseTex;
uniform float u_borderThickness;
uniform float u_borderDarkness;
uniform float u_opacity;
void main() {
  vec4 orig = texture(u_baseTex, v_uv);
  if (orig.a <= 0.001 || u_opacity <= 0.0) { outColor = orig; return; }
  vec2 px = floor(gl_FragCoord.xy);
  vec2 seed = unpackCoord(texture(u_tex, v_uv));
  vec2 seedUv = isSeedValid(seed) ? clamp((seed + 0.5) / max(vec2(1.0), u_resolution), 0.0, 1.0) : v_uv;
  vec3 cellCol = texture(u_baseTex, seedUv).rgb;
  // Subtle stained-glass dome translucency.
  float distToSeed = distance(px, seed);
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  float borderHit = 0.0;
  float r = max(1.0, u_borderThickness);
  for (int i = 0; i < 4; i++) {
    vec2 dir = i == 0 ? vec2(1.0, 0.0) : (i == 1 ? vec2(-1.0, 0.0) : (i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)));
    vec2 nb = unpackCoord(texture(u_tex, clamp(v_uv + dir * r * inv, 0.0, 1.0)));
    if (distance(seed, nb) > 1.5) borderHit = 1.0;
  }
  float sheen = 0.94 + 0.12 * exp(-distToSeed * 0.08);
  vec3 glass = clamp(cellCol * sheen, 0.0, 1.0);
  vec3 lead = vec3(1.0 - u_borderDarkness);
  vec3 outRgb = mix(glass, lead, borderHit * step(0.1, u_borderThickness));
  outColor = vec4(clamp(mix(orig.rgb, outRgb, u_opacity), 0.0, 1.0), orig.a);
}`;

const LINOCUT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasBlur1;
uniform sampler2D u_fiberTex;
uniform vec3 u_ink;
uniform vec3 u_paper;
uniform float u_density;
uniform float u_angle;
uniform float u_flow;
uniform float u_carving;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float edge = max(u_resolution.x, u_resolution.y);
  float pitch = max(1.5, edge / max(12.0, u_density));
  vec2 px = v_uv * u_resolution;
  float rad = radians(u_angle);
  float cs = cos(rad), sn = sin(rad);
  float u = (px.x * cs + px.y * sn) / pitch;
  float v = (px.y * cs - px.x * sn) / pitch;
  float level = luma601(src.rgb);
  float relief = texture(u_atlasBlur1, v_uv).r;
  float lift = (u_carving - 50.0) * 0.006;
  float toneCut = smoothstep(0.02, 0.98, level + (level - relief) * 0.54 + 4.0 * level * (1.0 - level) * lift);
  float noise = texture(u_fiberTex, fract(px * 12.0 / pitch / 256.0)).r - 0.5;
  float wave = sin(u * 0.28 + v * 0.33) + 0.32 * sin(u * 0.89 - v * 0.52);
  float line = v + u_flow * (0.043 * relief + 0.0065 * wave) + noise * 0.07;
  float blade = floor(line + 0.5);
  float fade = min(1.0, 1.3 / pitch);
  float strength = smoothstep(1.25, 4.0, pitch);
  float rank = abs(line - blade) * 2.0;
  float cut = smoothstep(-fade, fade, toneCut - rank);
  float cov = toneCut + strength * (cut - toneCut) * clamp(min(toneCut / fade, (1.0 - toneCut) / fade), 0.0, 1.0);
  outColor = vec4(clamp(mix(u_ink, u_paper, cov), 0.0, 1.0), src.a);
}`;

const OVERPRINT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_fiberTex;
uniform vec3 u_keyAbs;
uniform vec3 u_accentAbs;
uniform vec3 u_paper;
uniform float u_split;
uniform float u_shiftPx;
uniform float u_grain;
vec2 plateAt(vec2 uv) {
  vec3 c = texture(u_tex, clamp(uv, 0.0, 1.0)).rgb;
  float value = luma601(c);
  float warmth = c.r - c.b;
  float level = value + 0.31 * warmth;
  float dark = 1.0 - smoothstep(0.02, 0.26, value);
  float key = 1.0 - smoothstep(u_split - 0.2, u_split + 0.13, level);
  float tint = smoothstep(u_split - 0.14, u_split + 0.065, level);
  float open = 1.0 - smoothstep(0.5, 0.94, value - 0.18 * warmth);
  float spot = dark + (1.0 - dark) * tint * open;
  return vec2(key, spot);
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float k = plateAt(v_uv).x;
  float a = plateAt(v_uv + vec2(-u_shiftPx / max(1.0, u_resolution.x), 0.0)).y;
  float scale = 1000.0 / max(1.0, max(u_resolution.x, u_resolution.y));
  vec2 px = v_uv * u_resolution;
  float f1 = texture(u_fiberTex, fract(px * scale / 256.0)).r - 0.5;
  float f2 = texture(u_fiberTex, fract(px * vec2(0.43, 1.61) * scale / 256.0)).r - 0.5;
  float tooth = clamp((f1 + 0.55 * f2) * u_grain, -0.5, 0.5);
  k = clamp(k + 2.0 * k * (1.0 - k) * tooth, 0.0, 1.0);
  a = clamp(a + 2.0 * a * (1.0 - a) * tooth, 0.0, 1.0);
  vec3 outRgb = u_paper * (1.0 - u_keyAbs * k) * (1.0 - u_accentAbs * a) * (1.0 - 0.18 * tooth);
  outColor = vec4(clamp(outRgb, 0.0, 1.0), src.a);
}`;

const DITHER_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_blueNoiseTex;
uniform int u_algorithm;
uniform int u_paletteCount;
uniform vec3 u_palette[16];
uniform float u_pixelSize;
uniform float u_patternScale;
uniform float u_bias;
uniform float u_contrast;
uniform float u_spread;
uniform int u_mono;
float bayerAt(vec2 p, int sz) {
  if (sz <= 2) {
    int x = int(mod(p.x, 2.0)), y = int(mod(p.y, 2.0));
    float v = (x == 0 && y == 0) ? 0.0 : ((x == 1 && y == 0) ? 2.0 : ((x == 0 && y == 1) ? 3.0 : 1.0));
    return (v + 0.5) / 4.0;
  }
  int x = int(mod(p.x, 4.0)), y = int(mod(p.y, 4.0));
  int idx = y * 4 + x;
  float v = 0.0;
  if (idx == 1) v = 8.0; else if (idx == 2) v = 2.0; else if (idx == 3) v = 10.0;
  else if (idx == 4) v = 12.0; else if (idx == 5) v = 4.0; else if (idx == 6) v = 14.0; else if (idx == 7) v = 6.0;
  else if (idx == 8) v = 3.0; else if (idx == 9) v = 11.0; else if (idx == 10) v = 1.0; else if (idx == 11) v = 9.0;
  else if (idx == 12) v = 15.0; else if (idx == 13) v = 7.0; else if (idx == 14) v = 13.0; else if (idx == 15) v = 5.0;
  return (v + 0.5) / 16.0;
}
void main() {
  vec2 cellPx = floor(v_uv * u_resolution / u_pixelSize);
  vec2 sampUv = clamp((cellPx + 0.5) * u_pixelSize / max(vec2(1.0), u_resolution), 0.0, 1.0);
  vec4 src = texture(u_tex, sampUv);
  if (src.a <= 0.001) { outColor = src; return; }
  vec3 c = u_mono == 1 ? vec3(luma601(src.rgb)) : src.rgb;
  c = (c - 0.5) * u_contrast + 0.5 + u_bias;
  float pat = 0.5;
  if (u_algorithm == 2) {
    pat = bayerAt(cellPx, u_patternScale <= 2.0 ? 2 : 4);
  } else if (u_algorithm == 6) {
    pat = texture(u_blueNoiseTex, fract(cellPx / max(1.0, u_patternScale) / 32.0)).r;
  } else {
    pat = fract(52.9829189 * fract(dot(cellPx / max(1.0, u_patternScale), vec2(0.06711056, 0.00583715))));
  }
  vec3 shifted = c + vec3((pat - 0.5) * u_spread);
  vec3 best = u_palette[0];
  float bestD = 1e9;
  for (int i = 0; i < 16; i++) {
    if (i >= u_paletteCount) break;
    vec3 diff = shifted - u_palette[i];
    float d = dot(diff, diff);
    if (d < bestD) { bestD = d; best = u_palette[i]; }
  }
  outColor = vec4(best, src.a);
}`;

const UNIFIED_PATTERN_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_blueNoiseTex;
uniform int u_pattern;
uniform float u_size;
uniform float u_density;
uniform float u_angle;
uniform int u_colorMode;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  float rad = radians(u_angle);
  float cs = cos(rad), sn = sin(rad);
  vec2 rot = vec2(px.x * cs + px.y * sn, px.y * cs - px.x * sn) / max(2.0, u_size);
  float darkness = clamp((1.0 - luma601(src.rgb)) * (0.5 + u_density), 0.0, 1.0);
  float mark = 0.0;
  if (u_pattern == 0) {
    vec2 g = fract(rot) - 0.5;
    float radius = sqrt(darkness) * 0.52;
    mark = 1.0 - smoothstep(radius - 0.08, radius + 0.08, length(g));
  } else if (u_pattern == 1) {
    float lineDist = abs(fract(rot.y + 0.5) - 0.5) * 2.0;
    mark = 1.0 - smoothstep(darkness - 0.12, darkness + 0.12, lineDist);
  } else {
    float bn = texture(u_blueNoiseTex, fract(px / max(1.0, u_size * 0.25) / 32.0)).r;
    mark = smoothstep(bn - 0.08, bn + 0.08, darkness);
  }
  vec3 outRgb = u_colorMode == 1 ? mix(vec3(1.0), src.rgb, mark) : vec3(1.0 - mark);
  outColor = vec4(clamp(mix(src.rgb, outRgb, u_opacity), 0.0, 1.0), src.a);
}`;

// ── 3. Flagship Creative Engine Shaders ──────────────────────────────────────

const REFRACTIVE_GLASS_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_pitch;
uniform float u_refraction;
uniform float u_dispersion;
uniform float u_angle;
uniform float u_frost;
vec3 glassSurface(vec2 px, float pitchPx, int mode) {
  float rad = radians(u_angle);
  float cs = cos(rad), sn = sin(rad);
  vec2 r = vec2(px.x * cs + px.y * sn, px.y * cs - px.x * sn) / max(4.0, pitchPx);
  vec2 n = vec2(0.0);
  float rim = 0.0;
  if (mode == 0) {
    // Reeded glass: true curved cylindrical convex lens optics (sin/asin) with subtle draw wave.
    float drawWave = sin(r.y * 1.15) * 0.022 + sin(r.y * 2.7 + r.x * 0.4) * 0.008;
    float f = (fract(r.x + drawWave) - 0.5) * 2.0;
    float theta = asin(clamp(f * 0.92, -0.98, 0.98));
    n = vec2(sin(theta * 1.15), cos(r.y * 1.15) * 0.04);
    rim = smoothstep(0.72, 0.98, abs(f));
  } else if (mode == 1) {
    // Lenticular rib: tight curved convex lenticular magnification with refined prism crease.
    float f = (fract(r.x) - 0.5) * 2.0;
    float absF = abs(f);
    float theta = asin(clamp(f * 0.96, -0.99, 0.99));
    float seamSpike = sign(f) * smoothstep(0.84, 1.0, absF) * 0.35;
    n = vec2(sin(theta * 1.35) + seamSpike, 0.0);
    rim = smoothstep(0.78, 0.99, absF);
  } else if (mode == 2) {
    // Antique ripple: organic wavy hand-blown glass.
    n = vec2(
      cos(r.x * 6.2831853 + sin(r.y * 2.1) * 1.3) * 0.7,
      sin(r.y * 4.2 + cos(r.x * 2.7) * 1.1) * 0.5
    );
    rim = smoothstep(0.65, 0.98, length(n)) * 0.35;
  } else if (mode == 3) {
    // Prism block: smooth beveled 2D glass blocks.
    vec2 f = fract(r) - 0.5;
    n = sin(f * 6.2831853) * 0.85;
    rim = smoothstep(0.36, 0.49, max(abs(f.x), abs(f.y)));
  } else {
    // Frosted condensation: soft droplet normal lenses.
    vec2 cell = floor(r);
    vec2 rnd = hash22(cell);
    vec2 d = fract(r) - (0.25 + rnd * 0.5);
    float radD = 0.22 + rnd.x * 0.22;
    float dist = length(d);
    if (dist < radD) {
      n = -d / max(0.02, radD) * smoothstep(radD, radD * 0.2, dist);
      rim = smoothstep(radD * 0.65, radD * 0.98, dist);
    }
  }
  return vec3(n.x * cs - n.y * sn, n.x * sn + n.y * cs, rim);
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  vec2 px = v_uv * u_resolution;
  float pitchPx = max(4.0, u_resolution.x / max(6.0, u_pitch));
  vec3 surf = glassSurface(px, pitchPx, u_mode);
  vec2 n = surf.xy;
  float rim = surf.z;
  float dispAmp = u_refraction * pitchPx * 0.0046;
  float chroma = u_dispersion * 0.0055;
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec2 offR = n * dispAmp * (1.0 - chroma * 3.5) * inv;
  vec2 offG = n * dispAmp * inv;
  vec2 offB = n * dispAmp * (1.0 + chroma * 3.5) * inv;
  vec3 col = vec3(
    texture(u_tex, clamp(v_uv + offR, 0.0, 1.0)).r,
    texture(u_tex, clamp(v_uv + offG, 0.0, 1.0)).g,
    texture(u_tex, clamp(v_uv + offB, 0.0, 1.0)).b
  );
  // Smooth multi-offset circular optical frost diffusion scaled to image diagonal (matches CPU).
  if (u_frost > 0.01) {
    float frostRad = min(length(u_resolution) * 0.012 * u_frost, 48.0);
    vec3 blur = col * 0.16;
    float wSum = 0.16;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.78539816;
      vec2 d1 = vec2(cos(a), sin(a)) * frostRad * 0.55 * inv;
      vec2 d2 = vec2(cos(a + 0.392699), sin(a + 0.392699)) * frostRad * inv;
      blur += texture(u_tex, clamp(v_uv + offG + d1, 0.0, 1.0)).rgb * 0.065;
      blur += texture(u_tex, clamp(v_uv + offG + d2, 0.0, 1.0)).rgb * 0.04;
      wSum += 0.105;
    }
    col = mix(col, blur / wSum, clamp(u_frost * 0.85, 0.0, 1.0));
  }
  // Refined translucent glass edge rim shading + soft caustic sheen matching CPU refractiveGlass.
  float caustic = pow(clamp(dot(n, vec2(0.55, -0.45)) + 0.18, 0.0, 1.0), 4.5) * u_refraction * 0.0011;
  float rimShade = rim * (0.04 + u_refraction * 0.0009);
  vec3 glassOut = col * (1.0 - rimShade) + vec3(caustic + rim * 0.032 * (1.0 - u_frost * 0.45));
  outColor = vec4(clamp(glassOut, 0.0, 1.0), src.a);
}`;

const THIN_FILM_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasBlur1;
uniform int u_mode;
uniform float u_thickness;
uniform float u_relief;
uniform float u_iridescence;
uniform float u_metallic;
uniform float u_opacity;
vec3 thinFilmSpectrum(float opdNm) {
  // Smooth continuous 6-wavelength Airy cosine approximation (no modulo wrap seam).
  float opd = clamp(opdNm, 0.0, 6400.0);
  vec3 c1 = 0.5 + 0.5 * cos(6.2831853 * opd / vec3(630.0, 540.0, 460.0));
  vec3 c2 = 0.5 + 0.5 * cos(6.2831853 * opd / vec3(595.0, 510.0, 435.0));
  vec3 rgb = mix(c1, c2, 0.35);
  // Subtle natural desaturation to align with physical metallic oil-slick response (avoid neon lime).
  float lum = luma601(rgb);
  rgb = mix(vec3(lum), rgb, 0.82);
  rgb.g *= 0.92;
  return clamp(rgb, 0.0, 1.0);
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float l = texture(u_atlasBlur1, v_uv).r;
  float gx = texture(u_atlasBlur1, clamp(v_uv + vec2(px.x * 2.0, 0.0), 0.0, 1.0)).r -
             texture(u_atlasBlur1, clamp(v_uv - vec2(px.x * 2.0, 0.0), 0.0, 1.0)).r;
  float gy = texture(u_atlasBlur1, clamp(v_uv + vec2(0.0, px.y * 2.0), 0.0, 1.0)).r -
             texture(u_atlasBlur1, clamp(v_uv - vec2(0.0, px.y * 2.0), 0.0, 1.0)).r;
  vec3 nrm = normalize(vec3(-gx * 7.5 * u_relief, -gy * 7.5 * u_relief, 1.0));
  float ndotv = clamp(nrm.z, 0.25, 1.0);
  float local = u_thickness + (l - 0.48) * 520.0 * u_relief + (1.0 - ndotv) * 320.0 * u_relief;
  if (u_mode == 3) local = floor(local / 45.0) * 45.0; // Bismuth terraces
  float opd = clamp(2.0 * 1.48 * local * ndotv, 0.0, 6400.0);
  vec3 irid = thinFilmSpectrum(opd);
  float lum = luma601(src.rgb);
  vec3 chromeBody = vec3(pow(lum, 1.12)) * mix(vec3(0.32), vec3(0.92), 0.25 + 0.75 * lum);
  vec3 base = src.rgb;
  if (u_mode == 0) base = mix(chromeBody, irid * (0.28 + 0.78 * lum), u_iridescence * 0.72);
  else if (u_mode == 1) base = mix(src.rgb * 0.58, irid * (0.34 + 0.72 * l), u_iridescence * 0.68);
  else if (u_mode == 2) base = mix(vec3(0.91, 0.89, 0.87) * (0.5 + 0.5 * lum), irid, u_iridescence * 0.34);
  else if (u_mode == 3) base = mix(vec3(0.16, 0.15, 0.19), irid * (0.32 + 0.74 * lum), u_iridescence * 0.78);
  else base = mix(src.rgb, src.rgb * (0.55 + 0.75 * irid), u_iridescence * 0.74);
  float spec = pow(clamp(dot(nrm, normalize(vec3(0.4, -0.5, 0.8))), 0.0, 1.0), 16.0) * u_metallic * 0.36;
  outColor = vec4(clamp(mix(src.rgb, base + vec3(spec), u_opacity), 0.0, 1.0), src.a);
}`;

const BLIND_DEBOSS_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform sampler2D u_atlasBlur1;
uniform sampler2D u_fiberTex;
uniform int u_material;
uniform float u_depth;
uniform float u_lightAngle;
uniform float u_elevation;
uniform float u_detail;
uniform float u_paperTooth;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float stepPx = mix(3.5, 1.2, u_detail);
  float hL = mix(luma601(texture(u_tex, clamp(v_uv - vec2(px.x * stepPx, 0.0), 0.0, 1.0)).rgb),
                 texture(u_atlasBlur1, clamp(v_uv - vec2(px.x * stepPx, 0.0), 0.0, 1.0)).r, 1.0 - u_detail * 0.7);
  float hR = mix(luma601(texture(u_tex, clamp(v_uv + vec2(px.x * stepPx, 0.0), 0.0, 1.0)).rgb),
                 texture(u_atlasBlur1, clamp(v_uv + vec2(px.x * stepPx, 0.0), 0.0, 1.0)).r, 1.0 - u_detail * 0.7);
  float hU = mix(luma601(texture(u_tex, clamp(v_uv - vec2(0.0, px.y * stepPx), 0.0, 1.0)).rgb),
                 texture(u_atlasBlur1, clamp(v_uv - vec2(0.0, px.y * stepPx), 0.0, 1.0)).r, 1.0 - u_detail * 0.7);
  float hD = mix(luma601(texture(u_tex, clamp(v_uv + vec2(0.0, px.y * stepPx), 0.0, 1.0)).rgb),
                 texture(u_atlasBlur1, clamp(v_uv + vec2(0.0, px.y * stepPx), 0.0, 1.0)).r, 1.0 - u_detail * 0.7);
  float tooth = (texture(u_fiberTex, fract(v_uv * u_resolution / 256.0)).r - 0.5) * u_paperTooth * 0.14;
  if (u_material == 4) {
    vec2 fpx = v_uv * u_resolution;
    tooth += (sin(fpx.x * 0.9) * cos(fpx.y * 0.9)) * u_paperTooth * 0.06;
  }
  float debossSign = u_material == 0 ? -1.0 : 1.0;
  vec3 nrm = normalize(vec3((hL - hR) * u_depth * 6.0 * debossSign + tooth, (hU - hD) * u_depth * 6.0 * debossSign + tooth, 1.0));
  float az = radians(u_lightAngle);
  float el = radians(u_elevation);
  vec3 L = normalize(vec3(cos(az) * cos(el), sin(az) * cos(el), sin(el)));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float diff = clamp(dot(nrm, L), 0.0, 1.0);
  float spec = pow(clamp(dot(nrm, H), 0.0, 1.0), u_material == 1 || u_material == 2 ? 28.0 : 10.0);
  vec3 albedo = vec3(0.95, 0.93, 0.89); // Cotton Letterpress
  float specK = 0.08;
  if (u_material == 1) { albedo = vec3(0.88, 0.70, 0.28); specK = 0.85; }
  else if (u_material == 2) { albedo = vec3(0.82, 0.84, 0.88); specK = 0.85; }
  else if (u_material == 3) { albedo = vec3(0.93, 0.92, 0.88); specK = 0.24; }
  else if (u_material == 4) { albedo = vec3(0.89, 0.86, 0.80); specK = 0.12; }
  vec3 lit = albedo * (0.48 + 0.62 * diff) + vec3(spec * specK);
  outColor = vec4(clamp(lit, 0.0, 1.0), src.a);
}`;

// Gray-Scott PDE packed as 16-bit (U in .rg, V in .ba)
const GLSL_PDE_PACK = `
vec2 unpackUV16(vec4 p) {
  vec4 b = floor(p * 255.0 + 0.5);
  return vec2(b.x * 256.0 + b.y, b.z * 256.0 + b.w) / 65535.0;
}
vec4 packUV16(float u, float v) {
  float uc = floor(clamp(u, 0.0, 1.0) * 65535.0 + 0.5);
  float vc = floor(clamp(v, 0.0, 1.0) * 65535.0 + 0.5);
  return vec4(
    floor(uc / 256.0) / 255.0,
    mod(uc, 256.0) / 255.0,
    floor(vc / 256.0) / 255.0,
    mod(vc, 256.0) / 255.0
  );
}
`;

const TURING_INIT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_PDE_PACK}
uniform sampler2D u_atlasTensor;
uniform float u_seed;
uniform float u_influence;
void main() {
  float darkness = 1.0 - luma601(texture(u_tex, v_uv).rgb);
  float edge = texture(u_atlasTensor, v_uv).a;
  float n = hash12(floor(gl_FragCoord.xy) + vec2(u_seed * 13.7, u_seed * 29.3));
  float photoInit = darkness * (0.55 * u_influence + 0.15) + edge * 0.22 * u_influence;
  float u = clamp(photoInit * 0.68 + n * 0.42 + (1.0 - u_influence) * 0.18, 0.0, 1.0);
  outColor = packUV16(u, u);
}`;

const TURING_STEP_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_PDE_PACK}
uniform sampler2D u_baseTex;
uniform sampler2D u_atlasTensor;
uniform float u_feed;
uniform float u_kill;
uniform float u_influence;
void main() {
  vec2 px = 1.0 / max(vec2(1.0), u_resolution);
  float cur = unpackUV16(texture(u_tex, v_uv)).x;
  vec4 ten = texture(u_atlasTensor, v_uv);
  vec2 flow = normalize((ten.rg - 0.5) * 2.0 + vec2(1e-4, 0.0));
  float coh = ten.b;
  float edge = ten.a;

  // Short-range Activator (radius ~1.4px, gently elongated along contour tangent)
  float act = cur * 0.24;
  act += unpackUV16(texture(u_tex, clamp(v_uv + flow * px * 1.5, 0.0, 1.0))).x * 0.14;
  act += unpackUV16(texture(u_tex, clamp(v_uv - flow * px * 1.5, 0.0, 1.0))).x * 0.14;
  act += unpackUV16(texture(u_tex, clamp(v_uv + vec2(px.x, 0.0), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv - vec2(px.x, 0.0), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv + vec2(0.0, px.y), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv - vec2(0.0, px.y), 0.0, 1.0))).x * 0.12;

  // Multi-scale long-range Inhibitor ring (primary + mid-scale coral density).
  float inh = 0.0;
  float inhMid = 0.0;
  float r = 3.8 + u_kill * 20.0;
  float rMid = 1.9 + u_kill * 9.0;
  for (int i = 0; i < 8; i++) {
    float ang = float(i) * 0.78539816;
    vec2 dir = vec2(cos(ang), sin(ang)) * px;
    inh += unpackUV16(texture(u_tex, clamp(v_uv + dir * r, 0.0, 1.0))).x;
    inhMid += unpackUV16(texture(u_tex, clamp(v_uv + dir * rMid, 0.0, 1.0))).x;
  }
  inh *= 0.125;
  inhMid *= 0.125;

  float darkness = 1.0 - luma601(texture(u_baseTex, v_uv).rgb);
  float diff = (act - inh) * 0.76 + (cur - inhMid) * 0.34;
  float stepRate = 1.15 + u_feed * 8.0 + coh * 0.25;
  float drift = ((darkness - 0.48) * 0.14 + edge * 0.05) * u_influence;
  float nu = clamp(cur + diff * stepRate + drift, 0.0, 1.0);
  outColor = packUV16(nu, nu);
}`;

const TURING_RESOLVE_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_KM_SPECTRAL}
${GLSL_PDE_PACK}
uniform sampler2D u_baseTex;
uniform sampler2D u_fiberTex;
uniform vec3 u_ink;
uniform vec3 u_accent;
uniform vec3 u_paper;
uniform int u_usePhotoInk;
uniform float u_influence;
float sampleFieldBilinear(vec2 uv) {
  vec2 texSz = vec2(textureSize(u_tex, 0));
  vec2 coord = uv * texSz - 0.5;
  vec2 i0 = floor(coord);
  vec2 f = fract(coord);
  vec2 inv = 1.0 / max(vec2(1.0), texSz);
  float v00 = unpackUV16(texture(u_tex, clamp((i0 + vec2(0.5, 0.5)) * inv, 0.0, 1.0))).x;
  float v10 = unpackUV16(texture(u_tex, clamp((i0 + vec2(1.5, 0.5)) * inv, 0.0, 1.0))).x;
  float v01 = unpackUV16(texture(u_tex, clamp((i0 + vec2(0.5, 1.5)) * inv, 0.0, 1.0))).x;
  float v11 = unpackUV16(texture(u_tex, clamp((i0 + vec2(1.5, 1.5)) * inv, 0.0, 1.0))).x;
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}
void main() {
  vec4 orig = texture(u_baseTex, v_uv);
  if (orig.a <= 0.001) { outColor = orig; return; }
  float field = sampleFieldBilinear(v_uv);
  float tooth = (texture(u_fiberTex, fract(v_uv * u_resolution / 256.0)).r - 0.5) * 0.05;
  float darkness = 1.0 - luma601(orig.rgb);
  // Crisp interlocking Turing coral / fingerprint ridges matching CPU turingPrint.ts.
  float ridge = smoothstep(0.45, 0.55, clamp(field + tooth * 0.45, 0.0, 1.0));
  float halo = smoothstep(0.36, 0.46, clamp(field + tooth * 0.45, 0.0, 1.0)) * (1.0 - ridge);
  float accentLoad = clamp(halo * 0.72 + (1.0 - ridge) * smoothstep(0.28, 0.76, darkness) * 0.46, 0.0, 1.0);
  vec3 ink = u_usePhotoInk == 1 ? orig.rgb * 0.72 : u_ink;
  vec3 acc = u_usePhotoInk == 1 ? clamp(orig.rgb * 1.15, 0.0, 1.0) : u_accent;
  vec3 paper = clamp(u_paper + vec3(tooth), 0.0, 1.0);
  // 2-ink Kubelka-Munk spectral overprint on archival rag stock.
  vec3 pLo, pHi, k1Lo, k1Hi, k2Lo, k2Hi;
  kmRgbToKS(paper, pLo, pHi);
  kmRgbToKS(ink, k1Lo, k1Hi);
  kmRgbToKS(acc, k2Lo, k2Hi);
  float load1 = clamp(ridge * (0.94 + tooth * 0.6), 0.0, 1.0);
  float load2 = clamp(accentLoad * (0.85 + tooth * 0.4), 0.0, 1.0);
  vec3 ksLo = pLo + (k1Lo * load1 + k2Lo * load2) * 0.92;
  vec3 ksHi = pHi + (k1Hi * load1 + k2Hi * load2) * 0.92;
  vec3 outRgb = kmSpectralToSrgb(kmKSToReflectance(ksLo), kmKSToReflectance(ksHi));
  outColor = vec4(clamp(outRgb, 0.0, 1.0), orig.a);
}`;

const ALT_DARKROOM_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
${GLSL_KM_SPECTRAL}
uniform sampler2D u_atlasTensor;
uniform sampler2D u_fiberTex;
uniform int u_process;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_border;
uniform float u_grain;
uniform float u_seed;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  float f = texture(u_fiberTex, fract((px + vec2(u_seed * 17.0, u_seed * 29.0)) / 256.0)).r * 2.0 - 1.0;
  float luma = luma601(src.rgb);
  // Orthochromatic sensitivity for Wet-Plate Collodion (blues bright, reds dark).
  if (u_process == 4) luma = clamp(src.b * 0.65 + src.g * 0.30 + src.r * 0.05, 0.0, 1.0);
  float tone = clamp((luma + u_exposure * 0.01 - 0.5) * u_contrast + 0.5 + f * u_grain * 0.14, 0.0, 1.0);
  vec3 paper = vec3(0.95, 0.92, 0.85);
  vec3 outRgb;
  if (u_process == 0) {
    // Prussian Cyanotype
    outRgb = kmMixPigment(paper, vec3(0.05, 0.18, 0.36), pow(1.0 - tone, 0.95));
  } else if (u_process == 1) {
    // Sabattier Solarize + Mackie edge line
    float sol = tone > 0.52 ? 1.0 - (tone - 0.52) * 1.9 : tone;
    float edge = texture(u_atlasTensor, v_uv).a;
    outRgb = vec3(clamp(sol + edge * 0.25, 0.0, 1.0));
  } else if (u_process == 2) {
    // Gum Bichromate 3-coat pigment mix
    vec3 c1 = kmMixPigment(paper, vec3(0.82, 0.64, 0.22), smoothstep(0.95, 0.35, tone));
    vec3 c2 = kmMixPigment(c1, vec3(0.58, 0.25, 0.16), smoothstep(0.68, 0.22, tone));
    outRgb = kmMixPigment(c2, vec3(0.11, 0.16, 0.34), smoothstep(0.38, 0.0, tone));
  } else if (u_process == 3) {
    // Platinum Rag warm-neutral velvety Dmax
    outRgb = mix(vec3(0.08, 0.075, 0.07), vec3(0.96, 0.94, 0.90), pow(tone, 0.88));
  } else {
    // Wet-Plate Collodion silver tintype
    outRgb = mix(vec3(0.06, 0.06, 0.065), vec3(0.90, 0.89, 0.84), pow(tone, 1.08));
  }
  if (u_border > 0.01) {
    vec2 d = abs(v_uv - 0.5) * 2.0;
    float edgeDist = max(d.x, d.y);
    float mask = smoothstep(1.0 - u_border * 0.18 + f * 0.06, 1.02 + f * 0.05, edgeDist);
    vec3 borderCol = u_process == 4 ? vec3(0.03, 0.03, 0.03) : paper;
    outRgb = mix(outRgb, borderCol, mask);
  }
  outColor = vec4(clamp(outRgb, 0.0, 1.0), src.a);
}`;

// Exact unitary 4x4 orthonormal 2D DCT-II / IDCT-II over scalable 8/16/32px macroblocks.
// Reads ONLY 16 texture taps (instead of 256 -> ~16x faster!) into registers and
// runs separable 1D 4-point transforms with exact 1.000 DC gain (zero darkening).
const DCT_SCULPTOR_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_strength;
uniform float u_freqCutoff;
uniform float u_chromaCrush;
uniform float u_ringing;
uniform float u_blockScale;
vec3 rgbToYcbcr(vec3 c) {
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  float cb = (c.b - y) * 0.564 + 0.5;
  float cr = (c.r - y) * 0.713 + 0.5;
  return vec3(y, cb, cr);
}
vec3 ycbcrToRgb(vec3 ycc) {
  float cb = ycc.y - 0.5;
  float cr = ycc.z - 0.5;
  return vec3(ycc.x + 1.402 * cr, ycc.x - 0.344136 * cb - 0.714136 * cr, ycc.x + 1.772 * cb);
}
// Unitary 4-point DCT-II weights: alpha(0) = 0.5, alpha(1..3) = sqrt(0.5).
vec4 dct4(vec4 x) {
  const float C1 = 0.65328148; // sqrt(0.5) * cos(pi/8)
  const float C3 = 0.27059805; // sqrt(0.5) * cos(3pi/8)
  const float S2 = 0.5;        // sqrt(0.5) * cos(pi/4)
  return vec4(
    0.5 * (x.x + x.y + x.z + x.w),
    C1 * (x.x - x.w) + C3 * (x.y - x.z),
    S2 * (x.x - x.y - x.z + x.w),
    C3 * (x.x - x.w) - C1 * (x.y - x.z)
  );
}
float idct4At(vec4 c, float pos) {
  float t = pos * 3.14159265 / 8.0;
  return 0.5 * c.x
    + 0.70710678 * c.y * cos(t)
    + 0.70710678 * c.z * cos(2.0 * t)
    + 0.70710678 * c.w * cos(3.0 * t);
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || (u_strength <= 0.001 && u_chromaCrush <= 0.001)) { outColor = src; return; }
  float scale = max(1.0, u_blockScale);
  float blkSize = 8.0 * scale;
  vec2 px = floor(v_uv * u_resolution);
  vec2 block0 = floor(px / blkSize) * blkSize;
  vec2 local = (px - block0) / scale;
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);

  // 16 cached taps quantized to macroblock spacing u_blockScale stored in registers.
  vec4 rY[4], rCb[4], rCr[4];
  vec3 avgYcc = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    vec4 ry, rcb, rcr;
    float py = block0.y + (float(y) * 2.0 + 1.0) * scale;
    vec3 s0 = rgbToYcbcr(texture(u_tex, clamp(vec2(block0.x + 1.0 * scale, py) * inv, 0.0, 1.0)).rgb);
    vec3 s1 = rgbToYcbcr(texture(u_tex, clamp(vec2(block0.x + 3.0 * scale, py) * inv, 0.0, 1.0)).rgb);
    vec3 s2 = rgbToYcbcr(texture(u_tex, clamp(vec2(block0.x + 5.0 * scale, py) * inv, 0.0, 1.0)).rgb);
    vec3 s3 = rgbToYcbcr(texture(u_tex, clamp(vec2(block0.x + 7.0 * scale, py) * inv, 0.0, 1.0)).rgb);
    avgYcc += s0 + s1 + s2 + s3;
    ry = vec4(s0.x, s1.x, s2.x, s3.x);
    rcb = vec4(s0.y - 0.5, s1.y - 0.5, s2.y - 0.5, s3.y - 0.5);
    rcr = vec4(s0.z - 0.5, s1.z - 0.5, s2.z - 0.5, s3.z - 0.5);
    rY[y] = dct4(ry);
    rCb[y] = dct4(rcb);
    rCr[y] = dct4(rcr);
  }
  avgYcc /= 16.0;

  // Separable column 1D DCT-II + frequency carving/quantization + IDCT-II.
  float cut = max(0.5, u_freqCutoff * 0.36);
  vec4 idctRowY = vec4(0.0);
  vec4 idctRowCb = vec4(0.0);
  vec4 idctRowCr = vec4(0.0);
  float posY = local.y + 0.5;
  float posX = local.x + 0.5;

  // Unrolled over u = 0..3 using separable basis evaluation.
  float dY = 0.0, dCb = 0.0, dCr = 0.0;
  for (int u = 0; u < 4; u++) {
    vec4 fy = dct4(vec4(rY[0][u], rY[1][u], rY[2][u], rY[3][u]));
    vec4 fcb = dct4(vec4(rCb[0][u], rCb[1][u], rCb[2][u], rCb[3][u]));
    vec4 fcr = dct4(vec4(rCr[0][u], rCr[1][u], rCr[2][u], rCr[3][u]));
    for (int v = 0; v < 4; v++) {
      float freq = float(u + v);
      float cy = fy[v];
      float cc = fcb[v];
      float cr = fcr[v];
      float qStep = 0.025 + u_strength * 0.22 * (1.0 + freq * 0.7);
      if (u_mode == 0) {
        float carveCut = max(0.4, cut * 0.65);
        if (freq > carveCut) {
          cy *= mix(1.0, 0.015, clamp(u_strength * 1.18, 0.0, 1.0));
        } else if (freq > 0.0) {
          float gq = 0.025 + u_strength * 0.14 * freq;
          cy = floor(cy / gq + 0.5) * gq;
        }
      } else if (u_mode == 1) {
        cy = floor(cy / qStep + 0.5) * qStep;
      } else if (u_mode == 3 && abs(cy) < 0.14 * u_strength) {
        cy = 0.0;
      } else if (u_mode == 4 && freq > 2.0) {
        cy = 0.0;
      }
      if (freq > 1.0 && u_ringing > 0.01 && u_mode != 2) {
        cy *= 1.0 + u_ringing * 1.15;
      }
      if (u_mode == 2) {
        // Chroma Smear: crush AC chroma completely and retain crisp luma structure.
        if (freq > 0.0) { cc = 0.0; cr = 0.0; }
      } else if (u_chromaCrush > 0.01) {
        float qc = 0.03 + u_chromaCrush * 0.26 * (1.0 + freq * 0.75);
        cc = freq > cut ? 0.0 : floor(cc / qc + 0.5) * qc;
        cr = freq > cut ? 0.0 : floor(cr / qc + 0.5) * qc;
      }
      fy[v] = cy; fcb[v] = cc; fcr[v] = cr;
    }
    idctRowY[u] = idct4At(fy, posY);
    idctRowCb[u] = idct4At(fcb, posY);
    idctRowCr[u] = idct4At(fcr, posY);
  }
  dY = idct4At(idctRowY, posX);
  dCb = idct4At(idctRowCb, posX);
  dCr = idct4At(idctRowCr, posX);

  float origY = rgbToYcbcr(src.rgb).x;
  float yOut = u_mode == 2 ? origY : mix(origY, dY, clamp(u_strength, 0.0, 1.0));
  float cbOut, crOut;
  if (u_mode == 2) {
    // Directional horizontal macroblock chroma smear (neighbor block bleed).
    vec2 prevUv = clamp((block0 + vec2(-4.0, 4.0) * scale) * inv, 0.0, 1.0);
    vec3 prevYcc = rgbToYcbcr(texture(u_tex, prevUv).rgb);
    float smear = clamp(0.45 + u_strength * 0.48, 0.0, 0.92);
    cbOut = mix(avgYcc.y, prevYcc.y, smear * 0.55);
    crOut = mix(avgYcc.z, prevYcc.z, smear * 0.55);
  } else {
    float cBlend = clamp(u_chromaCrush * 0.78, 0.0, 0.92);
    cbOut = mix(0.5 + dCb, avgYcc.y, cBlend);
    crOut = mix(0.5 + dCr, avgYcc.z, cBlend);
  }
  outColor = vec4(clamp(ycbcrToRgb(vec3(yOut, cbOut, crOut)), 0.0, 1.0), src.a);
}`;

// Thread Loom Op-Art Moiré modes (mode 2 = Op-Art Wave, mode 3 = Radial Moiré)
const THREAD_MOIRE_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform vec3 u_ink;
uniform vec3 u_paper;
uniform float u_freq;
uniform float u_weight;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float darkness = 1.0 - luma601(src.rgb);
  float phase;
  if (u_mode == 2) {
    phase = v_uv.y * u_freq + darkness * 3.2 * u_weight + sin(v_uv.x * 9.4247) * 0.4;
  } else {
    float d = length((v_uv - 0.5) * vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0));
    phase = d * u_freq + darkness * 2.8 * u_weight;
  }
  float wave = sin(phase * 6.2831853);
  float t = smoothstep(-0.25, 0.25, wave + (darkness - 0.5) * 1.15);
  outColor = vec4(clamp(mix(u_paper, u_ink, t), 0.0, 1.0), src.a);
}`;

// ── Effect Registry & Pass Builder ───────────────────────────────────────────

const EFFECT_LIST = [
  // Core color / tone (15)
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
  // Heavy spatial / graphic remasters (11)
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
  // Flagship creative engines (7)
  'refractiveGlass',
  'thinFilm',
  'blindDeboss',
  'turingPrint',
  'altDarkroom',
  'dctSculptor',
  'threadLoom',
] as const;

export const GPU_SHADER_EFFECTS: ReadonlySet<string> = new Set<string>(EFFECT_LIST);

function hslMatrix(p: Record<string, number>): { m: Float32Array; l: number } {
  const s = Math.pow(2, finite(p.saturation, 0));
  const h = (Math.abs(finite(p.hue ?? p.value, 0) + 360) % 360) * (Math.PI / 180);
  const l = finite(p.luminance, 0) * 127;
  const vsu = s * Math.cos(h);
  const vsw = s * Math.sin(h);
  const rr = 0.299 + 0.701 * vsu + 0.167 * vsw;
  const rg = 0.587 - 0.587 * vsu + 0.33 * vsw;
  const rb = 0.114 - 0.114 * vsu - 0.497 * vsw;
  const gr = 0.299 - 0.299 * vsu - 0.328 * vsw;
  const gg = 0.587 + 0.413 * vsu + 0.035 * vsw;
  const gb = 0.114 - 0.114 * vsu + 0.293 * vsw;
  const br = 0.299 - 0.3 * vsu + 1.25 * vsw;
  const bg = 0.587 - 0.586 * vsu - 1.05 * vsw;
  const bb = 0.114 + 0.886 * vsu - 0.2 * vsw;
  return { m: new Float32Array([rr, gr, br, rg, gg, bg, rb, gb, bb]), l };
}

function hueToRgb01(hueDeg: number): [number, number, number] {
  let h = hueDeg % 360;
  if (h < 0) h += 360;
  const hp = h / 60;
  const x = 1 - Math.abs((hp % 2) - 1);
  if (hp < 1) return [1, x, 0];
  if (hp < 2) return [x, 1, 0];
  if (hp < 3) return [0, 1, x];
  if (hp < 4) return [0, x, 1];
  if (hp < 5) return [x, 0, 1];
  return [1, 0, x];
}

function buildJfaPasses(
  width: number,
  height: number,
  cellSize: number,
  seed: number,
  resolvePass: GpuStagePass
): GpuStagePass[] {
  const maxDim = Math.max(2, width, height);
  const steps = Math.ceil(Math.log2(maxDim));
  const passes: GpuStagePass[] = [
    {
      id: 'jfa-init',
      frag: JFA_INIT_FRAG,
      uniforms: { u_cellSize: Math.max(4, cellSize), u_seed: seed },
    },
  ];
  for (let i = steps - 1; i >= 0; i--) {
    passes.push({
      id: `jfa-step-${i}`,
      frag: JFA_STEP_FRAG,
      uniforms: { u_step: Math.pow(2, i) },
    });
  }
  passes.push(resolvePass);
  return passes;
}

const TURING_PALETTE_TABLE: ReadonlyArray<{
  ink: [number, number, number];
  accent: [number, number, number];
  paper: [number, number, number];
}> = TURING_PALETTES.map(p => ({
  ink: rgb255To01(p.ink),
  accent: rgb255To01(p.accent ?? p.ink),
  paper: rgb255To01(p.paper),
}));

const THREAD_PALETTE_TABLE: ReadonlyArray<{
  ink: [number, number, number];
  paper: [number, number, number];
}> = [
  { ink: [0.1, 0.1, 0.12], paper: [0.96, 0.94, 0.9] },
  { ink: [0.08, 0.24, 0.56], paper: [0.95, 0.96, 0.98] },
  { ink: [0.72, 0.11, 0.16], paper: [0.97, 0.95, 0.91] },
  { ink: [0.95, 0.95, 0.93], paper: [0.06, 0.06, 0.08] },
  { ink: [0.88, 0.7, 0.26], paper: [0.07, 0.07, 0.09] },
];

/**
 * Returns true when this exact layer (effectId + settings) can execute on GPU.
 * Hybrid effects (`advancedDithering`, `threadLoom`) return false for modes that
 * require sequential CPU solvers (error diffusion / adaptive palettes / Radon chords).
 */
export function isGpuShaderEffect(
  effectId: string,
  settings: Record<string, number> = {}
): boolean {
  if (!GPU_SHADER_EFFECTS.has(effectId)) return false;
  if (effectId === 'advancedDithering') {
    const algo = Math.max(0, Math.min(7, Math.floor(finite(settings.algorithm, 1))));
    const pal = Math.max(0, Math.min(11, Math.floor(finite(settings.palette, 0))));
    const gpuAlgo = algo === 2 || algo === 5 || algo === 6;
    const gpuPal =
      pal !== 6 && pal !== 7 && Object.prototype.hasOwnProperty.call(DITHER_FIXED_PALETTES, pal);
    return gpuAlgo && gpuPal;
  }
  if (effectId === 'threadLoom') {
    const mode = Math.max(0, Math.min(3, Math.floor(finite(settings.mode, 0))));
    return mode === 2 || mode === 3;
  }
  return true;
}

/**
 * Build a multi-pass WebGL2 shader plan for `effectId`.
 * Returns `null` when the effect/mode should fall back to the CPU pipeline.
 */
export function buildGpuEffectPasses(
  effectId: string,
  settings: Record<string, number> = {},
  context: GpuAtlasContext
): GpuEffectPlan | null {
  if (!isGpuShaderEffect(effectId, settings)) return null;
  const w = Math.max(1, Math.round(context.width));
  const h = Math.max(1, Math.round(context.height));
  const edge = Math.max(w, h);

  switch (effectId) {
    case 'invert':
      return {
        effectId,
        passes: [{ id: 'invert', frag: INVERT_FRAG }],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'sepia':
      return {
        effectId,
        passes: [{ id: 'sepia', frag: SEPIA_FRAG }],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'contrast': {
      const c = finite(settings.contrast ?? settings.value, 0);
      return {
        effectId,
        passes: [
          {
            id: 'contrast',
            frag: CONTRAST_FRAG,
            uniforms: { u_adjust: Math.pow((c + 100) / 100, 2) },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'hue': {
      const { m, l } = hslMatrix(settings);
      return {
        effectId,
        passes: [
          {
            id: 'hue',
            frag: HSL_FRAG,
            uniforms: { u_m: m, u_l: l },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'exposure':
      return {
        effectId,
        passes: [{ id: 'exposure-lut', frag: LUT_FRAG, lut: buildExposureLUT(settings) }],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'brightness':
      return {
        effectId,
        passes: [
          {
            id: 'brightness-lut',
            frag: LUT_FRAG,
            lut: makeExposureLUT(clamp(finite(settings.value, 0), -100, 100) / 100),
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'saturation': {
      const val = clamp(finite(settings.value, 0), -100, 100);
      return {
        effectId,
        passes: [
          { id: 'saturation', frag: SATURATION_FRAG, uniforms: { u_factor: 1 + val / 100 } },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'posterize':
      return {
        effectId,
        passes: [
          {
            id: 'posterize',
            frag: POSTERIZE_FRAG,
            uniforms: {
              u_levels: clamp(finite(settings.levels, 4), 2, 32),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'threshold':
      return {
        effectId,
        passes: [
          {
            id: 'threshold',
            frag: THRESHOLD_FRAG,
            uniforms: {
              u_thresh: clamp(finite(settings.value, 0.5), 0, 1),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'vignette':
      return {
        effectId,
        passes: [
          {
            id: 'vignette',
            frag: VIGNETTE_FRAG,
            uniforms: {
              u_amount: clamp(finite(settings.amount, 0.5), 0, 1),
              u_falloff: clamp(finite(settings.falloff, 0.5), 0.1, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'gradientMap':
      return {
        effectId,
        passes: [
          {
            id: 'gradient-map',
            frag: GRADIENT_MAP_FRAG,
            uniforms: {
              u_shadow: new Float32Array(hexToRgb01(finite(settings.shadowColor, 0x1b1f3a))),
              u_mid: new Float32Array(hexToRgb01(finite(settings.midColor, 0xb9c6d3))),
              u_hi: new Float32Array(hexToRgb01(finite(settings.highlightColor, 0xffd6a5))),
              u_midpoint: clamp(finite(settings.midpoint, 0.5), 0.1, 0.9),
              u_strength: clamp(finite(settings.strength, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'heatmap':
      return {
        effectId,
        passes: [
          {
            id: 'heatmap',
            frag: HEATMAP_FRAG,
            uniforms: { u_type: Math.abs(Math.floor(finite(settings.gradientType, 0))) % 4 },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'unifiedMono':
      return {
        effectId,
        passes: [
          {
            id: 'unified-mono',
            frag: UNIFIED_MONO_FRAG,
            uniforms: {
              u_tone: clamp(Math.floor(finite(settings.tone, 0)), 0, 4),
              u_intensity: clamp(finite(settings.intensity, 100), 0, 100) / 100,
              u_contrast: clamp(finite(settings.contrast, 100), 50, 200) / 100,
              u_brightness: clamp(finite(settings.brightness, 0), -50, 50) / 100,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'colorTemperature': {
      const tempFactor = clamp(finite(settings.temperature, 0), -100, 100) / 200;
      const tintFactor = clamp(finite(settings.tint, 0), -100, 100) / 200;
      return {
        effectId,
        passes: [
          {
            id: 'color-temp',
            frag: COLOR_TEMP_FRAG,
            uniforms: {
              u_gains: new Float32Array([
                (1 + tempFactor) * (1 + tintFactor),
                1 - tintFactor,
                (1 - tempFactor) * (1 + tintFactor),
              ]),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'splitTone': {
      const sSat = clamp(finite(settings.shadowSat, 0), 0, 100) / 100;
      const hSat = clamp(finite(settings.highlightSat, 0), 0, 100) / 100;
      const bal = clamp(finite(settings.balance, 0), -100, 100) / 100;
      const pivot = clamp(0.5 - 0.3 * bal, 0.05, 0.95);
      return {
        effectId,
        passes: [
          {
            id: 'split-tone',
            frag: SPLIT_TONE_FRAG,
            uniforms: {
              u_shadowRgb: new Float32Array(hueToRgb01(finite(settings.shadowHue, 220))),
              u_hiRgb: new Float32Array(hueToRgb01(finite(settings.highlightHue, 45))),
              u_shadowSat: sSat,
              u_hiSat: hSat,
              u_pivot: pivot,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'clarity': {
      const amount = clamp(finite(settings.amount, 0), -100, 100) / 100;
      const radius = clamp(finite(settings.radius, 40), 5, 150);
      const protect =
        clamp(finite(settings.protectTones ?? settings.midtoneFocus, 50), 0, 100) / 100;
      return {
        effectId,
        passes: [
          {
            id: 'clarity',
            frag: CLARITY_FRAG,
            uniforms: {
              u_gain: amount * 1.5,
              u_blurMix: clamp((radius - 5) / 145, 0, 1),
              u_protect: protect,
            },
          },
        ],
        usesAtlas: true,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'risoPrint': {
      const palIdx = clamp(Math.floor(finite(settings.palette, 0)), 0, RISO_PALETTES.length - 1);
      const spec = RISO_PALETTES[palIdx];
      const screen = clamp(Math.floor(finite(settings.screen, 0)), 0, 2);
      const dotSize = clamp(finite(settings.dotSize, 5), 2, 16);
      const misreg = clamp(finite(settings.misregistration, 28), 0, 100);
      const grain = clamp(finite(settings.paperGrain, 32), 0, 100) / 100;
      const contrast = clamp(finite(settings.contrast, 1.15), 0.5, 2.0);
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      const maxShift = (misreg / 100) * edge * 0.011;
      const a1 = ((seed * 1.618 + palIdx * 2.1) % 1) * Math.PI * 2;
      const a2 = ((seed * 2.718 + palIdx * 1.3 + 0.5) % 1) * Math.PI * 2;
      const splitMode = spec.splitMode === 'cmy' ? 2 : spec.splitMode === 'shadow-accent' ? 1 : 0;
      return {
        effectId,
        passes: [
          {
            id: 'riso-km',
            frag: RISO_PRINT_FRAG,
            uniforms: {
              u_paper: new Float32Array(rgb255To01(spec.paper)),
              u_ink0: new Float32Array(rgb255To01(spec.inks[0])),
              u_ink1: new Float32Array(rgb255To01(spec.inks[1] ?? spec.inks[0])),
              u_ink2: new Float32Array(rgb255To01(spec.inks[2] ?? spec.inks[0])),
              u_off1: new Float32Array([
                Math.cos(a1) * maxShift * 0.85,
                Math.sin(a1) * maxShift * 0.85,
              ]),
              u_off2: new Float32Array([Math.cos(a2) * maxShift, Math.sin(a2) * maxShift]),
              u_angles: new Float32Array([
                spec.angles[0] ?? 15,
                spec.angles[1] ?? 75,
                spec.angles[2] ?? 45,
              ]),
              u_inkCount: spec.inks.length,
              u_splitMode: splitMode,
              u_screen: screen,
              u_dotSize: dotSize,
              u_paperGrain: grain,
              u_contrast: contrast,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: true,
        usesBlueNoise: true,
      };
    }

    case 'engraving': {
      const mode = clamp(Math.floor(finite(settings.mode, 1)), 0, 2);
      const palIdx = clamp(
        Math.floor(finite(settings.palette, 0)),
        0,
        ENGRAVING_PALETTES.length - 1
      );
      const pal = ENGRAVING_PALETTES[palIdx];
      return {
        effectId,
        passes: [
          {
            id: 'engraving',
            frag: ENGRAVING_FRAG,
            uniforms: {
              u_ink: new Float32Array(rgb255To01(pal.ink)),
              u_paper: new Float32Array(rgb255To01(pal.paper)),
              u_mode: mode,
              u_density: clamp(finite(settings.density, 72), 20, 160),
              u_angle: clamp(finite(settings.angle, 22), -90, 90),
              u_contrast: clamp(finite(settings.contrast, 1.25), 0.5, 2.2),
              u_paperGrain: clamp(finite(settings.paperGrain, 22), 0, 100) / 100,
            },
          },
        ],
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: true,
      };
    }

    case 'oilPainting':
      return {
        effectId,
        passes: [
          {
            id: 'oil-kuwahara',
            frag: OIL_PAINTING_FRAG,
            uniforms: {
              u_radius: clamp(finite(settings.radius, 4), 1, 10),
              u_intensity: clamp(finite(settings.intensity, 1.0), 0.1, 2.0),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: true,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'watercolor':
      return {
        effectId,
        passes: [
          {
            id: 'watercolor',
            frag: WATERCOLOR_FRAG,
            uniforms: {
              u_intensity: clamp(finite(settings.intensity, 0.7), 0, 1),
              u_edges: clamp(finite(settings.edges, 0.35), 0, 1),
              u_texture: clamp(finite(settings.texture, 0.25), 0, 1),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: false,
      };

    case 'voronoi': {
      const numPoints = clamp(Math.floor(finite(settings.numPoints, 100)), 3, 1000);
      const cellSize = Math.max(8, Math.sqrt((w * h) / numPoints));
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      const showLines = Math.floor(finite(settings.showLines, 0)) === 1 ? 1 : 0;
      return {
        effectId,
        passes: buildJfaPasses(w, h, cellSize, seed, {
          id: 'voronoi-resolve',
          frag: VORONOI_RESOLVE_FRAG,
          uniforms: { u_showLines: showLines },
        }),
        usesAtlas: true,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'stainedGlass': {
      const cellSize = clamp(finite(settings.cellSize, 18), 4, 64);
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      return {
        effectId,
        passes: buildJfaPasses(w, h, cellSize, seed, {
          id: 'stained-glass-resolve',
          frag: STAINED_GLASS_RESOLVE_FRAG,
          uniforms: {
            u_borderThickness: clamp(finite(settings.borderThickness, 2), 0, 8),
            u_borderDarkness: clamp(finite(settings.borderDarkness, 0.85), 0, 1),
            u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
          },
        }),
        usesAtlas: true,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'linocut':
      return {
        effectId,
        passes: [
          {
            id: 'linocut',
            frag: LINOCUT_FRAG,
            uniforms: {
              u_ink: new Float32Array(hexToRgb01(finite(settings.inkColor, 0x172523))),
              u_paper: new Float32Array(hexToRgb01(finite(settings.paperColor, 0xf7eace))),
              u_density: clamp(finite(settings.density, 96), 24, 200),
              u_angle: clamp(finite(settings.angle, 27), -90, 90),
              u_flow: clamp(finite(settings.flow, 53), 0, 100),
              u_carving: clamp(finite(settings.carving, 50), 0, 100),
            },
          },
        ],
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: false,
      };

    case 'overprint': {
      const key = hexToRgb01(finite(settings.inkColor, 0x132856));
      const acc = hexToRgb01(finite(settings.accentColor, 0xff532c));
      const paper = hexToRgb01(finite(settings.paperColor, 0xfff2d1));
      const sep = clamp(finite(settings.separation, 55), 0, 100);
      const reg = clamp(finite(settings.registration, 14), -100, 100);
      return {
        effectId,
        passes: [
          {
            id: 'overprint',
            frag: OVERPRINT_FRAG,
            uniforms: {
              u_keyAbs: new Float32Array([1 - key[0], 1 - key[1], 1 - key[2]]),
              u_accentAbs: new Float32Array([1 - acc[0], 1 - acc[1], 1 - acc[2]]),
              u_paper: new Float32Array(paper),
              u_split: 0.63 - sep * 0.004,
              u_shiftPx: (reg * edge) / 6000,
              u_grain: clamp(finite(settings.grain, 24), 0, 100) / 100,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: true,
        usesBlueNoise: false,
      };
    }

    case 'advancedDithering': {
      const algo = clamp(Math.floor(finite(settings.algorithm, 2)), 0, 7);
      const palId = clamp(Math.floor(finite(settings.palette, 0)), 0, 5);
      const pal = DITHER_FIXED_PALETTES[palId] ?? DITHER_FIXED_PALETTES[0];
      const flat = new Float32Array(16 * 3);
      for (let i = 0; i < Math.min(16, pal.length); i++) {
        flat[i * 3] = pal[i][0] / 255;
        flat[i * 3 + 1] = pal[i][1] / 255;
        flat[i * 3 + 2] = pal[i][2] / 255;
      }
      const mono = palId === 0 ? 1 : 0;
      return {
        effectId,
        passes: [
          {
            id: 'dither',
            frag: DITHER_FRAG,
            uniforms: {
              u_algorithm: algo,
              u_paletteCount: Math.min(16, pal.length),
              u_palette: flat,
              u_pixelSize: clamp(Math.floor(finite(settings.pixelSize, 1)), 1, 8),
              u_patternScale: clamp(Math.floor(finite(settings.patternScale, 2)), 1, 8),
              u_bias: 0.5 - clamp(finite(settings.threshold, 0.5), 0, 1),
              u_contrast: clamp(finite(settings.contrast, 1), 0, 2),
              u_spread: mono || palId === 2 ? 1.0 : 128 / 255,
              u_mono: mono,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: true,
      };
    }

    case 'unifiedPattern':
      return {
        effectId,
        passes: [
          {
            id: 'unified-pattern',
            frag: UNIFIED_PATTERN_FRAG,
            uniforms: {
              u_pattern: clamp(Math.floor(finite(settings.pattern, 0)), 0, 3),
              u_size: clamp(finite(settings.size, 8), 2, 100),
              u_density: clamp(finite(settings.density, 50), 10, 100) / 100,
              u_angle: finite(settings.angle, 45),
              u_colorMode: Math.floor(finite(settings.colorMode, 0)) === 1 ? 1 : 0,
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: true,
      };

    case 'refractiveGlass':
      return {
        effectId,
        passes: [
          {
            id: 'refractive-glass',
            frag: REFRACTIVE_GLASS_FRAG,
            uniforms: {
              u_mode: clamp(Math.floor(finite(settings.mode, 0)), 0, 4),
              u_pitch: clamp(finite(settings.pitch, 24), 6, 80),
              u_refraction: clamp(finite(settings.refraction, 55), 0, 100),
              u_dispersion: clamp(finite(settings.dispersion, 42), 0, 100),
              u_angle: clamp(finite(settings.angle, 0), -90, 90),
              u_frost: clamp(finite(settings.frost, 12), 0, 100) / 100,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'thinFilm':
      return {
        effectId,
        passes: [
          {
            id: 'thin-film',
            frag: THIN_FILM_FRAG,
            uniforms: {
              u_mode: clamp(Math.floor(finite(settings.mode, 0)), 0, 4),
              u_thickness: clamp(finite(settings.thickness, 380), 100, 900),
              u_relief: clamp(finite(settings.relief, 55), 0, 100) / 100,
              u_iridescence: clamp(finite(settings.iridescence, 78), 0, 100) / 100,
              u_metallic: clamp(finite(settings.metallic, 60), 0, 100) / 100,
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: true,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'blindDeboss':
      return {
        effectId,
        passes: [
          {
            id: 'blind-deboss',
            frag: BLIND_DEBOSS_FRAG,
            uniforms: {
              u_material: clamp(Math.floor(finite(settings.material, 0)), 0, 4),
              u_depth: clamp(finite(settings.depth, 65), 0, 100) / 100,
              u_lightAngle: finite(settings.lightAngle, 38),
              u_elevation: clamp(finite(settings.elevation, 42), 10, 85),
              u_detail: clamp(finite(settings.detail, 60), 0, 100) / 100,
              u_paperTooth: clamp(finite(settings.paperTooth, 40), 0, 100) / 100,
            },
          },
        ],
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: false,
      };

    case 'turingPrint': {
      const style = clamp(Math.floor(finite(settings.style, 0)), 0, 4);
      const palIdx = clamp(Math.floor(finite(settings.palette, 0)), 0, 5);
      const pal = TURING_PALETTE_TABLE[palIdx];
      const scale = clamp(Math.floor(finite(settings.scale, 2)), 1, 6);
      const iterations = clamp(Math.floor(finite(settings.iterations, 90)), 20, 240);
      const influence = clamp(finite(settings.influence, 70), 0, 100) / 100;
      const seed = clamp(Math.floor(finite(settings.seed, 42)), 1, 999);
      const presets: ReadonlyArray<[number, number]> = [
        [0.037, 0.06], // Coral Labyrinth
        [0.055, 0.062], // Fingerprint
        [0.025, 0.06], // Mitosis Dots
        [0.042, 0.059], // Botanical Veins
        [0.03, 0.057], // Woodcut Bio
      ];
      const [feed, kill] = presets[style];
      // Smoothly scale Turing grid (~96..360px long edge) with `scale` and run 6..18 activator-inhibitor steps.
      const targetLongEdge = Math.max(96, Math.min(360, Math.round(420 / (scale * 0.55 + 0.6))));
      const pdeScale = Math.max(0.08, Math.min(0.85, targetLongEdge / Math.max(1, edge)));
      const pdeSteps = Math.min(18, Math.max(6, Math.round(iterations / 8)));
      const passes: GpuStagePass[] = [
        {
          id: 'turing-init',
          frag: TURING_INIT_FRAG,
          uniforms: { u_seed: seed, u_influence: influence },
          scale: pdeScale,
        },
      ];
      for (let i = 0; i < pdeSteps; i++) {
        passes.push({
          id: `turing-step-${i}`,
          frag: TURING_STEP_FRAG,
          uniforms: { u_feed: feed, u_kill: kill, u_influence: influence },
          scale: pdeScale,
        });
      }
      passes.push({
        id: 'turing-resolve',
        frag: TURING_RESOLVE_FRAG,
        uniforms: {
          u_ink: new Float32Array(pal.ink),
          u_accent: new Float32Array(pal.accent),
          u_paper: new Float32Array(pal.paper),
          u_usePhotoInk: palIdx === 5 ? 1 : 0,
          u_influence: influence,
        },
      });
      return {
        effectId,
        passes,
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: false,
      };
    }

    case 'altDarkroom':
      return {
        effectId,
        passes: [
          {
            id: 'alt-darkroom',
            frag: ALT_DARKROOM_FRAG,
            uniforms: {
              u_process: clamp(Math.floor(finite(settings.process, 0)), 0, 4),
              u_exposure: clamp(finite(settings.exposure, 0), -50, 50),
              u_contrast: clamp(finite(settings.contrast, 1.2), 0.5, 2.2),
              u_border: clamp(finite(settings.border, 35), 0, 100) / 100,
              u_grain: clamp(finite(settings.grain, 30), 0, 100) / 100,
              u_seed: clamp(Math.floor(finite(settings.seed, 42)), 1, 999),
            },
          },
        ],
        usesAtlas: true,
        usesFiber: true,
        usesBlueNoise: false,
      };

    case 'dctSculptor': {
      const blockScaleIdx = clamp(Math.round(finite(settings.blockScale, 1)), 0, 2);
      const scaleFactor = blockScaleIdx === 0 ? 1.0 : blockScaleIdx === 2 ? 4.0 : 2.0;
      return {
        effectId,
        passes: [
          {
            id: 'dct-sculptor',
            frag: DCT_SCULPTOR_FRAG,
            uniforms: {
              u_mode: clamp(Math.floor(finite(settings.mode, 0)), 0, 4),
              u_strength: clamp(finite(settings.strength, 62), 0, 100) / 100,
              u_freqCutoff: clamp(finite(settings.freqCutoff, 6), 1, 14),
              u_chromaCrush: clamp(finite(settings.chromaCrush, 45), 0, 100) / 100,
              u_ringing: clamp(finite(settings.ringing, 35), 0, 100) / 100,
              u_blockScale: scaleFactor,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'threadLoom': {
      const mode = Math.floor(finite(settings.mode, 0));
      const palIdx = clamp(Math.floor(finite(settings.palette, 0)), 0, 4);
      const pal = THREAD_PALETTE_TABLE[palIdx];
      return {
        effectId,
        passes: [
          {
            id: 'thread-moire',
            frag: THREAD_MOIRE_FRAG,
            uniforms: {
              u_mode: mode,
              u_ink: new Float32Array(pal.ink),
              u_paper: new Float32Array(pal.paper),
              u_freq: 18 + clamp(finite(settings.threads, 900), 200, 2200) * 0.04,
              u_weight: clamp(finite(settings.weight, 42), 10, 100) / 50,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    default:
      return null;
  }
}

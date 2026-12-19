import type { BlendMode, Tone } from '../../effects/blend';

export interface GpuAtlasContext {
  width: number;
  height: number;
}

export type GpuUniformValue = number | Float32Array | Int32Array | number[];

export interface GpuStagePass {
  id: string;
  frag: string;
  uniforms?: Record<string, GpuUniformValue>;
  lut?: Uint8ClampedArray;
  setUniforms?: (gl: WebGL2RenderingContext, program: WebGLProgram) => void;
  useLayerInput?: boolean;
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

export const QUAD_VERT_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

export const HEADER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_resolution;
out vec4 outColor;
`;

export const GLSL_COLOR_UTILS = `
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
vec3 oklabToSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  vec3 lin = vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
  return linearToSrgb(lin);
}
vec3 hslToRgb(float h, float s, float l) {
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}
`;

export const GLSL_KM_SPECTRAL = `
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

export const COPY_FRAG = `${HEADER}
void main() {
  outColor = texture(u_tex, v_uv);
}`;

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

export const ATLAS_LUMA_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
void main() {
  vec4 s = texture(u_tex, v_uv);
  float linY = luma709(srgbToLinear(s.rgb));
  float gamY = luma601(s.rgb);
  outColor = vec4(linY, gamY, s.a, 1.0);
}`;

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

export function hexToRgb01(hex: number): [number, number, number] {
  const h = Math.max(0, Math.min(0xffffff, Math.round(hex)));
  return [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
}

export function hexToRgb255(hex: number): [number, number, number] {
  const h = Math.max(0, Math.min(0xffffff, Math.round(hex)));
  return [(h >> 16) & 255, (h >> 8) & 255, h & 255];
}

export function rgb255To01(rgb: readonly [number, number, number]): [number, number, number] {
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
}

export function colorFrag(body: string, uniforms = ''): string {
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

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

import { finite, mulberry32 } from '../../effects/color-space';
import { DITHER_FIXED_PALETTES } from '../../effects/dithering';
import { ENGRAVING_PALETTES } from '../../effects/engraving';
import { RISO_PALETTES } from '../../effects/risograph';
import {
  GLSL_COLOR_UTILS,
  GLSL_KM_SPECTRAL,
  HEADER,
  clamp,
  hexToRgb01,
  rgb255To01,
  type GpuAtlasContext,
  type GpuEffectPlan,
} from './common';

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
uniform int u_pattern;
uniform float u_size;
uniform float u_density;
uniform float u_angle;
uniform int u_colorMode;
uniform float u_opacity;
float bayer4Value(int x, int y) {
  int idx = (y & 3) * 4 + (x & 3);
  int m[16] = int[16](
     0,  8,  2, 10,
    12,  4, 14,  6,
     3, 11,  1,  9,
    15,  7, 13,  5
  );
  return (float(m[idx]) + 0.5) / 16.0;
}
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = floor(v_uv * u_resolution);
  float sz = max(2.0, u_size);
  float rad = radians(u_angle);
  float cs = cos(rad), sn = sin(rad);
  float rx = px.x * cs + px.y * sn;
  float ry = -px.x * sn + px.y * cs;
  float brightness = luma601(src.rgb);
  float darkness = (1.0 - brightness) * u_density;
  bool draw = false;
  if (u_pattern == 0) {
    vec2 cell = floor(vec2(rx, ry) / sz);
    vec2 center = (cell + 0.5) * sz;
    float dist = length(vec2(rx, ry) - center);
    float maxRadius = (sz * 0.5) * darkness;
    draw = dist < maxRadius;
  } else if (u_pattern == 1) {
    float sx = rx / sz - floor(rx / sz);
    float sy = ry / sz - floor(ry / sz);
    draw = (sx + sy) < (2.0 - brightness * 2.0) * u_density;
  } else if (u_pattern == 2) {
    int dx = int(floor((rx * 4.0) / sz));
    int dy = int(floor((ry * 4.0) / sz));
    draw = darkness > bayer4Value(dx, dy);
  } else {
    float rv = sin(px.x * 12.9898 + px.y * 78.233) * 43758.5453;
    float r = rv - floor(rv);
    draw = r < darkness;
  }
  vec3 outRgb;
  if (draw) {
    outRgb = u_colorMode == 0 ? vec3(0.0) : src.rgb * 0.2;
  } else {
    outRgb = u_colorMode == 0 ? vec3(1.0) : src.rgb;
  }
  outColor = vec4(clamp(mix(src.rgb, outRgb, u_opacity), 0.0, 1.0), src.a);
}`;

const UNIFIED_PRINT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_intensity;
uniform float u_colorCount;
uniform float u_dotSize;
uniform float u_paperTexture;
uniform float u_inkBleed;
uniform float u_opacity;
uniform float u_seed;
uniform vec2 u_regOff;

vec3 risoColor(int idx) {
  if (idx == 0) return vec3(255.0, 72.0, 95.0) / 255.0;
  if (idx == 1) return vec3(0.0, 120.0, 191.0) / 255.0;
  if (idx == 2) return vec3(255.0, 195.0, 0.0) / 255.0;
  return vec3(0.0, 168.0, 142.0) / 255.0;
}

vec3 risoPixel(vec2 px, vec3 c, int count) {
  vec3 best = risoColor(0);
  float bestD = 1e9;
  for (int i = 0; i < 4; i++) {
    if (i >= count) break;
    vec3 col = risoColor(i);
    vec3 diff = c - col;
    float d = dot(diff, diff);
    if (d < bestD) { bestD = d; best = col; }
  }
  float brightness = luma601(c);
  float ds = max(2.0, u_dotSize);
  float thresh = (mod(px.x, ds) / ds + mod(px.y, ds) / ds) * 0.5;
  return brightness > thresh ? best : vec3(245.0, 242.0, 235.0) / 255.0;
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = floor(v_uv * u_resolution);
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  int count = clamp(int(u_colorCount + 0.5), 2, 4);
  vec3 res = src.rgb;

  if (u_mode == 0) {
    res = risoPixel(px, src.rgb, count);
    if (length(u_regOff) > 0.01) {
      vec2 regPx = clamp(px + u_regOff, vec2(0.0), u_resolution - 1.0);
      vec3 regSrc = texture(u_tex, (regPx + 0.5) * inv).rgb;
      vec3 regRiso = risoPixel(regPx, regSrc, count);
      res.r = mix(res.r, regRiso.r, u_intensity * 0.3);
    }
    if (u_inkBleed > 0.01) {
      vec3 acc = res;
      float bleed = u_inkBleed * 0.1;
      for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
          if (dx == 0 && dy == 0) continue;
          vec2 np = clamp(px + vec2(float(dx), float(dy)), vec2(0.0), u_resolution - 1.0);
          vec3 nCol = risoPixel(np, texture(u_tex, (np + 0.5) * inv).rgb, count);
          if (nCol.r + nCol.g + nCol.b < 600.0 / 255.0) {
            acc = mix(acc, nCol, bleed);
          }
        }
      }
      res = acc;
    }
  } else if (u_mode == 1) {
    vec3 cmy = 1.0 - src.rgb;
    float k = min(cmy.r, min(cmy.g, cmy.b));
    float vals[4];
    vals[0] = cmy.r - k;
    vals[1] = cmy.g - k;
    vals[2] = cmy.b - k;
    vals[3] = k;
    float angs[4];
    angs[0] = 15.0; angs[1] = 75.0; angs[2] = 0.0; angs[3] = 45.0;
    vec3 inks[4];
    inks[0] = vec3(0.0, 174.0, 239.0) / 255.0;
    inks[1] = vec3(236.0, 0.0, 140.0) / 255.0;
    inks[2] = vec3(255.0, 242.0, 0.0) / 255.0;
    inks[3] = vec3(35.0, 31.0, 32.0) / 255.0;
    vec3 finalCol = vec3(1.0);
    float ds = max(2.0, u_dotSize);
    for (int ch = 0; ch < 4; ch++) {
      float rad = radians(angs[ch]);
      float cs = cos(rad), sn = sin(rad);
      vec2 rot = vec2(px.x * cs + px.y * sn, -px.x * sn + px.y * cs);
      float thresh = (sin((rot.x / ds) * 3.14159265) * 0.5 + 0.5) * (sin((rot.y / ds) * 3.14159265) * 0.5 + 0.5);
      if (vals[ch] > thresh) {
        finalCol = mix(finalCol, inks[ch], vals[ch] * 0.3);
      }
    }
    vec3 paper = vec3(255.0 - u_paperTexture * 10.0, 252.0 - u_paperTexture * 8.0, 240.0 - u_paperTexture * 20.0) / 255.0;
    res = mix(src.rgb, min(finalCol, paper), u_intensity);
  } else if (u_mode == 2) {
    float lum = luma601(src.rgb);
    float tl = luma601(texture(u_tex, clamp(v_uv - inv, 0.0, 1.0)).rgb);
    float br = luma601(texture(u_tex, clamp(v_uv + inv, 0.0, 1.0)).rgb);
    float edge = abs(lum - tl) + abs(lum - br);
    float lineThresh = (u_dotSize * 10.0) / 255.0;
    float cov = lum < 0.5 ? 1.0 : (edge > lineThresh ? 0.8 : 0.0);
    float grain = sin((px.x + px.y * 0.5) * 0.1) * 0.1 + 0.9;
    vec3 ink = (vec3(25.0, 20.0, 15.0) / 255.0) * grain;
    vec3 paper = vec3(245.0, 240.0, 230.0) / 255.0;
    res = mix(src.rgb, mix(paper, ink, cov), u_intensity);
  } else if (u_mode == 3) {
    vec3 best = vec3(250.0, 248.0, 245.0) / 255.0;
    vec3 diff0 = src.rgb - best;
    float bestD = dot(diff0, diff0);
    for (int i = 0; i < 4; i++) {
      if (i >= count) break;
      vec3 col = risoColor(i);
      vec3 diff = src.rgb - col;
      float d = dot(diff, diff);
      if (d < bestD) { bestD = d; best = col; }
    }
    res = mix(src.rgb, best, u_intensity);
  } else {
    float lum = luma601(src.rgb);
    float tl = luma601(texture(u_tex, clamp(v_uv - inv, 0.0, 1.0)).rgb);
    float br = luma601(texture(u_tex, clamp(v_uv + inv, 0.0, 1.0)).rgb);
    float emboss = (br - tl) * 0.5;
    vec3 ink = vec3(20.0, 18.0, 25.0) / 255.0;
    vec3 paper = vec3(252.0, 250.0, 245.0) / 255.0;
    vec3 base = mix(paper, ink, 1.0 - lum);
    vec3 finalCol = clamp(base + vec3(emboss * 0.3), 0.0, 1.0);
    res = mix(src.rgb, finalCol, u_intensity);
  }

  if (u_paperTexture > 0.01) {
    float n = (hash12(px + vec2(u_seed * 1.73, u_seed * 3.19)) - 0.5) * u_paperTexture * (30.0 / 255.0);
    res = clamp(res + vec3(n), 0.0, 1.0);
  }

  outColor = vec4(clamp(mix(src.rgb, res, u_opacity), 0.0, 1.0), src.a);
}`;

const HALFTONE_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_dotSize;
uniform float u_spacing;
uniform float u_cos;
uniform float u_sin;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = floor(v_uv * u_resolution);
  float u = floor((px.x * u_cos - px.y * u_sin) / u_spacing + 0.5) * u_spacing;
  float v = floor((px.x * u_sin + px.y * u_cos) / u_spacing + 0.5) * u_spacing;
  vec2 center = vec2(u * u_cos + v * u_sin, v * u_cos - u * u_sin);
  vec2 sampUv = clamp((floor(center + 0.5) + 0.5) / max(vec2(1.0), u_resolution), 0.0, 1.0);
  vec4 cell = texture(u_tex, sampUv);
  float light = luma601(cell.rgb);
  float radius = (1.0 - light) * u_dotSize;
  float dist = distance(px, center);
  float ink = (radius > 0.8 && cell.a > 0.001) ? clamp(radius + 0.5 - dist, 0.0, 1.0) : 0.0;
  vec3 paper = vec3(250.0, 248.0, 245.0) / 255.0;
  vec3 inkCol = vec3(10.0, 10.0, 18.0) / 255.0;
  vec3 outRgb = mix(src.rgb, mix(paper, inkCol, ink), u_opacity);
  outColor = vec4(clamp(outRgb, 0.0, 1.0), src.a);
}`;

const CUTOUT_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_levels;
uniform float u_edgeStrength;
uniform float u_blurRadius;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 soft = src.rgb;
  if (u_blurRadius > 0.1) {
    vec3 sum = vec3(0.0);
    float wSum = 0.0;
    float stepR = u_blurRadius * 0.5;
    for (int dy = -2; dy <= 2; dy++) {
      for (int dx = -2; dx <= 2; dx++) {
        float w = exp(-0.35 * float(dx * dx + dy * dy));
        vec2 suv = clamp(v_uv + vec2(float(dx), float(dy)) * stepR * inv, 0.0, 1.0);
        sum += texture(u_tex, suv).rgb * w;
        wSum += w;
      }
    }
    soft = sum / max(1e-5, wSum);
  }
  float stepN = max(1.0, u_levels - 1.0);
  vec3 quant = floor(soft * stepN + 0.5) / stepN;
  if (u_edgeStrength > 0.001) {
    float a00 = luma601(texture(u_tex, clamp(v_uv + vec2(-inv.x, -inv.y), 0.0, 1.0)).rgb);
    float a01 = luma601(texture(u_tex, clamp(v_uv + vec2(0.0, -inv.y), 0.0, 1.0)).rgb);
    float a02 = luma601(texture(u_tex, clamp(v_uv + vec2(inv.x, -inv.y), 0.0, 1.0)).rgb);
    float a10 = luma601(texture(u_tex, clamp(v_uv + vec2(-inv.x, 0.0), 0.0, 1.0)).rgb);
    float a12 = luma601(texture(u_tex, clamp(v_uv + vec2(inv.x, 0.0), 0.0, 1.0)).rgb);
    float a20 = luma601(texture(u_tex, clamp(v_uv + vec2(-inv.x, inv.y), 0.0, 1.0)).rgb);
    float a21 = luma601(texture(u_tex, clamp(v_uv + vec2(0.0, inv.y), 0.0, 1.0)).rgb);
    float a22 = luma601(texture(u_tex, clamp(v_uv + vec2(inv.x, inv.y), 0.0, 1.0)).rgb);
    float gx = -a00 - 2.0 * a10 - a20 + a02 + 2.0 * a12 + a22;
    float gy = -a00 - 2.0 * a01 - a02 + a20 + 2.0 * a21 + a22;
    float edge = clamp((abs(gx) + abs(gy)) / 8.0, 0.0, 1.0);
    quant *= (1.0 - edge * u_edgeStrength * 0.9);
  }
  outColor = vec4(clamp(mix(src.rgb, quant, u_opacity), 0.0, 1.0), src.a);
}`;

export const PRINT_EFFECT_IDS = [
  'risoPrint',
  'engraving',
  'linocut',
  'overprint',
  'advancedDithering',
  'unifiedPattern',
  'unifiedPrint',
  'halftone',
  'cutout',
] as const;

export function isPrintGpuEffect(effectId: string, settings: Record<string, number> = {}): boolean {
  if (effectId === 'advancedDithering') {
    const algo = Math.max(0, Math.min(7, Math.floor(finite(settings.algorithm, 1))));
    const pal = Math.max(0, Math.min(11, Math.floor(finite(settings.palette, 0))));
    const gpuAlgo = algo === 2 || algo === 5 || algo === 6;
    const gpuPal =
      pal !== 6 && pal !== 7 && Object.prototype.hasOwnProperty.call(DITHER_FIXED_PALETTES, pal);
    return gpuAlgo && gpuPal;
  }
  return true;
}

export function buildPrintEffectPlan(
  effectId: string,
  settings: Record<string, number>,
  context: GpuAtlasContext
): GpuEffectPlan | null {
  const w = Math.max(1, Math.round(context.width));
  const h = Math.max(1, Math.round(context.height));
  const edge = Math.max(w, h);

  switch (effectId) {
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
      if (!isPrintGpuEffect(effectId, settings)) return null;
      const algo = clamp(Math.floor(finite(settings.algorithm, 2)), 0, 7);
      const palId = clamp(Math.floor(finite(settings.palette, 0)), 0, 11);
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
        usesBlueNoise: false,
      };

    case 'unifiedPrint': {
      const preset = clamp(Math.floor(finite(settings.preset, 0)), 0, 4);
      const intensity = clamp(finite(settings.intensity, 70), 0, 100) / 100;
      const colorCount = clamp(Math.floor(finite(settings.colorCount, 2)), 2, 4);
      const dotSize = clamp(finite(settings.dotSize, 6), 2, 20);
      const registration = clamp(finite(settings.registration, 3), 0, 10);
      const paperTexture = clamp(finite(settings.paperTexture, 50), 0, 100) / 100;
      const inkBleed = clamp(finite(settings.inkBleed, 30), 0, 100) / 100;
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      const rng = mulberry32(seed >>> 0);
      const regX = registration > 0 ? Math.floor(registration * (rng() - 0.5) * 2) : 0;
      const regY = registration > 0 ? Math.floor(registration * (rng() - 0.5) * 2) : 0;
      return {
        effectId,
        passes: [
          {
            id: 'unified-print',
            frag: UNIFIED_PRINT_FRAG,
            uniforms: {
              u_mode: preset,
              u_intensity: intensity,
              u_colorCount: colorCount,
              u_dotSize: dotSize,
              u_paperTexture: paperTexture,
              u_inkBleed: inkBleed,
              u_opacity: opacity,
              u_seed: seed,
              u_regOff: new Float32Array([regX, regY]),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'halftone': {
      const dotSize = Math.max(1, 2 * finite(settings.dotSize, 5));
      const spacing = Math.max(1, Math.floor(4 + ((finite(settings.spacing, 8) - 1) * 26) / 14));
      const angleRad = (finite(settings.angle, 45) * Math.PI) / 180;
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      return {
        effectId,
        passes: [
          {
            id: 'halftone',
            frag: HALFTONE_FRAG,
            uniforms: {
              u_dotSize: dotSize,
              u_spacing: spacing,
              u_cos: Math.cos(angleRad),
              u_sin: Math.sin(angleRad),
              u_opacity: opacity,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'cutout': {
      const levels = clamp(Math.floor(finite(settings.levels, 6)), 2, 32);
      const edgeStrength = clamp(finite(settings.edgeStrength, 0.6), 0, 1);
      const soften = clamp(finite(settings.soften, 0.2), 0, 1);
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      return {
        effectId,
        passes: [
          {
            id: 'cutout',
            frag: CUTOUT_FRAG,
            uniforms: {
              u_levels: levels,
              u_edgeStrength: edgeStrength,
              u_blurRadius: Math.round(soften * 6),
              u_opacity: opacity,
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

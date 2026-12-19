import { finite } from '../../effects/color-space';
import {
  GLSL_COLOR_UTILS,
  HEADER,
  clamp,
  type GpuAtlasContext,
  type GpuEffectPlan,
} from './common';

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
    float drawWave = sin(r.y * 1.15) * 0.022 + sin(r.y * 2.7 + r.x * 0.4) * 0.008;
    float f = (fract(r.x + drawWave) - 0.5) * 2.0;
    float theta = asin(clamp(f * 0.92, -0.98, 0.98));
    n = vec2(sin(theta * 1.15), cos(r.y * 1.15) * 0.04);
    rim = smoothstep(0.72, 0.98, abs(f));
  } else if (mode == 1) {
    float f = (fract(r.x) - 0.5) * 2.0;
    float absF = abs(f);
    float theta = asin(clamp(f * 0.96, -0.99, 0.99));
    float seamSpike = sign(f) * smoothstep(0.84, 1.0, absF) * 0.35;
    n = vec2(sin(theta * 1.35) + seamSpike, 0.0);
    rim = smoothstep(0.78, 0.99, absF);
  } else if (mode == 2) {
    n = vec2(
      cos(r.x * 6.2831853 + sin(r.y * 2.1) * 1.3) * 0.7,
      sin(r.y * 4.2 + cos(r.x * 2.7) * 1.1) * 0.5
    );
    rim = smoothstep(0.65, 0.98, length(n)) * 0.35;
  } else if (mode == 3) {
    vec2 f = fract(r) - 0.5;
    n = sin(f * 6.2831853) * 0.85;
    rim = smoothstep(0.36, 0.49, max(abs(f.x), abs(f.y)));
  } else {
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
  float opd = clamp(opdNm, 0.0, 6400.0);
  vec3 c1 = 0.5 + 0.5 * cos(6.2831853 * opd / vec3(630.0, 540.0, 460.0));
  vec3 c2 = 0.5 + 0.5 * cos(6.2831853 * opd / vec3(595.0, 510.0, 435.0));
  vec3 rgb = mix(c1, c2, 0.35);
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
  if (u_mode == 3) local = floor(local / 45.0) * 45.0;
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

const PRO_MIST_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_intensity;
uniform float u_sigmaTight;
uniform float u_sigmaWide;
uniform float u_retention;
uniform float u_thresh;
uniform float u_knee;

vec3 sampleHighlightLin(vec2 uv) {
  vec3 lin = srgbToLinear(texture(u_tex, clamp(uv, 0.0, 1.0)).rgb);
  float y = luma709(lin);
  float m = smoothstep(u_thresh, u_thresh + u_knee, y);
  return lin * m;
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_intensity <= 0.0001) { outColor = src; return; }
  vec3 base = srgbToLinear(src.rgb);
  float baseY = luma709(base);
  float lit = smoothstep(0.0, max(1e-4, u_thresh), baseY);
  float gate = lit + (1.0 - u_retention) * (1.0 - lit);
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);

  vec3 tightSum = sampleHighlightLin(v_uv);
  float tightW = 1.0;
  for (int i = 0; i < 16; i++) {
    float t = (float(i) + 0.5) / 16.0;
    float rNorm = sqrt(t);
    float ang = float(i) * 2.39996323;
    float w = exp(-0.5 * rNorm * rNorm * 4.84);
    vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * 2.2 * u_sigmaTight) * inv;
    tightSum += sampleHighlightLin(v_uv + off) * w;
    tightW += w;
  }
  vec3 tight = tightSum / tightW;

  vec3 wideSum = sampleHighlightLin(v_uv);
  float wideW = 1.0;
  for (int i = 0; i < 24; i++) {
    float t = (float(i) + 0.5) / 24.0;
    float rNorm = sqrt(t);
    float ang = float(i) * 2.39996323 + 0.5;
    float w = exp(-0.5 * rNorm * rNorm * 4.84);
    vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * 2.2 * u_sigmaWide) * inv;
    wideSum += sampleHighlightLin(v_uv + off) * w;
    wideW += w;
  }
  vec3 wide = wideSum / wideW;

  vec3 glow = clamp(u_intensity * (0.6 * tight + 1.0 * wide * gate), 0.0, 1.0);
  vec3 outLin = 1.0 - (1.0 - base) * (1.0 - glow);
  outColor = vec4(linearToSrgb(outLin), src.a);
}`;

const NOISE_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_amount;
uniform float u_opacity;
uniform float u_seed;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_amount <= 0.0 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = floor(v_uv * u_resolution);
  float nr = 0.5 - hash12(px + vec2(u_seed * 1.37, 0.0));
  float ng = 0.5 - hash12(px + vec2(u_seed * 2.91, 17.3));
  float nb = 0.5 - hash12(px + vec2(u_seed * 4.13, 31.7));
  vec3 noisy = clamp(src.rgb + vec3(nr, ng, nb) * u_amount, 0.0, 1.0);
  outColor = vec4(mix(src.rgb, noisy, u_opacity), src.a);
}`;

const BLOOM_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_strength;
uniform float u_radius;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0 || u_strength <= 0.0) { outColor = src; return; }
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 sum = srgbToLinear(src.rgb);
  float wSum = 1.0;
  for (int i = 0; i < 32; i++) {
    float t = (float(i) + 0.5) / 32.0;
    float rNorm = sqrt(t);
    float ang = float(i) * 2.39996323;
    float w = exp(-2.2 * rNorm * rNorm);
    vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * u_radius) * inv;
    sum += srgbToLinear(texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb) * w;
    wSum += w;
  }
  vec3 blurSrgb = linearToSrgb(sum / wSum);
  vec3 bloomed = clamp(src.rgb + blurSrgb * u_strength, 0.0, 1.0);
  outColor = vec4(mix(src.rgb, bloomed, u_opacity), src.a);
}`;

const UNIFIED_GLOW_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_intensity;
uniform float u_radius;
uniform float u_threshold;
uniform float u_colorShift;
uniform float u_darkenBg;
uniform float u_opacity;

vec3 extractGlowLin(vec3 c) {
  float thr = u_threshold * (u_mode == 1 ? 0.5 : 1.0);
  float br = luma601(c);
  if (br <= thr || thr >= 0.999) return vec3(0.0);
  float factor = (br - thr) / max(1e-4, 1.0 - thr);
  vec3 g = vec3(0.0);
  if (u_mode == 0) {
    g = vec3(c.r * factor * (1.0 + 0.25 * u_colorShift), c.g * factor, c.b * factor * (1.0 - 0.25 * u_colorShift));
  } else if (u_mode == 1) {
    float soft = sqrt(factor);
    g = vec3(c.r * soft * (1.08 + u_colorShift * 0.3), c.g * soft, c.b * soft * (0.9 - u_colorShift * 0.2));
  } else if (u_mode == 2) {
    float hue = atan(c.g - c.b, c.r - 0.5 * (c.g + c.b)) / 6.2831853 + 0.5;
    g = hslToRgb(fract(hue + u_colorShift), 1.0, 0.5) * factor;
  } else if (u_mode == 3) {
    g = vec3(
      (c.r * 0.3 + 20.0 / 255.0) * factor,
      (c.g * 0.8 + c.b * 0.3 + (80.0 / 255.0) * u_colorShift) * factor,
      (c.b * 0.7 + c.g * 0.4 + 60.0 / 255.0) * factor
    );
  } else {
    float hf = factor * (1.0 + u_colorShift * 0.5);
    g = vec3(c.r * hf, c.g * hf * 0.95, c.b * hf * 0.9);
  }
  return srgbToLinear(clamp(g, 0.0, 1.0));
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 sum = extractGlowLin(src.rgb);
  float wSum = 1.0;
  for (int i = 0; i < 32; i++) {
    float t = (float(i) + 0.5) / 32.0;
    float rNorm = sqrt(t);
    float ang = float(i) * 2.39996323;
    float w = exp(-2.2 * rNorm * rNorm);
    vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * u_radius) * inv;
    sum += extractGlowLin(texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb) * w;
    wSum += w;
  }
  vec3 blurSrgb = linearToSrgb(sum / wSum);
  vec3 base = src.rgb * (1.0 - u_darkenBg);
  vec3 glow = blurSrgb * u_intensity * 2.0;
  vec3 comp = u_mode == 1
    ? 1.0 - (1.0 - base) * (1.0 - clamp(glow, 0.0, 1.0))
    : clamp(base + glow, 0.0, 1.0);
  outColor = vec4(clamp(mix(src.rgb, comp, u_opacity), 0.0, 1.0), src.a);
}`;

const ORTON_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_blur;
uniform float u_glow;
uniform float u_brightnessMult;

float overlayCh(float a, float b) {
  return a <= 0.5 ? 2.0 * a * b : 1.0 - 2.0 * (1.0 - a) * (1.0 - b);
}
float softLightCh(float a, float b) {
  return b < 0.5
    ? 2.0 * a * b + a * a * (1.0 - 2.0 * b)
    : (2.0 * b - 1.0) * (sqrt(max(0.0, a)) - a) + a;
}
vec3 blendOrton(vec3 a, vec3 b) {
  if (u_mode == 1) return vec3(overlayCh(a.r, b.r), overlayCh(a.g, b.g), overlayCh(a.b, b.b));
  if (u_mode == 2) return vec3(softLightCh(a.r, b.r), softLightCh(a.g, b.g), softLightCh(a.b, b.b));
  return 1.0 - (1.0 - a) * (1.0 - b);
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 sum = srgbToLinear(src.rgb);
  float wSum = 1.0;
  for (int i = 0; i < 24; i++) {
    float t = (float(i) + 0.5) / 24.0;
    float rNorm = sqrt(t);
    float ang = float(i) * 2.39996323;
    float w = exp(-2.2 * rNorm * rNorm);
    vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * u_blur) * inv;
    sum += srgbToLinear(texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb) * w;
    wSum += w;
  }
  vec3 blurred = linearToSrgb(sum / wSum);
  vec3 glowed = blendOrton(src.rgb, blurred);
  vec3 mixed = mix(src.rgb, glowed, u_glow);
  outColor = vec4(clamp(mixed * u_brightnessMult, 0.0, 1.0), src.a);
}`;

const CHROMATIC_ABERRATION_FRAG = `${HEADER}
uniform vec2 u_offset;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 d = u_offset / max(vec2(1.0), u_resolution);
  vec3 shifted = vec3(
    texture(u_tex, clamp(v_uv + d, 0.0, 1.0)).r,
    src.g,
    texture(u_tex, clamp(v_uv - d, 0.0, 1.0)).b
  );
  outColor = vec4(clamp(mix(src.rgb, shifted, u_opacity), 0.0, 1.0), src.a);
}`;

const UNIFIED_BLUR_SEP_FRAG = `${HEADER}
uniform vec2 u_dir;
uniform float u_radius;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_radius <= 0.1) { outColor = src; return; }
  vec2 stepUv = u_dir * (u_radius / 8.0) / max(vec2(1.0), u_resolution);
  vec3 sum = src.rgb;
  float wSum = 1.0;
  for (int i = 1; i <= 8; i++) {
    float fi = float(i) / 8.0;
    float w = exp(-2.5 * fi * fi);
    vec2 d = stepUv * float(i);
    sum += texture(u_tex, clamp(v_uv + d, 0.0, 1.0)).rgb * w;
    sum += texture(u_tex, clamp(v_uv - d, 0.0, 1.0)).rgb * w;
    wSum += 2.0 * w;
  }
  outColor = vec4(clamp(sum / wSum, 0.0, 1.0), src.a);
}`;

const UNIFIED_BLUR_EFFECT_FRAG = `${HEADER}
uniform int u_mode;
uniform float u_radius;
uniform vec2 u_focus;
uniform float u_focusSize;
uniform vec2 u_dir;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0 || u_radius <= 0.1) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 outRgb = src.rgb;

  if (u_mode == 0) {
    vec3 sum = src.rgb;
    float wSum = 1.0;
    for (int i = 0; i < 32; i++) {
      float t = (float(i) + 0.5) / 32.0;
      float rNorm = sqrt(t);
      float ang = float(i) * 2.39996323;
      float w = exp(-2.2 * rNorm * rNorm);
      vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * u_radius) * inv;
      sum += texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb * w;
      wSum += w;
    }
    outRgb = sum / wSum;
  } else if (u_mode == 1) {
    float cW = 1.0 + 2.0 * (src.r + src.g + src.b) / 3.0;
    vec3 sum = src.rgb * cW;
    float wSum = cW;
    for (int ring = 1; ring <= 6; ring++) {
      float rad = (float(ring) / 6.0) * u_radius;
      for (int s = 0; s < 6; s++) {
        float ang = float(s) * 1.04719755;
        vec2 off = vec2(cos(ang), sin(ang)) * rad * inv;
        vec3 col = texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb;
        float w = 1.0 + 2.0 * (col.r + col.g + col.b) / 3.0;
        sum += col * w;
        wSum += w;
      }
    }
    outRgb = sum / max(1e-5, wSum);
  } else if (u_mode == 2) {
    float distFromFocus = abs(px.y - u_focus.y);
    float halfBand = max(1.0, u_focusSize * 0.5);
    float blurAmount = clamp((distFromFocus - halfBand) / halfBand, 0.0, 1.0);
    if (blurAmount > 0.001) {
      float effR = u_radius * blurAmount;
      vec3 sum = src.rgb;
      float wSum = 1.0;
      for (int i = 0; i < 28; i++) {
        float t = (float(i) + 0.5) / 28.0;
        float rNorm = sqrt(t);
        float ang = float(i) * 2.39996323;
        float w = exp(-2.2 * rNorm * rNorm);
        vec2 off = vec2(cos(ang), sin(ang)) * (rNorm * effR) * inv;
        sum += texture(u_tex, clamp(v_uv + off, 0.0, 1.0)).rgb * w;
        wSum += w;
      }
      outRgb = sum / wSum;
    }
  } else if (u_mode == 3) {
    vec3 sum = src.rgb;
    float cnt = 1.0;
    for (int i = 1; i <= 12; i++) {
      float fi = (float(i) / 12.0) * u_radius;
      vec2 d = u_dir * fi * inv;
      sum += texture(u_tex, clamp(v_uv + d, 0.0, 1.0)).rgb;
      sum += texture(u_tex, clamp(v_uv - d, 0.0, 1.0)).rgb;
      cnt += 2.0;
    }
    outRgb = sum / cnt;
  } else {
    vec2 delta = px - u_focus;
    float dist = length(delta);
    vec2 rDir = dist > 1e-4 ? delta / dist : vec2(1.0, 0.0);
    vec3 sum = src.rgb;
    float cnt = 1.0;
    for (int i = 1; i <= 12; i++) {
      float fi = (float(i) / 12.0) * u_radius;
      vec2 d = rDir * fi * inv;
      sum += texture(u_tex, clamp(v_uv + d, 0.0, 1.0)).rgb;
      sum += texture(u_tex, clamp(v_uv - d, 0.0, 1.0)).rgb;
      cnt += 2.0;
    }
    outRgb = sum / cnt;
  }

  outColor = vec4(clamp(mix(src.rgb, outRgb, u_opacity), 0.0, 1.0), src.a);
}`;

const ANAGLYPH_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform float u_shift;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float dx = u_shift / max(1.0, u_resolution.x);
  vec3 leftCol = texture(u_tex, clamp(vec2(v_uv.x - dx, v_uv.y), 0.0, 1.0)).rgb;
  vec3 rightCol = texture(u_tex, clamp(vec2(v_uv.x + dx, v_uv.y), 0.0, 1.0)).rgb;
  outColor = vec4(clamp(vec3(luma601(leftCol), rightCol.g, rightCol.b), 0.0, 1.0), src.a);
}`;

export const OPTICS_EFFECT_IDS = [
  'vignette',
  'clarity',
  'refractiveGlass',
  'thinFilm',
  'proMist',
  'noise',
  'bloom',
  'unifiedGlow',
  'orton',
  'chromaticAberration',
  'unifiedBlur',
  'anaglyph',
] as const;

export function buildOpticsEffectPlan(
  effectId: string,
  settings: Record<string, number>,
  context: GpuAtlasContext
): GpuEffectPlan | null {
  const w = Math.max(1, Math.round(context.width));
  const h = Math.max(1, Math.round(context.height));
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);

  switch (effectId) {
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

    case 'proMist': {
      const strength = clamp(finite(settings.strength, 40), 0, 100);
      const size = clamp(finite(settings.size, 40), 0, 100);
      const retention = clamp(finite(settings.blackRetention, 60), 0, 100) / 100;
      const thresh = clamp(finite(settings.threshold, 55), 0, 100) / 100;
      const knee = Math.min(1 - thresh, 0.22) || 0.22;
      const sigmaWide = 0.5 + (size / 100) * 0.06 * maxDim;
      const sigmaTight = Math.max(0.5, sigmaWide * 0.35);
      return {
        effectId,
        passes: [
          {
            id: 'pro-mist',
            frag: PRO_MIST_FRAG,
            uniforms: {
              u_intensity: (strength / 100) * 1.5,
              u_sigmaTight: sigmaTight,
              u_sigmaWide: sigmaWide,
              u_retention: retention,
              u_thresh: thresh,
              u_knee: knee,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'noise':
      return {
        effectId,
        passes: [
          {
            id: 'noise',
            frag: NOISE_FRAG,
            uniforms: {
              u_amount: clamp(finite(settings.value, 0.2), 0, 2),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
              u_seed: Math.floor(Math.max(1, finite(settings.seed, 1))),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'bloom':
      return {
        effectId,
        passes: [
          {
            id: 'bloom',
            frag: BLOOM_FRAG,
            uniforms: {
              u_strength: (clamp(finite(settings.strength, 50), 0, 100) / 100) * 2,
              u_radius: clamp(finite(settings.radius, 15), 1, 100),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'unifiedGlow':
      return {
        effectId,
        passes: [
          {
            id: 'unified-glow',
            frag: UNIFIED_GLOW_FRAG,
            uniforms: {
              u_mode: clamp(Math.floor(finite(settings.preset, 0)), 0, 4),
              u_intensity: clamp(finite(settings.intensity, 50), 0, 100) / 100,
              u_radius: clamp(finite(settings.radius, 20), 1, 150),
              u_threshold: clamp(finite(settings.threshold, 50), 0, 100) / 100,
              u_colorShift: clamp(finite(settings.colorShift, 0), 0, 100) / 100,
              u_darkenBg: clamp(finite(settings.darkenBg, 0), 0, 100) / 100,
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'orton': {
      const blur = clamp(finite(settings.blur, 5), 1, 100);
      const brightness = clamp(finite(settings.brightness, 0.2), 0, 1);
      const glow = clamp(finite(settings.glow, 0.5), 0, 1);
      const blendMode = clamp(Math.round(finite(settings.blendMode, 0)), 0, 2);
      return {
        effectId,
        passes: [
          {
            id: 'orton',
            frag: ORTON_FRAG,
            uniforms: {
              u_mode: blendMode,
              u_blur: blur,
              u_glow: glow,
              u_brightnessMult: 1 + brightness * 0.8,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'chromaticAberration': {
      const amount = clamp(finite(settings.amount, 5), 0, 100);
      const angleRad = (finite(settings.angle, 45) * Math.PI) / 180;
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      return {
        effectId,
        passes: [
          {
            id: 'chromatic-aberration',
            frag: CHROMATIC_ABERRATION_FRAG,
            uniforms: {
              u_offset: new Float32Array([amount * Math.cos(angleRad), amount * Math.sin(angleRad)]),
              u_opacity: opacity,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'unifiedBlur': {
      const preset = clamp(Math.floor(finite(settings.preset, 0)), 0, 4);
      const radius = clamp(finite(settings.radius, 10), 0, 100);
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      if (preset === 0 && opacity >= 0.999) {
        return {
          effectId,
          passes: [
            {
              id: 'unified-blur-h',
              frag: UNIFIED_BLUR_SEP_FRAG,
              uniforms: { u_dir: new Float32Array([1, 0]), u_radius: radius },
            },
            {
              id: 'unified-blur-v',
              frag: UNIFIED_BLUR_SEP_FRAG,
              uniforms: { u_dir: new Float32Array([0, 1]), u_radius: radius },
            },
          ],
          usesAtlas: false,
          usesFiber: false,
          usesBlueNoise: false,
        };
      }
      const focusX = clamp(finite(settings.focusX, 0.5), 0, 1) * w;
      const focusY = clamp(finite(settings.focusY, 0.5), 0, 1) * h;
      const focusSize = clamp(finite(settings.focusSize, 0.3), 0.05, 1) * minDim;
      const angleRad = (finite(settings.angle, 0) * Math.PI) / 180;
      return {
        effectId,
        passes: [
          {
            id: 'unified-blur',
            frag: UNIFIED_BLUR_EFFECT_FRAG,
            uniforms: {
              u_mode: preset,
              u_radius: radius,
              u_focus: new Float32Array([focusX, focusY]),
              u_focusSize: focusSize,
              u_dir: new Float32Array([Math.cos(angleRad), Math.sin(angleRad)]),
              u_opacity: opacity,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'anaglyph':
      return {
        effectId,
        passes: [
          {
            id: 'anaglyph',
            frag: ANAGLYPH_FRAG,
            uniforms: { u_shift: Math.round(clamp(finite(settings.shift, 5), -100, 100)) },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    default:
      return null;
  }
}

import { finite } from '../../effects/color-space';
import { TURING_PALETTES } from '../../effects/turingPrint';
import {
  GLSL_COLOR_UTILS,
  GLSL_KM_SPECTRAL,
  HEADER,
  clamp,
  rgb255To01,
  type GpuAtlasContext,
  type GpuEffectPlan,
  type GpuStagePass,
} from './common';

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

  float wetEdge = smoothstep(0.08, 0.45, edgeMag) * u_edges;
  vec3 paper = vec3(0.97, 0.95, 0.90);
  vec3 pigment = kmMixPigment(paper, wash, clamp(0.68 + u_intensity * 0.28, 0.0, 1.0));
  float gran = 1.0 + fiber * u_texture * (0.14 + 0.12 * (1.0 - luma));
  pigment = pigment * gran * (1.0 - wetEdge * 0.42);
  vec3 finalRgb = mix(src.rgb, pigment, u_opacity);
  outColor = vec4(clamp(finalRgb, 0.0, 1.0), src.a);
}`;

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
  vec3 albedo = vec3(0.95, 0.93, 0.89);
  float specK = 0.08;
  if (u_material == 1) { albedo = vec3(0.88, 0.70, 0.28); specK = 0.85; }
  else if (u_material == 2) { albedo = vec3(0.82, 0.84, 0.88); specK = 0.85; }
  else if (u_material == 3) { albedo = vec3(0.93, 0.92, 0.88); specK = 0.24; }
  else if (u_material == 4) { albedo = vec3(0.89, 0.86, 0.80); specK = 0.12; }
  vec3 lit = albedo * (0.48 + 0.62 * diff) + vec3(spec * specK);
  outColor = vec4(clamp(lit, 0.0, 1.0), src.a);
}`;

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

  float act = cur * 0.24;
  act += unpackUV16(texture(u_tex, clamp(v_uv + flow * px * 1.5, 0.0, 1.0))).x * 0.14;
  act += unpackUV16(texture(u_tex, clamp(v_uv - flow * px * 1.5, 0.0, 1.0))).x * 0.14;
  act += unpackUV16(texture(u_tex, clamp(v_uv + vec2(px.x, 0.0), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv - vec2(px.x, 0.0), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv + vec2(0.0, px.y), 0.0, 1.0))).x * 0.12;
  act += unpackUV16(texture(u_tex, clamp(v_uv - vec2(0.0, px.y), 0.0, 1.0))).x * 0.12;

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
  float ridge = smoothstep(0.45, 0.55, clamp(field + tooth * 0.45, 0.0, 1.0));
  float halo = smoothstep(0.36, 0.46, clamp(field + tooth * 0.45, 0.0, 1.0)) * (1.0 - ridge);
  float accentLoad = clamp(halo * 0.72 + (1.0 - ridge) * smoothstep(0.28, 0.76, darkness) * 0.46, 0.0, 1.0);
  vec3 ink = u_usePhotoInk == 1 ? orig.rgb * 0.72 : u_ink;
  vec3 acc = u_usePhotoInk == 1 ? clamp(orig.rgb * 1.15, 0.0, 1.0) : u_accent;
  vec3 paper = clamp(u_paper + vec3(tooth), 0.0, 1.0);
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
  if (u_process == 4) luma = clamp(src.b * 0.65 + src.g * 0.30 + src.r * 0.05, 0.0, 1.0);
  float tone = clamp((luma + u_exposure * 0.01 - 0.5) * u_contrast + 0.5 + f * u_grain * 0.14, 0.0, 1.0);
  vec3 paper = vec3(0.95, 0.92, 0.85);
  vec3 outRgb;
  if (u_process == 0) {
    outRgb = kmMixPigment(paper, vec3(0.05, 0.18, 0.36), pow(1.0 - tone, 0.95));
  } else if (u_process == 1) {
    float sol = tone > 0.52 ? 1.0 - (tone - 0.52) * 1.9 : tone;
    float edge = texture(u_atlasTensor, v_uv).a;
    outRgb = vec3(clamp(sol + edge * 0.25, 0.0, 1.0));
  } else if (u_process == 2) {
    vec3 c1 = kmMixPigment(paper, vec3(0.82, 0.64, 0.22), smoothstep(0.95, 0.35, tone));
    vec3 c2 = kmMixPigment(c1, vec3(0.58, 0.25, 0.16), smoothstep(0.68, 0.22, tone));
    outRgb = kmMixPigment(c2, vec3(0.11, 0.16, 0.34), smoothstep(0.38, 0.0, tone));
  } else if (u_process == 3) {
    outRgb = mix(vec3(0.08, 0.075, 0.07), vec3(0.96, 0.94, 0.90), pow(tone, 0.88));
  } else {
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
vec4 dct4(vec4 x) {
  const float C1 = 0.65328148;
  const float C3 = 0.27059805;
  const float S2 = 0.5;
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

  float cut = max(0.5, u_freqCutoff * 0.36);
  vec4 idctRowY = vec4(0.0);
  vec4 idctRowCb = vec4(0.0);
  vec4 idctRowCr = vec4(0.0);
  float posY = local.y + 0.5;
  float posX = local.x + 0.5;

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

export const CREATIVE_EFFECT_IDS = [
  'oilPainting',
  'watercolor',
  'voronoi',
  'stainedGlass',
  'blindDeboss',
  'turingPrint',
  'altDarkroom',
  'dctSculptor',
  'threadLoom',
] as const;

export function isCreativeGpuEffect(
  effectId: string,
  settings: Record<string, number> = {}
): boolean {
  if (effectId === 'threadLoom') {
    const mode = Math.max(0, Math.min(3, Math.floor(finite(settings.mode, 0))));
    return mode === 2 || mode === 3;
  }
  return true;
}

export function buildCreativeEffectPlan(
  effectId: string,
  settings: Record<string, number>,
  context: GpuAtlasContext
): GpuEffectPlan | null {
  const w = Math.max(1, Math.round(context.width));
  const h = Math.max(1, Math.round(context.height));
  const edge = Math.max(w, h);

  switch (effectId) {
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
        [0.037, 0.06],
        [0.055, 0.062],
        [0.025, 0.06],
        [0.042, 0.059],
        [0.03, 0.057],
      ];
      const [feed, kill] = presets[style];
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
      if (!isCreativeGpuEffect(effectId, settings)) return null;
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

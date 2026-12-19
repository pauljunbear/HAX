import { finite } from '../../effects/color-space';
import {
  GLSL_COLOR_UTILS,
  HEADER,
  clamp,
  type GpuAtlasContext,
  type GpuEffectPlan,
} from './common';

const UNIFIED_GLITCH_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform int u_type;
uniform float u_intensity;
uniform float u_amount;
uniform float u_blockSize;
uniform float u_randomness;
uniform float u_opacity;
uniform float u_seed;

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = floor(v_uv * u_resolution);
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 res = src.rgb;

  if (u_mode == 0) {
    vec2 shift = vec2(u_type != 1 ? u_amount : 0.0, u_type != 0 ? u_amount : 0.0);
    vec2 rUv = clamp((px + 0.5 + shift) * inv, 0.0, 1.0);
    vec2 bUv = clamp((px + 0.5 - shift) * inv, 0.0, 1.0);
    res = vec3(texture(u_tex, rUv).r, src.g, texture(u_tex, bUv).b);
  } else if (u_mode == 1) {
    vec2 center = u_resolution * 0.5;
    vec2 d = px - center;
    float dist = length(d);
    float maxDist = max(1.0, length(center));
    float factor = (dist / maxDist) * u_amount;
    vec2 dir = dist > 1e-4 ? d / dist : vec2(0.0);
    vec2 rUv = clamp((px + 0.5 + dir * factor) * inv, 0.0, 1.0);
    vec2 bUv = clamp((px + 0.5 - dir * factor) * inv, 0.0, 1.0);
    res = vec3(texture(u_tex, rUv).r, src.g, texture(u_tex, bUv).b);
  } else if (u_mode == 2) {
    float sp = max(1.0, u_blockSize);
    if (mod(px.y, sp) < sp * 0.5) {
      res *= (1.0 - u_intensity * 0.8);
    }
  } else if (u_mode == 3) {
    float rowRoll = hash12(vec2(px.y, u_seed * 1.37));
    float shift = 0.0;
    if (rowRoll < u_randomness * 0.1) {
      float shiftRoll = hash12(vec2(px.y + 19.7, u_seed * 2.91));
      shift = floor((shiftRoll - 0.5) * u_resolution.x * u_intensity * 0.1);
    }
    vec2 baseUv = vec2(fract((px.x + shift + 0.5) * inv.x), (px.y + 0.5) * inv.y);
    res = texture(u_tex, baseUv).rgb;
    float bleed = floor(u_intensity * 5.0);
    if (bleed > 0.0) {
      vec2 bleedUv = vec2(clamp((px.x + shift + bleed + 0.5) * inv.x, 0.0, 1.0), baseUv.y);
      res.r = res.r * 0.9 + texture(u_tex, bleedUv).r * 0.1;
    }
    float grain = (hash12(px + vec2(u_seed * 3.71, u_seed * 5.13)) - 0.5) * u_intensity * (30.0 / 255.0);
    res = clamp(res + vec3(grain), 0.0, 1.0);
  } else if (u_mode == 4) {
    float bh = max(1.0, u_blockSize);
    float blk = floor(px.y / bh);
    float trig = hash12(vec2(blk, u_seed * 1.73));
    if (trig < u_randomness * u_intensity) {
      float shiftRoll = hash12(vec2(blk + 31.3, u_seed * 2.57));
      float shiftX = floor((shiftRoll - 0.5) * u_resolution.x * u_intensity * 0.2);
      vec2 sUv = vec2(fract((px.x + shiftX + 0.5) * inv.x), (px.y + 0.5) * inv.y);
      float chRoll = hash12(px + vec2(u_seed * 4.19, blk));
      if (chRoll < u_intensity * 0.3) {
        vec2 gUv = vec2(fract((px.x + 2.5) * inv.x), (px.y + 0.5) * inv.y);
        vec2 bUv = vec2(fract((px.x - 1.5) * inv.x), (px.y + 0.5) * inv.y);
        res = vec3(texture(u_tex, sUv).r, texture(u_tex, gUv).g, texture(u_tex, bUv).b);
      } else {
        res = texture(u_tex, sUv).rgb;
      }
    }
  } else {
    float bendAmount = floor(u_intensity * 50.0);
    float offset = floor(sin(px.y / max(1.0, u_blockSize)) * bendAmount * u_intensity);
    vec2 bendUv = vec2(fract((px.x + offset + 0.5) * inv.x), (px.y + 0.5) * inv.y);
    res = texture(u_tex, bendUv).rgb;
  }

  outColor = vec4(clamp(mix(src.rgb, res, u_opacity), 0.0, 1.0), src.a);
}`;

const UNIFIED_WARP_FRAG = `${HEADER}
${GLSL_COLOR_UTILS}
uniform int u_mode;
uniform float u_amount;
uniform vec2 u_center;
uniform float u_segments;
uniform float u_radius;
uniform float u_frequency;
uniform float u_opacity;
uniform float u_seed;

float reflectCoord(float val, float size) {
  if (size <= 1.0) return 0.0;
  float last = size - 1.0;
  float folded = mod(abs(val), 2.0 * last);
  return folded > last ? 2.0 * last - folded : folded;
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  vec2 inv = 1.0 / max(vec2(1.0), u_resolution);
  vec3 warped = src.rgb;

  if (u_mode == 0) {
    float bs = floor(u_amount * 50.0) + 2.0;
    vec2 b0 = floor(px / bs) * bs;
    vec3 sum = vec3(0.0);
    for (int iy = 0; iy < 4; iy++) {
      for (int ix = 0; ix < 4; ix++) {
        vec2 sp = min(b0 + vec2((float(ix) + 0.5) * bs * 0.25, (float(iy) + 0.5) * bs * 0.25), u_resolution - 0.5);
        sum += texture(u_tex, sp * inv).rgb;
      }
    }
    warped = sum / 16.0;
  } else if (u_mode == 1) {
    vec2 d = px - u_center;
    float dist = length(d);
    if (dist < u_radius) {
      float factor = 1.0 - dist / max(1.0, u_radius);
      float ang = factor * factor * (u_amount * 10.0);
      float cs = cos(ang), sn = sin(ang);
      vec2 sp = u_center + vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs);
      if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
        warped = texture(u_tex, (sp + 0.5) * inv).rgb;
      }
    }
  } else if (u_mode == 2) {
    vec2 d = px - u_center;
    float dist = length(d);
    float segAngle = 6.2831853 / max(2.0, u_segments);
    float ang = atan(d.y, d.x);
    if (ang < 0.0) ang += 6.2831853;
    float segIdx = floor(ang / segAngle);
    float localAng = ang - segIdx * segAngle;
    if (mod(segIdx, 2.0) >= 0.5) {
      localAng = segAngle - localAng;
    }
    vec2 sp = u_center + vec2(cos(localAng), sin(localAng)) * dist;
    vec2 rp = vec2(reflectCoord(sp.x, u_resolution.x), reflectCoord(sp.y, u_resolution.y));
    warped = texture(u_tex, (rp + 0.5) * inv).rgb;
  } else if (u_mode == 3) {
    float maxR = max(1.0, min(u_resolution.x, u_resolution.y) * 0.5);
    vec2 nd = (px - u_center) / maxR;
    float dist = length(nd);
    if (dist < 1.0) {
      float factor = 1.0 / (1.0 + (u_amount * 2.0) * (1.0 - dist * dist));
      vec2 sp = u_center + nd * factor * maxR;
      if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
        warped = texture(u_tex, (sp + 0.5) * inv).rgb;
      }
    }
  } else if (u_mode == 4) {
    vec2 d = px - u_center;
    float dist = length(d);
    if (dist < u_radius) {
      float factor = dist / max(1.0, u_radius);
      float sphereF = sqrt(max(0.0, 1.0 - factor * factor)) * u_amount + (1.0 - u_amount);
      vec2 sp = u_center + d * sphereF;
      if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
        warped = texture(u_tex, (sp + 0.5) * inv).rgb;
      }
    }
  } else if (u_mode == 5) {
    vec2 d = px - u_center;
    float dist = length(d);
    if (dist > 0.001 && dist < u_radius) {
      float factor = dist / max(1.0, u_radius);
      float pinchAmt = (u_amount - 0.5) * 2.0;
      float warpF = pow(factor, 1.0 - pinchAmt);
      vec2 sp = u_center + (d * warpF) / factor;
      if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
        warped = texture(u_tex, (sp + 0.5) * inv).rgb;
      }
    }
  } else if (u_mode == 6) {
    float amp = u_amount * 30.0;
    float freq = max(1.0, u_frequency);
    vec2 sp = vec2(px.x + sin(px.y / freq) * amp, px.y + cos(px.x / freq) * amp);
    if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
      warped = texture(u_tex, (sp + 0.5) * inv).rgb;
    }
  } else {
    int numShards = clamp(int(floor(5.0 + u_amount * 20.0)), 5, 25);
    float bestD = 1e12;
    vec2 bestOff = vec2(0.0);
    for (int i = 0; i < 25; i++) {
      if (i >= numShards) break;
      vec2 cRnd = hash22(vec2(float(i) * 1.73 + 0.5, u_seed * 1.37));
      vec2 oRnd = hash22(vec2(float(i) * 2.91 + 7.1, u_seed * 3.13));
      vec2 sc = cRnd * u_resolution;
      vec2 diff = px - sc;
      float d2 = dot(diff, diff);
      if (d2 < bestD) {
        bestD = d2;
        bestOff = (oRnd - 0.5) * u_amount * 50.0;
      }
    }
    vec2 sp = px + bestOff;
    if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
      warped = texture(u_tex, (sp + 0.5) * inv).rgb;
    }
  }

  outColor = vec4(clamp(mix(src.rgb, warped, u_opacity), 0.0, 1.0), src.a);
}`;

const RGB_SHIFT_FRAG = `${HEADER}
uniform float u_rOffset;
uniform float u_gOffset;
uniform float u_bOffset;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  float invX = 1.0 / max(1.0, u_resolution.x);
  float r = texture(u_tex, clamp(vec2(v_uv.x + u_rOffset * invX, v_uv.y), 0.0, 1.0)).r;
  float g = texture(u_tex, clamp(vec2(v_uv.x + u_gOffset * invX, v_uv.y), 0.0, 1.0)).g;
  float b = texture(u_tex, clamp(vec2(v_uv.x + u_bOffset * invX, v_uv.y), 0.0, 1.0)).b;
  outColor = vec4(r, g, b, src.a);
}`;

const SCAN_LINES_FRAG = `${HEADER}
uniform float u_frequency;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  float y = floor(v_uv.y * u_resolution.y);
  float freq = max(1.0, floor(u_frequency + 0.5));
  float mult = mod(y, freq) < 0.5 ? (1.0 - u_opacity) : 1.0;
  outColor = vec4(clamp(src.rgb * mult, 0.0, 1.0), src.a);
}`;

const SWIRL_FRAG = `${HEADER}
uniform float u_radius;
uniform float u_strength;
uniform vec2 u_center;
uniform float u_opacity;
void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001 || u_opacity <= 0.0) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  vec2 d = px - u_center;
  float dist = length(d);
  vec4 outSample = src;
  if (dist < u_radius) {
    float pct = dist / max(1.0, u_radius);
    float ang = atan(d.y, d.x) + u_strength * (1.0 - pct);
    vec2 sp = u_center + vec2(cos(ang), sin(ang)) * dist;
    if (sp.x >= 0.0 && sp.x < u_resolution.x && sp.y >= 0.0 && sp.y < u_resolution.y) {
      outSample = texture(u_tex, (sp + 0.5) / max(vec2(1.0), u_resolution));
    } else {
      outSample = vec4(src.rgb, 0.0);
    }
  }
  outColor = clamp(mix(src, outSample, u_opacity), 0.0, 1.0);
}`;

const KALEIDOSCOPE_FRAG = `${HEADER}
uniform float u_segments;
uniform vec2 u_center;

float reflectCoord(float val, float size) {
  if (size <= 1.0) return 0.0;
  float last = size - 1.0;
  float folded = mod(abs(val), 2.0 * last);
  return folded > last ? 2.0 * last - folded : folded;
}

void main() {
  vec4 src = texture(u_tex, v_uv);
  if (src.a <= 0.001) { outColor = src; return; }
  vec2 px = v_uv * u_resolution;
  vec2 d = px - u_center;
  float dist = length(d);
  float ang = atan(d.y, d.x);
  float perSeg = 6.2831853 / max(2.0, u_segments);
  float segAng = mod(mod(ang, perSeg) + perSeg, perSeg);
  if (segAng > perSeg * 0.5) segAng = perSeg - segAng;
  vec2 sp = u_center + vec2(cos(segAng), sin(segAng)) * dist;
  vec2 rp = vec2(reflectCoord(sp.x, u_resolution.x), reflectCoord(sp.y, u_resolution.y));
  vec3 col = texture(u_tex, (rp + 0.5) / max(vec2(1.0), u_resolution)).rgb;
  outColor = vec4(clamp(col, 0.0, 1.0), src.a);
}`;

export const GLITCH_WARP_EFFECT_IDS = [
  'unifiedGlitch',
  'unifiedWarp',
  'rgbShift',
  'scanLines',
  'swirl',
  'kaleidoscope',
] as const;

export function isGlitchWarpGpuEffect(
  effectId: string,
  settings: Record<string, number> = {}
): boolean {
  if (effectId === 'unifiedGlitch') {
    const preset = clamp(Math.floor(finite(settings.preset, 0)), 0, 6);
    // Gate full-row sequential pixelSort (preset 6) cleanly to CPU.
    return preset !== 6;
  }
  return true;
}

export function buildGlitchWarpEffectPlan(
  effectId: string,
  settings: Record<string, number>,
  context: GpuAtlasContext
): GpuEffectPlan | null {
  const w = Math.max(1, Math.round(context.width));
  const h = Math.max(1, Math.round(context.height));
  const minDim = Math.min(w, h);

  switch (effectId) {
    case 'unifiedGlitch': {
      if (!isGlitchWarpGpuEffect(effectId, settings)) return null;
      const preset = clamp(Math.floor(finite(settings.preset, 0)), 0, 5);
      const intensity = clamp(finite(settings.intensity, 0.5), 0, 1);
      const amount = Math.floor(clamp(finite(settings.amount, 10), 0, 100) * intensity);
      const direction = clamp(Math.floor(finite(settings.direction, 0)), 0, 2);
      const blockSize = clamp(Math.floor(finite(settings.blockSize, 8)), 1, 128);
      const randomness = clamp(finite(settings.randomness, 0.5), 0, 1);
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      return {
        effectId,
        passes: [
          {
            id: 'unified-glitch',
            frag: UNIFIED_GLITCH_FRAG,
            uniforms: {
              u_mode: preset,
              u_type: direction,
              u_intensity: intensity,
              u_amount: amount,
              u_blockSize: blockSize,
              u_randomness: randomness,
              u_opacity: opacity,
              u_seed: seed,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'unifiedWarp': {
      const preset = clamp(Math.floor(finite(settings.preset, 0)), 0, 7);
      const amount = clamp(finite(settings.amount, 0.65), 0, 1);
      const centerX = clamp(finite(settings.centerX, 0.5), 0, 1) * w;
      const centerY = clamp(finite(settings.centerY, 0.5), 0, 1) * h;
      const segments = clamp(Math.floor(finite(settings.segments, 6)), 2, 32);
      const radius = clamp(finite(settings.radius, 0.5), 0.05, 1) * minDim;
      const frequency = clamp(finite(settings.frequency, 10), 1, 100);
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      const seed = Math.floor(Math.max(1, finite(settings.seed, 1)));
      return {
        effectId,
        passes: [
          {
            id: 'unified-warp',
            frag: UNIFIED_WARP_FRAG,
            uniforms: {
              u_mode: preset,
              u_amount: amount,
              u_center: new Float32Array([centerX, centerY]),
              u_segments: segments,
              u_radius: radius,
              u_frequency: frequency,
              u_opacity: opacity,
              u_seed: seed,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'rgbShift':
      return {
        effectId,
        passes: [
          {
            id: 'rgb-shift',
            frag: RGB_SHIFT_FRAG,
            uniforms: {
              u_rOffset: Math.round(clamp(finite(settings.rOffset, 4), -100, 100)),
              u_gOffset: Math.round(clamp(finite(settings.gOffset, 0), -100, 100)),
              u_bOffset: Math.round(clamp(finite(settings.bOffset, -4), -100, 100)),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'scanLines':
      return {
        effectId,
        passes: [
          {
            id: 'scan-lines',
            frag: SCAN_LINES_FRAG,
            uniforms: {
              u_frequency: clamp(Math.floor(finite(settings.frequency, 5)), 1, 64),
              u_opacity: clamp(finite(settings.opacity, 0.3), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'swirl': {
      const radiusPct = clamp(finite(settings.radius, 50), 1, 100) / 100;
      const strength = clamp(finite(settings.strength, 5), -20, 20);
      const centerX = (clamp(finite(settings.centerX, 50), 0, 100) / 100) * w;
      const centerY = (clamp(finite(settings.centerY, 50), 0, 100) / 100) * h;
      const opacity = clamp(finite(settings.opacity, 1), 0, 1);
      return {
        effectId,
        passes: [
          {
            id: 'swirl',
            frag: SWIRL_FRAG,
            uniforms: {
              u_radius: radiusPct * minDim,
              u_strength: strength,
              u_center: new Float32Array([centerX, centerY]),
              u_opacity: opacity,
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

    case 'kaleidoscope': {
      const segments = clamp(Math.floor(finite(settings.segments, 6)), 2, 32);
      const centerX = (clamp(finite(settings.centerX, 50), 0, 100) / 100) * w;
      const centerY = (clamp(finite(settings.centerY, 50), 0, 100) / 100) * h;
      return {
        effectId,
        passes: [
          {
            id: 'kaleidoscope',
            frag: KALEIDOSCOPE_FRAG,
            uniforms: {
              u_segments: segments,
              u_center: new Float32Array([centerX, centerY]),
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

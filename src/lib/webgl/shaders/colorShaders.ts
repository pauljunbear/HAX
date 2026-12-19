import { buildExposureLUT } from '../../effects/pro/exposure';
import { finite, makeExposureLUT, rgbToOklab } from '../../effects/color-space';
import {
  GLSL_COLOR_UTILS,
  HEADER,
  clamp,
  colorFrag,
  hexToRgb01,
  hexToRgb255,
  type GpuEffectPlan,
} from './common';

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

const GRAYSCALE_FRAG = colorFrag(`float y = luma709(srgbToLinear(c));
return linearToSrgb(vec3(y));`);

const BLACK_AND_WHITE_FRAG = colorFrag(
  `float g = luma601(c) + u_brightness;
   g = clamp((g - 0.5) * u_contrast + 0.5, 0.0, 1.0);
   return vec3(g);`,
  `uniform float u_contrast;\nuniform float u_brightness;`
);

const DUOTONE_FRAG = colorFrag(
  `float t = clamp(luma601(c), 0.0, 1.0);
   vec3 mapped = t <= 0.0 ? u_c1 : (t >= 1.0 ? u_c2 : oklabToSrgb(mix(u_lab1, u_lab2, t)));
   return mix(c, mapped, u_opacity);`,
  `uniform vec3 u_c1;
   uniform vec3 u_c2;
   uniform vec3 u_lab1;
   uniform vec3 u_lab2;
   uniform float u_opacity;`
);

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

export const COLOR_EFFECT_IDS = [
  'invert',
  'sepia',
  'grayscale',
  'blackAndWhite',
  'duotone',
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
] as const;

export function buildColorEffectPlan(
  effectId: string,
  settings: Record<string, number>
): GpuEffectPlan | null {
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

    case 'grayscale':
      return {
        effectId,
        passes: [{ id: 'grayscale', frag: GRAYSCALE_FRAG }],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'blackAndWhite':
      return {
        effectId,
        passes: [
          {
            id: 'black-and-white',
            frag: BLACK_AND_WHITE_FRAG,
            uniforms: {
              u_contrast: clamp(finite(settings.contrast, 1.2), 0.1, 4),
              u_brightness: clamp(finite(settings.brightness, 0), -1, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };

    case 'duotone': {
      const c1Hex = finite(settings.color1, 0x0000ff);
      const c2Hex = finite(settings.color2, 0xffff00);
      const c1 = hexToRgb01(c1Hex);
      const c2 = hexToRgb01(c2Hex);
      const lab1 = rgbToOklab(hexToRgb255(c1Hex));
      const lab2 = rgbToOklab(hexToRgb255(c2Hex));
      return {
        effectId,
        passes: [
          {
            id: 'duotone',
            frag: DUOTONE_FRAG,
            uniforms: {
              u_c1: new Float32Array(c1),
              u_c2: new Float32Array(c2),
              u_lab1: new Float32Array(lab1),
              u_lab2: new Float32Array(lab2),
              u_opacity: clamp(finite(settings.opacity, 1), 0, 1),
            },
          },
        ],
        usesAtlas: false,
        usesFiber: false,
        usesBlueNoise: false,
      };
    }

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

    default:
      return null;
  }
}

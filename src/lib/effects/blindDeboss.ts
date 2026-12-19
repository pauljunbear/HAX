import { clamp01, finite, linearToSrgbByte, SRGB_TO_LINEAR } from './color-space';
import { diagScale, getPaperFiberTile, sampleFiberTile } from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const DEBOSS_MATERIALS = [
  'Cotton Letterpress',
  'Gold Foil',
  'Silver Foil',
  'Carved Alabaster',
  'Woven Jacquard',
] as const;

export const BLIND_DEBOSS_SWATCHES: Record<number, readonly string[]> = {
  0: ['#f3ede2', '#c8bba7', '#7b6d5d'],
  1: ['#fce08b', '#c6932e', '#4f350d'],
  2: ['#eef1f6', '#a4acb8', '#434a54'],
  3: ['#f5f1e8', '#d5cdc0', '#8d867b'],
  4: ['#ebe4d6', '#334155', '#172030'],
};

export const BLIND_DEBOSS_EFFECT: EffectConfig = {
  label: 'Blind Deboss',
  category: 'Texture',
  settings: [
    {
      id: 'material',
      label:
        'Material (0=Cotton Letterpress, 1=Gold Foil, 2=Silver Foil, 3=Carved Alabaster, 4=Woven Jacquard)',
      min: 0,
      max: DEBOSS_MATERIALS.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Physical pressed paper, stamped foil, stone relief, or loomed textile surface',
    },
    {
      id: 'depth',
      label: 'Depth',
      min: 0,
      max: 100,
      defaultValue: 65,
      step: 1,
      description: 'Sculptural emboss/deboss height amplitude',
    },
    {
      id: 'lightAngle',
      label: 'Light Angle',
      min: 0,
      max: 360,
      defaultValue: 38,
      step: 1,
      description: 'Azimuth angle of the virtual raking studio light in degrees',
    },
    {
      id: 'elevation',
      label: 'Elevation',
      min: 10,
      max: 85,
      defaultValue: 42,
      step: 1,
      description:
        'Height of the raking light above the surface (low = dramatic long relief shadows)',
    },
    {
      id: 'detail',
      label: 'Detail',
      min: 0,
      max: 100,
      defaultValue: 60,
      step: 1,
      description: 'Balance between fine engraved detail and broad sculptural form',
    },
    {
      id: 'paperTooth',
      label: 'Paper Tooth',
      min: 0,
      max: 100,
      defaultValue: 40,
      step: 1,
      description: 'Micro-textured cotton rag fiber, brushed foil, or linen weave bump amplitude',
    },
  ],
};

const PI = Math.PI;

/** GGX microfacet specular term (isotropic Trowbridge-Reitz NDF * Schlick * Smith-GGX approx). */
function ggxSpecular(ndotl: number, ndotv: number, ndoth: number, roughness: number): number {
  const a = Math.max(0.06, roughness * roughness);
  const a2 = a * a;
  const denomD = ndoth * ndoth * (a2 - 1) + 1;
  const D = a2 / (PI * denomD * denomD + 1e-6);

  const k = (roughness + 1) * (roughness + 1) * 0.125;
  const g1l = ndotl / (ndotl * (1 - k) + k + 1e-6);
  const g1v = ndotv / (ndotv * (1 - k) + k + 1e-6);
  return (D * g1l * g1v) / (4 * ndotl * ndotv + 1e-4);
}

interface MaterialParams {
  baseRGB: readonly [number, number, number];
  shadowTint: readonly [number, number, number];
  f0: readonly [number, number, number];
  roughness: number;
  metallic: number;
  sssWrap: number;
  debossSign: number; // -1 = pressed down (deboss), +1 = raised relief (emboss)
  aoStrength: number;
}

const MATERIALS: readonly MaterialParams[] = [
  // Cotton Letterpress (pressed archival 600gsm warm rag)
  {
    baseRGB: [0.91, 0.86, 0.77],
    shadowTint: [0.22, 0.17, 0.13],
    f0: [0.04, 0.038, 0.035],
    roughness: 0.78,
    metallic: 0.0,
    sssWrap: 0.34,
    debossSign: -1,
    aoStrength: 0.78,
  },
  // Gold Foil (burnished 24k hot-stamped leaf)
  {
    baseRGB: [1.0, 0.76, 0.28],
    shadowTint: [0.08, 0.042, 0.008],
    f0: [1.0, 0.82, 0.38],
    roughness: 0.19,
    metallic: 0.96,
    sssWrap: 0.08,
    debossSign: 1,
    aoStrength: 0.76,
  },
  // Silver Foil (platinum-silver hot stamp over cool slate)
  {
    baseRGB: [0.9, 0.93, 0.98],
    shadowTint: [0.06, 0.075, 0.105],
    f0: [0.94, 0.96, 1.0],
    roughness: 0.16,
    metallic: 0.96,
    sssWrap: 0.07,
    debossSign: 1,
    aoStrength: 0.78,
  },
  // Carved Alabaster (translucent sculpted gypsum/marble bas-relief)
  {
    baseRGB: [0.94, 0.91, 0.84],
    shadowTint: [0.2, 0.22, 0.26],
    f0: [0.055, 0.055, 0.052],
    roughness: 0.46,
    metallic: 0.0,
    sssWrap: 0.45,
    debossSign: 1,
    aoStrength: 0.82,
  },
  // Woven Jacquard (silk warp + indigo linen weft tapestry)
  {
    baseRGB: [0.88, 0.82, 0.71],
    shadowTint: [0.04, 0.06, 0.12],
    f0: [0.075, 0.075, 0.08],
    roughness: 0.58,
    metallic: 0.12,
    sssWrap: 0.24,
    debossSign: 1,
    aoStrength: 0.68,
  },
];

export function createBlindDeboss(
  settings: Record<string, number | undefined> = {}
): KonvaFilterFunction {
  const material = Math.max(
    0,
    Math.min(DEBOSS_MATERIALS.length - 1, Math.round(finite(settings.material, 0)))
  );
  const depth = Math.max(0, Math.min(100, finite(settings.depth, 65))) / 100;
  const lightAngleDeg = finite(settings.lightAngle, 38);
  const elevationDeg = Math.max(10, Math.min(85, finite(settings.elevation, 42)));
  const detail = Math.max(0, Math.min(100, finite(settings.detail, 60))) / 100;
  const paperTooth = Math.max(0, Math.min(100, finite(settings.paperTooth, 40))) / 100;

  return function blindDebossFilter(imageData) {
    const { data, width, height } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const atlas = getImageAtlas({ width, height, data });
    const luma = atlas.luma;
    const medBlur = atlas.getBlurredLuma(diagScale(width, height, 0.004, 1));
    const broadBlur = atlas.getBlurredLuma(diagScale(width, height, 0.015, 2));
    const fiberTile = getPaperFiberTile();
    const mat = MATERIALS[material];

    // Resolution-independent paper/weave sampling scale.
    const fiberScale = 1 / Math.max(0.35, diagScale(width, height, 0.0008, 0.45));
    const weaveFreq = (2 * Math.PI) / Math.max(2.6, diagScale(width, height, 0.0038, 2.6));

    // Precompute virtual raking light direction vector & Blinn-GGX half vector with V = (0, 0, 1).
    const az = (lightAngleDeg * PI) / 180;
    const el = (elevationDeg * PI) / 180;
    const cosEl = Math.cos(el);
    const lx = Math.cos(az) * cosEl;
    const ly = Math.sin(az) * cosEl;
    const lz = Math.sin(el);
    const hInv = 1 / Math.hypot(lx, ly, lz + 1);
    const hx = lx * hInv;
    const hy = ly * hInv;
    const hz = (lz + 1) * hInv;

    const count = width * height;
    const heightMap = new Float32Array(count);

    const wFine = 0.3 + detail * 0.68;
    const wMed = 0.42 - detail * 0.12;
    const wBroad = 1 - wFine * 0.65 - wMed * 0.65;

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const p = row + x;
        const baseH =
          (luma[p] * wFine + medBlur[p] * wMed + broadBlur[p] * Math.max(0.12, wBroad)) /
          (wFine + wMed + Math.max(0.12, wBroad));

        // Keep high-frequency paper fiber OUT of the high-gain macro heightMap derivative
        // so foils remain silky hammered leaf instead of salt-and-pepper sparkle!
        if (material === 4) {
          // Authentic Jacquard warp/weft interlacing: smooth periodic threads modulated by luma.
          const wx = Math.sin(x * weaveFreq);
          const wy = Math.sin(y * weaveFreq);
          const checker = Math.sin(x * weaveFreq * 0.5 + y * weaveFreq * 0.5) >= 0 ? 1 : -1;
          const weaveH =
            checker > 0
              ? Math.abs(wx) * 0.65 + (1 - Math.abs(wy)) * 0.15
              : Math.abs(wy) * 0.65 + (1 - Math.abs(wx)) * 0.15;
          const floatMix = luma[p];
          const weaveBump = weaveH * (0.45 + 0.55 * floatMix) * (0.04 + 0.08 * paperTooth);
          heightMap[p] = baseH * mat.debossSign + weaveBump;
        } else {
          heightMap[p] = baseH * mat.debossSign;
        }
      }
    }

    // Strong sculptural normal multiplier (~3x boost) on smooth heightfield only.
    const slopeScale =
      (4.8 + depth * 28.0) * Math.max(0.95, diagScale(width, height, 0.0012, 0.95));
    // Subtle micro-normal perturbation applied AFTER macro normal calculation.
    const toothNormalAmp = (material === 1 || material === 2 ? 0.06 : 0.11) * paperTooth;

    for (let y = 0; y < height; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y + 1 < height ? y + 1 : height - 1;
      const rM = ym * width;
      const r0 = y * width;
      const rP = yp * width;

      for (let x = 0; x < width; x++) {
        const p = r0 + x;
        const i = p * 4;
        const a = data[i + 3];
        if (a === 0) continue;

        const xm = x > 0 ? x - 1 : 0;
        const xp = x + 1 < width ? x + 1 : width - 1;

        // Scharr-weighted heightfield gradient for artifact-free isotropic raking normals.
        const gx =
          (3 * heightMap[rM + xp] +
            10 * heightMap[r0 + xp] +
            3 * heightMap[rP + xp] -
            (3 * heightMap[rM + xm] + 10 * heightMap[r0 + xm] + 3 * heightMap[rP + xm])) *
          (1 / 16) *
          slopeScale;
        const gy =
          (3 * heightMap[rP + xm] +
            10 * heightMap[rP + x] +
            3 * heightMap[rP + xp] -
            (3 * heightMap[rM + xm] + 10 * heightMap[rM + x] + 3 * heightMap[rM + xp])) *
          (1 / 16) *
          slopeScale;

        const invN = 1 / Math.hypot(-gx, -gy, 1);
        let nx = -gx * invN;
        let ny = -gy * invN;
        let nz = invN;

        // Subtle paper/foil micro-normal perturbation (zero salt-and-pepper amplification).
        if (toothNormalAmp > 0.001) {
          const dfx =
            sampleFiberTile(fiberTile, x + 1, y, fiberScale) -
            sampleFiberTile(fiberTile, x - 1, y, fiberScale);
          const dfy =
            sampleFiberTile(fiberTile, x, y + 1, fiberScale) -
            sampleFiberTile(fiberTile, x, y - 1, fiberScale);
          nx -= dfx * toothNormalAmp;
          ny -= dfy * toothNormalAmp;
          const reInv = 1 / Math.hypot(nx, ny, nz);
          nx *= reInv;
          ny *= reInv;
          nz *= reInv;
        }

        const rawNdotL = nx * lx + ny * ly + nz * lz;
        const ndotl = clamp01(rawNdotL);
        const ndotv = clamp01(nz);
        const ndoth = clamp01(nx * hx + ny * hy + nz * hz);
        const vdoth = clamp01(hz);

        // Wrapped diffuse models creamy paper/alabaster subsurface scattering.
        const wrapDiff = clamp01((rawNdotL + mat.sssWrap) / (1 + mat.sssWrap));

        // Ambient occlusion darkens recessed crevices & pressed letterpress edges.
        const cavity = Math.max(0, broadBlur[p] - luma[p]) * 1.35;
        const ao = clamp01(1 - cavity * mat.aoStrength * (0.55 + 0.95 * depth));

        // GGX microfacet specular + Schlick Fresnel.
        const F_term = Math.pow(1 - vdoth, 5);
        const frR = mat.f0[0] + (1 - mat.f0[0]) * F_term;
        const frG = mat.f0[1] + (1 - mat.f0[1]) * F_term;
        const frB = mat.f0[2] + (1 - mat.f0[2]) * F_term;
        const spec = ggxSpecular(
          Math.max(0.02, ndotl),
          Math.max(0.02, ndotv),
          ndoth,
          mat.roughness
        );
        const specScale = (0.55 + 1.35 * mat.metallic) * (0.35 + 0.85 * depth) * ndotl;

        let outR: number;
        let outG: number;
        let outB: number;

        if (material === 4) {
          // Woven Jacquard: silk warp threads catch highlights, indigo weft fills shadows with hint of photo tint.
          const warpMask = clamp01(0.2 + luma[p] * 1.0);
          const pr = SRGB_TO_LINEAR[data[i]];
          const pg = SRGB_TO_LINEAR[data[i + 1]];
          const pb = SRGB_TO_LINEAR[data[i + 2]];
          const baseR =
            mat.shadowTint[0] * (1 - warpMask) + (mat.baseRGB[0] * 0.78 + pr * 0.22) * warpMask;
          const baseG =
            mat.shadowTint[1] * (1 - warpMask) + (mat.baseRGB[1] * 0.78 + pg * 0.22) * warpMask;
          const baseB =
            mat.shadowTint[2] * (1 - warpMask) + (mat.baseRGB[2] * 0.78 + pb * 0.22) * warpMask;
          const light = 0.16 * ao + 1.02 * wrapDiff * ao;
          outR = baseR * light + frR * spec * specScale * 0.45;
          outG = baseG * light + frG * spec * specScale * 0.45;
          outB = baseB * light + frB * spec * specScale * 0.48;
        } else {
          // Sculptural lighting with deep carved shadows and gleaming raking highlights.
          const ambient = (0.1 + 0.14 * (1 - depth)) * ao * (1 - mat.metallic * 0.35);
          const diffuse = wrapDiff * (0.9 + 0.22 * mat.sssWrap) * ao;
          const diffWeight = 1 - mat.metallic * 0.52;

          const baseMix = clamp01(ao * (0.52 + 0.48 * luma[p]));
          const baseR = mat.shadowTint[0] * (1 - baseMix) + mat.baseRGB[0] * baseMix;
          const baseG = mat.shadowTint[1] * (1 - baseMix) + mat.baseRGB[1] * baseMix;
          const baseB = mat.shadowTint[2] * (1 - baseMix) + mat.baseRGB[2] * baseMix;

          // Metallic reflection sweeps boldly across embossed facets for dramatic foil glint.
          const envGrad = clamp01(0.18 + (nx * -lx + ny * -ly) * 0.9 + nz * 0.35);
          const envFactor = mat.metallic * Math.pow(envGrad, 1.35) * (0.35 + 0.65 * depth);

          outR =
            baseR * (ambient + diffuse * diffWeight + envFactor * mat.f0[0]) +
            frR * spec * specScale;
          outG =
            baseG * (ambient + diffuse * diffWeight + envFactor * mat.f0[1]) +
            frG * spec * specScale;
          outB =
            baseB * (ambient + diffuse * diffWeight + envFactor * mat.f0[2]) +
            frB * spec * specScale;
        }

        // Delicate warm alabaster subsurface glow across sharp backlit ridges.
        if (material === 3) {
          const rim = Math.pow(1 - ndotv, 2.6) * 0.14 * depth;
          outR += rim * 1.05;
          outG += rim * 0.94;
          outB += rim * 0.76;
        }

        data[i] = linearToSrgbByte(outR);
        data[i + 1] = linearToSrgbByte(outG);
        data[i + 2] = linearToSrgbByte(outB);
        data[i + 3] = a;
      }
    }
  };
}

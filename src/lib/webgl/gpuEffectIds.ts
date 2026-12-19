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

export const GLITCH_WARP_EFFECT_IDS = [
  'unifiedGlitch',
  'unifiedWarp',
  'rgbShift',
  'scanLines',
  'swirl',
  'kaleidoscope',
] as const;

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

export const COLOR_SET: ReadonlySet<string> = new Set<string>(COLOR_EFFECT_IDS);
export const PRINT_SET: ReadonlySet<string> = new Set<string>(PRINT_EFFECT_IDS);
export const OPTICS_SET: ReadonlySet<string> = new Set<string>(OPTICS_EFFECT_IDS);
export const GLITCH_WARP_SET: ReadonlySet<string> = new Set<string>(GLITCH_WARP_EFFECT_IDS);
export const CREATIVE_SET: ReadonlySet<string> = new Set<string>(CREATIVE_EFFECT_IDS);

export const GPU_SHADER_EFFECTS: ReadonlySet<string> = new Set<string>([
  ...COLOR_EFFECT_IDS,
  ...PRINT_EFFECT_IDS,
  ...OPTICS_EFFECT_IDS,
  ...GLITCH_WARP_EFFECT_IDS,
  ...CREATIVE_EFFECT_IDS,
]);

const GPU_FIXED_DITHER_PALETTES = new Set([0, 1, 2, 3, 4, 5, 8, 9, 10, 11]);

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function isPrintGpuEffect(effectId: string, settings: Record<string, number> = {}): boolean {
  if (effectId === 'advancedDithering') {
    const algo = Math.max(0, Math.min(7, Math.floor(finite(settings.algorithm, 1))));
    const pal = Math.max(0, Math.min(11, Math.floor(finite(settings.palette, 0))));
    const gpuAlgo = algo === 2 || algo === 5 || algo === 6;
    return gpuAlgo && GPU_FIXED_DITHER_PALETTES.has(pal);
  }
  return true;
}

export function isGlitchWarpGpuEffect(
  effectId: string,
  settings: Record<string, number> = {}
): boolean {
  if (effectId === 'unifiedGlitch') {
    const preset = Math.max(0, Math.min(6, Math.floor(finite(settings.preset, 0))));
    return preset !== 6;
  }
  return true;
}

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

export function isGpuShaderEffect(
  effectId: string,
  settings: Record<string, number> = {}
): boolean {
  if (!GPU_SHADER_EFFECTS.has(effectId)) return false;
  if (PRINT_SET.has(effectId)) return isPrintGpuEffect(effectId, settings);
  if (GLITCH_WARP_SET.has(effectId)) return isGlitchWarpGpuEffect(effectId, settings);
  if (CREATIVE_SET.has(effectId)) return isCreativeGpuEffect(effectId, settings);
  return true;
}

import {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  BLEND_MODE_INDEX,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  QUAD_VERT_SHADER,
  TONE_RANGE_INDEX,
  type GpuAtlasContext,
  type GpuEffectPlan,
  type GpuStagePass,
  type GpuUniformValue,
} from './shaders/common';
import { COLOR_EFFECT_IDS, buildColorEffectPlan } from './shaders/colorShaders';
import {
  CREATIVE_EFFECT_IDS,
  buildCreativeEffectPlan,
  isCreativeGpuEffect,
} from './shaders/creativeShaders';
import {
  GLITCH_WARP_EFFECT_IDS,
  buildGlitchWarpEffectPlan,
  isGlitchWarpGpuEffect,
} from './shaders/glitchWarpShaders';
import { OPTICS_EFFECT_IDS, buildOpticsEffectPlan } from './shaders/opticsShaders';
import { PRINT_EFFECT_IDS, buildPrintEffectPlan, isPrintGpuEffect } from './shaders/printShaders';

export {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  BLEND_MODE_INDEX,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  QUAD_VERT_SHADER,
  TONE_RANGE_INDEX,
  type GpuAtlasContext,
  type GpuEffectPlan,
  type GpuStagePass,
  type GpuUniformValue,
};

const COLOR_SET: ReadonlySet<string> = new Set<string>(COLOR_EFFECT_IDS);
const PRINT_SET: ReadonlySet<string> = new Set<string>(PRINT_EFFECT_IDS);
const OPTICS_SET: ReadonlySet<string> = new Set<string>(OPTICS_EFFECT_IDS);
const GLITCH_WARP_SET: ReadonlySet<string> = new Set<string>(GLITCH_WARP_EFFECT_IDS);
const CREATIVE_SET: ReadonlySet<string> = new Set<string>(CREATIVE_EFFECT_IDS);

export const GPU_SHADER_EFFECTS: ReadonlySet<string> = new Set<string>([
  ...COLOR_EFFECT_IDS,
  ...PRINT_EFFECT_IDS,
  ...OPTICS_EFFECT_IDS,
  ...GLITCH_WARP_EFFECT_IDS,
  ...CREATIVE_EFFECT_IDS,
]);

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

export function buildGpuEffectPasses(
  effectId: string,
  settings: Record<string, number> = {},
  context: GpuAtlasContext
): GpuEffectPlan | null {
  if (!isGpuShaderEffect(effectId, settings)) return null;
  if (COLOR_SET.has(effectId)) return buildColorEffectPlan(effectId, settings);
  if (PRINT_SET.has(effectId)) return buildPrintEffectPlan(effectId, settings, context);
  if (OPTICS_SET.has(effectId)) return buildOpticsEffectPlan(effectId, settings, context);
  if (GLITCH_WARP_SET.has(effectId)) return buildGlitchWarpEffectPlan(effectId, settings, context);
  if (CREATIVE_SET.has(effectId)) return buildCreativeEffectPlan(effectId, settings, context);
  return null;
}

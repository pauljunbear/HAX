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
import {
  COLOR_SET,
  CREATIVE_SET,
  GLITCH_WARP_SET,
  GPU_SHADER_EFFECTS,
  OPTICS_SET,
  PRINT_SET,
  isGpuShaderEffect,
} from './gpuEffectIds';
import { buildColorEffectPlan } from './shaders/colorShaders';
import { buildCreativeEffectPlan } from './shaders/creativeShaders';
import { buildGlitchWarpEffectPlan } from './shaders/glitchWarpShaders';
import { buildOpticsEffectPlan } from './shaders/opticsShaders';
import { buildPrintEffectPlan } from './shaders/printShaders';

export {
  ATLAS_BLUR_FRAG,
  ATLAS_LUMA_FRAG,
  ATLAS_TENSOR_RAW_FRAG,
  ATLAS_TENSOR_RESOLVE_FRAG,
  BLEND_MODE_INDEX,
  BLIT_TO_SCREEN_FRAG,
  COMPOSITE_FRAG,
  COPY_FRAG,
  GPU_SHADER_EFFECTS,
  QUAD_VERT_SHADER,
  TONE_RANGE_INDEX,
  isGpuShaderEffect,
  type GpuAtlasContext,
  type GpuEffectPlan,
  type GpuStagePass,
  type GpuUniformValue,
};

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

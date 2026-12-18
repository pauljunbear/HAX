import { fileURLToPath } from 'node:url';

// Use the editor's path aliases even when an MCP client starts us outside the repo.
process.env.TSX_TSCONFIG_PATH = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
const { require: load } = await import('tsx/cjs/api');
export const { effectsConfig, getEffectCategory, hiddenLegacyEffects } = load(
  '../src/lib/effects.ts',
  import.meta.url
);
export const { buildSpecs, renderStackInto } = load(
  '../src/lib/effects/renderStack.ts',
  import.meta.url
);
export const { PrefixRenderCache } = load(
  '../src/lib/performance/LayerPipeline.ts',
  import.meta.url
);
export const { compose } = load('../src/lib/randomizer/compose.ts', import.meta.url);
export const { randSeed } = load('../src/lib/randomizer/seed.ts', import.meta.url);
export const { EFFECT_META, MOODS } = load('../src/lib/randomizer/effectMeta.ts', import.meta.url);
export const { LOOKS, getLook, lookToStackLayers } = load(
  '../src/lib/looks/looks.ts',
  import.meta.url
);
export const { parseLayer, parseRecipe, stringifyRecipe, mixPixels, MAX_LAYERS } = load(
  '../src/lib/recipe.ts',
  import.meta.url
);
export const {
  MAX_MASK_POINTS,
  MAX_MASK_STROKES,
  MIN_BRUSH_RADIUS,
  MAX_BRUSH_RADIUS,
  checkMaskUsage,
  maskUsage,
} = load('../src/lib/mask.ts', import.meta.url);
export const { origamiKit } = load('../src/lib/export/origami.ts', import.meta.url);
export const { traceEdge, traceLayers, pixelHex } = load(
  '../src/lib/effects/trace.ts',
  import.meta.url
);
export const { BLENDS, TONES } = load('../src/lib/effects/blend.ts', import.meta.url);
export const { suggestPress, pressRecipe, PRESS_PREVIEW_EDGE } = load(
  '../src/lib/press.ts',
  import.meta.url
);
export const { PRESS_STYLES } = load('../src/lib/effects/pressScreen.ts', import.meta.url);

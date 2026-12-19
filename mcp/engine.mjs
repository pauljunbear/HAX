import { fileURLToPath } from 'node:url';

// Use the editor's path aliases even when an MCP client starts us outside the repo.
process.env.TSX_TSCONFIG_PATH = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
const { register: registerCjs, require: load } = await import('tsx/cjs/api');
registerCjs();
const { register: registerEsm } = await import('tsx/esm/api');
registerEsm();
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
export const { personalCollection } = load('../src/lib/personalCollection.ts', import.meta.url);
export const { STARTER_STOCKS } = load('../src/lib/personalStocks.ts', import.meta.url);
export const { LOOKS, getLook, lookToStackLayers } = load(
  '../src/lib/looks/looks.ts',
  import.meta.url
);
export const { parseLayer, parseRecipe, stringifyRecipe, mixPixels, MAX_LAYERS } = load(
  '../src/lib/recipe.ts',
  import.meta.url
);
export const {
  addSample,
  hasSelection,
  MAX_COLOR_SAMPLES,
  DEFAULT_TOLERANCE,
  DEFAULT_SOFTNESS,
  MAX_MASK_SCALE,
  MIN_MASK_SCALE,
  MAX_MASK_POINTS,
  MAX_MASK_STROKES,
  MIN_BRUSH_RADIUS,
  MAX_BRUSH_RADIUS,
  checkMaskUsage,
  maskUsage,
} = load('../src/lib/mask.ts', import.meta.url);
export const { maskPixel, sampleColor } = load(
  '../src/lib/effects/maskSelection.ts',
  import.meta.url
);
export const { mixMask } = load('../src/lib/effects/maskRaster.ts', import.meta.url);
export const { maskAt, prepareMotionMask } = load('../src/lib/maskMotion.ts', import.meta.url);
export const { origamiArchive, PRESS_GRID } = load(
  '../src/lib/export/pressKit.ts',
  import.meta.url
);
export const { origamiKit } = load('../src/lib/export/origami.ts', import.meta.url);
export const { traceEdge, traceLayers, pixelHex } = load(
  '../src/lib/effects/trace.ts',
  import.meta.url
);
export const { BLENDS, TONES } = load('../src/lib/effects/blend.ts', import.meta.url);
export const { suggestPress, pressRecipe, PRESS_PREVIEW_EDGE, PRESS_PHASES } = load(
  '../src/lib/press.ts',
  import.meta.url
);
export const { PRESS_STYLES } = load('../src/lib/effects/pressScreen.ts', import.meta.url);

export const { MAX_SUBJECT_EDGE, MAX_SUBJECT_DATA, MAX_FEATHER } = load(
  '../src/lib/subject.ts',
  import.meta.url
);
export const { timelineAt, hasTimelineMotion } = load('../src/lib/timeline.ts', import.meta.url);
export const { MAX_KEYFRAMES, MAX_KEY_TRACKS, EASINGS, recordChanges, checkAnimationBudget } = load(
  '../src/lib/keyframes.ts',
  import.meta.url
);

export const { PRINT_CATALOG, PRINT_EFFECTS, printRecipe } = load(
  '../src/lib/printRoom.ts',
  import.meta.url
);
export const { PRINT_EDGE, parsePrintProfile, myPrint } = load(
  '../src/lib/printProfile.ts',
  import.meta.url
);
export const { parseTaste, recommendStocks } = load('../src/lib/taste.ts', import.meta.url);
export const { PRINT_FINISHES, meterPhoto, finishSettings, setPrint } = load(
  '../src/lib/development.ts',
  import.meta.url
);

/**
 * renderStack — the ONE source of truth for turning a serializable effect stack
 * into pixels. Imported by BOTH the main thread (ImageEditor) and the render
 * worker, so the two produce byte-identical output by construction (the
 * preview == export + goldenEffects determinism invariants depend on this).
 *
 * Filter kernels consume RGBA buffers directly in Studio, workers and Node.
 */

import { applyEffect } from './cpuRuntime';
import {
  buildLayerMeta,
  buildSpecs as buildSpecsWithResolver,
  type ClosureResult,
  type EffectResolver,
  type LayerMetaSpec,
  type SerializableLayer,
} from './renderStackMeta';
import { PrefixRenderCache } from '../performance/LayerPipeline';
import type { LayerSpec, PipelineImage } from '../performance/LayerPipeline';

export { buildLayerMeta, buildSpecsWithResolver };
export type { ClosureResult, EffectResolver, LayerMetaSpec, LayerSpec, SerializableLayer };

/**
 * Reconstruct each layer's filter closure via applyEffect and assemble the
 * LayerSpec array. `closureCache` (optional) memoizes built closures keyed by
 * effectId+settings, exactly like ImageEditor's effectCacheRef did.
 *
 * Composite edits invalidate the rendered prefix but reuse the filter closure.
 */
export async function buildSpecs(
  layers: SerializableLayer[],
  closureCache?: Map<string, ClosureResult>
): Promise<LayerSpec[]> {
  return buildSpecsWithResolver(layers, applyEffect as unknown as EffectResolver, closureCache);
}

/**
 * Render `layers` into `img` IN PLACE through a prefix cache, reusing the
 * longest cached prefix. Returns the number of layers actually recomputed.
 */
export async function renderStackInto(
  img: PipelineImage,
  layers: SerializableLayer[],
  prefixCache: PrefixRenderCache,
  closureCache?: Map<string, ClosureResult>
): Promise<number> {
  const specs = await buildSpecs(layers, closureCache);
  return prefixCache.render(img, specs);
}

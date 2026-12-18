/**
 * LayerPipeline - prefix-cached effect-stack renderer.
 *
 * The live editor previously handed the whole filter chain to Konva's
 * node.cache(), which re-runs EVERY layer's pixel loop on every slider tick.
 * This pipeline runs the stack as a single composite filter and caches the
 * cumulative ImageData after each layer, keyed by the signature of the layers
 * applied so far (plus the buffer dimensions). Editing layer k then reuses the
 * cached result of layers [0..k-1] and only recomputes [k..N].
 *
 * Correctness is byte-identical by construction: reusing a cached prefix is the
 * same bytes as recomputing it (proven by the cached == uncached test). Konva
 * still owns rasterisation and display, so this is a contained change.
 */

import { blendAdjustment, type Compositing } from '../effects/blend';
import { hasBaseSelection } from '../mask';
import { mixMask, rasterMask } from '../effects/maskRaster';
import { getBufferPool } from './BufferPool';

export interface PipelineImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

// A filter mutates the image in place. Custom effects are closures (ignore
// `this`); Konva built-ins read params via getter functions on `this`.
export type PipelineFilter = (img: PipelineImage) => void;

export interface LayerSpec extends Compositing {
  /** Stable identity of the filter, settings and compositing controls. */
  sig: string;
  /** Effect id, used to route a layer to the GPU path when supported. */
  effectId?: string;
  filter: PipelineFilter;
  /** Params for Konva built-in filters (empty for custom closures). */
  params: Record<string, number>;
  /** The layer's raw settings — carried so the GPU path can rebuild a LUT for
   *  closure-baked custom effects (which return empty `params`). */
  settings?: Record<string, number>;
  /** Layer blend opacity (0..1). <1 blends this layer's output over its input. */
  opacity?: number;
}

/**
 * A `this` for Konva built-in filters, exposing each param as a getter
 * function (e.g. this.brightness()). Missing params default to 0, matching the
 * old behaviour where node filter props were reset to 0 before each render.
 */
export function filterThis(params: Record<string, number>): unknown {
  return new Proxy(
    {},
    {
      get: (_t, prop) => () => (typeof prop === 'string' ? (params[prop] ?? 0) : 0),
    }
  );
}

// Some effects also expose an internal opacity. Use one blend rule for those
// controls and for the opacity of the layer itself, including transparent PNGs.
export function withOpacity(filter: PipelineFilter, opacity = 1): PipelineFilter {
  if (opacity >= 1) return filter;
  return function (this: unknown, img) {
    composite(img, filter, this, opacity);
  };
}

// Share the operation order with interactive previews, including half-byte rounding and alpha.
export function mixLayerStrength(
  before: Uint8ClampedArray,
  filtered: Uint8ClampedArray,
  opacity: number,
  target = filtered
) {
  const inv = 1 - opacity;
  for (let i = 0; i < before.length; i++) {
    target[i] = filtered[i] * opacity + before[i] * inv;
  }
}

function composite(
  img: PipelineImage,
  filter: PipelineFilter,
  context: unknown,
  opacity: number,
  { blend = 'normal', tone = 'all', mask }: Compositing = {}
): void {
  if (opacity <= 0) return;
  if (
    mask &&
    !hasBaseSelection(mask) &&
    !mask.strokes.some(stroke => stroke.mode === 'paint' && stroke.opacity > 0)
  ) {
    if (!mask.inverted) return;
    mask = undefined;
  }
  const plain = blend === 'normal' && tone === 'all';
  if (plain && opacity >= 1 && !mask) {
    filter.call(context, img);
    return;
  }
  const pool = getBufferPool();
  const before = pool.acquireFrom(img.data);
  try {
    filter.call(context, img);
    if (!plain) {
      blendAdjustment(before, img.data, blend, tone, opacity);
    } else if (opacity < 1) {
      mixLayerStrength(before, img.data, opacity);
    }
    if (mask) mixMask(before, img.data, rasterMask(mask, img.width, img.height, before));
  } finally {
    pool.release(before);
  }
}

export function applyLayer(img: PipelineImage, spec: LayerSpec): void {
  composite(img, spec.filter, filterThis(spec.params), spec.opacity ?? 1, spec);
}

function cloneImage(img: PipelineImage): PipelineImage {
  return { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
}

export class PrefixRenderCache {
  private cache = new Map<string, PipelineImage>();
  private retainedBytes = 0;

  constructor(
    private readonly max = 12,
    private readonly maxBytes = 64 * 1024 * 1024
  ) {}

  clear(): void {
    this.cache.clear();
    this.retainedBytes = 0;
  }

  size(): number {
    return this.cache.size;
  }

  // LRU touch: re-insert so most-recently-used is last; evict oldest over cap.
  private touch(key: string, val: PipelineImage): void {
    if (this.cache.delete(key)) this.retainedBytes -= val.data.byteLength;
    this.cache.set(key, val);
    this.retainedBytes += val.data.byteLength;
    while (this.cache.size > this.max || this.retainedBytes > this.maxBytes) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.retainedBytes -= this.cache.get(oldest)!.data.byteLength;
      this.cache.delete(oldest);
    }
  }

  /**
   * Apply `specs` to `source` IN PLACE (Konva expects the passed ImageData to
   * be mutated), reusing the longest cached matching prefix. Returns the number
   * of layers actually recomputed (0 == fully cached) for tests/metrics.
   */
  render(source: PipelineImage, specs: LayerSpec[]): number {
    const dimsKey = `${source.width}x${source.height}`;

    if (this.max <= 0 || source.data.byteLength > this.maxBytes) {
      this.renderUncached(source, specs);
      return specs.length;
    }

    // A later checkpoint can still exist after its ancestors were evicted.
    // Every key includes its full chain, so a gap does not invalidate that hit.
    const signatures: string[] = [];
    let prefixSig = dimsKey;
    let start = 0;
    let startImage: PipelineImage | null = null;
    for (let k = 0; k < specs.length; k++) {
      prefixSig += `|${specs[k].sig}`;
      signatures.push(prefixSig);
      const hit = this.cache.get(prefixSig);
      if (!hit) continue;
      start = k + 1;
      startImage = hit;
      this.touch(prefixSig, hit);
    }

    // Start from the cached prefix (if any), else from the raw source.
    if (startImage) source.data.set(startImage.data);

    let recomputed = 0;
    for (let k = start; k < specs.length; k++) {
      applyLayer(source, specs[k]);
      recomputed++;
      // Never copy frames that the remainder of this same render would evict.
      const remaining = specs.length - k;
      if (remaining <= this.max && remaining * source.data.byteLength <= this.maxBytes) {
        this.touch(signatures[k], cloneImage(source));
      }
    }
    return recomputed;
  }

  /** Full recompute with no caching - for equivalence testing. */
  renderUncached(source: PipelineImage, specs: LayerSpec[]): void {
    for (const spec of specs) applyLayer(source, spec);
  }
}

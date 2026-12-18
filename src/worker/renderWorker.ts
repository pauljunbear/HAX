/// <reference lib="webworker" />
/**
 * renderWorker — runs the effect stack OFF the main thread.
 *
 * The worker shares the CPU filter specifications with exports. Studio can
 * collapse channel-only effects into a byte table. It owns the rasterized
 * source plus a PrefixRenderCache, so editing layer k recomputes only [k..N],
 * and returns the processed pixels as a TRANSFERABLE ArrayBuffer (zero-copy).
 *
 * Konva's filter functions run without a DOM (Konva.isBrowser === false), so
 * Konva built-ins (contrast/HSL/blur/…) work here too. Custom seeded effects
 * (film, grain, pro) are deterministic from settings.seed.
 */

import { buildSpecs } from '../lib/effects/renderStack';
import { StudioRenderer } from '../lib/webgl/studioRenderer';
import type { SerializableLayer, ClosureResult } from '../lib/effects/renderStack';
import { PrefixRenderCache } from '../lib/performance/LayerPipeline';

type SetSourceMsg = {
  type: 'setSource';
  id?: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
};
type RenderMsg = { type: 'render'; id: number; layers: SerializableLayer[]; accelerate?: boolean };
import { traceLayers } from '../lib/effects/trace';
import { renderFullFrame } from '../lib/export/fullFrame';
import type { Recipe } from '../lib/recipe';
type ExportMsg = {
  type: 'export';
  id: number;
  frame: ImageData;
  recipe: Recipe;
  accelerate?: boolean;
};
type TraceMsg = { type: 'trace'; id: number; frame: ImageData; recipe: Recipe };
type InMsg = TraceMsg | SetSourceMsg | RenderMsg | ExportMsg;

const ctx = self as unknown as DedicatedWorkerGlobalScope;

let source: {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  cache: PrefixRenderCache;
  preview: StudioRenderer;
} | null = null;
const closureCache = new Map<string, ClosureResult>();

ctx.onmessage = async (e: MessageEvent<InMsg>) => {
  const msg = e.data;

  if (msg.type === 'export' || msg.type === 'trace') {
    const { frame, recipe, id } = msg;
    try {
      if (msg.type === 'trace') {
        const frames = await traceLayers(frame, recipe);
        // Hidden layers share a plane. Transfer each underlying buffer only once.
        const buffers = Array.from(new Set(frames.map(plane => plane.data.buffer as ArrayBuffer)));
        ctx.postMessage({ type: 'traced', id, frames }, buffers);
        return;
      }
      const renderer = msg.accelerate ? new StudioRenderer('export') : undefined;
      const engine = await renderFullFrame(frame, recipe, renderer);
      ctx.postMessage({ type: 'exported', id, frame, engine }, [frame.data.buffer]);
    } catch (error) {
      ctx.postMessage({
        type: 'error',
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }
  if (msg.type === 'setSource') {
    // A pending render must never fill the next image’s cache after an await.
    source = {
      cache: new PrefixRenderCache(),
      preview: new StudioRenderer('preview'),
      data: new Uint8ClampedArray(msg.buffer),
      width: msg.width,
      height: msg.height,
    };
    ctx.postMessage({ type: 'sourceSet', id: msg.id, width: msg.width, height: msg.height });
    return;
  }

  if (msg.type === 'render') {
    if (!source) {
      ctx.postMessage({ type: 'error', id: msg.id, error: 'render before setSource' });
      return;
    }
    try {
      // Render into a COPY so the source survives for the next edit.
      const data = new Uint8ClampedArray(source.data);
      const img = { data, width: source.width, height: source.height };
      const { cache, preview } = source;
      const specs = await buildSpecs(msg.layers, closureCache);
      const { recomputed, engine } = msg.accelerate
        ? preview.render(img, specs, cache)
        : { recomputed: cache.render(img, specs), engine: undefined };
      ctx.postMessage(
        {
          type: 'rendered',
          id: msg.id,
          width: img.width,
          height: img.height,
          recomputed,
          engine,
          buffer: data.buffer,
        },
        [data.buffer]
      );
    } catch (err) {
      ctx.postMessage({
        type: 'error',
        id: msg.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};

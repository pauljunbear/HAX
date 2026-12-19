import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Columns2, Eye, Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { buildSpecs } from '@/lib/effects/renderStack';
import { applyLayer } from '@/lib/performance/LayerPipeline';
import { GpuStage, type GpuLayerSpec } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuShaderLibrary';
import { blend, draw, raster, Session } from './surface';
import type { Recipe } from '@/lib/recipe';

function gpuPreferenceEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('hax:gpu') !== '0';
  } catch {
    return true;
  }
}

type Result = { data: Uint8ClampedArray; recomputed: number; path: string };
type Request = { key: string; layers: Recipe['layers'] };
export function usePreviewSize(image: HTMLImageElement | null) {
  const [fullSize, setFullSize] = useState(false);
  const canProof =
    image &&
    Math.max(image.naturalWidth, image.naturalHeight) > 1440 &&
    image.naturalWidth * image.naturalHeight <= 8_000_000 &&
    Math.max(image.naturalWidth, image.naturalHeight) <= 8192;
  const edge = canProof && fullSize ? 8192 : 1440;
  return { fullSize, setFullSize, canProof, edge };
}

// Only the plain, solitary layer has the original as its exact blend input.
// Never move masks, tone ranges, blend modes or intervening effects across this boundary.
export function localStrength(layers: Recipe['layers']) {
  const layer = layers[0];
  return (
    layers.length === 1 &&
    layer.visible &&
    !layer.mask &&
    (!layer.blend || layer.blend === 'normal') &&
    (!layer.tone || layer.tone === 'all')
  );
}

export default function Stage({
  resolution,
  image,
  recipe,
  held,
  setHeld,
  onError,
  quiet,
  children,
}: {
  quiet?: boolean;
  children?: React.ReactNode;
  resolution: ReturnType<typeof usePreviewSize>;
  image: HTMLImageElement | null;
  recipe: Recipe;
  held: boolean;
  setHeld: (v: boolean) => void;
  onError: (text: string) => void;
}) {
  const before = useRef<HTMLCanvasElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState('Loading photo');
  const [summary, setSummary] = useState('');
  const { fullSize, setFullSize, canProof, edge } = resolution;
  const hasMask = useMemo(
    () => recipe.layers.some(l => l.visible && Boolean(l.mask)),
    [recipe.layers]
  );
  const [gpuFailed, setGpuFailed] = useState(false);
  const useGpu = !gpuFailed && !hasMask && gpuPreferenceEnabled();
  // A newly selected stack is pending even before the next animation frame.
  const [settled, setSettled] = useState('');
  const direct = !useGpu && !!quiet && edge <= 1440 && localStrength(recipe.layers);
  const strength = direct ? recipe.layers[0].opacity : 1;
  const key = useMemo(
    () =>
      JSON.stringify([
        edge,
        useGpu ? 'gpu' : '2d',
        useGpu ? recipe.mix : 1,
        recipe.layers
          .filter(l => l.visible)
          .map(l => [
            l.effectId,
            l.settings,
            l.text ?? '',
            direct ? 1 : l.opacity,
            l.blend,
            l.tone,
            l.mask,
          ]),
      ]),
    [edge, useGpu, recipe.mix, recipe.layers, direct]
  );
  const busy = settled !== key;
  const [split, setSplit] = useState(false);
  const [cut, setCut] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [frame, setFrame] = useState<{ source: ImageData; result: Result; key: string } | null>(
    null
  );
  const sourceFrameRef = useRef<ImageData | null>(null);
  const draggingRange = useRef(false);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type === 'range') {
        draggingRange.current = true;
      }
    };
    const up = () => {
      draggingRange.current = false;
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);
  const enqueue = useRef<((req: Request & { mix: number }) => void) | null>(null);
  useEffect(() => {
    if (!image) return;
    const photo = image;
    let session: Session | null = null;
    let gpu: GpuStage | null = null;
    let gpuCanvas: HTMLCanvasElement | null = null;
    let onContextLost: ((e: Event) => void) | null = null;
    let alive = true;
    let pending: (Request & { mix: number }) | undefined;
    let running = false;
    let last = '';
    let inFlight = '';
    let source: ImageData;
    let proxySource: ImageData | null = null;
    let proxySession: Session | null = null;
    const cpuFallbackCache = new Map<string, Awaited<ReturnType<typeof buildSpecs>>[number]>();
    let settleTimer: number | null = null;

    try {
      source = raster(photo, edge);
      sourceFrameRef.current = source;
    } catch {
      onError(
        edge > 1440
          ? 'Cannot show full resolution. Switch Full res off to return to preview.'
          : 'Could not read the photo. Try a smaller file.'
      );
      return;
    }

    if (useGpu && canvas.current) {
      gpuCanvas = document.createElement('canvas');
      gpuCanvas.width = source.width;
      gpuCanvas.height = source.height;
      onContextLost = (e: Event) => {
        e.preventDefault();
        if (alive) setGpuFailed(true);
      };
      gpuCanvas.addEventListener('webglcontextlost', onContextLost, false);
      const candidate = new GpuStage(gpuCanvas);
      if (candidate.isSupported() && candidate.setSource(source)) {
        gpu = candidate;
        if (canvas.current) draw(canvas.current, source);
      } else {
        gpuCanvas.removeEventListener('webglcontextlost', onContextLost, false);
        onContextLost = null;
        candidate.dispose();
        gpuCanvas.width = 0;
        gpuCanvas = null;
        queueMicrotask(() => {
          if (alive) setGpuFailed(true);
        });
        return;
      }
    } else {
      session = new Session(source);
      if (canvas.current) draw(canvas.current, source);
    }

    const runCpuFallback = async (
      img: { width: number; height: number; data: Uint8ClampedArray },
      layer: GpuLayerSpec
    ) => {
      const cacheKey = `${layer.effectId}:${JSON.stringify(layer.settings)}:${layer.text ?? ''}`;
      let spec = cpuFallbackCache.get(cacheKey);
      if (!spec) {
        const specs = await buildSpecs([
          { effectId: layer.effectId, settings: layer.settings, text: layer.text },
        ]);
        spec = specs[0];
        if (spec) {
          cpuFallbackCache.set(cacheKey, spec);
          if (cpuFallbackCache.size > 24) {
            const oldest = cpuFallbackCache.keys().next().value;
            if (oldest !== undefined) cpuFallbackCache.delete(oldest);
          }
        }
      }
      // Route through applyLayer (with opacity=1, unblended — GpuStage composites)
      // so Konva `this`-bound filters (`blur`, `pixelate`) receive filterThis(spec.params)!
      if (spec) {
        applyLayer(img, {
          ...spec,
          opacity: 1,
          blend: undefined,
          tone: undefined,
          mask: undefined,
        });
      }
    };

    // Coalesce drag events to one in-flight render and the latest requested stack.
    async function run() {
      running = true;
      let attempted = '';
      try {
        while (pending && alive) {
          const current = pending;
          inFlight = attempted = current.key;
          pending = undefined;

          if (gpu) {
            const gpuLayers: GpuLayerSpec[] = current.layers.map((l, idx) => ({
              sig: `l${idx}`,
              effectId: l.effectId,
              settings: (l.settings || {}) as Record<string, number>,
              text: l.text,
              visible: l.visible,
              opacity: l.opacity,
              blend: l.blend,
              tone: l.tone,
            }));
            const start = performance.now();
            const res = await gpu.renderStack(gpuLayers, {
              mix: current.mix,
              cpuFallback: runCpuFallback,
            });
            if (!alive) break;
            if (!res) {
              setGpuFailed(true);
              return;
            }
            if (pending) continue;
            // Zero-readback GPU-to-GPU surface blit onto the visible 2D canvas so
            // browser Save/Copy Image and 2D pixel probes work seamlessly with WebGL2.
            if (canvas.current && gpuCanvas) {
              if (canvas.current.width !== gpuCanvas.width) canvas.current.width = gpuCanvas.width;
              if (canvas.current.height !== gpuCanvas.height)
                canvas.current.height = gpuCanvas.height;
              const ctx2d = canvas.current.getContext('2d');
              if (ctx2d) {
                ctx2d.clearRect(0, 0, canvas.current.width, canvas.current.height);
                ctx2d.drawImage(gpuCanvas, 0, 0);
              }
            }
            last = current.key;
            setSettled(current.key);
            const timing = Math.max(0.1, Math.round((performance.now() - start) * 10) / 10);
            const n = res.gpuLayers + res.cpuLayers;
            const label =
              res.cpuLayers > 0 && res.gpuLayers > 0
                ? 'GPU + CPU'
                : res.cpuLayers > 0
                  ? 'Hybrid CPU'
                  : 'GPU';
            setSummary(
              res.path === 'gpu-blit' && n === 0 && res.cachedHits === 0
                ? 'Original'
                : n === 0
                  ? `Cached GPU (${timing} ms)`
                  : `${n} ${n === 1 ? 'layer' : 'layers'} on ${label} in ${timing} ms`
            );
            setStatus(
              res.path === 'gpu-blit' && n === 0 && res.cachedHits === 0
                ? 'Original'
                : `${label} / ${timing} ms / ${n} recalculated`
            );
            continue;
          }

          if (!session) continue;
          const active = current.layers.filter(l => l.visible && l.opacity > 0);
          const needsProxy =
            draggingRange.current &&
            edge > 720 &&
            active.some(
              l => !isGpuShaderEffect(l.effectId, (l.settings || {}) as Record<string, number>)
            );

          const start = performance.now();
          if (needsProxy) {
            if (!proxySource) {
              proxySource = raster(photo, 720);
              proxySession = new Session(proxySource);
            }
            const proxyResult = await proxySession!.render(current.layers);
            if (!alive || pending) continue;
            setFrame({ source: proxySource, result: proxyResult, key: current.key });
            if (settleTimer !== null) window.clearTimeout(settleTimer);
            settleTimer = window.setTimeout(() => {
              if (alive && !draggingRange.current) {
                pending = current;
                if (!running) void run();
              }
            }, 60);
            continue;
          }

          const result = await session.render(current.layers);
          if (!alive || pending) continue;
          last = current.key;
          setSettled(current.key);
          setFrame({ source: session.source, result, key: current.key });
          const timing = Math.round(performance.now() - start);
          const n = result.recomputed;
          setSummary(
            result.path === 'Source'
              ? 'Original'
              : n === 0
                ? 'Cached preview'
                : n + (n === 1 ? ' layer' : ' layers') + ' updated in ' + timing + ' ms'
          );
          setStatus(
            result.path === 'Source'
              ? 'Original'
              : result.path + ' / ' + timing + ' ms / ' + result.recomputed + ' recalculated'
          );
        }
      } catch {
        if (alive) {
          last = '';
          setSettled(attempted);
          setStatus('Preview failed');
          setSummary('Preview failed');
          onError('Preview failed. Undo the last edit or try a smaller image.');
        }
      } finally {
        running = false;
        if (alive && pending) void run();
      }
    }
    enqueue.current = req => {
      if (!running && last === req.key) return;
      if (running && inFlight === req.key) {
        pending = undefined;
        return;
      }
      pending = req;
      if (!running) void run();
    };
    return () => {
      alive = false;
      enqueue.current = null;
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      if (gpuCanvas && onContextLost) {
        gpuCanvas.removeEventListener('webglcontextlost', onContextLost, false);
      }
      gpu?.dispose();
      if (gpuCanvas) gpuCanvas.width = 0;
      session?.close();
      proxySession?.close();
    };
  }, [image, onError, edge, useGpu]);
  useEffect(() => {
    if (!image) return;
    const layers = direct ? [{ ...recipe.layers[0], opacity: 1 }] : recipe.layers;
    const id = requestAnimationFrame(() => enqueue.current?.({ key, layers, mix: recipe.mix }));
    return () => cancelAnimationFrame(id);
  }, [image, recipe.layers, recipe.mix, key, direct]);
  useLayoutEffect(() => {
    if (!useGpu && canvas.current && frame && frame.key === key)
      draw(canvas.current, blend(frame.source, frame.result.data, recipe.mix, strength));
  }, [useGpu, frame, recipe.mix, strength, key]);

  useEffect(() => {
    // Always read sourceFrameRef.current first so switching photos or 2D<->GPU
    // never paints a stale previous-photo frame onto the Split/Hold overlay.
    const src = sourceFrameRef.current ?? frame?.source;
    if (before.current && src) draw(before.current, src);
  }, [frame?.source, held, split, image, edge]);
  const aspect = image ? image.naturalWidth / image.naturalHeight : 1;
  return (
    <section className="hx-stage" aria-label="Photo">
      <div className="hx-viewport">
        <div className="hx-mat" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}>
          {image && (
            <div
              className="hx-photo"
              style={{ width: 'min(100cqw, ' + aspect * 100 + 'cqh)', aspectRatio: String(aspect) }}
            >
              <canvas
                ref={canvas}
                aria-label="Edited preview"
                aria-busy={busy}
                data-render={status}
              />
              {(split || held) && (
                <canvas
                  ref={before}
                  aria-label="Original photo"
                  style={{ clipPath: held ? 'none' : 'inset(0 ' + (100 - cut) + '% 0 0)' }}
                />
              )}
              {split && !held && (
                <>
                  <span className="hx-divider" style={{ left: cut + '%' }}>
                    <Columns2 size={16} />
                  </span>
                  <input
                    className="hx-split"
                    aria-label="Split position"
                    type="range"
                    min="0"
                    max="100"
                    value={cut}
                    onChange={e => setCut(e.target.valueAsNumber)}
                  />
                </>
              )}
              {children}
              {(split || held) && <span className="hx-caption">Original</span>}
              {split && !held && <span className="hx-caption end">Edited</span>}
            </div>
          )}
        </div>
      </div>
      {!quiet && (
        <div className="hx-controls">
          <button
            aria-pressed={split}
            onClick={() => setSplit(!split)}
            title="Slide between original and edit"
          >
            <Columns2 />
            Split
          </button>
          <button
            className="hx-hold"
            aria-pressed={held}
            title="Hold to see the original (Space)"
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setHeld(true);
            }}
            onLostPointerCapture={() => setHeld(false)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') setHeld(true);
            }}
            onKeyUp={() => setHeld(false)}
            onBlur={() => setHeld(false)}
          >
            <Eye />
            Hold<span> original</span>
          </button>
          {canProof && (
            <button
              className="hx-detail"
              aria-label="Full resolution preview"
              aria-pressed={fullSize}
              title={
                fullSize
                  ? 'Return to quick preview'
                  : 'Check effects and masks at export resolution'
              }
              onClick={() => {
                setSettled('');
                setFrame(null);
                setFullSize(v => !v);
              }}
            >
              Full res
            </button>
          )}
          <div className="hx-readout" title={status}>
            {busy ? 'Rendering…' : summary}
          </div>
          <button aria-label="Zoom out" disabled={zoom === 1} onClick={() => setZoom(zoom - 0.5)}>
            <ZoomOut />
          </button>
          <button onClick={() => setZoom(1)} title="Fit photo">
            <Maximize />
            {zoom === 1 ? 'Fit' : zoom + '×'}
          </button>
          <button aria-label="Zoom in" disabled={zoom === 4} onClick={() => setZoom(zoom + 0.5)}>
            <ZoomIn />
          </button>
        </div>
      )}
    </section>
  );
}

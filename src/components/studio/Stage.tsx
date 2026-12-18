import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Columns2, Eye, Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { blend, draw, raster, Session } from './surface';
import type { Recipe } from '@/lib/recipe';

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
  // A newly selected stack is pending even before the next animation frame.
  const [settled, setSettled] = useState('');
  const direct = !!quiet && edge <= 1440 && localStrength(recipe.layers);
  const strength = direct ? recipe.layers[0].opacity : 1;
  const key = useMemo(
    () =>
      JSON.stringify([
        edge,
        recipe.layers
          .filter(l => l.visible)
          .map(l => [l.effectId, l.settings, direct ? 1 : l.opacity, l.blend, l.tone, l.mask]),
      ]),
    [edge, recipe.layers, direct]
  );
  const busy = settled !== key;
  const [split, setSplit] = useState(false);
  const [cut, setCut] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [frame, setFrame] = useState<{ source: ImageData; result: Result; key: string } | null>(
    null
  );
  const enqueue = useRef<((req: Request) => void) | null>(null);
  useEffect(() => {
    if (!image) return;
    let session: Session;
    let alive = true;
    let pending: Request | undefined;
    let running = false;
    let last = '';
    let inFlight = '';
    try {
      const source = raster(image, edge);
      session = new Session(source);
      if (canvas.current) draw(canvas.current, source);
    } catch {
      onError(
        edge > 1440
          ? 'Cannot show full resolution. Switch Full res off to return to preview.'
          : 'Could not read the photo. Try a smaller file.'
      );
      return;
    }
    // Coalesce drag events to one in-flight render and the latest requested stack.
    async function run() {
      running = true;
      let attempted = '';
      try {
        while (pending && alive) {
          const current = pending;
          inFlight = attempted = current.key;
          pending = undefined;
          const start = performance.now();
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
      session.close();
    };
  }, [image, onError, edge]);
  useEffect(() => {
    if (!image) return;
    const layers = direct ? [{ ...recipe.layers[0], opacity: 1 }] : recipe.layers;
    const id = requestAnimationFrame(() => enqueue.current?.({ key, layers }));
    return () => cancelAnimationFrame(id);
  }, [image, recipe.layers, key, direct]);
  useLayoutEffect(() => {
    if (canvas.current && frame && frame.key === key)
      draw(canvas.current, blend(frame.source, frame.result.data, recipe.mix, strength));
  }, [frame, recipe.mix, strength, key]);

  useEffect(() => {
    if (before.current && frame) draw(before.current, frame.source);
  }, [frame?.source, held, split]);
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

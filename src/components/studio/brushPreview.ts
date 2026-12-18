import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invertCoverage, applyStroke, mixMask } from '@/lib/effects/maskRaster';
import type { BrushMask, BrushStroke } from '@/lib/mask';
import type { Recipe } from '@/lib/recipe';
import { Session, raster, draw, blend } from './surface';

export type View = 'Result' | 'Overlay' | 'Mask';
type Pair = { source: ImageData; before: Uint8ClampedArray; after: Uint8ClampedArray };

// Retain one un-inverted buffer. A new stroke shares the immutable prefix
// with the last mark. Undo, replacement and branches rebuild if needed.
export function coverageFor(width: number, height: number) {
  let previous: BrushStroke[] = [];
  let data = new Uint8ClampedArray(width * height);
  return (strokes: BrushStroke[]) => {
    const extendsPrevious =
      strokes.length >= previous.length && previous.every((stroke, i) => stroke === strokes[i]);
    if (extendsPrevious && strokes.length === previous.length) return data;
    const next = extendsPrevious ? data.slice() : new Uint8ClampedArray(width * height);
    for (let i = extendsPrevious ? previous.length : 0; i < strokes.length; i++)
      applyStroke(next, strokes[i], width, height);
    previous = strokes;
    data = next;
    return next;
  };
}

function paintMap(
  canvas: HTMLCanvasElement,
  coverage: Uint8ClampedArray,
  width: number,
  height: number,
  tint: boolean
) {
  const frame = new ImageData(width, height);
  const pixels = frame.data;
  for (let i = 0, j = 0; i < coverage.length; i++, j += 4) {
    const v = coverage[i];
    pixels[j] = tint ? 255 : v;
    pixels[j + 1] = tint ? 78 : v;
    pixels[j + 2] = tint ? 39 : v;
    pixels[j + 3] = tint ? v * 0.58 : 255;
  }
  draw(canvas, frame);
}

export function useBrushPreview(
  image: HTMLImageElement,
  recipe: Recipe,
  index: number,
  mask: BrushMask,
  live: BrushStroke | undefined,
  view: View
) {
  const photo = useRef<HTMLCanvasElement>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const [pair, setPair] = useState<Pair>();
  const [error, fail] = useState('');
  const [settled, setSettled] = useState<BrushMask>();
  const enqueue = useRef<((draft: BrushMask) => void) | null>(null);
  const last = !recipe.layers.slice(index + 1).some(layer => layer.visible && layer.opacity > 0);

  useEffect(() => {
    let closed = false;
    let session: Session | undefined;
    let pending: BrushMask | undefined;
    let running = false;
    const failed = () => {
      if (!closed) fail('Preview failed. Close the brush and try a smaller photo.');
    };
    async function setup() {
      const source = raster(image, 1440);
      const worker = (session = new Session(source));
      const layer = recipe.layers[index];
      if (last) {
        // Only the mix changes during painting. Render the costly effect once.
        const prefix = recipe.layers.slice(0, index);
        const before = await worker.render(prefix);
        if (closed) return;
        const after = await worker.render([...prefix, { ...layer, mask: undefined }]);
        if (!closed) setPair({ source, before: before.data, after: after.data });
        return;
      }
      // Later layers can depend on every input pixel. Recompute the actual stack
      // on release and skip superseded requests, including a rapid undo / redo.
      async function run() {
        running = true;
        try {
          while (pending && !closed) {
            const current = pending;
            pending = undefined;
            const layers = recipe.layers.slice();
            layers[index] = { ...layer, mask: current };
            const result = await worker.render(layers);
            if (!closed && !pending && photo.current) {
              draw(photo.current, blend(source, result.data, recipe.mix));
              setSettled(current);
            }
          }
        } catch {
          failed();
        } finally {
          running = false;
        }
      }
      enqueue.current = draft => {
        pending = draft;
        if (!running) void run();
      };
    }
    void setup().catch(failed);
    return () => {
      closed = true;
      enqueue.current = null;
      session?.close();
    };
  }, [image, recipe, index, last]);
  useEffect(() => {
    enqueue.current?.(mask);
  }, [mask]);

  const scale = Math.min(1, 1440 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const readCoverage = useMemo(() => coverageFor(width, height), [width, height]);
  const base = readCoverage(mask.strokes);
  const hasMark = useMemo(
    () => mask.strokes.length > 0 && base.some(v => (mask.inverted ? v !== 255 : v > 0)),
    [mask, base]
  );
  const coverage = useMemo(() => {
    if (!live && !mask.inverted) return base;
    const next = base.slice();
    if (live) applyStroke(next, live, width, height);
    if (mask.inverted) invertCoverage(next);
    return next;
  }, [base, live, mask.inverted, width, height]);
  const showMap = view !== 'Result' || (!!live && !last);
  useLayoutEffect(() => {
    if (showMap && map.current) paintMap(map.current, coverage, width, height, view !== 'Mask');
  }, [coverage, width, height, view, showMap]);
  useLayoutEffect(() => {
    if (!pair || !photo.current) return;
    const pixels = pair.after.slice();
    mixMask(pair.before, pixels, coverage);
    draw(photo.current, blend(pair.source, pixels, recipe.mix));
  }, [pair, coverage, recipe.mix]);
  return { photo, map, showMap, error, hasMark, busy: !error && (last ? !pair : mask !== settled) };
}

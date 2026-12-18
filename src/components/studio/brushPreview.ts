import { subjectCoverage, unionCoverage } from '@/lib/subject';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invertCoverage, applyStroke, mixMask, sampleColor } from '@/lib/effects/maskRaster';
import type { BrushMask, BrushStroke, RGB } from '@/lib/mask';
import { maskPixel, prepareColorRange, rangeCoverage } from '@/lib/effects/maskSelection';
import type { Recipe } from '@/lib/recipe';
import { colorSuggestions } from './toneSamples';
import { prepareLayer, Session, raster, draw, blend } from './surface';

export type View = 'Result' | 'Overlay' | 'Mask' | 'Input';
type Pair = Awaited<ReturnType<typeof prepareLayer>>;

// Retain one un-inverted buffer. A new stroke shares the immutable prefix
// with the last mark. Undo, replacement and branches rebuild if needed.
export function coverageFor(
  width: number,
  height: number,
  before?: Uint8ClampedArray,
  initial: Uint8ClampedArray = new Uint8ClampedArray(width * height)
) {
  let previous: BrushStroke[] = [];
  let data = initial;
  return (strokes: BrushStroke[]) => {
    const extendsPrevious =
      strokes.length >= previous.length && previous.every((stroke, i) => stroke === strokes[i]);
    if (extendsPrevious && strokes.length === previous.length) return data;
    const next = extendsPrevious ? data.slice() : initial.slice();
    for (let i = extendsPrevious ? previous.length : 0; i < strokes.length; i++)
      applyStroke(next, strokes[i], width, height, before);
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
  view: View,
  previewEdge: number
) {
  const photo = useRef<HTMLCanvasElement>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const maskAtStart = useMemo(() => (mask.motion ? { ...mask, motion: undefined } : mask), [mask]);
  const [pair, setPair] = useState<Pair>();
  const [error, fail] = useState('');
  const [settled, setSettled] = useState<BrushMask>();
  const enqueue = useRef<((draft: BrushMask) => void) | null>(null);
  const last = !!pair?.after;

  useEffect(() => {
    let closed = false;
    let session: Session | undefined;
    let pending: BrushMask | undefined;
    let running = false;
    const failed = () => {
      if (!closed) fail('Preview failed. Close the brush and try a smaller photo.');
    };
    async function setup() {
      const source = raster(image, previewEdge);
      const worker = (session = new Session(source));
      const layer = recipe.layers[index];
      const pixels = await prepareLayer(worker, recipe, index);
      if (closed) return;
      if (pixels.after) {
        setPair(pixels);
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
      setPair(pixels);
    }
    void setup().catch(failed);
    return () => {
      closed = true;
      enqueue.current = null;
      session?.close();
    };
  }, [image, recipe, index, previewEdge]);
  useEffect(() => {
    if (pair) enqueue.current?.(maskAtStart);
  }, [pair, maskAtStart]);

  const scale = Math.min(1, previewEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const suggestions = useMemo(
    () => (pair ? colorSuggestions({ width, height, data: pair.before }) : []),
    [width, height, pair]
  );
  const samples = mask.color?.samples;
  const colorMap = useMemo(
    () => (samples && pair ? prepareColorRange(samples, width, height, pair.before) : undefined),
    [samples, width, height, pair]
  );
  const shape = useMemo(
    () => mask.subject && subjectCoverage(mask.subject, width, height),
    [mask.subject, width, height]
  );
  const selection = useMemo(
    () =>
      unionCoverage(
        colorMap && mask.color ? colorMap(mask.color.tolerance, mask.color.softness) : undefined,
        shape
      ),
    [colorMap, mask.color, shape]
  );
  const readCoverage = useMemo(
    () =>
      coverageFor(
        width,
        height,
        pair?.before,
        pair && rangeCoverage(selection, width, height, pair.before, mask.luma, mask.gradient)
      ),
    [width, height, pair, selection, mask.luma, mask.gradient]
  );
  const base = useMemo(
    () => (pair ? readCoverage(mask.strokes) : new Uint8ClampedArray(width * height)),
    [readCoverage, mask.strokes, width, height, pair]
  );
  const coverage = useMemo(() => {
    if (!live && !mask.inverted) return base;
    const next = base.slice();
    if (live && pair) applyStroke(next, live, width, height, pair.before);
    if (mask.inverted) invertCoverage(next);
    return next;
  }, [base, live, mask.inverted, width, height, pair]);
  const amount = useMemo(() => {
    let sum = 0;
    for (let i = 0; i < coverage.length; i++) sum += coverage[i];
    return sum / (coverage.length * 255);
  }, [coverage]);
  const showMap = view !== 'Result' || (!!live && !last);
  useLayoutEffect(() => {
    if (!showMap || !map.current || !pair) return;
    if (view === 'Input') draw(map.current, blend(pair.source, pair.before, 1));
    else paintMap(map.current, coverage, width, height, view !== 'Mask');
  }, [coverage, width, height, view, showMap, pair]);
  useLayoutEffect(() => {
    if (!pair?.after || !photo.current) return;
    const pixels = pair.after.slice();
    mixMask(pair.before, pixels, coverage);
    draw(photo.current, blend(pair.source, pixels, recipe.mix));
  }, [pair, coverage, recipe.mix]);
  function pick(x: number, y: number): RGB | undefined {
    if (!pair) return;
    const px = maskPixel(x, width);
    const py = maskPixel(y, height);
    if (!pair.before[(py * width + px) * 4 + 3]) return;
    return sampleColor(pair.before, width, height, x, y);
  }
  return {
    photo,
    input: pair?.before,
    suggestions,
    map,
    showMap,
    error,
    amount,
    pick,
    ready: !!pair,
    busy: !error && (!pair || (!last && maskAtStart !== settled)),
  };
}

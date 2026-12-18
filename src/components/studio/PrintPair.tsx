import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, Columns2, ZoomIn, ZoomOut } from 'lucide-react';
import { draw } from './surface';

const sides = ['A', 'B'] as const;
type Side = (typeof sides)[number];
type Point = { x: number; y: number };
type Props = {
  frames: ImageData[];
  onPick: (side: Side) => void;
  selected?: Side;
  disabled?: boolean;
};

function crop(center: number, pixels: number, available: number) {
  const size = Math.min(pixels, Math.max(1, Math.round(available)));
  const start = Math.max(0, Math.min(pixels - size, Math.round(center - size / 2)));
  return { size, start };
}

export function PrintPair(props: Props) {
  return <PrintComparison {...props} sides={sides} />;
}

function PrintCanvas({
  frame,
  style,
  smooth,
}: {
  frame: ImageData;
  style?: React.CSSProperties;
  smooth: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    if (!smooth || typeof ResizeObserver === 'undefined') {
      draw(canvas, frame);
      return;
    }
    // Downsample grain once at display resolution. Native detail always uses the full frame.
    function fit() {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const density = window.devicePixelRatio || 1;
      const w = Math.min(frame.width, Math.round(width * density));
      const h = Math.min(frame.height, Math.round(height * density));
      if (w === frame.width && h === frame.height) {
        draw(canvas, frame);
        return;
      }
      const original = document.createElement('canvas');
      draw(original, frame);
      try {
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(original, 0, 0, w, h);
      } finally {
        original.width = 0;
      }
    }
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    fit();
    return () => observer.disconnect();
  }, [frame, smooth]);
  return <canvas ref={ref} style={style} aria-hidden="true" />;
}

type ComparisonProps<S extends string> = {
  frames: ImageData[];
  original?: ImageData;
  sides: readonly S[];
  labels?: string[];
  selected?: S;
  disabled?: boolean;
  onPick: (side: S) => void;
};

export function PrintComparison<S extends string>({
  frames,
  original,
  sides,
  labels,
  selected,
  disabled,
  onPick,
}: ComparisonProps<S>) {
  const a = frames[0];
  const [view, show] = useState<S | null>(null);
  const [source, toggle] = useState(false);
  const all = sides.length === 2 ? 'Both' : 'All';
  const [detail, inspect] = useState(false);
  const [center, move] = useState<Point>({ x: a.width / 2, y: a.height / 2 });
  const [space, measure] = useState({ width: 0, height: 0, density: 1 });
  const visible = useRef<HTMLDivElement>(null);
  const grab = useRef<Point | null>(null);

  useLayoutEffect(() => {
    if (!detail) return;
    const area = visible.current!;
    function update() {
      const { width, height } = area.getBoundingClientRect();
      measure({ width, height, density: window.devicePixelRatio || 1 });
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [detail, view, source]);

  const { density } = space;
  const x = crop(center.x, a.width, space.width * density);
  const y = crop(center.y, a.height, space.height * density);
  const aspect = a.width / a.height;
  const shape = aspect > 1.2 ? 'wide' : aspect < 0.8 ? 'tall' : 'square';
  const mount = detail
    ? { width: x.size / density, height: y.size / density }
    : { width: 'min(100cqw, ' + 100 * aspect + 'cqh)', aspectRatio: String(aspect) };
  const pixels = detail
    ? {
        width: a.width / density,
        height: a.height / density,
        left: -x.start / density,
        top: -y.start / density,
      }
    : undefined;

  function pan(left: number, top: number) {
    move({ x: left + x.size / 2, y: top + y.size / 2 });
  }
  function nudge(e: React.KeyboardEvent) {
    if (!detail || !e.key.startsWith('Arrow')) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 1 : 64;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    pan(x.start + dx, y.start + dy);
  }

  return (
    <div className="pp-view">
      <div role="group" aria-label="Compare prints" className="pp-tools">
        {[null, ...sides].map(mode => (
          <button
            type="button"
            key={mode ?? all}
            aria-pressed={!source && view === mode}
            aria-label={mode === null ? all + ' prints' : 'Show ' + mode}
            onClick={() => {
              toggle(false);
              show(mode);
            }}
          >
            {mode === null && <Columns2 aria-hidden="true" />}
            {mode === null ? all : original ? mode : 'View ' + mode}
          </button>
        ))}
        {original && (
          <button type="button" aria-pressed={source} onClick={() => toggle(!source)}>
            Original
          </button>
        )}
        <button
          type="button"
          aria-label="1:1 detail"
          aria-pressed={detail}
          title={detail ? 'Fit to view' : 'One image pixel per display pixel'}
          onClick={() => inspect(!detail)}
        >
          {detail ? <ZoomOut aria-hidden="true" /> : <ZoomIn aria-hidden="true" />}
          1:1
        </button>
        {detail && <span>Drag to pan</span>}
      </div>
      <div className="pp-stage">
        <div className="pp-images" data-shape={view === null && !source ? shape : undefined}>
          {sides.map((side, i) => (
            <div
              className="pp-photo"
              key={side}
              ref={(source ? i === 0 : side === (view ?? sides[0])) ? visible : undefined}
              hidden={source ? i !== 0 : view !== null && view !== side}
            >
              <div
                className="pp-mount"
                style={mount}
                role={detail ? 'group' : undefined}
                aria-label={
                  detail
                    ? (source ? 'Original' : 'Print ' + side) +
                      '. Drag or use arrow keys to pan ' +
                      (original ? 'all' : 'both') +
                      ' prints.'
                    : undefined
                }
                tabIndex={detail ? 0 : undefined}
                onKeyDown={nudge}
                onPointerDown={e => {
                  if (!detail || !e.isPrimary || e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  grab.current = {
                    x: e.clientX * density + x.start,
                    y: e.clientY * density + y.start,
                  };
                }}
                onPointerMove={e => {
                  if (detail && grab.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
                    pan(grab.current.x - e.clientX * density, grab.current.y - e.clientY * density);
                  }
                }}
                onLostPointerCapture={() => {
                  grab.current = null;
                }}
              >
                <PrintCanvas
                  frame={source && i === 0 && original ? original : frames[i]}
                  smooth={!!original && !detail}
                  style={pixels}
                />
                {!detail && !source && (
                  <button
                    type="button"
                    aria-label={'Pick print ' + side}
                    disabled={disabled}
                    aria-pressed={selected === side}
                    onClick={() => onPick(side)}
                  />
                )}
                <span
                  aria-hidden="true"
                  className="pp-label"
                  data-picked={!source && selected === side}
                >
                  {source ? 'Original' : (labels?.[i] ?? side)}
                  {!source && selected === side && <Check />}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, Columns2, ZoomIn, ZoomOut } from 'lucide-react';
import { draw } from './surface';

const sides = ['A', 'B'] as const;
type Side = (typeof sides)[number];
type Point = { x: number; y: number };
type Props = {
  frames: [ImageData, ImageData];
  onPick: (side: Side) => void;
  selected?: Side;
  disabled?: boolean;
};

function crop(center: number, pixels: number, available: number) {
  const size = Math.min(pixels, Math.max(1, Math.round(available)));
  const start = Math.max(0, Math.min(pixels - size, Math.round(center - size / 2)));
  return { size, start };
}

export function PrintPair({ frames: [a, b], selected, disabled, onPick }: Props) {
  const [view, show] = useState<'Both' | Side>('Both');
  const [detail, inspect] = useState(false);
  const [center, move] = useState<Point>({ x: a.width / 2, y: a.height / 2 });
  const [space, measure] = useState({ width: 0, height: 0, density: 1 });
  const visible = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLCanvasElement>(null);
  const second = useRef<HTMLCanvasElement>(null);
  const grab = useRef<Point | null>(null);

  useLayoutEffect(() => {
    draw(first.current!, a);
    draw(second.current!, b);
  }, [a, b]);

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
  }, [detail, view]);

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
        {(['Both', ...sides] as const).map(mode => (
          <button
            type="button"
            key={mode}
            aria-pressed={view === mode}
            aria-label={mode === 'Both' ? 'Both prints' : 'Show ' + mode}
            onClick={() => show(mode)}
          >
            {mode === 'Both' && <Columns2 aria-hidden="true" />}
            {mode === 'Both' ? mode : 'View ' + mode}
          </button>
        ))}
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
        <div className="pp-images" data-shape={view === 'Both' ? shape : undefined}>
          {sides.map(side => (
            <div
              className="pp-photo"
              key={side}
              ref={side === (view === 'Both' ? 'A' : view) ? visible : undefined}
              hidden={view !== 'Both' && view !== side}
            >
              <div
                className="pp-mount"
                style={mount}
                role={detail ? 'group' : undefined}
                aria-label={
                  detail
                    ? 'Print ' + side + '. Drag or use arrow keys to pan both prints.'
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
                <canvas ref={side === 'A' ? first : second} style={pixels} aria-hidden="true" />
                {!detail && (
                  <button
                    type="button"
                    aria-label={'Pick print ' + side}
                    disabled={disabled}
                    aria-pressed={selected === side}
                    onClick={() => onPick(side)}
                  />
                )}
                <span aria-hidden="true" className="pp-label" data-picked={selected === side}>
                  {side}
                  {selected === side && <Check />}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Minimize2,
  Move,
  RotateCcw,
  Scaling,
  Spline,
  X,
} from 'lucide-react';
import { MAX_MASK_SCALE, MIN_MASK_SCALE, type BrushMask } from '@/lib/mask';
import { PRESS_PREVIEW_EDGE } from '@/lib/press';
import type { Recipe } from '@/lib/recipe';
import { labelFor, Range } from './Controls';
import {
  atPhase,
  motionPreview,
  shift,
  still,
  withoutMotion,
  type Endpoint,
  type MotionPreview,
} from './maskMotion';
import { draw, raster, Session } from './surface';
import { MotionFooter, PlaybackBar, useMotionPlayback } from './MotionPlayback';
import { useMotionFrames } from './useMotionFrames';

type Props = {
  image: HTMLImageElement;
  recipe: Recipe;
  index: number;
  close: () => void;
  apply: (mask: BrushMask) => void;
};

export default function MaskMotionDialog({ image, recipe, index, apply, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, ready] = useState<MotionPreview>();
  const [error, fail] = useState('');
  const layer = recipe.layers[index];
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let live = true;
    let session: Session | undefined;
    async function start() {
      session = new Session(raster(image, PRESS_PREVIEW_EDGE));
      const next = await motionPreview(session, recipe, index);
      if (live) ready(next);
    }
    void start().catch(() => {
      if (live) fail('Unable to prepare this mask. Try a smaller edit.');
    });
    return () => {
      live = false;
      session?.close();
    };
  }, [image, recipe, index]);
  return (
    <dialog
      ref={dialog}
      className="hx-press hx-mask-motion"
      aria-labelledby="mask-motion-title"
      onCancel={close}
    >
      <header>
        <Spline />
        <h2 id="mask-motion-title">Mask motion</h2>
        <span>{labelFor(layer.effectId)}</span>
        <button aria-label="Close mask motion" onClick={close}>
          <X />
        </button>
      </header>
      {preview && layer.mask ? (
        <Workspace preview={preview} mask={layer.mask} apply={apply} />
      ) : (
        <p role={error ? 'alert' : 'status'}>{error || 'Preparing the photo…'}</p>
      )}
    </dialog>
  );
}

const presets = [
  { label: 'Left', icon: ArrowLeft, path: { ...still, x: -0.2 } },
  { label: 'Right', icon: ArrowRight, path: { ...still, x: 0.2 } },
  { label: 'Up', icon: ArrowUp, path: { ...still, y: -0.2 } },
  { label: 'Down', icon: ArrowDown, path: { ...still, y: 0.2 } },
  { label: 'Grow', icon: Scaling, path: { ...still, scale: 1.5 } },
  { label: 'Shrink', icon: Minimize2, path: { ...still, scale: 0.55 } },
];
const percent = (n: number) => Math.round(n * 1000) / 10;
const same = (a: Endpoint, b: Endpoint) => a.x === b.x && a.y === b.y && a.scale === b.scale;

function Keyframe({
  label,
  active,
  frame,
  select,
}: {
  label: string;
  active: boolean;
  frame?: ImageData;
  select: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (canvas.current && frame) draw(canvas.current, frame);
  }, [frame]);
  return (
    <button aria-pressed={active} onClick={select} aria-label={'Go to ' + label.toLowerCase()}>
      <canvas
        ref={canvas}
        aria-hidden="true"
        style={{ visibility: frame ? 'visible' : 'hidden' }}
      />
      {label}
    </button>
  );
}

type Drag = { id: number; x: number; y: number; path: Endpoint; phase: number };
type Pen = React.PointerEvent<HTMLCanvasElement>;

function Workspace({
  preview,
  mask,
  apply,
}: {
  preview: MotionPreview;
  mask: BrushMask;
  apply: Props['apply'];
}) {
  const [endpoint, move] = useState<Endpoint>(mask.motion ?? presets[1].path);
  const path = useMemo(() => {
    const { x, y, scale } = endpoint;
    const { start, end } = mask.motion ?? {};
    return {
      x,
      y,
      scale,
      ...(start === undefined ? {} : { start }),
      ...(end === undefined ? {} : { end }),
    };
  }, [endpoint, mask.motion]);
  const [phase, seek] = useState((mask.motion?.progress ?? 0) * 100);
  const [overlay, highlight] = useState(false);
  const drag = useRef<Drag | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const plan = useMemo(() => preview.plan(path), [preview, path]);
  const { frame, sequence, error } = useMotionFrames(plan, phase);
  const stationary = same(path, still);
  const playback = useMotionPlayback({
    kind: 'mask',
    filename: 'mask',
    phase,
    seek,
    sequence,
    blocked: stationary ? 'Choose a path' : undefined,
    dragging: () => !!drag.current,
  });
  const { busy, scrub, pause } = playback;
  const current = useMemo(() => atPhase(path, phase), [path, phase]);
  const { width, height } = preview;
  useLayoutEffect(() => {
    if (!frame || !canvas.current) return;
    if (!overlay) {
      draw(canvas.current, frame);
      return;
    }
    const area = preview.coverage(current);
    const tinted = new ImageData(width, height);
    tinted.data.set(frame.data);
    for (let i = 0, j = 0; i < area.length; i++, j += 4) {
      const t = area[i] / 510;
      for (let c = 0; c < 3; c++) {
        const v = frame.data[j + c];
        tinted.data[j + c] = v + (c === 0 ? 255 - v : -v) * t;
      }
    }
    draw(canvas.current, tinted);
  }, [frame, phase, overlay, preview, width, height, current]);
  function adjust(next: Endpoint) {
    scrub(100);
    move(next);
  }
  function resize(field: keyof Endpoint, value: number) {
    adjust({ ...path, [field]: value / 100 });
  }
  function grab(e: Pen) {
    if (busy || drag.current || !e.isPrimary || e.button !== 0) return;
    pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, path, phase };
  }
  function reposition(e: Pen) {
    const origin = drag.current;
    if (!origin || origin.id !== e.pointerId || busy) return;
    const { width: w, height: h } = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - origin.x) / w;
    const dy = (e.clientY - origin.y) / h;
    if (!dx && !dy && origin.path === path) return;
    const t = origin.phase / 100;
    adjust(shift({ x: origin.path.x * t, y: origin.path.y * t, scale: origin.path.scale }, dx, dy));
  }
  function cancel(e: Pen) {
    const origin = drag.current;
    if (!origin || origin.id !== e.pointerId) return;
    drag.current = null;
    move(origin.path);
    scrub(origin.phase);
  }
  return (
    <>
      <div className="hx-press-body">
        <section className="hx-press-proof" aria-label="Motion preview">
          <div className="hx-press-image">
            <canvas
              ref={canvas}
              aria-busy={!frame}
              aria-label="Mask motion preview"
              onPointerDown={grab}
              onPointerMove={reposition}
              onPointerUp={e => {
                if (drag.current?.id === e.pointerId) {
                  reposition(e);
                  drag.current = null;
                }
              }}
              onPointerCancel={cancel}
              onLostPointerCapture={cancel}
              style={{
                width: 'min(100cqw, ' + (100 * width) / height + 'cqh)',
                aspectRatio: width + '/' + height,
              }}
            />
            {overlay && <span>Overlay only in preview</span>}
          </div>
          <div className="hx-press-hint">
            <button disabled={busy} aria-pressed={overlay} onClick={() => highlight(!overlay)}>
              Overlay
            </button>
            <span>
              <Move />
              Drag the photo to set the end position
            </span>
          </div>
          <PlaybackBar playback={playback} />
        </section>
        <fieldset className="hx-press-panel" disabled={busy} aria-label="Motion controls">
          <div className="hx-press-toolbar">
            <h3>End position</h3>
            <button onClick={() => adjust(still)} disabled={stationary}>
              <RotateCcw /> Reset
            </button>
          </div>
          <div className="hx-path-presets">
            {presets.map(({ label, icon: Icon, path: next }) => (
              <button key={label} aria-pressed={same(next, path)} onClick={() => adjust(next)}>
                <Icon />
                {label}
              </button>
            ))}
          </div>
          {(
            [
              ['Horizontal', 'x', -100, 100],
              ['Vertical', 'y', -100, 100],
              ['Scale', 'scale', MIN_MASK_SCALE * 100, MAX_MASK_SCALE * 100],
            ] as const
          ).map(([label, key, min, max]) => (
            <div className="hx-press-tune" key={key}>
              <div>
                <span>{label}</span>
                <output>{percent(path[key])}%</output>
              </div>
              <Range
                label={'End ' + label.toLowerCase()}
                value={percent(path[key])}
                min={min}
                max={max}
                step={1}
                text={percent(path[key]) + '%'}
                change={v => resize(key, v)}
              />
            </div>
          ))}
          <div className="hx-path-stops">
            <Keyframe
              label="Start"
              active={phase === 0}
              frame={sequence?.frames[0]}
              select={() => scrub(0)}
            />
            <Keyframe
              label="End"
              active={phase === 100}
              frame={sequence?.frames.at(-1)}
              select={() => scrub(100)}
            />
          </div>
          <p>
            The selection moves out and back. Apply saves this frame and the path. Download saves
            the loop.
          </p>
          {mask.motion && (
            <button className="hx-motion-remove" onClick={() => apply(withoutMotion(mask))}>
              Remove motion
            </button>
          )}
        </fieldset>
      </div>
      <MotionFooter playback={playback} error={error}>
        <button
          className="hx-primary"
          disabled={!frame || busy || stationary}
          onClick={() => apply({ ...mask, motion: current })}
        >
          <Check />
          Apply motion
        </button>
      </MotionFooter>
    </>
  );
}

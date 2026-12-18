import {
  checkAnimationBudget,
  keyValue,
  putKey,
  setKeyTrack,
  type KeyTrack,
} from '@/lib/keyframes';
import {
  focusControl,
  nextControl,
  KeyLane,
  KeyInspector,
  type ControlFocus,
} from './EffectTracks';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ListVideo, MoveRight, Plus, RotateCcw, X } from 'lucide-react';
import { MAX_MASK_SCALE, MIN_MASK_SCALE, type MaskMotion } from '@/lib/mask';
import { PRESS_PREVIEW_EDGE } from '@/lib/press';
import type { Recipe, RecipeLayer } from '@/lib/recipe';
import {
  arrangeTracks,
  canUseTimeline,
  moving,
  effectTracks,
  hasTimelineMotion,
  timelineAt,
  setTrack,
  timelinePosition,
  timelineTracks,
} from '@/lib/timeline';
import { labelFor, Range } from './Controls';
import { hexColor } from './ColorTools';
import { MotionFooter, PlaybackBar, useMotionPlayback } from './MotionPlayback';
import { draw, raster, Session } from './surface';
import { phasePercent, positionAt, timelinePlan, trim, type Handle } from './timelinePreview';
import { phaseAt, useMotionFrames } from './useMotionFrames';

type Props = {
  image: HTMLImageElement;
  recipe: Recipe;
  apply: (next: Recipe) => void;
  initialLayer?: number;
  close: () => void;
};

export default function TimelineDialog({ image, recipe, apply, close, initialLayer }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [session, ready] = useState<Session>();
  const [error, fail] = useState('');
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let next: Session | undefined;
    const frame = requestAnimationFrame(() => {
      try {
        next = new Session(raster(image, PRESS_PREVIEW_EDGE));
        ready(next);
      } catch {
        fail('Could not prepare the photo. Try a smaller image.');
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      next?.close();
    };
  }, [image]);
  const problem = canUseTimeline(recipe) ? error : 'Show a layer and raise Mix above zero.';
  return (
    <dialog
      ref={dialog}
      className="hx-press hx-timeline"
      aria-labelledby="timeline-title"
      onCancel={close}
    >
      <header>
        <ListVideo />
        <h2 id="timeline-title">Motion timeline</h2>
        <span>Effects &amp; masks</span>
        <button aria-label="Close timeline" onClick={close}>
          <X />
        </button>
      </header>
      {session && !problem ? (
        <Workspace session={session} recipe={recipe} apply={apply} initialLayer={initialLayer} />
      ) : (
        <p role={problem ? 'alert' : 'status'}>{problem || 'Preparing timeline…'}</p>
      )}
    </dialog>
  );
}

const percent = (value: number) => Math.round(value * 1000) / 10;
const number = (index: number) => String(index + 1).padStart(2, '0');
const defaultMove: MaskMotion = { x: 0.2, y: 0, scale: 1, progress: 0 };
type Track = ReturnType<typeof timelineTracks>[number];
type Pen = React.PointerEvent<HTMLButtonElement>;

function trackColor(layer: RecipeLayer) {
  const mid = layer.settings.midColor;
  if (layer.effectId === 'gradientMap' && Number.isInteger(mid))
    return hexColor([mid >> 16, (mid >> 8) & 255, mid & 255]);
  const sample = layer.mask?.color?.samples[0];
  return sample ? hexColor(sample) : undefined;
}

function TrackBar({
  track,
  color,
  active,
  select,
  edit,
  seek,
  phase,
}: {
  track: Track;
  color?: string;
  active: boolean;
  select: () => void;
  edit: (motion: MaskMotion, phase: number) => void;
  seek: (phase: number) => void;
  phase: number;
}) {
  const { motion, index, effectId } = track;
  const name = index + 1 + ' ' + labelFor(effectId);
  const { start = 0, end = 1 } = motion ?? {};
  const drag = useRef<
    | { id: number; motion: MaskMotion; handle: Handle; x: number; phase: number; last: number }
    | undefined
  >(undefined);
  function grab(e: Pen) {
    if (!motion || e.button !== 0 || !e.isPrimary || drag.current) return;
    select();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const grip = Math.min(12 / rect.width, (end - start) / 3);
    if (x < start || x > end) {
      seek(phaseAt(x));
      return;
    }
    const handle = x <= start + grip ? 'start' : x >= end - grip ? 'end' : 'slide';
    drag.current = { id: e.pointerId, motion, handle, x, phase, last: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: Pen) {
    const before = drag.current;
    if (!before || before.id !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const delta = Math.round(((e.clientX - rect.left) / rect.width - before.x) * 100) / 100;
    if (before.last === delta) return;
    before.last = delta;
    const next = trim(before.motion, before.handle, delta);
    const pos =
      before.handle === 'start' ? next.start : before.handle === 'end' ? next.end : undefined;
    edit(next, pos === undefined ? before.phase : phaseAt(pos));
  }
  function cancel(e: Pen) {
    const before = drag.current;
    if (before?.id !== e.pointerId) return;
    drag.current = undefined;
    if (before.last) edit(before.motion, before.phase);
  }
  return (
    <div
      className="hx-track"
      data-active={active}
      style={{ '--track-color': color } as React.CSSProperties}
    >
      <button
        aria-label={'Track ' + name}
        aria-pressed={active}
        onClick={select}
        title={labelFor(effectId)}
      >
        <small>{number(index)}</small>
        <span>{labelFor(effectId)}</span>
      </button>
      {motion ? (
        <button
          className="hx-track-lane"
          title="Drag the ends to trim. Drag the bar to move."
          aria-label={'Edit timing for ' + name}
          onPointerDown={grab}
          onPointerMove={move}
          onPointerUp={e => {
            if (drag.current?.id === e.pointerId) {
              move(e);
              if (!drag.current.last) seek(phaseAt(drag.current.x));
              drag.current = undefined;
            }
          }}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onClick={e => {
            if (!e.detail) {
              select();
              seek(phaseAt((start + end) / 2));
            }
          }}
        >
          <span style={{ left: start * 100 + '%', width: (end - start) * 100 + '%' }} />
        </button>
      ) : (
        <button
          className="hx-track-add"
          aria-label={'Add motion to ' + name}
          onClick={() => {
            select();
            edit(defaultMove, 100);
          }}
        >
          <Plus />
          Add motion
        </button>
      )}
    </div>
  );
}

function TrackSettings({
  track,
  change,
}: {
  track: Track;
  change: (motion?: MaskMotion, phase?: number) => void;
}) {
  const { motion, index, effectId } = track;
  const { start = 0, end = 1 } = motion ?? {};
  return (
    <>
      <div className="hx-press-toolbar">
        <h3>
          <small>{number(index)}</small> {labelFor(effectId)}
        </h3>
        {motion && (
          <button onClick={() => change()} aria-label="Remove track motion">
            <X /> Remove
          </button>
        )}
      </div>
      {motion ? (
        <>
          <h4>Timing</h4>
          {(['start', 'end'] as const).map(field => {
            const current = field === 'start' ? start : end;
            const label = field === 'start' ? 'Start' : 'End';
            return (
              <div className="hx-press-tune" key={field}>
                <div>
                  <span>{label}</span>
                  <output>{percent(current)}%</output>
                </div>
                <Range
                  label={'Track ' + field}
                  min={0}
                  max={100}
                  step={1}
                  value={percent(current)}
                  text={percent(current) + '%'}
                  change={v => {
                    const next = trim(motion, field, v / 100 - current);
                    change(next, phaseAt(next[field]!));
                  }}
                />
              </div>
            );
          })}
          <h4>End position</h4>
          {(
            [
              ['Horizontal', 'Horizontal move', 'x', -100, 100],
              ['Vertical', 'Vertical move', 'y', -100, 100],
              ['Scale', 'End scale', 'scale', MIN_MASK_SCALE * 100, MAX_MASK_SCALE * 100],
            ] as const
          ).map(([label, aria, key, min, max]) => (
            <div className="hx-press-tune" key={key}>
              <div>
                <span>{label}</span>
                <output>{percent(motion[key])}%</output>
              </div>
              <Range
                label={aria}
                min={min}
                max={max}
                step={1}
                value={percent(motion[key])}
                text={percent(motion[key]) + '%'}
                change={v => change({ ...motion, [key]: v / 100 }, phaseAt(end))}
              />
            </div>
          ))}
          <p>
            {moving(motion)
              ? 'Drag ends to trim. Drag the center to move.'
              : 'Change the position or scale to move this mask.'}
          </p>
        </>
      ) : (
        <>
          <p>This mask stays in place while other layers move.</p>
          <button className="hx-track-create" onClick={() => change(defaultMove, 100)}>
            <MoveRight /> Add motion
          </button>
        </>
      )}
    </>
  );
}

function Workspace({
  session,
  recipe,
  apply,
  initialLayer = 0,
}: Pick<Props, 'recipe' | 'apply' | 'initialLayer'> & { session: Session }) {
  const [draft, update] = useState(recipe);
  const [phase, seek] = useState(() => phasePercent(timelinePosition(recipe)));
  const tracks = useMemo(() => timelineTracks(draft), [draft]);
  const paths = tracks.filter(track => moving(track.motion));
  const effects = effectTracks(draft);
  const count = tracks.length + effects.length;
  const [index, select] = useState(() => (paths[0] ?? tracks[0])?.index ?? initialLayer);
  const [control, choose] = useState<ControlFocus | undefined>(() => {
    const first = effects[0];
    if (first) return { index: first.index, setting: first.track.setting };
    return tracks.length ? undefined : focusControl(recipe, initialLayer);
  });
  const [warning, warn] = useState('');
  const track = tracks.find(track => track.index === index);
  const candidate = useMemo(
    () => nextControl(draft, control?.index ?? index),
    [control?.index, index, draft]
  );
  const panel = useRef<HTMLFieldSetElement>(null);
  const sample = timelineAt(draft, positionAt(draft, phase));
  const animated = hasTimelineMotion(draft);
  const canvas = useRef<HTMLCanvasElement>(null);
  const plan = useMemo(() => timelinePlan(session, draft), [session, draft]);
  const { frame, sequence, error } = useMotionFrames(plan, phase);
  const playback = useMotionPlayback({
    kind: 'timeline',
    filename: 'timeline',
    phase,
    seek,
    sequence,
    blocked: animated ? undefined : control ? 'Set two different values' : 'Add motion to a mask',
  });
  const { busy, pause, scrub } = playback;
  useLayoutEffect(() => {
    if (frame && canvas.current) draw(canvas.current, frame);
  }, [frame]);
  const { width, height } = session.source;
  function edit(next: Recipe, position = phase) {
    warn('');
    scrub(position);
    update(next);
  }
  function focusKey(focus: ControlFocus) {
    pause();
    warn('');
    choose(focus);
  }
  function changeKey(focus: ControlFocus, track: KeyTrack | undefined, position = phase) {
    const layers = draft.layers.slice();
    layers[focus.index] = setKeyTrack(
      layers[focus.index],
      focus.setting,
      track,
      positionAt(draft, position)
    );
    try {
      checkAnimationBudget(layers);
    } catch {
      return warn('Timeline is full. Remove a track or a few keyframes.');
    }
    choose(focus);
    edit({ ...draft, layers }, position);
  }
  function writeValue(value: number) {
    if (!control) return;
    const { index, setting } = control;
    const layer = sample.layers[index];
    const old = layer.animation?.tracks.find(t => t.setting === setting);
    const original = keyValue(layer, setting);
    const keys = phase > 0 && original !== value ? [{ at: 0, value: original }] : [];
    try {
      changeKey(control, putKey(old ?? { setting, keys }, { at: positionAt(draft, phase), value }));
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Unable to add a keyframe.');
    }
  }
  function scrubPhoto(e: React.PointerEvent<HTMLCanvasElement>) {
    const el = e.currentTarget;
    if (busy || !e.isPrimary) return;
    if (e.type === 'pointerdown' && e.button === 0) el.setPointerCapture(e.pointerId);
    if (!el.hasPointerCapture(e.pointerId)) return;
    const rect = el.getBoundingClientRect();
    scrub(phaseAt((e.clientX - rect.left) / rect.width));
  }
  return (
    <>
      <div className="hx-press-body">
        <section className="hx-press-proof" aria-label="Motion preview">
          <div className="hx-press-image">
            <canvas
              ref={canvas}
              aria-label="Timeline preview"
              aria-busy={!frame}
              onPointerDown={scrubPhoto}
              onPointerMove={scrubPhoto}
              style={{
                width: 'min(100cqw,100cqh * ' + width + ' / ' + height + ')',
                aspectRatio: width + '/' + height,
              }}
            />
            {!frame && !error && <span>Rendering…</span>}
          </div>
          <PlaybackBar playback={playback} />
          <fieldset disabled={busy} className="hx-tracks" aria-label="Timeline tracks">
            <div className="hx-timing">
              <strong>
                {count} {count === 1 ? 'track' : 'tracks'}
              </strong>
              <button
                className="hx-key-add"
                aria-label="Add effect track"
                disabled={!candidate}
                onClick={() => {
                  if (!candidate) return;
                  focusKey(candidate);
                  requestAnimationFrame(() =>
                    panel.current
                      ?.querySelector<HTMLSelectElement>('[aria-label="Keyframe control"]')
                      ?.focus()
                  );
                }}
              >
                <Plus />
                Effect
              </button>
              {paths.length > 1 && (
                <>
                  <button
                    title="Align mask motion"
                    onClick={() => edit(arrangeTracks(draft, false))}
                  >
                    Together
                  </button>
                  <button
                    title="Stagger mask motion"
                    onClick={() => edit(arrangeTracks(draft, true), 50)}
                  >
                    Stagger
                  </button>
                </>
              )}
              <button
                title="Reset timeline"
                aria-label="Reset timeline"
                disabled={draft === recipe}
                onClick={() => {
                  if (control) choose(focusControl(recipe, control.index));
                  edit(recipe, phasePercent(timelinePosition(recipe)));
                }}
              >
                <RotateCcw />
              </button>
            </div>
            <div
              className="hx-track-list"
              style={{ '--playhead': phase + '%' } as React.CSSProperties}
            >
              {effects.map(({ index: i, track: t }) => {
                const focus = { index: i, setting: t.setting };
                return (
                  <KeyLane
                    key={i + '-' + t.setting}
                    layer={draft.layers[i]}
                    index={i}
                    track={t}
                    phase={phase}
                    active={control?.index === i && control.setting === t.setting}
                    pick={next => {
                      focusKey(focus);
                      if (next !== undefined) scrub(next);
                    }}
                    change={(track, next) => changeKey(focus, track, next)}
                  />
                );
              })}
              {tracks.map(row => (
                <TrackBar
                  key={row.index}
                  track={row}
                  color={trackColor(draft.layers[row.index])}
                  active={!control && row === track}
                  phase={phase}
                  select={() => {
                    pause();
                    choose(undefined);
                    warn('');
                    select(row.index);
                  }}
                  edit={(motion, pos) => edit(setTrack(draft, row.index, motion), pos)}
                  seek={scrub}
                />
              ))}
            </div>
          </fieldset>
        </section>
        <fieldset
          ref={panel}
          disabled={busy}
          className="hx-press-panel"
          aria-label="Track settings"
        >
          {control ? (
            <KeyInspector
              frame={sample}
              phase={phase}
              focus={control}
              select={focusKey}
              seek={scrub}
              change={(track, pos) => changeKey(control, track, pos)}
              write={writeValue}
            />
          ) : (
            track && (
              <TrackSettings
                track={track}
                change={(motion, pos) => edit(setTrack(draft, index, motion), pos)}
              />
            )
          )}
        </fieldset>
      </div>
      <MotionFooter playback={playback} error={warning || error}>
        <button
          className="hx-primary"
          aria-label="Apply timeline"
          disabled={busy || !frame || (!count && draft === recipe)}
          onClick={() => apply(plan.recipeAt(phase))}
        >
          <Check />
          Apply timeline
        </button>
      </MotionFooter>
    </>
  );
}

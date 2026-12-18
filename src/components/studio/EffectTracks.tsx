import { useRef, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Diamond, Trash2 } from 'lucide-react';
import { inactiveReason } from '@/lib/effects/activeControls';
import {
  sampleTrack,
  keyValue,
  OPACITY,
  parameters,
  type KeyTrack,
  type Parameter,
} from '@/lib/keyframes';
import type { Recipe, RecipeLayer } from '@/lib/recipe';

import { labelFor, Range } from './Controls';
import { phasePercent as time } from './timelinePreview';
import { phaseAt } from './useMotionFrames';

export type ControlFocus = { index: number; setting: string };
export function focusControl(recipe: Recipe, preferred: number): ControlFocus {
  const index = recipe.layers[preferred]?.visible
    ? preferred
    : recipe.layers.findIndex(l => l.visible);
  const layer = recipe.layers[index];
  if (!layer.opacity) return { index, setting: OPACITY };
  const options = parameters(layer.effectId);
  const control = options.find(
    p => !p.discrete && !p.color && !inactiveReason(layer.effectId, p.id, layer.settings)
  )!;
  return { index, setting: control.id };
}
export function nextControl(recipe: Recipe, preferred: number) {
  const indexes = recipe.layers.map((_, i) => i);
  for (const index of [preferred, ...indexes.filter(i => i !== preferred)]) {
    const l = recipe.layers[index];
    if (!l?.visible) continue;
    const control = parameters(l.effectId).find(
      p =>
        !l.animation?.tracks.some(t => t.setting === p.id) &&
        !inactiveReason(l.effectId, p.id, l.settings)
    );
    if (control) return { index, setting: control.id };
  }
}
const display = (at: number) => Number(time(at).toFixed(4));
const hex = (value: number) => '#' + value.toString(16).padStart(6, '0');

const pad = (i: number) => String(i + 1).padStart(2, '0');

type KeyLaneProps = {
  layer: RecipeLayer;
  index: number;
  track: KeyTrack;
  active: boolean;
  phase: number;
  pick: (phase?: number) => void;
  change: (track: KeyTrack, phase: number) => void;
};

export function KeyLane({ layer, index, track, active, phase, pick, change }: KeyLaneProps) {
  const param = useMemo(
    () => parameters(layer.effectId).find(p => p.id === track.setting)!,
    [layer.effectId, track.setting]
  );
  const graph = useMemo(() => {
    const stops = Array.from({ length: 41 }, (_, i) => {
      const value = sampleTrack(track, param, i / 40);
      return param.color
        ? hex(value)
        : i + ',' + (28 - (20 * (value - param.min)) / (param.max - param.min));
    });
    return param.color ? (
      <i style={{ background: 'linear-gradient(90deg,' + stops.join(',') + ')' }} />
    ) : (
      <svg className="hx-curve" viewBox="0 0 40 36" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={stops.join(' ')} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }, [param, track]);
  const name = pad(index) + ' ' + labelFor(layer.effectId) + ' / ' + param.label;
  const drag = useRef<{
    id: number;
    key: number;
    track: KeyTrack;
    phase: number;
    last: number;
  } | null>(null);
  const move = (source: KeyTrack, i: number, at: number) => {
    const keys = source.keys.slice();
    if (at < 0 || at > 1 || at <= keys[i - 1]?.at || at >= keys[i + 1]?.at) return;
    keys[i] = { ...keys[i], at };
    change({ ...source, keys }, time(at));
  };
  function shift(e: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const at = phaseAt((e.clientX - rect.left) / rect.width) / 100;
    if (at === start.last) return;
    start.last = at;
    move(start.track, start.key, at);
  }
  return (
    <div className="hx-track hx-effect-track" data-active={active}>
      <button title={name} aria-label={'Edit ' + name} aria-pressed={active} onClick={() => pick()}>
        <small>{pad(index)}</small>
        <span>{param.label}</span>
      </button>
      <div
        className="hx-key-lane"
        onPointerMove={shift}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          const start = drag.current;
          drag.current = null;
          if (start) change(start.track, start.phase);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <button
          className="hx-key-seek"
          aria-label={'Scrub ' + name}
          onClick={e => {
            const r = e.currentTarget.getBoundingClientRect();
            pick(e.detail ? phaseAt((e.clientX - r.left) / r.width) : phase);
          }}
        />
        {graph}
        {track.keys.map(({ at, value }, i) => (
          <button
            key={i}
            title={display(at) + '% / ' + (param.color ? hex(value) : value)}
            className="hx-key-point"
            aria-label={name + ' key at ' + display(at) + '%'}
            aria-pressed={active && time(at) === phase}
            style={{ left: time(at) + '%' }}
            onKeyDown={e => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                move(track, i, Math.round(at * 20 + (e.key === 'ArrowLeft' ? -1 : 1)) / 20);
              }
            }}
            onPointerDown={e => {
              if (e.button || !e.isPrimary) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { id: e.pointerId, key: i, track, phase, last: at };
              pick(time(at));
            }}
            onClick={e => {
              if (!e.detail) pick(time(at));
            }}
          >
            <Diamond />
          </button>
        ))}
      </div>
    </div>
  );
}

function ValueControl({
  param,
  value,
  write,
}: {
  param: Parameter;
  value: number;
  write: (value: number) => void;
}) {
  const name = 'Keyframe ' + param.label;
  if (param.names || param.id === 'matrixSize') {
    const choices =
      param.names?.map((text, i) => ({ text, value: i })) ??
      [2, 4, 8].map(n => ({ text: n + ' × ' + n, value: n }));
    return (
      <select aria-label={name} value={value} onChange={e => write(Number(e.currentTarget.value))}>
        {choices.map(c => (
          <option key={c.value} value={c.value}>
            {c.text}
          </option>
        ))}
      </select>
    );
  }
  if (param.color) {
    const hex = '#' + value.toString(16).padStart(6, '0');
    return (
      <label className="hx-key-color">
        <input
          type="color"
          aria-label={name}
          value={hex}
          onChange={e => write(parseInt(e.currentTarget.value.slice(1), 16))}
        />
        {hex}
      </label>
    );
  }
  return (
    <div className="hx-key-value">
      <Range
        label={name}
        min={param.min}
        max={param.max}
        step={param.step}
        value={value}
        change={write}
      />
      <output>{param.id === OPACITY ? display(value) + '%' : Number(value.toFixed(5))}</output>
    </div>
  );
}

type InspectorProps = {
  frame: Recipe;
  focus: ControlFocus;
  select: (focus: ControlFocus) => void;
  phase: number;
  seek: (phase: number) => void;
  change: (track: KeyTrack | undefined, phase?: number) => void;
  write: (value: number) => void;
};
export function KeyInspector({ frame, focus, select, phase, seek, change, write }: InspectorProps) {
  const { index, setting } = focus;
  const layer = frame.layers[index];
  const options = parameters(layer.effectId);
  const param = options.find(p => p.id === setting)!;
  const track = layer.animation?.tracks.find(t => t.setting === setting);
  const value = keyValue(layer, setting);
  const keys = track?.keys ?? [];
  const current = keys.find(k => time(k.at) === phase);
  const prev = keys.findLast(k => time(k.at) < phase);
  const next = keys.find(k => time(k.at) > phase);
  const reason =
    !layer.opacity && setting !== OPACITY
      ? 'Layer opacity is zero here.'
      : inactiveReason(layer.effectId, setting, layer.settings);
  const base = param.id === OPACITY ? 0 : value;
  const peak =
    param.id === OPACITY
      ? value || 1
      : value - param.min > param.max - value
        ? param.min
        : param.max;
  const preset = (pulse: boolean) =>
    change(
      {
        setting,
        easing: 'smooth',
        keys: pulse
          ? [
              { at: 0, value: base },
              { at: 0.5, value: peak },
              { at: 1, value: base },
            ]
          : [
              { at: 0, value: base },
              { at: 1, value: peak },
            ],
      },
      pulse ? 50 : 100
    );
  return (
    <div className="hx-key-inspector">
      <div className="hx-key-select">
        <select
          aria-label="Keyframe layer"
          value={index}
          onChange={e => select(focusControl(frame, Number(e.currentTarget.value)))}
        >
          {frame.layers.map(
            (l, i) =>
              l.visible && (
                <option key={i} value={i}>
                  {pad(i)} / {labelFor(l.effectId)}
                </option>
              )
          )}
        </select>
        <select
          aria-label="Keyframe control"
          value={setting}
          onChange={e => select({ index, setting: e.currentTarget.value })}
        >
          {options.map(p => (
            <option key={p.id} value={p.id}>
              {p.label}
              {layer.animation?.tracks.some(t => t.setting === p.id) ? ' ◆' : ''}
            </option>
          ))}
        </select>
      </div>
      <ValueControl param={param} value={value} write={write} />
      <div className="hx-key-actions">
        <button
          aria-label="Previous keyframe"
          disabled={!prev}
          onClick={() => prev && seek(time(prev.at))}
        >
          <ChevronLeft />
        </button>
        <button
          className="hx-key-toggle"
          aria-label={current ? 'Delete keyframe' : 'Add keyframe'}
          onClick={() => {
            if (!current || !track) return write(value);
            change(
              keys.length === 1 ? undefined : { ...track, keys: keys.filter(k => k !== current) }
            );
          }}
        >
          <Diamond fill={current ? 'currentColor' : 'none'} />
          {current ? 'Delete key' : 'Add key'} at {Number(phase.toFixed(2))}%
        </button>
        <button
          aria-label="Next keyframe"
          disabled={!next}
          onClick={() => next && seek(time(next.at))}
        >
          <ChevronRight />
        </button>
      </div>
      {track ? (
        <div className="hx-key-options">
          {param.discrete ? (
            <span>Hold between keys</span>
          ) : (
            <select
              aria-label="Keyframe easing"
              value={track.easing ?? 'linear'}
              onChange={e =>
                change({ ...track, easing: e.currentTarget.value as KeyTrack['easing'] })
              }
            >
              <option value="linear">Linear</option>
              <option value="smooth">Smooth</option>
              <option value="hold">Hold</option>
            </select>
          )}
          <button
            title="Freeze this control at the current value"
            aria-label="Remove effect track"
            onClick={() => change(undefined)}
          >
            <Trash2 />
            Remove
          </button>
        </div>
      ) : (
        !param.discrete &&
        !param.color && (
          <div className="hx-key-options">
            <button onClick={() => preset(false)}>
              {setting === OPACITY ? 'Fade in' : 'Ramp'}
            </button>
            <button onClick={() => preset(true)}>Pulse</button>
          </div>
        )
      )}
      <p className={reason ? 'hx-key-problem' : undefined}>
        {reason ??
          (!keys.length
            ? 'Add a key here, scrub to another time and adjust the value.'
            : keys.length === 1
              ? 'Move the playhead and adjust the value to add another key.'
              : 'Drag a diamond or use the arrow keys to move it.')}
      </p>
    </div>
  );
}

import React, { useId, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  MoveRight,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  LockKeyhole,
  LockKeyholeOpen,
  RotateCcw,
  X,
} from 'lucide-react';
import { menuNames } from '@/lib/keyframes';
import { inactiveReason } from '@/lib/effects/activeControls';
import { BLENDS, TONES, type BlendMode, type Tone } from '@/lib/effects/blend';
import { variantNames } from '@/lib/presets';
import { effectsConfig, getEffectSettings } from '@/lib/effects';
import { hasSelection } from '@/lib/mask';
import { type Edit, moveLayer, replaceLayer } from './document';

type Property = ReturnType<typeof getEffectSettings>[number];
export const labelFor = (id: string) => effectsConfig[id].label;

// Recipes and remixes can be finer than the original UI's five-unit detents.
export function stepFor(value: number, min: number, step: number) {
  const increment = step >= 1 ? 1 : Math.min(step, 0.01);
  const ticks = (value - min) / increment;
  return Math.abs(ticks - Math.round(ticks)) < 1e-8 ? increment : 'any';
}

export function Range({
  label,
  value,
  change,
  min = 0,
  max = 1,
  step = 0.01,
  text,
  disabled,
}: {
  label: string;
  value: number;
  change: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  text?: string;
  disabled?: boolean;
}) {
  return (
    <input
      className="hx-range"
      disabled={disabled}
      aria-label={label}
      aria-valuetext={text}
      type="range"
      min={min}
      max={max}
      step={stepFor(value, min, step)}
      value={value}
      style={{ '--progress': (100 * (value - min)) / (max - min) + '%' } as React.CSSProperties}
      onChange={e => change(e.currentTarget.valueAsNumber)}
    />
  );
}

function Setting({
  property: s,
  inactive,
  value,
  change,
  presets,
}: {
  property: Property;
  inactive?: string;
  value: number;
  change: (v: number) => void;
  presets?: string[];
}) {
  const id = useId();
  const slider = useRef<HTMLInputElement>(null);
  const bayer = useRef<HTMLSelectElement>(null);
  if (s.id === 'matrixSize') {
    return (
      <div className="hx-property">
        <label htmlFor={id}>Matrix size</label>
        <select id={id} ref={bayer} value={value} onChange={e => change(Number(e.target.value))}>
          {[2, 4, 8].map(n => (
            <option key={n} value={n}>
              {n} × {n}
            </option>
          ))}
        </select>
        <button
          className="hx-reset"
          disabled={value === s.defaultValue}
          aria-label="Reset matrix size"
          onClick={() => {
            change(s.defaultValue);
            bayer.current?.focus();
          }}
        >
          <RotateCcw />
        </button>
      </div>
    );
  }
  const names = menuNames(s, presets);
  const color = /hex/i.test(s.label);
  const format = (v: number) =>
    names?.[v] ?? (color ? '#' + v.toString(16).padStart(6, '0') : String(Number(v.toFixed(4))));
  const label = names ? s.label.split(' (0=')[0] : s.label;
  if (inactive)
    return (
      <div className="hx-property hx-inactive" title={s.description}>
        <span>{label}</span>
        <span>{format(value)}</span>
        <small>{inactive}</small>
      </div>
    );
  const reset = () => {
    change(s.defaultValue);
    slider.current?.focus();
  };
  return (
    <div className="hx-property" title={s.description}>
      <label htmlFor={id}>{label}</label>
      {names ? (
        <select
          aria-label={label + ' menu'}
          value={value}
          onChange={e => change(Number(e.target.value))}
        >
          {names.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </select>
      ) : color ? (
        <label className="hx-color">
          {format(value)}
          <input
            aria-label={label + ' picker'}
            type="color"
            value={format(value)}
            onChange={e => change(parseInt(e.target.value.slice(1), 16))}
          />
        </label>
      ) : (
        <output htmlFor={id}>{format(value)}</output>
      )}
      <input
        ref={slider}
        id={id}
        className="hx-range"
        type="range"
        min={s.min}
        max={s.max}
        step={stepFor(value, s.min, s.step)}
        value={value}
        aria-valuetext={format(value)}
        style={
          { '--progress': (100 * (value - s.min)) / (s.max - s.min) + '%' } as React.CSSProperties
        }
        onChange={e => change(e.currentTarget.valueAsNumber)}
        onDoubleClick={reset}
      />
      <button
        className="hx-reset"
        aria-label={'Reset ' + label + ' to ' + format(s.defaultValue)}
        title={'Reset to ' + format(s.defaultValue)}
        disabled={value === s.defaultValue}
        onClick={reset}
      >
        <RotateCcw />
        <span className="sr-only">Reset to {format(s.defaultValue)}</span>
      </button>
    </div>
  );
}

export default function Controls({
  edit,
  set,
  select,
  openMask,
  warn,
}: {
  edit: Edit;
  set: (e: Edit) => void;
  select: (i: number) => void;
  warn: (text: string) => void;
  openMask: (i: number, trigger: HTMLButtonElement, motion?: boolean) => void;
}) {
  const layers = edit.recipe.layers;
  return (
    <div className="hx-stack">
      {layers.map((l, i) => {
        const label = labelFor(l.effectId);
        const active = i === edit.active;
        const update = (v: Partial<typeof l>) => {
          try {
            set(replaceLayer(edit, i, v));
          } catch (error) {
            warn(error instanceof Error ? error.message : 'Could not edit this keyframe.');
          }
        };
        const remove = () => {
          const next = layers.filter((_, j) => j !== i);
          set({
            ...edit,
            active: edit.active > i ? edit.active - 1 : Math.min(edit.active, next.length - 1),
            recipe: { ...edit.recipe, layers: next },
          });
        };
        return (
          <div
            className={'hx-layer' + (active ? ' selected' : '') + (l.visible ? '' : ' muted')}
            key={l.effectId + i}
          >
            <div className="hx-row">
              <button
                className="hx-layer-title"
                aria-expanded={active}
                onClick={() => select(active ? -1 : i)}
              >
                <span aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
                {label}
                {active ? <ChevronDown /> : <ChevronRight />}
              </button>
              <button
                className={l.mask ? 'hx-masked' : undefined}
                aria-label={(l.mask ? 'Edit mask on ' : 'Paint mask on ') + label}
                aria-haspopup="dialog"
                title={l.mask ? 'Edit layer mask' : 'Paint this effect onto the photo'}
                onClick={event => openMask(i, event.currentTarget)}
              >
                <Brush />
                {active && <span className="hx-mask-label">Mask</span>}
              </button>
              <button
                title="Keep this layer when remixing"
                aria-label={'Lock ' + label + ' for remix'}
                aria-pressed={l.locked}
                onClick={() => update({ locked: !l.locked })}
              >
                {l.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
              </button>
              <button
                title={l.visible ? 'Hide layer' : 'Show layer'}
                aria-label={(l.visible ? 'Hide ' : 'Show ') + label}
                onClick={() => update({ visible: !l.visible })}
              >
                {l.visible ? <Eye /> : <EyeOff />}
              </button>
              <button title="Remove layer" aria-label={'Remove ' + label} onClick={remove}>
                <X />
              </button>
            </div>
            {active && (
              <div className="hx-settings">
                {l.mask && hasSelection(l.mask) && (
                  <div className="hx-mask-info">
                    <button
                      onClick={e => openMask(i, e.currentTarget)}
                      aria-label={'Refine selection on ' + label}
                    >
                      {l.mask.color && (
                        <span className="hx-layer-samples" aria-hidden="true">
                          {l.mask.color.samples.slice(0, 4).map((color, j) => (
                            <i
                              key={j}
                              style={{ backgroundColor: 'rgb(' + color.join(',') + ')' }}
                            />
                          ))}
                        </span>
                      )}
                      {l.mask.subject
                        ? /^Depth (near|middle|far)$/.test(l.mask.subject.label)
                          ? l.mask.subject.label
                          : 'Subject'
                        : l.mask.gradient
                          ? 'Gradient mask'
                          : l.mask.luma
                            ? 'Luminosity'
                            : l.mask.color
                              ? 'Color range'
                              : l.mask.strokes.some(s => s.edge)
                                ? 'Edge brush'
                                : 'Brush mask'}
                    </button>
                    <button
                      aria-haspopup="dialog"
                      onClick={e => openMask(i, e.currentTarget, true)}
                      aria-label={'Animate mask on ' + label}
                    >
                      <MoveRight />
                      {l.mask.motion ? 'Edit motion' : 'Animate'}
                    </button>
                  </div>
                )}
                <div className="hx-row hx-level">
                  <span>Opacity</span>
                  <Range
                    label={label + ' layer opacity'}
                    value={l.opacity}
                    change={opacity => update({ opacity })}
                  />
                  <output>{Math.round(l.opacity * 100)}%</output>
                  <button
                    title="Move earlier"
                    aria-label={'Move ' + label + ' up'}
                    disabled={i === 0}
                    onClick={() => set(moveLayer(edit, i, i - 1))}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    title="Move later"
                    aria-label={'Move ' + label + ' down'}
                    disabled={i === layers.length - 1}
                    onClick={() => set(moveLayer(edit, i, i + 1))}
                  >
                    <ArrowDown />
                  </button>
                </div>
                <div className="hx-composite">
                  <label>
                    Blend
                    <select
                      aria-label={label + ' blend mode'}
                      value={l.blend ?? 'normal'}
                      onChange={e =>
                        update({
                          blend:
                            e.target.value === 'normal' ? undefined : (e.target.value as BlendMode),
                        })
                      }
                    >
                      {BLENDS.map(mode => (
                        <option key={mode} value={mode}>
                          {mode[0].toUpperCase() + mode.slice(1).replace('-', ' ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label title="Apply the layer according to brightness before this step">
                    Apply to
                    <select
                      aria-label={label + ' tone range'}
                      value={l.tone ?? 'all'}
                      onChange={e =>
                        update({
                          tone: e.target.value === 'all' ? undefined : (e.target.value as Tone),
                        })
                      }
                    >
                      {TONES.map(tone => (
                        <option key={tone} value={tone}>
                          {tone === 'all' ? 'All tones' : tone[0].toUpperCase() + tone.slice(1)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {getEffectSettings(l.effectId).map(s => (
                  <Setting
                    key={s.id}
                    property={s}
                    inactive={inactiveReason(l.effectId, s.id, l.settings)}
                    value={l.settings[s.id]}
                    presets={variantNames(l.effectId)[s.id]}
                    change={value => update({ settings: { ...l.settings, [s.id]: value } })}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

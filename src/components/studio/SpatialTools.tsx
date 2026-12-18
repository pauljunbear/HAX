import React, { useMemo, useRef } from 'react';
import {
  MIN_GRADIENT_RADIUS,
  MAX_GRADIENT_RADIUS,
  type GradientMask,
  type LumaRange,
} from '@/lib/mask';
import { lumaAt, lumaWeight } from '@/lib/effects/maskSelection';
import { Range } from './Controls';

const tones = {
  Shadows: { low: 0, high: 0.27, feather: 0.2 },
  Midtones: { low: 0.36, high: 0.64, feather: 0.2 },
  Highlights: { low: 0.73, high: 1, feather: 0.2 },
};
const defaults: Record<GradientMask['kind'], GradientMask> = {
  linear: { kind: 'linear', x: 0.5, y: 0.5, radius: 0.3, angle: -90, feather: 0.75 },
  radial: { kind: 'radial', x: 0.5, y: 0.5, radius: 0.42, angle: 0, feather: 0.55 },
  band: { kind: 'band', x: 0.5, y: 0.5, radius: 0.24, angle: 90, feather: 0.6 },
};

function Histogram({ pixels, luma }: { pixels: Uint8ClampedArray; luma?: LumaRange }) {
  const bins = useMemo(() => {
    const counts = new Uint32Array(100);
    for (let j = 0; j < pixels.length; j += 4) {
      if (pixels[j + 3]) counts[Math.min(99, Math.floor(lumaAt(pixels, j) * 100))]++;
    }
    const max = Math.max(1, ...counts);
    return Array.from(counts, count => Math.sqrt(count / max) * 30);
  }, [pixels]);
  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      className="hx-tone-graph"
      aria-hidden="true"
    >
      {bins.map((height, i) => (
        <rect
          key={i}
          x={i}
          y={32 - height}
          width="1"
          height={height}
          fill={luma ? 'var(--hot)' : 'var(--dim)'}
          opacity={luma ? 0.26 + 0.74 * lumaWeight(luma, (i + 0.5) / 100) : 1}
        />
      ))}
    </svg>
  );
}

type KnobProps = {
  label: string;
  hint: string;
  value: number;
  min?: number;
  max?: number;
  degrees?: boolean;
  change: (value: number, continuation: boolean) => void;
};
function Knob({ label, hint, value, min = 0, max = 1, degrees = false, change }: KnobProps) {
  const drag = useRef<'idle' | 'start' | 'moving'>('idle');
  const finish = () => {
    drag.current = 'idle';
  };
  const multiplier = degrees ? 1 : 100;
  const display = Number((value * multiplier).toFixed(5));
  const text = display + (degrees ? '°' : '%');
  return (
    <label
      onPointerDown={() => {
        drag.current = 'start';
      }}
      onLostPointerCapture={finish}
      onPointerCancel={finish}
      onPointerUp={finish}
      onKeyDown={finish}
      onBlur={finish}
    >
      {label}
      <output>{text}</output>
      <Range
        label={hint}
        min={min * multiplier}
        max={max * multiplier}
        step={1}
        value={display}
        text={text}
        change={v => {
          change(v / multiplier, drag.current === 'moving');
          if (drag.current !== 'idle') drag.current = 'moving';
        }}
      />
    </label>
  );
}

type Props = {
  pixels?: Uint8ClampedArray;
  luma?: LumaRange;
  gradient?: GradientMask;
  tune: (change: { luma?: LumaRange; gradient?: GradientMask }, continuation?: boolean) => void;
};
export default function SpatialTools({ pixels, luma, gradient, tune }: Props) {
  const selected = luma
    ? (Object.entries(tones).find(
        ([, preset]) =>
          preset.low === luma.low && preset.high === luma.high && preset.feather === luma.feather
      )?.[0] ?? 'Custom')
    : 'Off';
  return (
    <div className="hx-spatial">
      <div className="hx-spatial-choice">
        <label>
          Luminosity
          <select
            aria-label="Luminosity"
            value={selected}
            onChange={e => {
              const name = e.currentTarget.value;
              tune({ luma: name === 'Off' ? undefined : tones[name as keyof typeof tones] });
            }}
          >
            <option>Off</option>
            {Object.keys(tones).map(k => (
              <option key={k}>{k}</option>
            ))}
            {selected === 'Custom' && <option disabled>Custom</option>}
          </select>
        </label>
        <label>
          Gradient
          <select
            aria-label="Gradient"
            value={gradient?.kind ?? ''}
            onChange={e => {
              const kind = e.currentTarget.value as GradientMask['kind'] | '';
              tune({
                gradient: kind
                  ? { ...defaults[kind], x: gradient?.x ?? 0.5, y: gradient?.y ?? 0.5 }
                  : undefined,
              });
            }}
          >
            <option value="">Off</option>
            <option value="linear">Linear</option>
            <option value="radial">Radial</option>
            <option value="band">Band</option>
          </select>
        </label>
      </div>
      {pixels && <Histogram pixels={pixels} luma={luma} />}
      {luma && (
        <div className="hx-spatial-sliders">
          <Knob
            label="Low"
            hint="Low tone"
            value={luma.low}
            change={(low, c) => tune({ luma: { ...luma, low, high: Math.max(low, luma.high) } }, c)}
          />
          <Knob
            label="High"
            hint="High tone"
            value={luma.high}
            change={(high, c) =>
              tune({ luma: { ...luma, high, low: Math.min(high, luma.low) } }, c)
            }
          />
          <Knob
            label="Feather"
            hint="Luminosity feather"
            value={luma.feather}
            change={(feather, c) => tune({ luma: { ...luma, feather } }, c)}
          />
        </div>
      )}
      {gradient && (
        <div className="hx-spatial-sliders">
          <Knob
            label={gradient.kind === 'linear' ? 'Spread' : 'Radius'}
            hint="Gradient radius"
            min={MIN_GRADIENT_RADIUS}
            max={MAX_GRADIENT_RADIUS}
            value={gradient.radius}
            change={(radius, c) => tune({ gradient: { ...gradient, radius } }, c)}
          />
          {gradient.kind !== 'radial' && (
            <Knob
              label="Angle"
              degrees
              hint="Gradient angle"
              min={-180}
              max={180}
              value={gradient.angle}
              change={(angle, c) => tune({ gradient: { ...gradient, angle } }, c)}
            />
          )}
          <Knob
            label={gradient.kind === 'linear' ? 'Ease' : 'Feather'}
            hint="Gradient feather"
            value={gradient.feather}
            change={(feather, c) => tune({ gradient: { ...gradient, feather } }, c)}
          />
        </div>
      )}
    </div>
  );
}

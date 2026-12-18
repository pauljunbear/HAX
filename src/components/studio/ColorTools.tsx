import React, { useRef } from 'react';
import { Plus, Pipette, X } from 'lucide-react';
import {
  type ColorRange,
  type RGB,
  MAX_COLOR_SAMPLES,
  DEFAULT_TOLERANCE,
  DEFAULT_SOFTNESS,
} from '@/lib/mask';
import { Range } from './Controls';

export const hexColor = (rgb: RGB) =>
  '#' +
  rgb
    .map(c => c.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

type Props = {
  range?: ColorRange;
  suggestions: RGB[];
  sample: (color: RGB) => void;
  replace: boolean;
  setReplace: (next: boolean) => void;
  remove: (index: number) => void;
  tune: (range: ColorRange, continuation: boolean) => void;
};

export default function ColorTools({
  range,
  suggestions,
  sample,
  replace,
  setReplace,
  remove,
  tune,
}: Props) {
  const drag = useRef<'idle' | 'start' | 'moving'>('idle');
  return (
    <>
      <div className="hx-suggestions" role="group" aria-label="Colors from the photo">
        <span>From photo</span>
        {suggestions.map(rgb => {
          const value = hexColor(rgb);
          return (
            <button
              key={value}
              title={'Sample ' + value}
              aria-label={'Sample ' + value}
              onClick={() => sample(rgb)}
              style={{ backgroundColor: value }}
            />
          );
        })}
      </div>
      <div className="hx-sample-list" role="group" aria-label="Sampled colors">
        {range ? (
          range.samples.map((color, i) => {
            const hex = hexColor(color);
            return (
              <button
                key={hex + i}
                aria-label={'Remove sample ' + hex}
                title={'Remove ' + hex}
                style={{ backgroundColor: hex }}
                onClick={() => remove(i)}
              >
                <X />
              </button>
            );
          })
        ) : (
          <span>No colors selected</span>
        )}
        {range && range.samples.length < MAX_COLOR_SAMPLES && (
          <button
            className="hx-add-sample"
            aria-label="Pick another color"
            onClick={() => setReplace(false)}
            title="Pick another color"
          >
            <Plus />
          </button>
        )}
      </div>
      <div className="hx-pick-mode" role="group" aria-label="Next sample">
        <button disabled={!range} aria-pressed={!replace} onClick={() => setReplace(false)}>
          <Plus />
          Add
        </button>
        <button disabled={!range} aria-pressed={replace} onClick={() => setReplace(true)}>
          <Pipette />
          Replace
        </button>
      </div>
      {(
        [
          ['Tolerance', 'tolerance'],
          ['Falloff', 'softness'],
        ] as const
      ).map(([label, key]) => {
        const percent = Math.round(
          (range?.[key] ?? (key === 'tolerance' ? DEFAULT_TOLERANCE : DEFAULT_SOFTNESS)) * 100
        );
        return (
          <label
            key={key}
            onPointerDown={() => {
              drag.current = 'start';
            }}
            onLostPointerCapture={() => {
              drag.current = 'idle';
            }}
            onPointerUp={() => {
              drag.current = 'idle';
            }}
            onPointerCancel={() => {
              drag.current = 'idle';
            }}
            onKeyDown={() => {
              drag.current = 'idle';
            }}
            onBlur={() => {
              drag.current = 'idle';
            }}
          >
            {label}
            <output>{percent}%</output>
            <Range
              disabled={!range}
              label={'Color ' + label.toLowerCase()}
              min={0}
              max={100}
              step={1}
              value={percent}
              text={percent + '%'}
              change={value => {
                if (!range) return;
                tune({ ...range, [key]: value / 100 }, drag.current === 'moving');
                if (drag.current !== 'idle') drag.current = 'moving';
              }}
            />
          </label>
        );
      })}
    </>
  );
}

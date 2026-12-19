import React, { useLayoutEffect, useRef } from 'react';
import type { Recipe } from '@/lib/recipe';
import { Thumbnails } from './Library';
import { effectsConfig } from '@/lib/effects/registry';
import {
  setPrint,
  finishSettings,
  PRINT_FINISHES,
  type Reading,
  type PrintFinish,
} from '@/lib/development';
import { Range } from './Controls';

const labels = {
  push: 'Push',
  shoulder: 'Roll-off',
  crossover: 'Split',
  paper: 'Paper',
  bloom: 'Bloom',
  silver: 'Silver',
};
type Control = keyof typeof labels;

export function PrintControls({
  image,
  recipe,
  reading,
  settings,
  mode,
  personal,
  pick,
  update,
}: {
  image?: HTMLImageElement;
  recipe: Recipe;
  reading: Reading | null | undefined;
  settings?: Record<string, number>;
  mode?: PrintFinish | 'My print';
  personal: boolean;
  pick: (finish?: PrintFinish | 'My print') => void;
  update: (key: Control | 'precision', value: number) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const thumbnails = useRef<Thumbnails | null>(null);
  useLayoutEffect(() => {
    if (!image) return;
    try {
      const thumbs = new Thumbnails(image);
      thumbnails.current = thumbs;
      return () => {
        thumbs.close();
        thumbnails.current = null;
      };
    } catch {
      row.current
        ?.querySelectorAll('canvas')
        .forEach(c => c.setAttribute('aria-label', 'Preview unavailable'));
    }
  }, [image]);
  useLayoutEffect(() => {
    const thumbs = thumbnails.current;
    if (!thumbs || !reading || !row.current) return;
    const tiles = row.current.querySelectorAll('canvas');
    const stop = PRINT_FINISHES.map((f, i) =>
      thumbs.show({ id: f, ...setPrint(recipe, finishSettings(f, reading)) }, tiles[i])
    );
    return () => stop.forEach(cancel => cancel());
  }, [image, reading, recipe]);
  return (
    <div className="fs-print">
      <p role="status">
        {reading === undefined
          ? 'Reading the light…'
          : reading === null
            ? 'No visible samples to meter.'
            : reading.reason}
      </p>
      <div ref={row} className="fs-finishes" role="group" aria-label="Print finish">
        {PRINT_FINISHES.map(f => (
          <button key={f} disabled={!reading} aria-pressed={mode === f} onClick={() => pick(f)}>
            <canvas aria-hidden="true" key={image?.src} />
            {f}
          </button>
        ))}
      </div>
      {personal && (
        <button
          disabled={!reading}
          aria-pressed={mode === 'My print'}
          onClick={() => pick('My print')}
        >
          My print
        </button>
      )}
      {!settings ? (
        <p>
          Metered adapts to each photo. Choose a fixed finish to keep the same settings across your
          sheet.
        </p>
      ) : (
        <>
          {(Object.keys(labels) as Control[]).map(key => {
            const { min, max, step } = effectsConfig.darkroom.settings!.find(s => s.id === key)!;
            const label = labels[key],
              value = settings[key];
            return (
              <label className="fs-range" key={key}>
                <span>{label}</span>
                <Range
                  label={label}
                  value={value}
                  min={min}
                  max={max}
                  step={step}
                  change={v => update(key, v)}
                />
                <output>
                  {value > 0 && min < 0 ? '+' : ''}
                  {value}
                  {key === 'push' ? ' EV' : ''}
                </output>
              </label>
            );
          })}
          <button
            aria-pressed={!!settings.precision}
            onClick={() => update('precision', settings.precision ? 0 : 1)}
          >
            Fine print {settings.precision ? 'on' : 'off'}
          </button>
          <div className="fs-row">
            <small>
              {mode === 'Metered' || mode === 'My print'
                ? 'Adapts on each photo'
                : 'Fixed across photos'}
            </small>
            <button onClick={() => pick()}>Remove print</button>
          </div>
          <p>
            Roll-off softens highlights. Raise Split for cool shadows and warm highlights. Paper
            runs from cool to warm. Silver adds grain to midtones.
          </p>
        </>
      )}
    </div>
  );
}

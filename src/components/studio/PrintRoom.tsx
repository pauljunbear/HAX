import React, { useState, useMemo, useLayoutEffect, useRef, useEffect } from 'react';
import { Columns2, Pin, RotateCcw, X, Aperture, Check } from 'lucide-react';
import { PRINTS, SINGLES, PRINT_CATALOG, printRecipe, type PrintOptions } from '@/lib/printRoom';
import { BLENDS, type BlendMode } from '@/lib/effects/blend';
import type { Recipe } from '@/lib/recipe';
import { Range, labelFor } from './Controls';
import { Session, raster, draw, blend } from './surface';
import { usePrintPreview } from './printPreview';

type Print = (typeof PRINT_CATALOG)[number];
type Finish = NonNullable<PrintOptions['finish']>;
type Snapshot = { frame: ImageData; print: Print; options: PrintOptions; useBase: boolean };
type Props = {
  image: HTMLImageElement;
  base: Recipe;
  initial?: string;
  close: () => void;
  apply: (recipe: Recipe, name: string, keep: boolean) => void;
};

function Photo({ frame, cut }: { frame?: ImageData; cut?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (frame) draw(ref.current!, frame);
  }, [frame]);
  return (
    <canvas
      ref={ref}
      aria-hidden={cut !== undefined}
      aria-label={cut === undefined ? 'Print preview' : undefined}
      style={cut !== undefined ? { clipPath: 'inset(0 ' + (100 - cut) + '% 0 0)' } : undefined}
    />
  );
}

function Strip({
  image,
  base,
  adjustments,
  items,
  active,
  choose,
}: {
  image: HTMLImageElement;
  base?: Recipe;
  adjustments: Record<string, PrintOptions>;
  items: Print[];
  active: Print;
  choose: (p: Print) => void;
}) {
  const tray = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  const queue = useRef(Promise.resolve());
  const shown = useRef(new Map<string, PrintOptions | undefined>());
  useEffect(() => {
    try {
      session.current = new Session(raster(image, 420));
    } catch {
      return;
    }
    return () => {
      session.current?.close();
      session.current = null;
    };
  }, [image]);
  useEffect(() => {
    shown.current.clear();
    for (const canvas of tray.current!.querySelectorAll('canvas')) canvas.style.opacity = '0';
  }, [image, base, items]);
  useEffect(() => {
    const worker = session.current;
    if (!worker) return;
    const canvases = tray.current!.querySelectorAll('canvas');
    let stop = false;
    const id = requestAnimationFrame(() => {
      queue.current = queue.current.then(async () => {
        for (const [i, item] of items.entries()) {
          if (stop) return;
          const settings = adjustments[item.id];
          if (shown.current.has(item.id) && shown.current.get(item.id) === settings) continue;
          const tile = canvases[i];
          try {
            const recipe = printRecipe(item.id, settings, base);
            const result = await worker.render(recipe.layers);
            if (stop) return;
            draw(tile, blend(worker.source, result.data, recipe.mix));
            shown.current.set(item.id, settings);
            tile.style.opacity = '1';
          } catch {
            if (!stop) {
              shown.current.delete(item.id);
              tile.style.opacity = '0';
            }
          }
        }
      });
    });
    return () => {
      stop = true;
      cancelAnimationFrame(id);
    };
  }, [image, base, items, adjustments]);
  return (
    <div className="pr-strip" ref={tray}>
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={active === item}
          aria-label={'Preview ' + item.name}
          onClick={() => choose(item)}
        >
          <canvas aria-hidden="true" />
          <span>{String(index + 1).padStart(2, '0')}</span>
          {item.name}
        </button>
      ))}
    </div>
  );
}

function Dial({ label, value, set }: { label: string; value: number; set: (n: number) => void }) {
  return (
    <label className="pr-dial">
      <span>{label}</span>
      <output>{value}</output>
      <Range label={label} min={0} max={100} step={1} value={value} change={set} />
    </label>
  );
}

export default function PrintRoom({ image, base, initial, apply, close }: Props) {
  const [active, choose] = useState(() => PRINT_CATALOG.find(p => p.id === initial) ?? PRINTS[0]);
  const [useBase, startFromEdit] = useState(!initial && !!base.layers.length && !!base.mix);
  const [adjustments, update] = useState<Record<string, PrintOptions>>({});
  const [pin, hold] = useState<Snapshot>();
  const [compare, split] = useState(false);
  const [cut, move] = useState(50);
  const dialog = useRef<HTMLDialogElement>(null);
  const settings = adjustments[active.id];
  const { first = 50, second = 50, finish } = settings ?? {};
  const options = (change: PrintOptions) =>
    update(prev => ({ ...prev, [active.id]: { ...prev[active.id], ...change } }));
  const under = useBase ? base : undefined;
  const proof = useMemo(() => {
    try {
      return { recipe: printRecipe(active.id, settings, under) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Check the selected layers.' };
    }
  }, [active, settings, under]);
  const { original, frame, ready, error } = usePrintPreview(image, proof.recipe);
  const message = proof.error || error;
  const items = PRINTS.includes(active) ? PRINTS : SINGLES;
  const layers = proof.recipe?.layers.slice(under?.layers.length ?? 0);
  const reference = pin?.frame ?? original;
  const referenceName = pin?.print.name ?? 'Original';
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    const tile = dialog.current?.querySelector<HTMLElement>('.pr-strip [aria-pressed="true"]');
    tile?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  function recall() {
    if (!pin) return;
    choose(pin.print);
    startFromEdit(pin.useBase);
    update(prev => ({ ...prev, [pin.print.id]: pin.options }));
    split(false);
  }
  const setFinish = (id: string) =>
    options({
      finish: id
        ? {
            effectId: id as Finish['effectId'],
            opacity: finish?.opacity ?? 0.45,
            blend: finish?.blend ?? 'normal',
          }
        : undefined,
    });
  const disabled = !!message || !ready;
  return (
    <dialog
      className="hx-print"
      aria-labelledby="pr-heading"
      ref={dialog}
      onCancel={close}
      onKeyDown={e => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
        const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (d) {
          e.preventDefault();
          const i = (items.indexOf(active) + items.length + d) % items.length;
          choose(items[i]);
          if ((e.target as HTMLElement).closest('.pr-strip'))
            dialog.current?.querySelectorAll<HTMLElement>('.pr-strip button')[i]?.focus();
        }
      }}
    >
      <header>
        <Aperture />
        <h2 id="pr-heading">Print room</h2>
        <div className="pr-switch">
          <button
            aria-pressed={items === PRINTS}
            onClick={() => items !== PRINTS && choose(PRINTS[0])}
          >
            Mixes
          </button>
          <button
            aria-pressed={items === SINGLES}
            onClick={() => items !== SINGLES && choose(SINGLES[0])}
          >
            Single effects
          </button>
        </div>
        <button aria-label="Close print room" onClick={close}>
          <X />
        </button>
      </header>
      <div className="pr-body">
        <div className="pr-proof">
          <section
            className="pr-stage"
            aria-label="Print comparison"
            aria-busy={!ready && !message}
          >
            {original && (
              <div
                className="pr-image"
                style={{
                  aspectRatio: original.width + '/' + original.height,
                  width: 'min(100cqw, ' + (100 * original.width) / original.height + 'cqh)',
                }}
              >
                <Photo frame={frame ?? original} />
                {compare && reference && (
                  <>
                    <Photo frame={reference} cut={cut} />
                    <i style={{ left: cut + '%' }} />
                    <input
                      aria-label="Comparison divider"
                      type="range"
                      min="0"
                      max="100"
                      value={cut}
                      onChange={e => move(e.target.valueAsNumber)}
                    />
                  </>
                )}
              </div>
            )}
            {message ? (
              <p role="alert">{message}</p>
            ) : (
              !ready && <small role="status">Developing…</small>
            )}
          </section>
          <div className="pr-compare">
            <button aria-pressed={compare} onClick={() => split(!compare)} disabled={!frame}>
              <Columns2 />
              Compare
            </button>
            {compare && (
              <span title={referenceName + ' / ' + active.name}>
                {pin ? 'Pinned' : 'Original'} / Current
              </span>
            )}
            {!pin ? (
              <button
                disabled={disabled}
                title="Keep this version for comparison"
                onClick={() => {
                  if (frame) {
                    hold({ frame, print: active, options: settings ?? {}, useBase });
                    move(50);
                    split(true);
                  }
                }}
              >
                <Pin />
                Pin print
              </button>
            ) : (
              <div>
                <button onClick={recall} title={'Return to ' + referenceName}>
                  <Pin />
                  Recall
                </button>
                <button aria-label="Unpin print" onClick={() => hold(undefined)}>
                  <X />
                </button>
              </div>
            )}
          </div>
          <Strip
            image={image}
            base={under}
            items={items}
            active={active}
            adjustments={adjustments}
            choose={choose}
          />
        </div>
        <aside aria-label="Print settings">
          {!!base.layers.length && (
            <label className="pr-start">
              Start from
              <select
                value={useBase ? 'edit' : 'original'}
                onChange={e => startFromEdit(e.target.value === 'edit')}
              >
                <option value="original">Original photo</option>
                <option value="edit">Current edit</option>
              </select>
            </label>
          )}
          <div className="pr-title">
            <h3>{active.name}</h3>
            <button
              onClick={() => update(prev => ({ ...prev, [active.id]: {} }))}
              disabled={first === 50 && second === 50 && !finish}
              aria-label="Reset print"
            >
              <RotateCcw />
            </button>
          </div>
          <p>{active.description}</p>
          <Dial label={active.controls[0]} value={first} set={first => options({ first })} />
          <Dial label={active.controls[1]} value={second} set={second => options({ second })} />
          <div className="pr-finish">
            <label>
              Finish
              <select
                aria-label="Finishing effect"
                value={finish?.effectId ?? ''}
                onChange={e => setFinish(e.target.value)}
              >
                <option value="">None</option>
                {SINGLES.map(i => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </label>
            {finish && (
              <>
                <label>
                  Blend
                  <select
                    aria-label="Finish blend"
                    value={finish.blend}
                    onChange={e =>
                      options({ finish: { ...finish, blend: e.target.value as BlendMode } })
                    }
                  >
                    {BLENDS.map(b => (
                      <option key={b} value={b}>
                        {b[0].toUpperCase() + b.slice(1).replace('-', ' ')}
                      </option>
                    ))}
                  </select>
                </label>
                <Dial
                  label="Finish opacity"
                  value={Math.round(finish.opacity * 100)}
                  set={v => options({ finish: { ...finish, opacity: v / 100 } })}
                />
              </>
            )}
          </div>
          <div className="pr-list">
            <small>New layers</small>
            {layers?.map((layer, i) => (
              <div key={i}>
                <span>{String(i + 1).padStart(2, '0')}</span>
                {labelFor(layer.effectId)}
                <span>{Math.round(layer.opacity * 100)}%</span>
              </div>
            ))}
          </div>
        </aside>
      </div>
      <footer>
        <span>
          {under
            ? 'Adds to your edit'
            : base.layers.length
              ? 'Replaces current layers'
              : 'Starts from original'}
        </span>
        <button
          className="hx-primary"
          disabled={disabled}
          onClick={() => {
            if (ready && proof.recipe) apply(proof.recipe, active.name, useBase);
          }}
        >
          <Check />
          Apply print
        </button>
      </footer>
    </dialog>
  );
}

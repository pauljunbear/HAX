import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Eye,
  RotateCcw,
  X,
} from 'lucide-react';
import { effectsConfig } from '@/lib/effects';
import { type Recipe, stringifyRecipe } from '@/lib/recipe';
import { STARTER_STOCKS, type FilmStock } from '@/lib/personalStocks';
import { type Edit } from './document';
import { MAX_LOOK_NAME, reviseLook, saveLook, type useSavedLooks } from './savedLooks';
import { draw, download } from './surface';
import { withPhoto } from './sheetExport';
import { Thumbnails } from './Library';
import { usePrintPreview } from './printPreview';
import { Range } from './Controls';
import { personalFilms, uniqueFilms, stockIssue, displayStock, filmLayer } from './stockStudy';
import BlindStudy, { type Study } from './BlindStudy';

type Photo = File | HTMLImageElement;
type Props = {
  image: HTMLImageElement;
  files: File[];
  activeFile: File | null;
  edit: Edit;
  library: ReturnType<typeof useSavedLooks>;
  blind: boolean;
  roll?: number;
  close: () => void;
  apply: (stock: FilmStock, file?: File) => void;
  manage: () => void;
};

function Photograph({
  source,
  children,
}: {
  source: Photo;
  children: (image: HTMLImageElement) => React.ReactNode;
}) {
  const [result, set] = useState<{ source: File; img?: HTMLImageElement }>();
  useEffect(() => {
    if (!(source instanceof File)) return;
    let live = true;
    void withPhoto(source, async img => img).then(
      img => {
        if (live) set({ source, img });
      },
      () => {
        if (live) set({ source });
      }
    );
    return () => {
      live = false;
    };
  }, [source]);
  if (!(source instanceof File)) return children(source);
  if (result?.source !== source) return <p role="status">Loading photograph…</p>;
  if (!result.img) return <p role="alert">This photo could not be opened. Try another frame.</p>;
  return children(result.img);
}

function StockGrid({
  image,
  items,
  selected,
  toggle,
  open,
}: {
  image: HTMLImageElement;
  items: FilmStock[];
  selected: Set<string>;
  toggle: (id: string) => void;
  open: (stock: FilmStock) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const canvases = grid.current!.querySelectorAll('canvas');
    try {
      const thumbs = new Thumbnails(image);
      items.forEach(({ id, recipe }, i) => thumbs.show({ id, ...recipe }, canvases[i]));
      return () => thumbs.close();
    } catch {
      canvases.forEach(c => c.setAttribute('aria-label', 'Preview unavailable'));
    }
  }, [image, items]);
  return (
    <div ref={grid} className="fs-grid">
      {items.map(stock => (
        <div className="fs-card" key={stock.id}>
          <button
            className="fs-sample"
            onClick={() => open(stock)}
            aria-label={'Open ' + displayStock(stock)}
          >
            <canvas key={image.src + stock.id} aria-hidden="true" />
            <span aria-hidden="true" className="fs-progress" />
            <strong>{displayStock(stock)}</strong>
            <small>{stock.description}</small>
          </button>
          <button
            className="fs-tick"
            onClick={() => toggle(stock.id)}
            aria-pressed={selected.has(stock.id)}
            aria-label={'Compare ' + displayStock(stock)}
          >
            {selected.has(stock.id) && <Check />}
          </button>
        </div>
      ))}
    </div>
  );
}

function Proof({
  image,
  recipe,
  onReady,
}: {
  image: HTMLImageElement;
  recipe: Recipe;
  onReady: () => void;
}) {
  const [held, hold] = useState(false);
  const { frame, ready, original, error } = usePrintPreview(image, recipe);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = held ? original : frame;
  useLayoutEffect(() => {
    if (view) draw(canvas.current!, view);
  }, [view]);
  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);
  return (
    <div className="fs-proof" aria-busy={!ready && !error}>
      <canvas ref={canvas} aria-label="Stock preview" />
      {error && <p role="alert">{error}</p>}
      <button aria-pressed={held} onClick={() => hold(!held)}>
        <Eye />
        {held ? 'Show stock' : 'Original'}
      </button>
    </div>
  );
}
function Develop({
  photo,
  stock,
  library,
  apply,
}: {
  photo: Photo;
  stock: FilmStock;
  library: Props['library'];
  apply: (s: FilmStock) => void;
}) {
  const [recipe, set] = useState(stock.recipe);
  const [seen, confirm] = useState<{ photo: Photo; recipe: Recipe }>();
  const onReady = React.useCallback(() => confirm({ photo, recipe }), [photo, recipe]);
  const ready = seen?.photo === photo && seen.recipe === recipe;
  const [feedback, say] = useState('');
  const [busy, wait] = useState(false);

  const [name, rename] = useState(() =>
    (stock.id.startsWith('film-') ? 'My ' + stock.name : stock.name).slice(0, MAX_LOOK_NAME)
  );
  const [id, identify] = useState(stock.id.startsWith('saved-') ? stock.id.slice(6) : '');
  const existing = library.looks.find(l => l.id === id);
  const update = existing && existing.name === name.trim();
  const layer = filmLayer(recipe)!;
  const preset = effectsConfig.unifiedFilm.presetNames![layer.settings.preset];
  function adjust(key: string, value: number) {
    set({
      ...recipe,
      layers: recipe.layers.map(l =>
        l === layer ? { ...l, settings: { ...l.settings, [key]: value } } : l
      ),
    });
    say('');
  }
  async function keep() {
    wait(true);
    say('');
    try {
      const [latest] = await library.update(looks =>
        update ? reviseLook(looks, id, recipe) : saveLook(looks, name, recipe)
      );
      identify(latest.id);
      rename(latest.name);
      say('Saved in My stocks / Version ' + latest.versions.length);
    } catch (e) {
      say((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="fs-develop">
      <Photograph source={photo}>
        {img => <Proof key={img.src} image={img} recipe={recipe} onReady={onReady} />}
      </Photograph>
      <div className="fs-controls">
        <h3>{displayStock(stock)}</h3>
        <p>{stock.description}</p>
        <label className="fs-label">
          Film base
          <select
            value={layer.settings.preset}
            onChange={e => adjust('preset', Number(e.target.value))}
          >
            {effectsConfig.unifiedFilm.presetNames!.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {(['exposure', 'strength', 'grain', 'halation'] as const).map(key => {
          const { min, max, step } = effectsConfig.unifiedFilm.settings!.find(s => s.id === key)!;
          const label = {
            exposure: 'Exposure',
            strength: 'Strength',
            grain: 'Grain',
            halation: 'Halation',
          }[key];
          const value = layer.settings[key];
          return (
            <label key={key} className="fs-range">
              <span>{label}</span>
              <Range
                label={label}
                value={value}
                min={key === 'strength' ? Math.min(1, value) : min}
                max={max}
                step={step}
                change={v => adjust(key, v)}
              />
              <output>
                {value}
                {key === 'exposure' ? ' EV' : '%'}
              </output>
            </label>
          );
        })}
        <div className="fs-row">
          <button
            onClick={() => {
              set(stock.recipe);
              say('');
            }}
          >
            <RotateCcw />
            Reset
          </button>
          <button
            onClick={() =>
              download(
                new Blob([stringifyRecipe(recipe)], { type: 'application/json' }),
                'film-stock.json'
              )
            }
          >
            <Download />
            Recipe
          </button>
        </div>
        <label className="fs-label">
          Stock name
          <input
            maxLength={MAX_LOOK_NAME}
            value={name}
            onChange={e => {
              rename(e.target.value);
              say('');
            }}
          />
        </label>
        <div className="fs-actions">
          <button
            className="fs-save"
            onClick={keep}
            disabled={!!library.error || busy || !name.trim()}
          >
            {update ? 'Save new version' : 'Save to My stocks'}
          </button>

          <button
            className="fs-go"
            disabled={!ready || busy}
            onClick={() => apply({ ...stock, name: name.trim() || preset, recipe })}
          >
            Apply to photo <ChevronRight />
          </button>
          {library.error || feedback ? (
            <p role="status">{library.error || feedback}</p>
          ) : (
            <small>Replaces the current edit. Undo restores it.</small>
          )}
        </div>
      </div>
    </div>
  );
}

const starterIDs = STARTER_STOCKS.map(s => s.id);
export default function StockLibrary({
  image,
  files,
  activeFile,
  edit,
  library,
  close,
  apply,
  manage,
  roll,
  blind,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [useSheet, setSheet] = useState(!!files.length);
  const photos: Photo[] = useSheet ? files : [activeFile ?? image];
  const [index, choose] = useState(activeFile ? Math.max(0, files.indexOf(activeFile)) : 0);
  const [filter, filterBy] = useState<'all' | 'personal'>('all');
  const [selected, pick] = useState(() => new Set(starterIDs));
  const [detail, open] = useState<FilmStock>();
  const [study, start] = useState<Study | undefined>(() =>
    blind ? { photos, stocks: STARTER_STOCKS, roll } : undefined
  );
  const personal = useMemo(() => personalFilms(library.looks), [library.looks]);
  const all = useMemo(() => [...personal, ...STARTER_STOCKS], [personal]);
  const marked = all.filter(s => selected.has(s.id));
  const pool = uniqueFilms(marked);
  const issue = stockIssue(edit.recipe);
  const photo = photos[index] ?? image;
  const page = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    page.current?.focus();
  }, [detail, study]);
  function compare() {
    start({
      stocks: pool,
      photos,
      roll:
        useSheet &&
        pool.length === STARTER_STOCKS.length &&
        pool.every((s, i) => s === STARTER_STOCKS[i])
          ? roll
          : undefined,
    });
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={study && detail ? 'fs-edit' : 'fs-title'}
      className="hx-stocks"
      onCancel={close}
    >
      {study && (
        <div className="fs-study" hidden={!!detail}>
          <BlindStudy
            {...study}
            close={close}
            browse={() => start(undefined)}
            develop={(stock, i) => {
              choose(i);
              open(stock);
            }}
          />
        </div>
      )}
      {(!study || !!detail) && (
        <>
          <header className="fs-top fs-stock-top">
            {detail && (
              <button
                aria-label={study ? 'Back to results' : 'Back to library'}
                onClick={() => open(undefined)}
              >
                <ArrowLeft />
              </button>
            )}
            <h2 tabIndex={-1} ref={page} id={study ? 'fs-edit' : 'fs-title'}>
              {detail ? 'Develop stock' : 'Film stocks'}
            </h2>
            <span className="fs-space" />
            {!!files.length && (
              <>
                {!detail && (
                  <select
                    aria-label="Compare on"
                    value={useSheet ? 'sheet' : 'photo'}
                    onChange={e => {
                      setSheet(e.target.value === 'sheet');
                      choose(0);
                    }}
                  >
                    <option value="photo">Current</option>
                    <option value="sheet">Sheet</option>
                  </select>
                )}
                {photos.length > 1 && (
                  <div className="fs-pager">
                    <button
                      aria-label="Previous photo"
                      onClick={() => choose((index + photos.length - 1) % photos.length)}
                    >
                      <ChevronLeft />
                    </button>
                    <span>
                      {index + 1} / {photos.length}
                    </span>
                    <button
                      aria-label="Next photo"
                      onClick={() => choose((index + 1) % photos.length)}
                    >
                      <ChevronRight />
                    </button>
                  </div>
                )}
              </>
            )}
            <button aria-label="Close film stocks" onClick={close}>
              <X />
            </button>
          </header>
          {detail ? (
            <Develop
              key={detail.id}
              photo={photo}
              stock={detail}
              library={library}
              apply={s => apply(s, photo instanceof File ? photo : undefined)}
            />
          ) : (
            <>
              <div className="fs-options">
                <button aria-pressed={filter === 'all'} onClick={() => filterBy('all')}>
                  All stocks ({all.length})
                </button>
                <button aria-pressed={filter === 'personal'} onClick={() => filterBy('personal')}>
                  My stocks ({personal.length})
                </button>
                <span className="fs-space" />
                <button
                  disabled={!!issue}
                  title={issue || 'Make a stock from the current edit'}
                  onClick={() =>
                    open({
                      id: 'edit',
                      name: edit.name,
                      description: 'Current edit',
                      recipe: edit.recipe,
                    })
                  }
                >
                  Save current edit
                </button>
                <button onClick={manage}>Manage in My looks</button>
              </div>
              <div className="fs-scroll">
                {library.error && <p role="alert">{library.error}</p>}
                {filter === 'personal' && !personal.length ? (
                  <div className="fs-center">
                    <h3>Your first stock</h3>
                    <p>
                      Open any stock, adjust the grain or exposure, then save it with your own name.
                      Film edits saved in My looks appear here too.
                    </p>
                    {issue && <p>{issue}</p>}
                    <button onClick={() => filterBy('all')}>Browse stocks</button>
                  </div>
                ) : (
                  <Photograph source={photo}>
                    {img => (
                      <StockGrid
                        image={img}
                        items={filter === 'all' ? all : personal}
                        selected={selected}
                        toggle={id => {
                          const next = new Set(selected);
                          if (!next.delete(id)) next.add(id);
                          pick(next);
                        }}
                        open={open}
                      />
                    )}
                  </Photograph>
                )}
              </div>
              <footer className="fs-bar">
                <button onClick={() => pick(new Set(marked.length ? [] : starterIDs))}>
                  {marked.length ? 'Clear selection' : 'Select starters'}
                </button>
                <small>
                  {pool.length} distinct stocks on {photos.length}{' '}
                  {photos.length === 1 ? 'photo' : 'photos'}
                  {pool.length < 2
                    ? ' / Pick at least 2'
                    : pool.length > 24
                      ? ' / Limit 24'
                      : marked.length > pool.length
                        ? ' / Copies combined'
                        : ''}
                </small>
                <span className="fs-space" />
                <button
                  className="fs-go"
                  disabled={pool.length < 2 || pool.length > 24}
                  onClick={compare}
                >
                  <Columns2 />
                  Blind comparison
                </button>
              </footer>
            </>
          )}
        </>
      )}
    </dialog>
  );
}

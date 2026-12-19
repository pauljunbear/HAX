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
import { effectsConfig } from '@/lib/effects/registry';
import { MAX_LAYERS, type Recipe, stringifyRecipe } from '@/lib/recipe';
import { STARTER_STOCKS, type FilmStock } from '@/lib/personalStocks';
import { type Edit } from './document';
import { MAX_LOOK_NAME, reviseLook, saveLook, type useSavedLooks } from './savedLooks';
import { draw, download, raster } from './surface';
import { renderFullFrame } from '@/lib/export/fullFrame';
import { withPhoto } from './sheetExport';
import { Thumbnails } from './Library';
import { usePrintPreview } from './printPreview';
import { Range } from './Controls';
import { personalFilms, uniqueFilms, stockIssue, displayStock, filmLayer } from './stockStudy';
import {
  meterPhoto,
  finishSettings,
  PRINT_FINISHES,
  printLayer,
  setPrint,
  type Reading,
  type PrintFinish,
} from '@/lib/development';
import { Taste } from './Taste';
import { PrintControls } from './PrintControls';
import { PrintFitting, PrintPreferences } from './PrintFitting';
import { StockCollection } from './StockCollection';
import { localPrint } from './fitting';
import { myPrint, PRINT_EDGE } from '@/lib/printProfile';
import BlindStudy, { type Study } from './BlindStudy';

type Photo = File | HTMLImageElement;
type Props = {
  image: HTMLImageElement;
  files: File[];
  activeFile: File | null;
  edit: Edit;
  library: ReturnType<typeof useSavedLooks>;
  blind: boolean;
  fitting?: boolean;
  collection?: boolean;
  reviewSheet?: string;
  initialStock?: string;
  initialFinish?: string;
  firstFrame?: number;
  roll?: number;
  close: () => void;
  apply: (stock: FilmStock, decoded: HTMLImageElement, file?: File) => void;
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
  quick,
  image,
  recipe,
  onReady,
  read,
}: {
  image: HTMLImageElement;
  recipe?: Recipe;
  quick: boolean;
  onReady: () => void;
  read: (image: HTMLImageElement, reading: Reading | null) => void;
}) {
  const [held, hold] = useState(false);
  const { frame, ready, original, error } = usePrintPreview(image, recipe);
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (original) read(image, meterPhoto(original));
  }, [image, original, read]);
  const [draft, preview] = useState<{ recipe: Recipe; frame: ImageData }>();
  useEffect(() => {
    if (!quick || frame || !recipe || error) return;
    let current = true;
    async function develop(active: Recipe) {
      const small = raster(image, 420);
      await renderFullFrame(small, active);
      if (current) preview({ recipe: active, frame: small });
    }
    void develop(recipe).catch(() => {
      if (current) preview(undefined);
    });
    return () => {
      current = false;
    };
  }, [quick, image, recipe, frame, error]);
  const view = held ? original : (frame ?? (draft?.recipe === recipe ? draft?.frame : undefined));
  useLayoutEffect(() => {
    if (view) draw(canvas.current!, view);
  }, [view]);
  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);
  return (
    <div className="fs-proof" aria-busy={!ready && !error}>
      <canvas ref={canvas} aria-label="Stock preview" />
      {!held && !frame && !error && (
        <span className="fs-developing" role="status">
          Developing…
        </span>
      )}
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
  startWith,
  library,
  apply,
}: {
  photo: Photo;
  stock: FilmStock;
  startWith?: PrintFinish;
  library: Props['library'];
  apply: Props['apply'];
}) {
  const [base, set] = useState(stock.recipe);
  const [printing, print] = useState(!!startWith);
  const [mode, chooseFinish] = useState<PrintFinish | 'My print' | undefined>(startWith);
  const [profile] = useState(localPrint);
  const [meter, record] = useState<{
    photo: Photo;
    image: HTMLImageElement;
    reading: Reading | null;
  }>();
  const read = React.useCallback(
    (image: HTMLImageElement, reading: Reading | null) => record({ photo, image, reading }),
    [photo]
  );
  const reading = useMemo(() => {
    if (meter?.photo !== photo) return undefined;
    return mode === 'My print' ? meterPhoto(raster(meter.image, PRINT_EDGE)) : meter.reading;
  }, [photo, meter, mode]);
  const recipe = useMemo(
    () =>
      mode && reading
        ? setPrint(
            base,
            mode === 'My print' ? myPrint(reading, profile!) : finishSettings(mode, reading)
          )
        : base,
    [mode, reading, base, profile]
  );
  const finish = printLayer(recipe);
  const full = !finish && recipe.layers.length >= MAX_LAYERS;
  const [seen, confirm] = useState<{ photo: Photo; recipe: Recipe }>();
  const onReady = React.useCallback(() => confirm({ photo, recipe }), [photo, recipe]);
  const ready = seen?.photo === photo && seen.recipe === recipe && (!mode || !!reading);
  const [report, reportOn] = useState<{ recipe: Recipe; photo: Photo; message: string }>();
  const feedback = report?.recipe === recipe && report.photo === photo ? report.message : '';
  function say(message: string) {
    reportOn(message ? { recipe, photo, message } : undefined);
  }
  const [busy, wait] = useState(false);

  const [name, rename] = useState(() =>
    (stock.id.startsWith('film-') ? 'My ' + stock.name : stock.name).slice(0, MAX_LOOK_NAME)
  );
  const [id, identify] = useState(stock.id.startsWith('saved-') ? stock.id.slice(6) : '');
  const existing = library.looks.find(l => l.id === id);
  const update = existing && existing.name === name.trim();
  const layer = filmLayer(base)!;
  const preset = effectsConfig.unifiedFilm.presetNames![layer.settings.preset];
  function adjust(key: string, value: number) {
    set({
      ...base,
      layers: base.layers.map(l =>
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
        {img => (
          <Proof
            key={img.src}
            image={img}
            quick={stock.id.startsWith('film-')}
            recipe={mode && reading === undefined ? undefined : recipe}
            read={read}
            onReady={onReady}
          />
        )}
      </Photograph>
      <div className="fs-controls">
        <h3>{displayStock(stock)}</h3>
        <div className="fs-tabs" role="group" aria-label="Development controls">
          <button aria-pressed={!printing} onClick={() => print(false)}>
            Film
          </button>
          <button aria-pressed={printing} onClick={() => print(true)}>
            Print{finish && !printing ? ' ✓' : ''}
          </button>
        </div>
        {printing ? (
          full ? (
            <p>Make room for one more layer before developing.</p>
          ) : (
            <PrintControls
              image={meter?.photo === photo ? meter.image : undefined}
              recipe={base}
              reading={reading}
              mode={mode}
              personal={!!profile}
              settings={finish?.settings}
              pick={next => {
                chooseFinish(next);
                if (!next) set(setPrint(base, null));
                say('');
              }}
              update={(key, value) => {
                if (!finish) return;
                set(setPrint(recipe, { ...finish.settings, [key]: value }));
                chooseFinish(undefined);
                say('');
              }}
            />
          )
        ) : (
          <>
            <p>
              {layer.locked
                ? 'Unlock the Film layer in Studio to change its settings.'
                : stock.description}
            </p>
            <label className="fs-label">
              Film base
              <select
                disabled={layer.locked}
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
              const { min, max, step } = effectsConfig.unifiedFilm.settings!.find(
                s => s.id === key
              )!;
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
                    disabled={layer.locked}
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
          </>
        )}
        <div className="fs-row">
          <button
            onClick={() => {
              chooseFinish(undefined);
              set(stock.recipe);
              say('');
            }}
          >
            <RotateCcw />
            Reset
          </button>
          <button
            disabled={!ready}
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
            disabled={!!library.error || busy || !name.trim() || !ready}
          >
            {update ? 'Save new version' : 'Save to My stocks'}
          </button>

          <button
            className="fs-go"
            disabled={!ready || busy}
            onClick={() =>
              meter?.photo === photo &&
              apply(
                { ...stock, name: name.trim() || preset, recipe },
                meter.image,
                photo instanceof File ? photo : undefined
              )
            }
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
  fitting,
  collection,
  reviewSheet,
  initialStock,
  initialFinish,
  firstFrame = 0,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [useSheet, setSheet] = useState(!!files.length);
  const photos = useMemo<Photo[]>(
    () => (useSheet ? files : [activeFile ?? image]),
    [useSheet, files, activeFile, image]
  );
  const [editingPhoto, pinPhoto] = useState<Photo>();
  const [collect, setCollect] = useState(!!collection);
  const [index, choose] = useState(
    activeFile ? Math.max(0, files.indexOf(activeFile)) : photos[firstFrame] ? firstFrame : 0
  );
  const [filter, filterBy] = useState<'all' | 'personal'>('all');
  const [selected, pick] = useState(() => new Set(starterIDs));
  const [detail, open] = useState<FilmStock | undefined>(() =>
    STARTER_STOCKS.find(stock => stock.id === initialStock)
  );
  const [trial, fit] = useState<Photo[] | undefined>(() => (fitting ? photos : undefined));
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
  }, [detail, study, trial, collect]);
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
      aria-labelledby={(study || collect) && detail ? 'fs-edit' : 'fs-title'}
      className="hx-stocks"
      onCancel={close}
    >
      {trial && (
        <PrintFitting
          photos={trial}
          collectionUrl={
            reviewSheet === 'fresh' && trial === files && files.length === 16 && roll !== undefined
              ? '?sheet=collection&lab=collection&roll=' + roll
              : undefined
          }
          roll={roll}
          browse={() => fit(undefined)}
          close={close}
          apply={(name, recipe, decoded, file) =>
            apply({ name, recipe, id: 'print', description: 'From blind prints' }, decoded, file)
          }
        />
      )}
      {collect && (
        <div className="fs-study collection-study" hidden={!!detail}>
          <StockCollection
            photos={photos}
            index={index}
            roll={reviewSheet === 'collection' ? roll : undefined}
            choose={choose}
            library={library}
            close={close}
            browse={() => setCollect(false)}
            edit={stock => {
              pinPhoto(photo);
              open(stock);
            }}
            fit={() => {
              setCollect(false);
              fit(photos);
            }}
          />
        </div>
      )}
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
      {!trial && ((!study && !collect) || !!detail) && (
        <>
          <header className="fs-top fs-stock-top">
            {detail && (
              <button
                aria-label={
                  collect ? 'Back to stock studies' : study ? 'Back to results' : 'Back to library'
                }
                onClick={() => open(undefined)}
              >
                <ArrowLeft />
              </button>
            )}
            <h2 tabIndex={-1} ref={page} id={study || collect ? 'fs-edit' : 'fs-title'}>
              {detail ? 'Develop stock' : 'Film stocks'}
            </h2>
            <span className="fs-space" />
            {!!files.length && !collect && (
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
              photo={collect && editingPhoto ? editingPhoto : photo}
              stock={detail}
              startWith={
                detail.id === initialStock && initialFinish !== 'Film'
                  ? (PRINT_FINISHES.find(f => f === initialFinish) ?? 'Metered')
                  : undefined
              }
              library={library}
              apply={apply}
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
                <button className="pf-start" onClick={() => fit(photos)}>
                  Blind prints
                </button>
                <button onClick={() => setCollect(true)}>Stock studies</button>
                <button onClick={manage}>Manage in My looks</button>
              </div>
              <div className="fs-scroll">
                <PrintPreferences />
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
                      <>
                        {filter === 'all' && <Taste image={img} open={open} />}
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
                      </>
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

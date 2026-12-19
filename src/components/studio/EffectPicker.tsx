import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Search, X } from 'lucide-react';
import { variantNames } from '@/lib/presets';
import { parseLayer, type Recipe } from '@/lib/recipe';
import type { Choice } from './catalogChoices';
import { Tile, type Thumbnails } from './useThumbnails';

type PickerTab = 'effects' | 'mixes';

type Props = {
  mode: 'add' | 'replace';
  thumbs: Thumbnails | null;
  base?: Recipe;
  replaceAt?: number;
  choices: Choice[];
  mixes?: Choice[];
  recommended?: Choice[];
  initialTab?: PickerTab;
  activeMix?: string;
  choose: (choice: Choice) => void;
  close: () => void;
  active?: string;
};

const normalize = (s: string) => s.toLowerCase().replace(/[\s&-]/g, '');

type Entry = {
  choice: Choice;
  preview: Choice;
  caption: string;
  terms: string;
  standalone?: boolean;
};

function catalogue(choices: Choice[], mode: Props['mode'], recommended?: Choice[]): Entry[] {
  const recIds = new Set(mode === 'add' ? (recommended ?? []).map(c => c.id) : []);
  const ordered = recIds.size
    ? [...(recommended ?? []), ...choices.filter(c => !recIds.has(c.id))]
    : choices;

  const entries: Entry[] = ordered.map(choice => ({
    choice,
    preview: mode === 'add' ? choice : { ...choice, hint: 'Replace with ' + choice.title },
    caption: recIds.has(choice.id) ? 'Pairing' : '',
    terms: normalize(choice.title),
  }));
  for (const effect of choices) {
    const { effectId, settings } = effect.layers[0];
    for (const [key, names] of Object.entries(variantNames(effectId))) {
      names.forEach((name, value) => {
        const layer = parseLayer({ effectId, settings: { ...settings, [key]: value } });
        const choice = {
          ...effect,
          id: `variant:${effectId}:${key}:${value}`,
          title: name,
          hint: `${effect.title} / ${name}`,
          layers: [layer],
        };
        entries.push({
          choice,
          preview: choice,
          caption: effect.title,
          terms: normalize(name + ' ' + effect.title),
        });
      });
    }
  }
  return entries;
}

function mixCatalogue(mixes: Choice[]): Entry[] {
  return mixes.map(choice => ({
    choice,
    preview: choice,
    caption: `${choice.layers.length} layers`,
    terms: normalize(choice.title + ' ' + choice.hint + ' mix'),
    standalone: true,
  }));
}

export function EffectPicker({
  mode,
  base,
  replaceAt,
  thumbs,
  choices,
  mixes,
  recommended,
  initialTab = 'effects',
  activeMix,
  choose,
  close,
  active,
}: Props) {
  const heading = useId();
  const gridId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const hasMixes = !!mixes?.length;
  const [tab, setTab] = useState<PickerTab>(hasMixes ? initialTab : 'effects');
  const [query, setQuery] = useState('');
  const effectEntries = useMemo(
    () => catalogue(choices, mode, recommended),
    [choices, mode, recommended]
  );
  const mixEntries = useMemo(() => (mixes?.length ? mixCatalogue(mixes) : []), [mixes]);
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean);

  const results = useMemo(() => {
    if (!words.length) {
      if (hasMixes && tab === 'mixes') return mixEntries;
      return effectEntries.slice(0, choices.length);
    }
    const pool = hasMixes
      ? tab === 'mixes'
        ? [...mixEntries, ...effectEntries]
        : [...effectEntries, ...mixEntries]
      : effectEntries;
    return pool.filter(({ terms }) => words.every(word => terms.includes(word)));
  }, [words, hasMixes, tab, mixEntries, effectEntries, choices.length]);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const element = dialog.current!;
    element.showModal();
    search.current?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  function navigate(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing) return;
    const { key, target } = event;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const list = grid.current;
    if (!list || !results.length) return;
    if (target === search.current) {
      if (key === 'ArrowDown') {
        event.preventDefault();
        list.querySelector('button')?.focus();
      } else if (key === 'Enter' && words.length) {
        event.preventDefault();
        choose(results[0].choice);
      }
      return;
    }
    if (
      !key.startsWith('Arrow') ||
      !(target instanceof HTMLButtonElement) ||
      !list.contains(target)
    )
      return;
    event.preventDefault();
    const tiles = Array.from(list.querySelectorAll('button'));
    const firstBelow = tiles.findIndex(tile => tile.offsetTop > tiles[0].offsetTop);
    const width = firstBelow < 0 ? tiles.length : firstBelow;
    const delta =
      key === 'ArrowUp' ? -width : key === 'ArrowDown' ? width : key === 'ArrowLeft' ? -1 : 1;
    const next = tiles.indexOf(target) + delta;
    if (next < 0) search.current?.focus();
    else tiles[next]?.focus();
  }

  const title =
    tab === 'mixes' && hasMixes
      ? 'Graphic mixes'
      : mode === 'add'
        ? 'Add effect'
        : 'Replace effect';

  return (
    <dialog
      ref={dialog}
      className="q-picker"
      aria-labelledby={heading}
      onKeyDown={navigate}
      onCancel={event => {
        event.preventDefault();
        close();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="q-picker-body">
        <div className="q-picker-bar">
          <div className="q-picker-head">
            <h2 id={heading}>{title}</h2>
            {hasMixes && (
              <div
                className="q-picker-tabs"
                role="tablist"
                aria-label="Library view"
                onKeyDown={e => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                  e.preventDefault();
                  const next: PickerTab = tab === 'effects' ? 'mixes' : 'effects';
                  setTab(next);
                  if (grid.current) grid.current.scrollTop = 0;
                  e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
                }}
              >
                <button
                  type="button"
                  role="tab"
                  data-tab="effects"
                  aria-selected={tab === 'effects'}
                  aria-controls={gridId}
                  tabIndex={tab === 'effects' ? 0 : -1}
                  onClick={() => {
                    setTab('effects');
                    if (grid.current) grid.current.scrollTop = 0;
                  }}
                >
                  Effects
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab="mixes"
                  aria-selected={tab === 'mixes'}
                  aria-controls={gridId}
                  tabIndex={tab === 'mixes' ? 0 : -1}
                  onClick={() => {
                    setTab('mixes');
                    if (grid.current) grid.current.scrollTop = 0;
                  }}
                >
                  Mixes
                </button>
              </div>
            )}
          </div>
          <label className="q-picker-search">
            <Search aria-hidden="true" />
            <input
              ref={search}
              aria-label="Search effects"
              placeholder={
                hasMixes ? 'Search effects, variants, or mixes' : 'Search effects and variants'
              }
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                if (grid.current) grid.current.scrollTop = 0;
              }}
            />
          </label>
          <button
            type="button"
            aria-label="Close effects"
            className="q-picker-close"
            onClick={close}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div
          id={gridId}
          className="q-picker-grid"
          role={hasMixes ? 'tabpanel' : undefined}
          ref={grid}
        >
          {results.map(({ choice, preview, caption, standalone }) => (
            <Tile
              key={choice.id}
              choice={preview}
              base={standalone ? undefined : base}
              replaceAt={standalone ? undefined : replaceAt}
              caption={caption}
              thumbs={thumbs}
              apply={() => choose(choice)}
              selected={standalone ? activeMix === choice.title : choice.id === active}
            />
          ))}
          {!results.length && <p role="status">No effects match your search.</p>}
        </div>
      </div>
    </dialog>
  );
}

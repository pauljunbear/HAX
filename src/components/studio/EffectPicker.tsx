import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Search, X } from 'lucide-react';
import { variantNames } from '@/lib/presets';
import { parseLayer, type Recipe } from '@/lib/recipe';
import { Tile, type Choice, type Thumbnails } from './Library';

type Props = {
  mode: 'add' | 'replace';
  thumbs: Thumbnails | null;
  base?: Recipe;
  replaceAt?: number;
  choices: Choice[];
  choose: (choice: Choice) => void;
  close: () => void;
  active?: string;
};

const normalize = (s: string) => s.toLowerCase().replace(/[\s&-]/g, '');

function catalogue(choices: Choice[], mode: Props['mode']) {
  const entries = choices.map(choice => ({
    choice,
    preview: mode === 'add' ? choice : { ...choice, hint: 'Replace with ' + choice.title },
    caption: '',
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

export function EffectPicker({
  mode,
  base,
  replaceAt,
  thumbs,
  choices,
  choose,
  close,
  active,
}: Props) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const entries = useMemo(() => catalogue(choices, mode), [choices, mode]);
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  const results = words.length
    ? entries.filter(({ terms }) => words.every(word => terms.includes(word)))
    : entries.slice(0, choices.length);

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
          <h2 id={heading}>{mode === 'add' ? 'Add effect' : 'Replace effect'}</h2>
          <label className="q-picker-search">
            <Search aria-hidden="true" />
            <input
              ref={search}
              aria-label="Search effects"
              placeholder="Search effects and variants"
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
        <div className="q-picker-grid" ref={grid}>
          {results.map(({ choice, preview, caption }) => (
            <Tile
              key={choice.id}
              choice={preview}
              base={base}
              replaceAt={replaceAt}
              caption={caption}
              thumbs={thumbs}
              apply={() => choose(choice)}
              selected={choice.id === active}
            />
          ))}
          {!results.length && <p role="status">No effects match your search.</p>}
        </div>
      </div>
    </dialog>
  );
}

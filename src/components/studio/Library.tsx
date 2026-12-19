import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  Plus,
  FolderHeart,
  ChevronsDown,
  ChevronsUp,
} from 'lucide-react';
import { variantNames } from '@/lib/presets';
import { effectsConfig } from '@/lib/effects/registry';
import { effectCategories } from '@/lib/effects/categories';
import { LOOKS } from '@/lib/looks/looks';
import { parseLayer } from '@/lib/recipe';
import { effects, mixes, type Choice } from './catalogChoices';
import { pairings, type Edit } from './document';
import { Thumbnails, Tile, useThumbnails } from './useThumbnails';

import type { SavedLook } from './savedLooks';

export { effects, mixes, Thumbnails, Tile, useThumbnails, type Choice };

const tabs = ['Looks', 'My looks', 'Mixes', 'Effects', 'Film', 'Pairings'] as const;
type Tab = (typeof tabs)[number];
const looks = LOOKS.map(l => ({
  id: l.id,
  title: l.name,
  hint: l.blurb + ' ' + l.tags.join(' '),
  layers: l.layers.map(parseLayer),
  replace: true,
}));
const film = effectsConfig.unifiedFilm.presetNames!.map((title, preset) => ({
  id: 'stock-' + preset,
  title,
  hint: 'Add film stock',
  layers: [parseLayer({ effectId: 'unifiedFilm', settings: { preset } })],
  replace: false,
}));

export default function Library({
  edit,
  image,
  apply,
  startEffects,
  saved,
  manage,
}: {
  saved: SavedLook[];
  manage: () => void;
  edit: Edit;
  image: HTMLImageElement | null;
  apply: (choice: Choice) => void;
  startEffects: boolean;
}) {
  const [tab, setTab] = useState<Tab>(
    startEffects
      ? 'Effects'
      : edit.name && looks.some(l => l.title === edit.name && l.id.startsWith('mix-'))
        ? 'Mixes'
        : 'Looks'
  );
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [expanded, setExpanded] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const thumbs = useThumbnails(image);
  const options = useMemo<Choice[]>(() => {
    if (tab === 'My looks')
      return saved.map(({ id, name, versions }) => ({
        id,
        title: name,
        hint: name + ' / ' + versions.length + ' versions',
        layers: versions[0].layers,
        mix: versions[0].mix,
        replace: true,
      }));
    if (tab === 'Film') return film;
    if (tab === 'Looks' || tab === 'Mixes')
      return looks.filter(l => l.id.startsWith('mix-') === (tab === 'Mixes'));
    if (tab === 'Pairings')
      return pairings(edit)
        .map(id => effects.find(e => e.id === id))
        .filter((e): e is Choice => !!e);
    return category === 'All'
      ? effects
      : effects.filter(e => effectCategories[category].effects.includes(e.id));
  }, [category, edit, tab, saved]);
  const q = query.toLowerCase().trim();
  const matching = options.filter(o => (o.title + ' ' + o.hint).toLowerCase().includes(q));
  if (tab === 'Effects' && q) {
    for (const choice of options) {
      for (const [key, names] of Object.entries(variantNames(choice.id)))
        names.forEach((name, value) => {
          if (!name.toLowerCase().includes(q)) return;
          const layer = parseLayer({ effectId: choice.id, settings: { [key]: value } });
          matching.push({
            id: choice.id + '-' + key + '-' + value,
            title: name,
            hint: 'Add ' + choice.title + ' / ' + name,
            layers: [layer],
            replace: false,
          });
        });
    }
  }
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = 0;
  }, [tab, category, query]);
  useEffect(() => {
    const list = scroller.current;
    if (!list || !expanded || !['Looks', 'My looks', 'Mixes'].includes(tab)) return;
    const selected = list.querySelector<HTMLElement>('[aria-pressed=true]');
    if (selected) list.scrollLeft = Math.max(0, selected.offsetLeft - list.offsetLeft - 18);
  }, [tab, expanded, edit.name]);
  const scroll = (dir: number) => {
    const list = scroller.current;
    if (list)
      list.scrollBy({
        left: dir * list.clientWidth * 0.85,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
      });
  };
  return (
    <section className="hx-library" aria-label="Library">
      <div className="hx-library-bar">
        <nav aria-label="Collections">
          {tabs.map(t => (
            <button
              key={t}
              aria-pressed={t === tab}
              onClick={() => {
                setTab(t);
                setQuery('');
                setExpanded(true);
              }}
              title={t === 'Pairings' ? 'Compatible effects for this stack and mood' : t}
            >
              {t}
              {t === tab && <small>{matching.length}</small>}
            </button>
          ))}
        </nav>
        {expanded && (
          <div className="hx-filters">
            {tab === 'Effects' && (
              <select
                aria-label="Effect category"
                value={category}
                onChange={e => setCategory(e.target.value)}
              >
                {['All', ...Object.keys(effectCategories)].map(c => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            )}
            <label className="hx-search">
              <Search />
              <input
                type="search"
                aria-label={'Search ' + tab}
                placeholder={'Search ' + tab.toLowerCase()}
                value={query}
                onChange={e => setQuery(e.target.value)}
              />
            </label>
            <button aria-label="Previous thumbnails" onClick={() => scroll(-1)}>
              <ChevronLeft />
            </button>
            <button aria-label="Next thumbnails" onClick={() => scroll(1)}>
              <ChevronRight />
            </button>
          </div>
        )}
        <button
          className="hx-collapse"
          aria-label={expanded ? 'Hide library' : 'Show library'}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronsDown /> : <ChevronsUp />}
        </button>
      </div>
      {expanded && (
        <div className="hx-filmstrip" ref={scroller}>
          {tab === 'My looks' && (
            <button className="hx-manage" onClick={manage}>
              {saved.length ? <FolderHeart /> : <Plus />}
              {saved.length ? 'Manage looks' : 'Save or restore'}
            </button>
          )}
          {matching.map(o => (
            <Tile
              key={o.id}
              choice={o}
              thumbs={thumbs}
              base={o.replace ? undefined : edit.recipe}
              selected={
                o.replace
                  ? edit.name === o.title &&
                    (o.mix === undefined ||
                      (o.mix === edit.recipe.mix &&
                        JSON.stringify(o.layers) ===
                          JSON.stringify(edit.recipe.layers.map(parseLayer))))
                  : edit.recipe.layers.some(
                      l =>
                        l.effectId === o.layers[0].effectId &&
                        (tab !== 'Film' || l.settings.preset === o.layers[0].settings.preset)
                    )
              }
              apply={() => apply(o)}
            />
          ))}
          {matching.length === 0 && (tab !== 'My looks' || !!query) && (
            <p>
              {query
                ? 'No matches in ' + tab.toLowerCase() + '.'
                : 'This stack covers every pairing. Choose Effects to add another layer.'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export const studies = new Map([
  ['portra-soft', 'Soft portraits'],
  ['mix-signal-red', 'Graphic shapes'],
  ['mix-blue-hour', 'Cool contrast'],
  ['mix-shadow-ink', 'Blue shadows'],
  ['mix-sun-print', 'Orange highlights'],
]);

const signatures = Array.from(studies.keys(), id => looks.find(look => look.id === id)!);

export function SheetLooks({
  source,
  edit,
  choose,
}: {
  source?: ImageData;
  edit: Edit;
  choose: (id: string) => void;
}) {
  const [thumbs, setThumbs] = useState<Thumbnails | null>(null);
  useEffect(() => {
    if (!source) return;
    const library = new Thumbnails(source);
    const handle = requestAnimationFrame(() => setThumbs(library));
    return () => {
      cancelAnimationFrame(handle);
      library.close();
    };
  }, [source]);
  return (
    <div role="group" aria-label="Five looks on the first readable frame" className="hx-guides">
      {signatures.map(choice => (
        <Tile
          key={choice.id}
          choice={choice}
          caption={studies.get(choice.id)}
          thumbs={thumbs}
          selected={edit.name === choice.title}
          apply={() => choose(choice.id)}
        />
      ))}
    </div>
  );
}

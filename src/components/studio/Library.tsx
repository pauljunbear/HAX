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
import { changes, variantNames } from '@/lib/presets';
import { effectsConfig } from '@/lib/effects';
import { effectCategories, getAllEffects } from '@/lib/effects/categories';
import { LOOKS } from '@/lib/looks/looks';
import { parseLayer, type RecipeLayer, type Recipe } from '@/lib/recipe';
import { labelFor } from './Controls';
import { pairings, type Edit } from './document';
import { blend, draw, raster, Session } from './surface';

import type { SavedLook } from './savedLooks';

const all = getAllEffects();
const tabs = ['Looks', 'My looks', 'Mixes', 'Effects', 'Film', 'Pairings'] as const;
type Tab = (typeof tabs)[number];
export type Choice = {
  id: string;
  title: string;
  hint: string;
  mix?: number;
  layers: RecipeLayer[];
  replace: boolean;
};
const looks = LOOKS.map(l => ({
  id: l.id,
  title: l.name,
  hint: l.blurb + ' ' + l.tags.join(' '),
  layers: l.layers.map(parseLayer),
  replace: true,
}));
export const mixes: Choice[] = looks.filter(l => l.id.startsWith('mix-'));
const film = effectsConfig.unifiedFilm.presetNames!.map((title, preset) => ({
  id: 'stock-' + preset,
  title,
  hint: 'Add film stock',
  layers: [parseLayer({ effectId: 'unifiedFilm', settings: { preset } })],
  replace: false,
}));
export const effects: Choice[] = all.map(id => ({
  id,
  title: labelFor(id),
  hint: 'Add ' + labelFor(id) + (changes[id] ? ' with example settings' : ''),
  layers: [parseLayer({ effectId: id, settings: changes[id] })],
  replace: false,
}));

// A single small raster and a single queue per photo, independent of the main preview.
export class Thumbnails {
  private queue = Promise.resolve();
  private cache = new Map<string, ImageData>();
  private session: Session;
  // Recipe snapshots are immutable. Do not serialize or retain every brush stroke per thumbnail.
  private bases = new WeakMap<Recipe, number>();
  private snapshot = 0;
  private stopped = false;
  constructor(image: HTMLImageElement | ImageData) {
    this.session = new Session(image instanceof ImageData ? image : raster(image, 216));
  }
  show(
    choice: Pick<Choice, 'mix' | 'id' | 'layers'>,
    canvas: HTMLCanvasElement,
    base?: Recipe,
    replaceAt?: number
  ) {
    let cancelled = false;
    this.queue = this.queue
      .then(async () => {
        if (cancelled || this.stopped) return;
        if (base && !this.bases.has(base)) this.bases.set(base, ++this.snapshot);
        const key = base
          ? JSON.stringify([this.bases.get(base), replaceAt, choice.id])
          : choice.mix !== undefined
            ? JSON.stringify([choice.id, choice.mix, choice.layers])
            : choice.id;
        let frame = this.cache.get(key);
        if (!frame) {
          let layers = choice.layers;
          if (base) {
            if (replaceAt === undefined) layers = [...base.layers, ...choice.layers];
            else {
              layers = base.layers.slice();
              const { effectId, settings } = choice.layers[0];
              layers[replaceAt] = { ...layers[replaceAt], effectId, settings };
            }
          }
          const result = await this.session.render(layers);
          if (this.stopped) return;
          frame = blend(this.session.source, result.data, base?.mix ?? choice.mix ?? 1);
          if (this.cache.size >= 96) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(key, frame);
        }
        if (!cancelled) draw(canvas, frame);
      })
      .catch(() => {
        if (!cancelled && !this.stopped) canvas.setAttribute('aria-label', 'Preview unavailable');
      });
    return () => {
      cancelled = true;
    };
  }
  close() {
    this.stopped = true;
    this.cache.clear();
    this.session.close();
  }
}

export function Tile({
  choice,
  thumbs,
  base,
  replaceAt,
  apply,
  selected,
  caption,
  title,
}: {
  title?: string;
  caption?: string;
  choice: Choice;
  thumbs: Thumbnails | null;
  base?: Recipe;
  replaceAt?: number;
  apply: () => void;
  selected: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !thumbs) return;
    let cancel: (() => void) | undefined;
    let timer: number | undefined;
    const schedule = () => {
      const render = () => {
        cancel = thumbs.show(choice, el, base, replaceAt);
      };
      if (base) timer = window.setTimeout(render, 130);
      else render();
    };
    const stop = () => {
      window.clearTimeout(timer);
      cancel?.();
    };
    if (!window.IntersectionObserver) {
      schedule();
      return stop;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          schedule();
          observer.disconnect();
        }
      },
      { rootMargin: '140px' }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [thumbs, choice, base, replaceAt]);
  return (
    <button
      className="hx-tile"
      title={title ?? choice.hint}
      aria-label={choice.title}
      aria-pressed={selected}
      onClick={apply}
    >
      <canvas ref={ref} aria-hidden="true" />
      <span>{choice.title}</span>
      {caption && <small>{caption}</small>}
    </button>
  );
}

export function useThumbnails(image: HTMLImageElement | null) {
  const [pool, setPool] = useState<{ image: HTMLImageElement; library: Thumbnails }>();
  useEffect(() => {
    if (!image) return;
    // Prioritize the first full preview over allocating the thumbnail worker.
    let library: Thumbnails | undefined;
    const handle = requestAnimationFrame(() => {
      library = new Thumbnails(image);
      setPool({ image, library });
    });
    return () => {
      cancelAnimationFrame(handle);
      library?.close();
    };
  }, [image]);
  return pool?.image === image ? pool.library : null;
}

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

import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, Download } from 'lucide-react';
import type { FilmStock } from '@/lib/personalStocks';
import {
  parseTaste,
  recommendStocks,
  stringifyTaste,
  tasteScores,
  TASTE_FORMAT,
  type TasteProfile,
  type TasteRow,
} from '@/lib/taste';
import { Thumbnails } from './Library';
import { displayStock } from './stockStudy';
import { download } from './surface';

function snapshot() {
  try {
    return localStorage.getItem(TASTE_FORMAT);
  } catch {
    return undefined;
  }
}

function subscribe(refresh: () => void) {
  const onStorage = ({ key }: StorageEvent) => {
    if (key === TASTE_FORMAT || key === null) refresh();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(TASTE_FORMAT, refresh);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(TASTE_FORMAT, refresh);
  };
}

type LocalTaste = { keys: string[]; profile: TasteProfile; error?: string };

function read(text: string | null | undefined): LocalTaste {
  const empty: LocalTaste = { keys: [], profile: { format: TASTE_FORMAT, samples: [] } };
  if (text === null) return empty;
  if (text === undefined) return { ...empty, error: 'Allow browser storage to save your taste.' };
  try {
    const { keys, profile } = JSON.parse(text);
    const parsed = parseTaste(JSON.parse(profile));
    if (
      Array.isArray(keys) &&
      keys.length === parsed.samples.length &&
      new Set(keys).size === keys.length &&
      keys.every(key => typeof key === 'string' && /^imhax-pairs-1-[a-f0-9]{64}$/.test(key))
    )
      return { keys, profile: parsed };
  } catch {
    // Keep an unreadable profile intact until the user chooses to clear it.
  }
  return { ...empty, error: 'My taste could not read the saved profile. It is unchanged.' };
}

function useTaste() {
  const text = useSyncExternalStore(subscribe, snapshot, () => null);
  const saved = useMemo(() => read(text), [text]);
  const [feedback, say] = useState('');
  const [busy, wait] = useState(false);
  async function update(next?: LocalTaste, ballot?: { key: string; previous?: string | null }) {
    const write = () => {
      if (snapshot() !== text || (ballot && localStorage.getItem(ballot.key) !== ballot.previous))
        throw new Error('Choices changed in another tab. Reopen Film stocks and try again.');
      if (!next?.keys.length) localStorage.removeItem(TASTE_FORMAT);
      else {
        const profile = stringifyTaste(next.profile);
        localStorage.setItem(TASTE_FORMAT, JSON.stringify({ keys: next.keys, profile }));
      }
      window.dispatchEvent(new Event(TASTE_FORMAT));
    };
    wait(true);
    say('');
    try {
      if (navigator.locks) await navigator.locks.request(TASTE_FORMAT, write);
      else write();
    } catch (error) {
      say(
        error instanceof Error && !(error instanceof DOMException)
          ? error.message
          : 'Could not update My taste. Check browser storage and try again.'
      );
    } finally {
      wait(false);
    }
  }
  return { ...saved, update, feedback, busy, unavailable: text === undefined };
}

export function LearnTaste({
  ballotKey,
  previous,
  rows,
}: {
  ballotKey: string;
  previous?: string | null;
  rows: TasteRow[];
}) {
  const { keys, profile, error, busy, feedback, update } = useTaste();
  const sample = {
    rows: rows
      .filter(row => row.wins + row.losses + row.ties > 0)
      .map(({ stock, wins, losses, ties }) => ({ stock, wins, losses, ties })),
  };
  const index = keys.indexOf(ballotKey);
  const saved = index !== -1 && JSON.stringify(profile.samples[index]) === JSON.stringify(sample);
  const skipAll = !sample.rows.length;
  if (index === -1 && skipAll) return null;
  const picked = rows.some(row => row.wins);
  function learn() {
    const nextKeys = keys.filter(key => key !== ballotKey);
    const samples = profile.samples.filter((_, i) => i !== index);
    if (!skipAll) {
      nextKeys.push(ballotKey);
      samples.push(sample);
    }
    void update(
      { keys: nextKeys, profile: { format: TASTE_FORMAT, samples } },
      { key: ballotKey, previous }
    );
  }
  return (
    <section className="fs-learn" aria-label="My taste">
      <span role="status">
        {saved ? (
          <>
            <Check /> Saved to My taste. Find it under All stocks.
          </>
        ) : index !== -1 ? (
          'Replace the previous counts for this comparison in My taste?'
        ) : (
          'Save counts and stock recipes in this browser to see your picks on other photos.'
        )}
      </span>
      {!saved && !error && (
        <button onClick={learn} disabled={busy}>
          {skipAll
            ? 'Remove from My taste'
            : index !== -1
              ? 'Update my taste'
              : picked
                ? 'Learn from these picks'
                : 'Save ties'}
        </button>
      )}
      {(feedback || error) && <span role="alert">{feedback || error}</span>}
    </section>
  );
}

function Favorites({
  image,
  rows,
  open,
}: {
  image: HTMLImageElement;
  rows: TasteRow[];
  open: (stock: FilmStock) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const canvases = grid.current!.querySelectorAll('canvas');
    try {
      const thumbs = new Thumbnails(image);
      rows.forEach(({ stock }, i) => thumbs.show({ id: stock.id, ...stock.recipe }, canvases[i]));
      return () => thumbs.close();
    } catch {
      canvases.forEach(canvas => canvas.setAttribute('aria-label', 'Preview unavailable'));
    }
  }, [rows, image]);
  return (
    <div ref={grid} className="fs-favorites">
      {rows.map(({ stock, wins, losses, ties }, i) => (
        <button key={i} onClick={() => open(stock)}>
          <span className="fs-sample">
            <canvas key={image.src + JSON.stringify(stock.recipe)} aria-hidden="true" />
            <span className="fs-progress" aria-hidden="true" />
          </span>
          <span>
            <strong>{displayStock(stock)}</strong>
            {stock.id.startsWith('saved-') && <small>{stock.description}</small>}
            <small>
              Picked {wins} of {wins + losses}
            </small>
            {wins + losses < 3 && <small className="fs-early">Early pick</small>}
            {ties > 0 && (
              <small>
                {ties} {ties === 1 ? 'tie' : 'ties'}
              </small>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

export function Taste({
  image,
  open,
}: {
  image: HTMLImageElement;
  open: (stock: FilmStock) => void;
}) {
  const { profile, error, feedback, busy, update, unavailable } = useTaste();
  const [details, show] = useState(false);
  const [confirm, ask] = useState(false);
  const favorites = useMemo(() => recommendStocks(profile), [profile]);
  const count = profile.samples.length;
  if (unavailable || (!count && !error)) return null;
  return (
    <section className="fs-taste" aria-label="My taste">
      <header>
        <h3>My taste</h3>
        <button
          aria-expanded={details}
          onClick={() => {
            show(!details);
            ask(false);
          }}
        >
          Details <ChevronDown />
        </button>
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : favorites.length ? (
        <Favorites image={image} rows={favorites} open={open} />
      ) : (
        <p>No clear favorites yet. A stock needs more picks than losses.</p>
      )}
      {details && (
        <div className="fs-taste-details">
          {!error && (
            <>
              <p>
                Across {count} blind {count === 1 ? 'comparison' : 'comparisons'} in this browser,
                only stocks you picked more often than you passed over appear above. Early picks
                have fewer than three decisions. We rank by pick rate, adding two wins and two
                losses to soften small samples. The table shows your actual counts. Ties and skips
                do not affect the order.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Stock</th>
                    <th>Picked</th>
                    <th>Lost</th>
                    <th>Tied</th>
                  </tr>
                </thead>
                <tbody>
                  {tasteScores(profile).map(({ stock, wins, losses, ties }, i) => (
                    <tr key={i}>
                      <th scope="row">
                        {displayStock(stock)}
                        {stock.id.startsWith('saved-') && <small>{stock.description}</small>}
                      </th>
                      <td>{wins}</td>
                      <td>{losses}</td>
                      <td>{ties}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>Export includes counts, stock names and recipes. Photos and filenames stay out.</p>
            </>
          )}
          {confirm ? (
            <div className="fs-taste-actions">
              <p>Clear My taste? Blind results and saved stocks will stay.</p>
              <button onClick={() => ask(false)}>Cancel</button>
              <button className="fs-go" disabled={busy} onClick={() => void update()}>
                Confirm clear
              </button>
            </div>
          ) : (
            <div className="fs-taste-actions">
              {!error && (
                <button
                  onClick={() =>
                    download(
                      new Blob([stringifyTaste(profile)], { type: 'application/json' }),
                      'imhax-taste.json'
                    )
                  }
                >
                  <Download />
                  Export taste
                </button>
              )}
              <button onClick={() => ask(true)}>Clear My taste</button>
            </div>
          )}
          {feedback && <p role="alert">{feedback}</p>}
        </div>
      )}
    </section>
  );
}

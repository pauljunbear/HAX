import React, { useEffect, useMemo, useState, useRef, useLayoutEffect } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { meterPhoto } from '@/lib/development';
import { personalCollection } from '@/lib/personalCollection';
import type { FilmStock } from '@/lib/personalStocks';
import {
  directions,
  hasPreference,
  PRINT_EDGE,
  PROFILE_FORMAT,
  type PrintProfile,
} from '@/lib/printProfile';
import { localPrint, storeProfile, type Photo } from './fitting';
import { importLooks, type useSavedLooks } from './savedLooks';
import { usePrintProof } from './usePairFrames';
import { PrintComparison } from './PrintPair';
import { CollectionInput } from './CollectionInput';
import { download } from './surface';
import {
  sides,
  orderFor,
  totals,
  stockBackup,
  collectionKey,
  readSheet,
  type Choice,
  type RecordSheet,
} from './collectionStudy';

type Props = {
  photos: Photo[];
  index: number;
  roll?: number;
  library: ReturnType<typeof useSavedLooks>;
  choose: (i: number) => void;
  edit: (stock: FilmStock) => void;
  browse: () => void;
  fit: () => void;
  close: () => void;
};

function savedProfile() {
  const current = localPrint();
  return current && hasPreference(current) ? current : undefined;
}

export function StockCollection(props: Props) {
  const [saved, refresh] = useState(savedProfile);
  const [preview, setPreview] = useState<PrintProfile>();
  const [error, fail] = useState('');
  function savePreview(profile: PrintProfile) {
    try {
      storeProfile(saved, profile);
      refresh(profile);
      setPreview(undefined);
      fail('');
    } catch {
      fail('Could not save. Check storage or reopen Stocks.');
    }
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === PROFILE_FORMAT || event.key === null) refresh(savedProfile());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const profile = preview ?? saved;
  const description =
    profile &&
    directions
      .flatMap((d, i) => {
        const score = profile.scores[i];
        return score ? [score > 0 ? d.high : d.low] : [];
      })
      .join(' / ');
  return (
    <>
      <header className="fs-top collection-top">
        <button aria-label="Back to library" onClick={props.browse}>
          <ArrowLeft />
        </button>
        <h2 id="fs-title">{profile ? 'Personal stocks' : 'Stock studies'}</h2>
        <div className="fs-space" />
        <div className="fs-pager">
          <button
            aria-label="Previous photo"
            onClick={() =>
              props.choose((props.index + props.photos.length - 1) % props.photos.length)
            }
          >
            <ChevronLeft />
          </button>
          <span>
            {String(props.index + 1).padStart(2, '0')} / {props.photos.length}
          </span>
          <button
            aria-label="Next photo"
            onClick={() => props.choose((props.index + 1) % props.photos.length)}
          >
            <ChevronRight />
          </button>
        </div>
        <button aria-label="Close film stocks" onClick={props.close}>
          <X />
        </button>
      </header>
      <div className="collection-source">
        <div>
          <strong>{preview ? 'Preview from picks' : saved ? 'My print' : 'Metered samples'}</strong>
          <span>{description ?? 'No print profile applied'}</span>
        </div>
        <CollectionInput roll={props.roll} onPreview={setPreview} />
        {preview ? (
          <>
            <button onClick={() => savePreview(preview)}>
              {saved ? 'Replace my print' : 'Save my print'}
            </button>
            <button
              onClick={() => {
                setPreview(undefined);
                fail('');
              }}
            >
              End preview
            </button>
            {error && <p role="alert">{error}</p>}
          </>
        ) : props.roll !== undefined ? (
          <a href={'?sheet=fresh&lab=fitting&roll=' + props.roll} target="_blank" rel="noreferrer">
            Open blind prints ↗
          </a>
        ) : (
          <button onClick={props.fit}>Blind prints</button>
        )}
      </div>
      <Study key={JSON.stringify(profile?.scores ?? null)} {...props} profile={profile} />
    </>
  );
}

type Ballot = { key?: string; previous?: string | null; sheet: RecordSheet };
function Study({
  photos,
  index,
  choose,
  profile,
  library,
  edit,
}: Props & { profile?: PrintProfile }) {
  const [ballot, setBallot] = useState<Ballot>();
  const [notice, warn] = useState('');
  const [reset, confirm] = useState(false);
  const [comparison, compare] = useState<{ photo: Photo; on: boolean }>();
  const metered = comparison?.photo === photos[index] && comparison.on;
  const blocked = useRef(0);
  useLayoutEffect(() => {
    blocked.current = performance.now() + 260;
  }, [index]);
  const [report, reportSave] = useState<{ items: FilmStock[]; message: string }>();
  const [saving, busy] = useState(false);
  useEffect(() => {
    let live = true;
    async function restore() {
      try {
        const key = await collectionKey(photos, profile);
        if (!live) return;
        const previous = localStorage.getItem(key);
        const sheet = readSheet(previous, photos.length);
        setBallot({ key, previous, sheet });
        const next = sheet.choices.indexOf(null);
        if (previous && next >= 0 && !sheet.revealed) choose(next);
      } catch {
        if (!live) return;
        warn('Progress stays in this tab. Could not read earlier choices.');
        setBallot({ sheet: readSheet(null, photos.length) });
      }
    }
    void restore();
    return () => {
      live = false;
    };
  }, [photos, profile, choose]);
  const shots = useMemo(() => photos.map((_, photo) => ({ photo, profile })), [photos, profile]);
  const bare = useMemo(() => ({ photo: index }), [index]);
  const normal = usePrintProof(photos, PRINT_EDGE, develop, shots[index], shots[index + 1]);
  const sample = usePrintProof(
    photos,
    PRINT_EDGE,
    develop,
    comparison?.photo === photos[index] ? bare : undefined
  );
  const proof = metered ? sample : normal;
  const { sheet } = ballot ?? {};
  const order = sheet && orderFor(sheet.seed, index);
  const counts = sheet && totals(sheet);
  const revealed = !!sheet?.revealed;
  const stocks = proof?.context.stocks;
  const complete = sheet && !sheet.choices.includes(null);
  const selected = sheet?.choices[index];
  function record(next: RecordSheet) {
    if (!ballot) return;
    try {
      if (!ballot.key) return setBallot({ sheet: next });
      if (localStorage.getItem(ballot.key) !== ballot.previous) throw new Error();
      const previous = JSON.stringify(next);
      localStorage.setItem(ballot.key, previous);
      setBallot({ key: ballot.key, previous, sheet: next });
    } catch {
      warn('Storage changed or is unavailable. New choices stay in this tab.');
      setBallot({ sheet: next });
    }
  }
  function pick(value: Choice) {
    if (
      !sheet ||
      revealed ||
      metered ||
      (!proof && !(proof === null && value === 'Skip')) ||
      performance.now() < blocked.current
    )
      return;
    const choices = [...sheet.choices];
    choices[index] = value;
    record({ ...sheet, choices });
    const next = choices.findIndex((item, i) => !item && i > index);
    const first = choices.indexOf(null);
    if (first >= 0) choose(next < 0 ? first : next);
  }
  const message = report?.items === stocks ? report?.message : undefined;
  async function keep(items: FilmStock[]) {
    busy(true);
    try {
      const text = stockBackup(items);
      await library.update(looks => importLooks(looks, text));
      reportSave({
        items,
        message: 'All three prints are in My stocks. Existing versions are unchanged.',
      });
    } catch (e) {
      reportSave({ items, message: (e as Error).message });
    } finally {
      busy(false);
    }
  }
  const loading = !sheet || proof === undefined;
  return (
    <>
      <div className="pf-progress">
        <div
          style={{
            width: counts ? ((counts.picked + counts.skipped) / photos.length) * 100 + '%' : '0%',
          }}
        />
      </div>
      {notice && <p role="status">{notice}</p>}
      {proof && sheet && order && stocks ? (
        <PrintComparison
          key={index}
          sides={sides}
          frames={order.map(i => proof.frames[i])}
          original={proof.context.original}
          disabled={revealed || metered}
          onPick={pick}
          labels={revealed ? order.map((i, j) => sides[j] + ' / ' + stocks[i].name) : undefined}
          selected={!metered && selected && selected !== 'Skip' ? selected : undefined}
        />
      ) : (
        <div className="pf-wait" role="status">
          {loading ? 'Developing three prints…' : 'Unable to develop this frame.'}
        </div>
      )}
      <footer className="collection-foot">
        <div className="collection-actions">
          {revealed && counts && stocks && order && !metered ? (
            <>
              {order.map((i, j) => (
                <button key={i} title={stocks[i].description} onClick={() => edit(stocks[i])}>
                  <small>{sides[j]}</small> Edit {stocks[i].name} <strong>{counts.wins[i]}</strong>
                </button>
              ))}
              <span className="fs-space" />
              <button
                aria-label="Download three stock recipes"
                title="Restore with My looks"
                onClick={() =>
                  download(
                    new Blob([stockBackup(stocks)], { type: 'application/json' }),
                    'imhax-three-stocks.json'
                  )
                }
              >
                <Download />
              </button>
              <button
                className="fs-go"
                disabled={saving || !!library.error}
                onClick={() => keep(stocks)}
              >
                Save all three
              </button>
            </>
          ) : (
            !revealed && (
              <>
                <span>
                  {metered
                    ? 'Metered'
                    : complete
                      ? 'All frames reviewed'
                      : selected
                        ? 'You chose ' + selected
                        : 'Pick a print'}
                </span>
                {sides.map(side => (
                  <button
                    key={side}
                    disabled={!proof || !ballot || metered}
                    aria-pressed={!metered && selected === side}
                    onClick={() => pick(side)}
                  >
                    {side}
                  </button>
                ))}
                <button disabled={loading || metered} onClick={() => pick('Skip')}>
                  Skip
                </button>
                <span className="fs-space" />
                <button
                  disabled={!sheet || metered}
                  className={complete ? 'fs-go' : ''}
                  onClick={() => sheet && record({ ...sheet, revealed: true })}
                >
                  Reveal names
                </button>
              </>
            )
          )}
          {profile && (
            <button
              aria-pressed={metered}
              onClick={() => compare({ photo: photos[index], on: !metered })}
            >
              {metered ? 'Restore picks' : 'Without picks'}
            </button>
          )}
        </div>
        <div className="collection-info">
          <span role="status">
            {metered ? 'Picks off. Showing metered prints.' : proof?.context.reading.reason}
            {counts &&
              !metered &&
              ' / ' + counts.picked + ' picked, ' + counts.skipped + ' skipped'}
          </span>
          {revealed && !metered ? (
            <>
              <span>
                {message ||
                  library.error ||
                  'Counts show wins. Saving keeps this frame’s settings.'}
              </span>
              {reset ? (
                <>
                  <button onClick={() => confirm(false)}>Cancel</button>
                  <button
                    onClick={() => {
                      record(readSheet(null, photos.length));
                      choose(0);
                      confirm(false);
                    }}
                  >
                    Clear choices and restart
                  </button>
                </>
              ) : (
                <button onClick={() => confirm(true)}>New round</button>
              )}
            </>
          ) : (
            !revealed && <span>Names shuffle each frame. Revealing ends voting.</span>
          )}
        </div>
      </footer>
    </>
  );
}

function develop(shot: { photo: number; profile?: PrintProfile }, original: ImageData) {
  const reading = meterPhoto(original);
  if (!reading) throw new Error('Empty photo.');
  const stocks = personalCollection(reading, shot.profile);
  return { recipes: stocks.map(s => s.recipe), context: { stocks, original, reading } };
}

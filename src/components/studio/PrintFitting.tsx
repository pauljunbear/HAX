import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Download, Undo2, X } from 'lucide-react';
import {
  fittingPlan,
  directions,
  fitProfile,
  hasPreference,
  myPrint,
  type PrintProfile,
  type Vote,
} from '@/lib/printProfile';
import { strToU8, zipSync } from 'fflate';
import { setPrint } from '@/lib/development';
import { type Recipe, stringifyRecipe } from '@/lib/recipe';
import { download } from './surface';
import { newBallot } from './stockStudy';
import { withPhoto } from './sheetExport';
import { readPrintProfile, voteKeys as keys } from './collectionProfile';
import { PrintPair } from './PrintPair';
import {
  changeRoll,
  endOfRoll,
  localPrint,
  storeProfile,
  prepareRoll,
  type Photo,
  type Roll,
  useFittingProof,
} from './fitting';

type Props = {
  photos: Photo[];
  roll?: number;
  collectionUrl?: string;
  browse: () => void;
  close: () => void;
  apply: (name: string, recipe: Recipe, image: HTMLImageElement, file?: File) => void;
};
const number = (n: number) => String(n).padStart(2, '0');
const exportJson = (text: string, name: string) =>
  download(new Blob([text], { type: 'application/json' }), name + '.json');

export function PrintPreferences() {
  const [current, remember] = useState(localPrint);
  const [message, say] = useState('');
  const [candidate, propose] = useState<PrintProfile>();
  const file = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  async function read(input: File) {
    const key = ++version.current;
    propose(undefined);
    say('');
    try {
      const profile = await readPrintProfile(input);
      if (key === version.current) propose(profile);
    } catch {
      if (key === version.current)
        say('Choose an exported print profile. Your settings have not changed.');
    }
  }
  function store(value?: PrintProfile) {
    try {
      storeProfile(current, value);
      version.current++;
      remember(value);
      propose(undefined);
      say(
        value
          ? 'Profile saved. Open a stock and select Print, then My print.'
          : 'Profile removed. Your comparisons are still here.'
      );
    } catch {
      say('Unable to save. Check storage or reopen Stocks to load recent changes.');
    }
  }
  const display = candidate ?? current;
  return (
    <details className="pf-settings">
      <summary>My print{current ? ' / Saved' : ''}</summary>
      <p>
        {display
          ? directions
              .map((d, i) =>
                display.scores[i] === 0
                  ? d.name + ' unchanged'
                  : display.scores[i] > 0
                    ? d.high
                    : d.low
              )
              .join(' / ')
          : 'Pick a favorite in Blind prints or import your settings. Your photos stay on this device.'}
      </p>
      <div className="pf-actions">
        {candidate ? (
          <>
            <button className="fs-go" onClick={() => store(candidate)}>
              {current ? 'Replace my print' : 'Use this profile'}
            </button>
            <button onClick={() => propose(undefined)}>Cancel</button>
          </>
        ) : (
          <>
            {current && (
              <>
                <button onClick={() => exportJson(JSON.stringify(current, null, 2), 'my-print')}>
                  Export profile
                </button>
                <button onClick={() => store()}>Forget my print</button>
              </>
            )}
            <button onClick={() => file.current?.click()}>Import profile</button>
            <input
              type="file"
              hidden
              aria-label="Print profile file"
              ref={file}
              accept=".json"
              onChange={e => {
                const input = e.target.files?.[0];
                e.target.value = '';
                if (input) void read(input);
              }}
            />
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
function Results({
  data,
  profile,
  open,
  collectionUrl,
}: {
  data: Roll;
  collectionUrl?: string;
  profile: PrintProfile;
  open: (i: number) => void;
}) {
  const { votes } = data.ballot;
  const { counts } = fitProfile(data.plan, votes);
  const [saved, setSaved] = useState(localPrint);
  const [error, fail] = useState('');
  const matched = JSON.stringify(saved) === JSON.stringify(profile);
  const checks = votes.slice(12);
  const personal = checks.filter((v, i) => v === data.plan[12 + i].positive).length;
  const decisive = checks.filter(v => v === 'A' || v === 'B').length;
  function keep(value?: PrintProfile) {
    try {
      if (value && data.key && localStorage.getItem(data.key) !== data.previous) throw new Error();
      storeProfile(saved, value);
      setSaved(value);
      fail('');
    } catch {
      fail('Unable to save. Check storage or changes in another tab. You can still export.');
    }
  }
  return (
    <div className="pf-results">
      <h3>{hasPreference(profile) ? 'Your print' : 'No clear preference'}</h3>
      <p>
        {hasPreference(profile)
          ? 'These settings follow the differences you picked. Repeated choices have more influence. Save to use My print on other photos.'
          : 'Balanced answers, ties and skips leave the metered print unchanged.'}
      </p>
      <div className="pf-scores">
        {directions.map((d, i) => {
          const score = profile.scores[i];
          const count = counts[i];
          return (
            <div key={d.name}>
              <small>{d.name}</small>
              <strong>{score < 0 ? d.low : score > 0 ? d.high : 'Unchanged'}</strong>
              <span>
                {count.low} {d.low.toLowerCase()} / {count.high} {d.high.toLowerCase()}
              </span>
              <small>
                {count.ties} tied, {count.skipped} skipped
              </small>
            </div>
          );
        })}
      </div>
      {checks.length > 0 && (
        <p className="pf-check">
          <strong>On {checks.length} other photos</strong> you chose My print {personal} times,
          Metered {decisive - personal} times, tied {checks.filter(x => x === 'Tie').length} and
          skipped {checks.filter(x => x === 'Skip').length}. These choices did not change your
          settings.
        </p>
      )}
      {hasPreference(profile) && (
        <div className="pf-actions">
          {matched ? (
            <>
              <span role="status">
                <Check /> Saved in this browser
              </span>
            </>
          ) : (
            <button className="fs-go" onClick={() => keep(profile)}>
              {saved ? 'Replace my print' : 'Save my print'}
            </button>
          )}
          {matched && collectionUrl && (
            <a href={collectionUrl} className="collection-link" target="_blank" rel="noreferrer">
              Try my stocks on 10 new photos ↗
            </a>
          )}
          {saved && <button onClick={() => keep()}>Forget my print</button>}
          <button onClick={() => exportJson(JSON.stringify(profile, null, 2), 'my-print')}>
            <Download /> Export profile
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <h4>Review the pairs</h4>
      {votes.map((vote, i) => {
        const { photo, axis, positive } = data.plan[i];
        const [low, high] =
          axis === null ? ['Metered', 'My print'] : [directions[axis].low, directions[axis].high];
        return (
          <button className="pf-review" key={i} onClick={() => open(i)}>
            <span>{number(photo + 1)}</span>
            <span>A / {positive === 'A' ? high : low}</span>
            <span>B / {positive === 'B' ? high : low}</span>
            <strong>{vote}</strong>
            <ChevronRight />
          </button>
        );
      })}
    </div>
  );
}

function Fitting({
  initial,
  browse,
  close,
  apply,
  collectionUrl,
}: { initial: Roll } & Pick<Props, 'browse' | 'close' | 'apply' | 'collectionUrl'>) {
  const [data, update] = useState(initial);
  const [retry, confirm] = useState(false);
  const { photos, plan, ballot } = data;
  const { votes, revealed } = ballot;
  const [review, inspect] = useState<number>();
  const [message, notice] = useState('');
  const [busy, wait] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const learned = useMemo(() => fitProfile(plan, votes).profile, [plan, votes]);
  const end = endOfRoll(plan, learned, votes.length);
  const i = review ?? votes.length;
  const prompt = i < end ? plan[i] : undefined;
  const photo = prompt && photos[prompt.photo];
  const next = i + 1 < end && i !== 11 ? plan[i + 1] : undefined;
  const proof = useFittingProof(photos, prompt, next, learned);
  const opening = useRef(0);
  const blocked = useRef(0);
  useLayoutEffect(() => {
    heading.current?.focus();
    blocked.current = performance.now() + 260;
    return () => {
      opening.current++;
    };
  }, [i, revealed]);
  function vote(value: Vote) {
    if (
      revealed ||
      !prompt ||
      (!proof && !(proof === null && value === 'Skip')) ||
      performance.now() < blocked.current
    )
      return;
    update(changeRoll(data, { ...ballot, votes: [...votes, value] }));
  }
  function undo() {
    if (votes.length && !revealed)
      update(changeRoll(data, { ...ballot, votes: votes.slice(0, -1) }));
  }
  function shortcut(e: KeyboardEvent) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat || revealed) return;
    const value = keys[e.key.toLowerCase()];
    if (value) {
      e.preventDefault();
      vote(value);
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      undo();
    }
  }
  useEffect(() => {
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const side = (v: Vote) => (v === 'A' || v === 'B' ? v : undefined);
  async function develop(name: string, recipe: Recipe) {
    if (!photo || busy) return;
    const request = ++opening.current;
    wait(true);
    try {
      const image = photo instanceof File ? await withPhoto(photo, async img => img) : photo;
      if (request !== opening.current) return;
      apply(name, recipe, image, photo instanceof File ? photo : undefined);
    } catch {
      if (request !== opening.current) return;
      notice('Unable to open this photo in Studio.');
      wait(false);
    }
  }
  const axis = prompt?.axis;
  const labels =
    axis === null || axis === undefined
      ? ['Metered', 'My print']
      : [directions[axis].low, directions[axis].high];
  return (
    <div className="pf-screen">
      <header className="fs-top">
        <button
          aria-label={review === undefined ? 'Back to stocks' : 'Back to results'}
          onClick={() => (review === undefined ? browse() : inspect(undefined))}
          disabled={busy}
        >
          <ArrowLeft />
        </button>
        <h2 ref={heading} tabIndex={-1} id="fs-title">
          {revealed ? (review === undefined ? 'Print profile' : 'Review pair') : 'Blind prints'}
        </h2>
        {prompt && (
          <span className="pf-count" aria-live="polite">
            {number(i + 1)} / {number(end)}
          </span>
        )}
        <span className="fs-space" />
        {!revealed && (
          <button
            className="pf-back"
            aria-label="Undo last choice"
            disabled={!votes.length}
            onClick={undo}
          >
            <Undo2 />
            <span>Undo</span>
          </button>
        )}
        <button onClick={close} aria-label="Close print comparison">
          <X />
        </button>
      </header>
      {!revealed && (
        <div className="pf-progress">
          <div style={{ width: (100 * votes.length) / end + '%' }} />
        </div>
      )}
      {(message || data.notice) && <p role="status">{message || data.notice}</p>}
      {prompt ? (
        <>
          {proof ? (
            <PrintPair
              key={i}
              frames={proof.frames}
              onPick={vote}
              disabled={revealed}
              selected={side(votes[i])}
            />
          ) : (
            <div className="pf-wait" role="status">
              {proof === null ? 'This photo could not be developed.' : 'Preparing both prints…'}
            </div>
          )}
          {revealed ? (
            <footer className="pf-use">
              <button
                disabled={!i || busy}
                aria-label="Previous pair"
                onClick={() => inspect(i - 1)}
              >
                <ChevronLeft />
              </button>
              {proof && (
                <>
                  {proof.recipes.map((recipe, j) => {
                    const letter = j ? 'B' : 'A';
                    const title = labels[Number(prompt.positive === letter)];
                    return (
                      <button key={letter} disabled={busy} onClick={() => develop(title, recipe)}>
                        Edit {letter} / {title}
                      </button>
                    );
                  })}
                  {hasPreference(learned) && (
                    <button
                      className="fs-go"
                      disabled={busy}
                      onClick={() =>
                        develop(
                          'My print',
                          setPrint(proof.recipes[0], myPrint(proof.context, learned))
                        )
                      }
                    >
                      Use my print
                    </button>
                  )}
                  <button
                    aria-label="Download both recipes"
                    disabled={busy}
                    onClick={() =>
                      download(
                        new Blob(
                          [
                            new Uint8Array(
                              zipSync({
                                'A.json': strToU8(stringifyRecipe(proof.recipes[0])),
                                'B.json': strToU8(stringifyRecipe(proof.recipes[1])),
                              })
                            ),
                          ],
                          { type: 'application/zip' }
                        ),
                        'print-' + number(i + 1) + '.zip'
                      )
                    }
                  >
                    <Download />
                  </button>
                </>
              )}
              <button
                disabled={i === end - 1 || busy}
                aria-label="Next pair"
                onClick={() => inspect(i + 1)}
              >
                <ChevronRight />
              </button>
            </footer>
          ) : (
            <footer className="pf-vote">
              <p>Which print would you keep?</p>
              <div>
                {(['A', 'Tie', 'Skip', 'B'] as const).map(value => (
                  <button
                    key={value}
                    disabled={!proof && !(proof === null && value === 'Skip')}
                    className={side(value) ? 'pf-pick' : ''}
                    onClick={() => vote(value)}
                  >
                    {side(value) ? 'Keep ' + value : value}
                  </button>
                ))}
              </div>
              <small>A or B to choose. T to tie. S to skip.</small>
            </footer>
          )}
        </>
      ) : revealed ? (
        <>
          <Results collectionUrl={collectionUrl} data={data} profile={learned} open={inspect} />
          <div className="pf-use">
            {retry ? (
              <>
                <span>Replace this round’s answers? Your saved print stays.</span>
                <button onClick={() => confirm(false)}>Cancel</button>
                <button
                  onClick={() => {
                    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
                    update(
                      changeRoll(
                        { ...data, plan: fittingPlan(photos.length, seed) },
                        newBallot(seed)
                      )
                    );
                    confirm(false);
                  }}
                >
                  Restart comparison
                </button>
              </>
            ) : (
              <button onClick={() => confirm(true)}>Try again</button>
            )}
          </div>
        </>
      ) : (
        <div className="pf-wait">
          <h3>Ready to reveal?</h3>
          <p>
            {votes.length} pairs reviewed. Reveal to see the names and decide whether to save your
            settings.
          </p>
          <button
            className="fs-go"
            onClick={() => update(changeRoll(data, { ...ballot, revealed: true }))}
          >
            Reveal results
          </button>
        </div>
      )}
    </div>
  );
}

export function PrintFitting({ photos, roll, ...actions }: Props) {
  const [data, set] = useState<Roll>();
  const [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    void prepareRoll(photos, roll).then(
      r => {
        if (live) set(r);
      },
      e => {
        if (live) fail(e.message);
      }
    );
    return () => {
      live = false;
    };
  }, [photos, roll]);
  return data ? (
    <Fitting {...actions} initial={data} />
  ) : (
    <div className="pf-wait">
      <h2 id="fs-title" role="status">
        {error || 'Preparing the photos…'}
      </h2>
      <button onClick={actions.browse}>Back to stocks</button>
    </div>
  );
}

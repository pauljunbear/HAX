import React, { useEffect, useState, useMemo, useRef, useLayoutEffect } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  X,
  ZoomIn,
  ZoomOut,
  Check,
  Download,
  Eye,
} from 'lucide-react';
import type { FilmStock } from '@/lib/personalStocks';
import { blindPairs, type Pair } from '@/lib/blindPairs';
import {
  displayStock,
  ballotKey,
  newBallot,
  parseBallot,
  tally,
  type PickSide,
  type Ballot,
} from './stockStudy';
import { download, draw } from './surface';
import { usePairFrames } from './usePairFrames';
import { LearnTaste } from './Taste';

export type Study = { stocks: FilmStock[]; photos: (File | HTMLImageElement)[]; roll?: number };
type Props = Study & {
  close: () => void;
  browse: () => void;
  develop: (stock: FilmStock, photo: number) => void;
};
type RecordState = { key?: string; previous?: string | null; ballot: Ballot; message?: string };
const number = (n: number) => String(n + 1).padStart(2, '0');

async function resume({ stocks, photos, roll }: Study): Promise<RecordState> {
  const seed = roll ?? crypto.getRandomValues(new Uint32Array(1))[0];
  try {
    const key = await ballotKey(photos, stocks, roll);
    const previous = localStorage.getItem(key);
    const ballot = parseBallot(previous, Math.ceil(stocks.length / 2) * photos.length, seed);
    return { key, previous, ballot };
  } catch {
    return {
      ballot: newBallot(seed),
      message:
        'Progress is only available until you leave this view. Browser storage could not be read.',
    };
  }
}

function record(state: RecordState, ballot: Ballot): RecordState {
  if (!state.key) return { ...state, ballot };
  try {
    if (localStorage.getItem(state.key) !== state.previous) {
      return {
        ballot,
        message:
          'A different comparison was saved in another tab. These choices stay here until you leave.',
      };
    }
    const previous = JSON.stringify(ballot);
    localStorage.setItem(state.key, previous);
    return { ...state, previous, ballot };
  } catch {
    return {
      ballot,
      message: 'Storage is unavailable. Reveal and download your results before leaving.',
    };
  }
}

function PairView({
  pair,
  stocks,
  frames,
  onVote,
  last,
  zoom,
  reveal,
}: {
  stocks: FilmStock[];
  pair: Pair;
  frames: ImageData[] | null | undefined;
  onVote: (pick: PickSide) => void;
  last?: PickSide;
  zoom: boolean;
  reveal: boolean;
}) {
  const first = useRef<HTMLCanvasElement>(null);
  const second = useRef<HTMLCanvasElement>(null);
  const [point, move] = useState([50, 50]);
  const status = frames ? 'ready' : frames === null ? 'error' : 'loading';
  useLayoutEffect(() => {
    if (frames) {
      draw(first.current!, frames[0]);
      draw(second.current!, frames[1]);
    }
  }, [frames]);
  return (
    <div className="fs-pair" aria-busy={status === 'loading'}>
      {status !== 'ready' && (
        <p role="status">
          {status === 'loading'
            ? 'Developing both prints…'
            : 'This pair could not be rendered. Skip it or choose another set.'}
        </p>
      )}
      {(['A', 'B'] as const).map(side => {
        const index = side === 'A' ? pair.a : pair.b;
        const label = reveal ? displayStock(stocks[index]) : 'Choose ' + side;
        return (
          <button
            key={side}
            className="fs-choice"
            aria-label={label}
            aria-pressed={last === side}
            disabled={status !== 'ready' || reveal}
            onClick={() => onVote(side)}
          >
            <span
              className="fs-mat"
              onPointerMove={e => {
                if (!zoom) return;
                const r = e.currentTarget.getBoundingClientRect();
                move([
                  (100 * (e.clientX - r.left)) / r.width,
                  (100 * (e.clientY - r.top)) / r.height,
                ]);
              }}
            >
              <canvas
                ref={side === 'A' ? first : second}
                aria-hidden="true"
                style={
                  zoom
                    ? { transform: 'scale(2.4)', transformOrigin: point[0] + '% ' + point[1] + '%' }
                    : undefined
                }
              />
            </span>
            <span className="fs-caption">
              <kbd>{side}</kbd>
              {label}
              {last === side && <Check />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function revealFile(stocks: FilmStock[], pairs: Pair[], ballot: Ballot) {
  const results = {
    format: 'imhax-comparison-1',
    seed: ballot.seed,
    stocks,
    rounds: ballot.votes.map((choice, i) => ({
      photo: pairs[i].photo + 1,
      A: stocks[pairs[i].a].id,
      B: stocks[pairs[i].b].id,
      choice,
    })),
  };
  download(
    new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' }),
    'imhax-comparison.json'
  );
}

export default function BlindStudy(props: Props) {
  const { photos, stocks, close, browse, develop, roll } = props;
  const [saved, save] = useState<RecordState>();
  const [index, go] = useState(0);

  const [zoom, enlarge] = useState(false);
  const [screen, show] = useState<'pair' | 'confirm' | 'summary' | 'review' | 'restart'>('pair');
  const header = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    void resume({ stocks, photos, roll }).then(value => {
      if (!live) return;
      save(value);
      go(value.ballot.votes.length);
      if (value.ballot.revealed) show('summary');
    });
    return () => {
      live = false;
    };
  }, [stocks, photos, roll]);
  const seed = saved?.ballot.seed;
  const pairs = useMemo(
    () => (seed === undefined ? [] : blindPairs(stocks.length, photos.length, seed)),
    [seed, stocks.length, photos.length]
  );
  const pair = pairs[index];
  const ballot = saved?.ballot;
  const votes = ballot?.votes ?? [];
  const results = screen === 'summary' ? tally(stocks, pairs, votes) : [];
  const review = screen === 'review';
  const canVote = screen === 'pair' && !!pair;
  const frames = usePairFrames(
    stocks,
    photos,
    review || canVote ? pair : undefined,
    review && index + 1 >= votes.length ? undefined : pairs[index + 1]
  );
  const ready = !!frames;
  function vote(choice: PickSide) {
    if (!saved || !ballot || !canVote || (!ready && choice !== 'Skip')) return;
    const next = votes.slice();
    next[index] = choice;
    save(record(saved, { ...ballot, votes: next }));
    go(index + 1);
  }
  useLayoutEffect(() => {
    header.current?.focus();
  }, [screen, index]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || !canVote) return;
      const choice = ({ a: 'A', b: 'B', t: 'Tie', s: 'Skip' } as const)[
        e.key.toLowerCase() as 'a' | 'b' | 't' | 's'
      ];
      if (choice) {
        e.preventDefault();
        vote(choice);
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  const count = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's');
  const title = review
    ? 'Review prints'
    : screen === 'summary'
      ? 'Your choices'
      : 'Blind comparison';
  const total = pairs.length;
  const skips = votes.filter(v => v === 'Skip').length;
  const ties = votes.filter(v => v === 'Tie').length;
  const decided = votes.length - ties - skips;
  const completed = !!ballot && index === total;
  const showingPair = (review || canVote) && !!pair;
  return (
    <>
      <header className="fs-top">
        <h2 tabIndex={-1} ref={header} id="fs-title">
          {title}
        </h2>
        {showingPair && (
          <span className="fs-count" aria-live="polite">
            Pair {number(index)} / {total}{' '}
            <span>
              Photo {number(pair.photo)} / {photos.length}
            </span>
          </span>
        )}
        <span className="fs-space" />
        {showingPair && (
          <button
            aria-pressed={zoom}
            onClick={() => enlarge(!zoom)}
            aria-label="Zoom both prints"
            title="Zoom both prints"
          >
            {zoom ? <ZoomOut /> : <ZoomIn />}
            <span className="fs-wide">{zoom ? 'Fit' : 'Detail'}</span>
          </button>
        )}
        {review && <button onClick={() => show('summary')}>Results</button>}
        {screen === 'pair' && !!votes.length && !completed && (
          <button
            onClick={() => {
              show('confirm');
            }}
          >
            Reveal
          </button>
        )}
        {(screen === 'summary' || screen === 'pair') && (
          <button onClick={browse} title="Browse named stocks" aria-label="Browse named stocks">
            <BookOpen />
            <span className="fs-wide">Library</span>
          </button>
        )}
        <button aria-label="Close film stocks" onClick={close}>
          <X />
        </button>
      </header>
      {saved?.message && (
        <p className="fs-warning" role="alert">
          {saved.message}
        </p>
      )}
      {!saved || !ballot ? (
        <p className="fs-center" role="status">
          Preparing your photographs…
        </p>
      ) : screen === 'summary' ? (
        <>
          <section className="fs-scroll fs-results">
            <h3>{decided ? count(decided, 'pick') : 'No preferences recorded'}</h3>
            <p>
              {votes.length} of {count(total, 'pair')} recorded, {ties} tied, {skips} skipped.
              Counts reflect these photographs and the opponents each stock faced.
            </p>
            {ballot.revealed && saved.key && (
              <LearnTaste ballotKey={saved.key} previous={saved.previous} rows={results} />
            )}
            <div className="fs-score">
              <span>Film stock</span>
              <span>Picked</span>
              <span>Lost</span>
              <span>Tied</span>
              <span />
            </div>
            {results.map(({ stock, index: i, wins, losses, ties }) => {
              const best = votes.findIndex(
                (v, n) => (v === 'A' && pairs[n].a === i) || (v === 'B' && pairs[n].b === i)
              );
              const seen = pairs.slice(0, votes.length).findIndex(p => p.a === i || p.b === i);
              return (
                <div key={stock.id} className="fs-score">
                  <span>
                    {displayStock(stock)}
                    <small>{stock.description}</small>
                  </span>
                  <span>{wins}</span>
                  <span>{losses}</span>
                  <span>{ties}</span>
                  <button
                    onClick={() => develop(stock, pairs[best >= 0 ? best : seen]?.photo ?? 0)}
                    aria-label={'Open ' + displayStock(stock)}
                  >
                    Open <ChevronRight />
                  </button>
                </div>
              );
            })}
          </section>
          <footer className="fs-bar">
            <button onClick={() => show('restart')}>Start over</button>
            <span className="fs-space" />
            <button onClick={() => revealFile(stocks, pairs, ballot)}>
              <Download />
              Results
            </button>
            <button
              className="fs-go"
              onClick={() => {
                go(0);
                show('review');
              }}
            >
              Review pairs
            </button>
          </footer>
        </>
      ) : screen === 'restart' ? (
        <div className="fs-center">
          <h3>Clear these choices?</h3>
          <p>
            Download results first to keep a copy. Saved stocks and My taste stay in your library.
          </p>
          <div>
            <button onClick={() => show('summary')}>Cancel</button>
            <button
              className="fs-go"
              onClick={() => {
                save(
                  record(saved, newBallot(roll ?? crypto.getRandomValues(new Uint32Array(1))[0]))
                );
                go(0);
                show('pair');
              }}
            >
              Clear and restart
            </button>
          </div>
        </div>
      ) : screen === 'confirm' || completed ? (
        <div className="fs-center">
          <h3>{completed ? 'Last pair finished' : 'Reveal the stock names?'}</h3>
          <p>
            {count(decided, 'pick')}, {count(ties, 'tie')} and {count(skips, 'skip')} across{' '}
            {votes.length} of {count(total, 'pair')}. Revealing finishes this comparison.
          </p>
          <div>
            <button
              onClick={() => {
                if (completed) go(total - 1);
                show('pair');
              }}
            >
              {completed ? 'Previous pair' : 'Keep comparing'}
            </button>
            <button
              className="fs-go"
              onClick={() => {
                save(record(saved, { ...ballot, revealed: true }));
                show('summary');
              }}
            >
              <Eye />
              Reveal results
            </button>
          </div>
        </div>
      ) : (
        <>
          <PairView
            key={index}
            pair={pair}
            frames={frames}
            stocks={stocks}
            last={votes[index]}
            zoom={zoom}
            reveal={review}
            onVote={vote}
          />
          <footer className="fs-bar fs-vote">
            <button disabled={!index} aria-label="Previous pair" onClick={() => go(index - 1)}>
              <ChevronLeft />
              <span className="fs-wide">Previous</span>
            </button>
            {review ? (
              <>
                <button onClick={() => develop(stocks[pair.a], pair.photo)}>Open A</button>
                <span>
                  {votes[index] === 'A' || votes[index] === 'B'
                    ? 'Picked ' + votes[index]
                    : votes[index]}
                </span>
                <button onClick={() => develop(stocks[pair.b], pair.photo)}>Open B</button>
              </>
            ) : (
              <>
                <button
                  disabled={!ready}
                  aria-pressed={votes[index] === 'Tie'}
                  onClick={() => vote('Tie')}
                >
                  <kbd aria-hidden="true">T</kbd>Tie
                </button>
                <button aria-pressed={votes[index] === 'Skip'} onClick={() => vote('Skip')}>
                  <kbd aria-hidden="true">S</kbd>Skip
                </button>
                <span className="fs-space" />
                <small>
                  {saved.key ? (votes.length ? 'Saved locally' : 'Names hidden') : 'Session only'}
                </small>
              </>
            )}
            <button
              disabled={index >= (review ? votes.length - 1 : votes.length)}
              aria-label="Next pair"
              onClick={() => go(index + 1)}
            >
              <span className="fs-wide">Next</span>
              <ChevronRight />
            </button>
          </footer>
          <progress aria-label="Pairs answered" max={total} value={votes.length} />
        </>
      )}
    </>
  );
}

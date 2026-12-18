import React, { useEffect, useRef, useState } from 'react';
import { Download, Pause, Play, X } from 'lucide-react';
import { Range } from './Controls';
import type { Edit } from './document';
import { draw, blend, download, raster, Session } from './surface';
import { encodeLoop, loopPhase, packageLoop } from './transition';

export default function TransitionDialog({
  image,
  a,
  b,
  onClose,
}: {
  image: HTMLImageElement;
  a: Edit | null;
  b: Edit;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef(0.5);
  const work = useRef<AbortController | undefined>(undefined);
  const [frames, setFrames] = useState<[ImageData, ImageData] | null>(null);
  const [play, setPlay] = useState(false);
  const [time, setTime] = useState(0.5);
  const [seconds, setSeconds] = useState(2);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [useBookmark, setUseBookmark] = useState(!!a);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
      work.current?.abort();
    };
  }, []);
  useEffect(() => {
    let running = true;
    const src = raster(image, 640);
    const render = new Session(src);
    async function resolve(edit: Edit) {
      const { data } = await render.render(edit.recipe.layers);
      return blend(src, data, edit.recipe.mix);
    }
    (async () => {
      const first = useBookmark && a ? await resolve(a) : src;
      if (!running) return;
      const last = await resolve(b);
      if (running) setFrames([first, last]);
    })()
      .catch(() => {
        if (running) setError('Cannot prepare this transition. Try a smaller stack.');
      })
      .finally(() => render.close());
    return () => {
      running = false;
      render.close();
    };
  }, [a, b, image, useBookmark]);
  useEffect(() => {
    if (!frames || !canvas.current) return;
    const [first, last] = frames;
    const output = canvas.current;
    if (!play) {
      draw(output, blend(first, last.data, time));
      return;
    }
    const start = performance.now() - (seconds * 1000 * Math.acos(1 - 2 * time)) / (2 * Math.PI);
    let raf = 0;
    function tick(now: number) {
      const pos = loopPhase(now - start, seconds * 1000);
      playhead.current = pos;
      draw(output, blend(first, last.data, pos));
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [play, time, frames, seconds]);
  async function save(kit = false) {
    if (!frames || busy !== null) return;
    const task = (work.current = new AbortController());
    setBusy(0);
    if (play) setTime(playhead.current);
    setPlay(false);
    setError('');
    try {
      const blob = kit
        ? await packageLoop(
            frames,
            useBookmark && a ? a.recipe : { version: 1, layers: [], mix: 1 },
            b.recipe,
            seconds
          )
        : await encodeLoop(frames[0], frames[1], seconds, setBusy, task.signal);
      if (!task.signal.aborted) download(blob, kit ? 'imhax-origami.zip' : 'imhax-loop.gif');
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not encode this loop.');
    } finally {
      if (!task.signal.aborted) setBusy(null);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="hx-transition"
      aria-labelledby="transition-title"
      onCancel={onClose}
    >
      <div className="hx-row">
        <h2 id="transition-title">Transition</h2>
        <button onClick={onClose} aria-label="Close transition">
          <X />
        </button>
      </div>
      <div className="hx-sequence">
        {a ? (
          <select
            aria-label="Start frame"
            disabled={busy !== null}
            value={useBookmark ? 'saved' : 'original'}
            onChange={e => {
              setFrames(null);
              setPlay(false);
              setError('');
              setUseBookmark(e.target.value === 'saved');
            }}
          >
            <option value="saved">Saved / {a.name}</option>
            <option value="original">Original</option>
          </select>
        ) : (
          <span>Original</span>
        )}
        <span aria-hidden="true">→</span>
        <span>{b.name}</span>
      </div>
      <div className="hx-playback">
        {frames ? (
          <canvas aria-label="Transition preview" ref={canvas} />
        ) : (
          !error && <span>Preparing frames…</span>
        )}
      </div>
      <div className="hx-row">
        <button
          disabled={!frames || busy !== null}
          onClick={() => {
            if (play) setTime(playhead.current);
            setPlay(!play);
          }}
          aria-label={play ? 'Pause' : 'Play'}
        >
          {play ? <Pause /> : <Play />}
        </button>
        <Range
          label="Transition progress"
          change={t => {
            setPlay(false);
            setTime(t);
          }}
          value={time}
        />
        <select
          disabled={busy !== null}
          aria-label="Loop duration"
          value={seconds}
          onChange={e => setSeconds(Number(e.target.value))}
        >
          {[1, 2, 3, 4].map(s => (
            <option key={s} value={s}>
              {s}s
            </option>
          ))}
        </select>
      </div>
      <div className="hx-row hx-deliver">
        <button
          title="Download the two frames, their recipes and an Origami Studio patch"
          disabled={!frames || busy !== null}
          onClick={() => save(true)}
        >
          <Download />
          Origami kit
        </button>
        <button className="hx-primary" disabled={!frames || busy !== null} onClick={() => save()}>
          <Download />
          {busy === null ? 'Save GIF' : Math.round(busy * 100) + '%'}
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <p>
          {a ? '' : 'Bookmark a version to use it as the start frame. '}
          {frames && frames[0].width + ' × ' + frames[0].height + ' / 12 fps'}
        </p>
      )}
    </dialog>
  );
}

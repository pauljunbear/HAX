import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, Pause, Play } from 'lucide-react';
import { download } from './surface';
import { encodeFrames, loopPhase } from './transition';
import { phaseAt, phaseStep, type useMotionFrames } from './useMotionFrames';

type PlaybackOptions = {
  kind: 'texture' | 'mask' | 'timeline';
  filename: string;
  phase: number;
  seek: (phase: number) => void;
  sequence: ReturnType<typeof useMotionFrames>['sequence'];
  blocked?: string;
  beforeAction?: () => void;
  dragging?: () => boolean;
};

export function useMotionPlayback({
  kind,
  filename,
  phase,
  seek,
  sequence,
  blocked,
  beforeAction,
  dragging,
}: PlaybackOptions) {
  const [playing, play] = useState(false);
  const [seconds, duration] = useState(2);
  const [format, selectFormat] = useState<'html' | 'zip' | 'gif'>('html');
  const [saving, save] = useState<number | null>(null);
  const [exportError, report] = useState('');
  const task = useRef<AbortController | null>(null);
  const position = useRef(phase);
  useEffect(() => () => task.current?.abort(), []);
  useLayoutEffect(() => {
    position.current = phase;
  }, [phase]);
  useEffect(() => {
    if (!playing || !sequence) return;
    const start =
      performance.now() - (seconds * 1000 * Math.acos(1 - position.current / 50)) / (2 * Math.PI);
    let handle = requestAnimationFrame(tick);
    function tick(now: number) {
      seek(phaseAt(loopPhase(now - start, seconds * 1000)));
      handle = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(handle);
  }, [playing, seconds, sequence, seek]);

  const busy = saving !== null;
  const disabled = busy || !sequence || !!blocked;
  const first = sequence?.frames[0];
  const status = busy
    ? 'Preparing download…'
    : blocked || (first ? first.width + ' × ' + first.height + ' px' : 'Preparing motion…');

  function pause() {
    play(false);
    report('');
    beforeAction?.();
  }
  function scrub(next: number) {
    pause();
    seek(next);
  }
  function toggle() {
    beforeAction?.();
    play(!playing);
  }
  async function deliver() {
    if (!sequence || disabled || task.current || dragging?.()) return;
    const job = (task.current = new AbortController());
    const { frames, recipes } = sequence;
    pause();
    save(0);
    try {
      const blob =
        format === 'gif'
          ? await encodeFrames(t => frames[phaseAt(t) / phaseStep], seconds, save, job.signal)
          : await (
              await import('@/lib/export/pressKit')
            ).pressKit(format, frames, recipes, seconds, job.signal, kind);
      if (!job.signal.aborted) download(blob, 'imhax-' + filename + '.' + format);
    } catch (e) {
      if (!job.signal.aborted) report(e instanceof Error ? e.message : 'Could not export motion.');
    } finally {
      task.current = null;
      if (!job.signal.aborted) save(null);
    }
  }
  return {
    kind,
    playing,
    toggle,
    pause,
    scrub,
    phase,
    seconds,
    duration,
    saving,
    format,
    selectFormat,
    deliver,
    exportError,
    status,
    busy,
    disabled,
  };
}

type Playback = ReturnType<typeof useMotionPlayback>;

export function PlaybackBar({ playback }: { playback: Playback }) {
  const { kind, playing, toggle, phase, scrub, seconds, duration, busy, disabled } = playback;
  const title = kind === 'texture' ? 'Texture' : kind === 'mask' ? 'Mask' : 'Timeline';
  const text = Math.round(phase * 10) / 10 + '%';
  return (
    <div className="hx-press-time">
      <button
        disabled={disabled}
        aria-label={(playing ? 'Pause ' : 'Play ') + kind}
        onClick={toggle}
      >
        {playing ? <Pause /> : <Play />}
      </button>
      <input
        className="hx-range"
        type="range"
        aria-label={title + (kind === 'texture' ? ' phase' : ' progress')}
        disabled={busy}
        min={0}
        max={100}
        step={phase % phaseStep ? 'any' : phaseStep}
        value={phase}
        aria-valuetext={text}
        style={{ '--progress': phase + '%' } as React.CSSProperties}
        onKeyDown={e => {
          if (phase % phaseStep && e.key.startsWith('Arrow')) {
            e.preventDefault();
            scrub(
              (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? Math.ceil : Math.floor)(
                phase / phaseStep
              ) * phaseStep
            );
          }
        }}
        onChange={e => scrub(phaseAt(e.currentTarget.valueAsNumber / 100))}
      />
      <output aria-live="off">{text}</output>
      <select
        aria-label={title + ' duration'}
        disabled={busy}
        value={seconds}
        onChange={e => duration(Number(e.currentTarget.value))}
      >
        {[1, 2, 3, 4].map(n => (
          <option value={n} key={n}>
            {n}s
          </option>
        ))}
      </select>
    </div>
  );
}

export function MotionFooter({
  playback,
  error,
  children,
}: {
  playback: Playback;
  error: string;
  children: React.ReactNode;
}) {
  const { kind, disabled, busy, status, saving, format, selectFormat, deliver, exportError } =
    playback;
  const timeline = kind === 'timeline';
  const label = timeline ? 'Download timeline' : 'Download motion';
  return (
    <>
      {(error || exportError) && <p role="alert">{error || exportError}</p>}
      <footer>
        <select
          aria-label={timeline ? 'Timeline format' : 'Motion format'}
          disabled={busy}
          value={format}
          onChange={e => selectFormat(e.target.value as typeof format)}
        >
          <option value="html">Interactive HTML</option>
          <option value="gif">Loop GIF</option>
          <option value="zip">Origami kit</option>
        </select>
        <button aria-label={label} title={label} disabled={disabled} onClick={deliver}>
          <Download />
          <span>
            {saving === null
              ? 'Download'
              : format === 'gif'
                ? Math.round(saving * 100) + '%'
                : 'Saving…'}
          </span>
        </button>
        <small role="status">{status}</small>
        {children}
      </footer>
    </>
  );
}

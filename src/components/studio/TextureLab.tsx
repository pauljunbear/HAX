import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  Fingerprint,
  LockKeyhole,
  LockKeyholeOpen,
  MoveHorizontal,
  Pause,
  Play,
  Shuffle,
  X,
} from 'lucide-react';
import { PRESS_STYLES } from '@/lib/effects/pressScreen';
import { pixelHex } from '@/lib/effects/trace';
import { pressRecipe, suggestPress, type PressStyle } from '@/lib/press';
import { randSeed } from '@/lib/randomizer/seed';
import type { Recipe } from '@/lib/recipe';
import { Range } from './Controls';
import { draw, download } from './surface';
import { encodeFrames, loopPhase } from './transition';
import { phaseAt, phaseStep, proofFrame, useProof, useSequence, type Proof } from './pressProof';

type Props = {
  image: HTMLImageElement;
  recipe: Recipe;
  name: string;
  onClose: () => void;
  onApply: (recipe: Recipe, title: string) => void;
};

export default function TextureLab({ image, recipe, name, onClose, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, choose] = useState<number>();
  const { proof, error } = useProof(image, recipe);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const selected = picked ?? proof?.style.style ?? 0;
  return (
    <dialog ref={dialog} className="hx-press" aria-labelledby="press-title" onCancel={onClose}>
      <LabHeader title={proof ? PRESS_STYLES[selected] : name} onClose={onClose} />
      {proof ? (
        <Workspace proof={proof} onApply={onApply} selected={selected} choose={choose} />
      ) : (
        <p role={error ? 'alert' : 'status'}>{error || 'Reading the light in your photo…'}</p>
      )}
    </dialog>
  );
}

function LabHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <header>
      <Fingerprint />
      <h2 id="press-title">Texture lab</h2>
      <span>{title}</span>
      <button onClick={onClose} aria-label="Close texture lab">
        <X />
      </button>
    </header>
  );
}

function sampleColors(frame: ImageData) {
  const { width, height, data } = frame;
  const samples: number[] = [];
  const stride = Math.max(1, Math.floor((width * height) / 4096));
  for (let i = 0; i < width * height; i += stride) if (data[4 * i + 3] > 0) samples.push(i);
  const luma = (i: number) => 3 * data[4 * i] + 6 * data[4 * i + 1] + data[4 * i + 2];
  samples.sort((a, b) => luma(a) - luma(b));
  return samples.length
    ? [0.03, 0.25, 0.5, 0.75, 0.97].map(n => {
        const i = samples[Math.floor(n * samples.length)];
        return pixelHex(frame, i % width, Math.floor(i / width));
      })
    : [];
}

const ProofTile = memo(function ProofTile({
  proof,
  option,
  keepColor,
}: {
  proof: Proof;
  option: PressStyle;
  keepColor: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    const canvas = ref.current!;
    canvas.hidden = true;
    const timer = setTimeout(() => {
      const recipe = pressRecipe(proof.base, option, keepColor, 50, proof.mask);
      void proofFrame(proof, recipe)
        .then(frame => {
          if (!alive) return;
          draw(canvas, frame);
          canvas.hidden = false;
        })
        .catch(() => {
          canvas.hidden = true;
        });
    }, 75);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [proof, option, keepColor]);
  return <canvas ref={ref} aria-hidden="true" />;
});

function Tuning({
  label,
  value,
  unit = '',
  min = 0,
  max = 100,
  change,
}: {
  label: string;
  value: number;
  unit?: string;
  min?: number;
  max?: number;
  change: (v: number) => void;
}) {
  return (
    <div className="hx-press-tune">
      <div>
        <span>{label}</span>
        <output>
          {value}
          {unit}
        </output>
      </div>
      <Range
        label={'Texture ' + label.toLowerCase()}
        min={min}
        max={max}
        step={1}
        value={value}
        change={change}
        text={value + unit}
      />
    </div>
  );
}

function Workspace({
  proof,
  onApply,
  selected,
  choose,
}: {
  proof: Proof;
  onApply: Props['onApply'];
  selected: number;
  choose: (s: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [batch, setBatch] = useState(proof.initial);
  const [keepColor, lock] = useState(proof.keepColor);
  const [compare, setCompare] = useState(false);
  const [phase, setPhase] = useState(proof.phase);
  const [playing, play] = useState(false);
  const [seconds, duration] = useState(2);
  const [format, selectFormat] = useState<'html' | 'zip' | 'gif'>('html');
  const [saving, save] = useState<number | null>(null);
  const exporting = useRef<AbortController | null>(null);
  const [exportError, report] = useState('');
  const style = batch.styles.find(s => s.style === selected)!;
  const { frame, sequence, error } = useSequence(proof, style, keepColor, phase);
  const palette = keepColor ? proof.before : sequence?.frames[50 / phaseStep];
  const swatches = useMemo(() => (palette ? sampleColors(palette) : []), [palette]);
  const busy = saving !== null;
  const phaseRef = useRef(phase);
  useEffect(() => () => exporting.current?.abort(), []);
  useLayoutEffect(() => {
    phaseRef.current = phase;
    const view = compare ? proof.before : frame;
    if (view && canvas.current) draw(canvas.current, view);
  }, [frame, phase, compare, proof]);

  useEffect(() => {
    if (!playing || !sequence) return;
    const start =
      performance.now() - (1000 * seconds * Math.acos(1 - phaseRef.current / 50)) / (2 * Math.PI);
    let raf = 0;
    const tick = (now: number) => {
      setPhase(phaseAt(loopPhase(now - start, seconds * 1000)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, seconds, sequence]);

  function pause() {
    play(false);
    setCompare(false);
    report('');
  }
  function adjust(changes: Partial<PressStyle>) {
    pause();
    setBatch({ ...batch, styles: batch.styles.map(s => (s === style ? { ...s, ...changes } : s)) });
  }
  function scrub(e: React.PointerEvent<HTMLCanvasElement>) {
    const el = e.currentTarget;
    if (busy || !e.isPrimary) return;
    if (e.type === 'pointerdown' && e.button === 0) el.setPointerCapture(e.pointerId);
    if (!el.hasPointerCapture(e.pointerId)) return;
    const { left, width } = el.getBoundingClientRect();
    pause();
    setPhase(phaseAt((e.clientX - left) / width));
  }
  async function deliver() {
    if (!sequence || exporting.current) return;
    const { frames, recipes } = sequence;
    const task = (exporting.current = new AbortController());
    pause();
    save(0);
    try {
      const blob =
        format === 'gif'
          ? await encodeFrames(t => frames[phaseAt(t) / phaseStep], seconds, save, task.signal)
          : await (
              await import('@/lib/export/pressKit')
            ).pressKit(format, frames, recipes, seconds, task.signal);
      if (!task.signal.aborted)
        download(blob, 'imhax-' + PRESS_STYLES[selected].toLowerCase() + '.' + format);
    } catch (e) {
      if (!task.signal.aborted) report(e instanceof Error ? e.message : 'Could not export motion.');
    } finally {
      exporting.current = null;
      if (!task.signal.aborted) save(null);
    }
  }

  return (
    <>
      <div className="hx-press-body">
        <section className="hx-press-proof" aria-label="Motion preview">
          <div className="hx-press-image">
            <canvas
              ref={canvas}
              onPointerDown={scrub}
              onPointerMove={scrub}
              aria-label="Texture preview"
              aria-busy={!frame}
              style={{
                width:
                  'min(100cqw,100cqh * ' + proof.before.width + ' / ' + proof.before.height + ')',
                aspectRatio: proof.before.width + '/' + proof.before.height,
              }}
            />
            {compare && <span>Before texture</span>}
          </div>
          <div className="hx-press-hint">
            <button
              aria-pressed={compare}
              disabled={busy}
              onClick={() => {
                play(false);
                setCompare(!compare);
              }}
            >
              <Eye />
              Before
            </button>
            <span>
              <MoveHorizontal />
              Drag across the photo to move the ink
            </span>
          </div>
          <div className="hx-press-time">
            <button
              disabled={!sequence || busy || !style.opacity}
              aria-label={playing ? 'Pause texture' : 'Play texture'}
              onClick={() => {
                setCompare(false);
                play(!playing);
              }}
            >
              {playing ? <Pause /> : <Play />}
            </button>
            <input
              className="hx-range"
              type="range"
              aria-label="Texture phase"
              disabled={busy}
              min={0}
              max={100}
              step={phase % phaseStep ? 1 : phaseStep}
              value={phase}
              aria-valuetext={phase + '%'}
              style={{ '--progress': phase + '%' } as React.CSSProperties}
              onChange={e => {
                pause();
                const next = e.target.valueAsNumber;
                if (phase % phaseStep && Math.abs(next - phase) === 1) {
                  setPhase((next > phase ? Math.ceil : Math.floor)(phase / phaseStep) * phaseStep);
                } else setPhase(phaseAt(next / 100));
              }}
            />
            <output aria-live="off">{phase}%</output>
            <select
              aria-label="Texture duration"
              value={seconds}
              disabled={busy}
              onChange={e => duration(Number(e.target.value))}
            >
              {[1, 2, 3, 4].map(s => (
                <option key={s} value={s}>
                  {s}s
                </option>
              ))}
            </select>
          </div>
        </section>
        <fieldset disabled={busy} className="hx-press-panel" aria-label="Texture controls">
          <div className="hx-press-toolbar">
            <h3>Textures</h3>
            <button
              onClick={() => {
                pause();
                setBatch(suggestPress(proof.before, randSeed()));
              }}
            >
              <Shuffle />
              Shuffle
            </button>
          </div>
          <div className="hx-press-grid">
            {batch.styles.map(option => (
              <button
                key={option.style}
                title={option === batch.styles[0] ? 'Suggested for this photo' : undefined}
                aria-pressed={selected === option.style}
                onClick={() => {
                  pause();
                  choose(option.style);
                }}
              >
                <span>
                  <ProofTile proof={proof} option={option} keepColor={keepColor} />
                  {selected === option.style && <Check />}
                </span>
                {PRESS_STYLES[option.style]}
              </button>
            ))}
          </div>
          <p className="hx-press-suggestion">
            {selected === batch.styles[0].style && <strong>Suggested </strong>}
            {batch.descriptions[selected]}
          </p>
          <div className="hx-press-lock">
            <button
              aria-pressed={keepColor}
              title="Preserve the hue of your grade as the ink changes lightness"
              onClick={() => {
                pause();
                lock(!keepColor);
              }}
            >
              {keepColor ? <LockKeyhole /> : <LockKeyholeOpen />}Keep color
            </button>
            <div
              title={
                keepColor ? 'Samples from your current edit' : 'Samples from the printed image'
              }
            >
              {swatches.map((color, i) => (
                <span key={i} title={color} style={{ background: color }} />
              ))}
            </div>
          </div>
          <Tuning
            label="Amount"
            unit="%"
            value={Math.round(100 * style.opacity)}
            change={v => adjust({ opacity: v / 100 })}
          />
          <Tuning
            label="Density"
            min={12}
            value={style.density}
            change={density => adjust({ density })}
          />
          <Tuning
            label="Angle"
            max={180}
            value={style.angle}
            unit="°"
            change={angle => adjust({ angle })}
          />
        </fieldset>
      </div>
      {(error || exportError) && <p role="alert">{error || exportError}</p>}
      <footer>
        <select
          aria-label="Motion format"
          disabled={busy}
          value={format}
          onChange={e => selectFormat(e.target.value as typeof format)}
        >
          <option value="html">Interactive HTML</option>
          <option value="gif">Loop GIF</option>
          <option value="zip">Origami kit</option>
        </select>
        <button
          aria-label="Download motion"
          title="Download motion"
          disabled={!sequence || busy || !style.opacity}
          onClick={deliver}
        >
          <Download />
          <span>
            {busy ? (format === 'gif' ? Math.round(saving * 100) + '%' : 'Saving…') : 'Download'}
          </span>
        </button>
        <small role="status">
          {busy
            ? 'Preparing download…'
            : !style.opacity
              ? 'Raise Amount for motion'
              : sequence
                ? proof.before.width + ' × ' + proof.before.height + ' px'
                : 'Preparing motion…'}
        </small>
        <button
          className="hx-primary"
          disabled={!frame || busy || compare || !style.opacity}
          onClick={() =>
            onApply(
              pressRecipe(proof.base, style, keepColor, phase, proof.mask),
              PRESS_STYLES[selected]
            )
          }
        >
          <Check />
          {proof.replacing ? 'Update texture' : 'Apply texture'}
        </button>
      </footer>
    </>
  );
}

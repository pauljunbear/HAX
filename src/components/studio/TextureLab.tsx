import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Eye,
  Fingerprint,
  LockKeyhole,
  LockKeyholeOpen,
  MoveHorizontal,
  Shuffle,
  X,
} from 'lucide-react';
import { PRESS_STYLES } from '@/lib/effects/pressScreen';
import { toneSamples } from './toneSamples';
import { pixelHex } from '@/lib/effects/trace';
import { pressRecipe, suggestPress, type PressStyle } from '@/lib/press';
import { randSeed } from '@/lib/randomizer/seed';
import type { Recipe } from '@/lib/recipe';
import { Range } from './Controls';
import { draw } from './surface';
import { MotionFooter, PlaybackBar, useMotionPlayback } from './MotionPlayback';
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
  const style = batch.styles.find(s => s.style === selected)!;
  const { frame, sequence, error } = useSequence(proof, style, keepColor, phase);
  const palette = keepColor ? proof.before : sequence?.frames[50 / phaseStep];
  const swatches = useMemo(
    () =>
      palette
        ? toneSamples(palette).map(i =>
            pixelHex(palette, i % palette.width, Math.floor(i / palette.width))
          )
        : [],
    [palette]
  );
  const playback = useMotionPlayback({
    kind: 'texture',
    filename: PRESS_STYLES[selected].toLowerCase(),
    phase,
    seek: setPhase,
    sequence,
    blocked: style.opacity ? undefined : 'Raise Amount for motion',
    beforeAction: () => setCompare(false),
  });
  const { busy, pause } = playback;
  useLayoutEffect(() => {
    const view = compare ? proof.before : frame;
    if (view && canvas.current) draw(canvas.current, view);
  }, [frame, compare, proof]);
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
                pause();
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
          <PlaybackBar playback={playback} />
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
      <MotionFooter playback={playback} error={error}>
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
      </MotionFooter>
    </>
  );
}

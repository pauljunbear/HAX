import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Brush,
  Columns2,
  Eye,
  EyeOff,
  GitBranch,
  Layers,
  LockKeyhole,
  LockKeyholeOpen,
  X,
} from 'lucide-react';
import { inactiveReason } from '@/lib/effects/activeControls';
import { RenderWorkerClient, workerEnabled } from '@/lib/effects/workerClient';
import { keyValue, OPACITY, parameters } from '@/lib/keyframes';
import type { Recipe, RecipeLayer } from '@/lib/recipe';
import { labelFor, Range } from './Controls';
import { initial, replaceLayer, type Edit } from './document';
import { usePrintPreview } from './printPreview';
import { branchAt, stageFrames, throughStage } from './recipeStages';
import { draw, raster } from './surface';

type Props = {
  image: HTMLImageElement;
  recipe: Recipe;
  close: () => void;
  apply: (recipe: Recipe) => void;
};

const versionName = (i: number) => (i === 0 ? 'Studio' : 'Version ' + i);
const percent = (n: number) => Math.round(n * 100) + '%';

function Filmstrip({
  image,
  recipe,
  step,
  select,
}: Pick<Props, 'image' | 'recipe'> & { step: number; select: (step: number) => void }) {
  const tray = useRef<HTMLDivElement>(null);
  const [result, show] = useState<{ recipe: Recipe; failed: boolean }>();
  useEffect(() => {
    tray.current?.querySelector('[aria-pressed=true]')?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [step]);
  useEffect(() => {
    const tiles = tray.current!.querySelectorAll('canvas');
    let live = true;
    const worker = workerEnabled() ? new RenderWorkerClient() : undefined;
    async function render() {
      const source = raster(image, 216);
      const frames = await stageFrames(source, recipe, worker).catch(error => {
        if (!live || !worker) throw error;
        return stageFrames(source, recipe);
      });
      if (!live) return;
      frames.forEach((frame, i) => {
        draw(tiles[i], frame);
      });
      show({ recipe, failed: false });
    }
    const timer = setTimeout(() => {
      void render()
        .catch(() => {
          if (live) show({ recipe, failed: true });
        })
        .finally(() => worker?.terminate());
    }, 100);
    return () => {
      live = false;
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [image, recipe]);
  const failed = result?.recipe === recipe && result.failed;
  return (
    <div
      className="re-tray"
      ref={tray}
      role="group"
      aria-label="Recipe stages"
      aria-busy={result?.recipe !== recipe}
    >
      {[undefined, ...recipe.layers].map((layer, i) => {
        const label = layer ? labelFor(layer.effectId) : 'Original';
        const off = layer && (!layer.visible || !layer.opacity);
        const details = [off && 'off', layer?.mask && 'masked', layer?.locked && 'locked']
          .filter(Boolean)
          .join(', ');
        const title = (i ? 'Stage ' + i + ', ' : '') + label + (details ? ', ' + details : '');
        return (
          <button
            key={i}
            title={title}
            aria-label={title}
            aria-pressed={i === step}
            tabIndex={i === step ? 0 : -1}
            onClick={() => select(i)}
            onKeyDown={e => {
              const keys: Record<string, number> = {
                ArrowLeft: Math.max(0, i - 1),
                ArrowRight: Math.min(recipe.layers.length, i + 1),
                Home: 0,
                End: recipe.layers.length,
              };
              if (!Object.hasOwn(keys, e.key)) return;
              e.preventDefault();
              select(keys[e.key]);
              tray.current!.querySelectorAll('button')[keys[e.key]].focus();
            }}
          >
            <span className="re-tile">
              <canvas aria-hidden="true" hidden={!result || failed} />
              {failed && <small>Unavailable</small>}
              {details && (
                <span>
                  {off && <EyeOff />}
                  {layer?.mask && <Brush />}
                  {layer?.locked && <LockKeyhole />}
                </span>
              )}
            </span>
            <span className="re-title">
              <small>{String(i).padStart(2, '0')}</small>
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Frame({
  frame,
  cut,
  onError,
}: {
  frame: ImageData;
  cut?: number;
  onError?: (frame: ImageData) => void;
}) {
  const [failed, setFailed] = useState<ImageData>();
  const paint = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return;
      try {
        draw(canvas, frame);
      } catch {
        setFailed(frame);
        onError?.(frame);
      }
    },
    [frame, onError]
  );
  if (failed === frame)
    return <p role="alert">Could not draw this preview. Reopen the explorer.</p>;
  return (
    <canvas
      ref={paint}
      aria-label={cut === undefined ? 'Stage preview' : 'Comparison preview'}
      style={cut === undefined ? undefined : { clipPath: 'inset(0 ' + (100 - cut) + '% 0 0)' }}
    />
  );
}

function Comparison({ image, recipe, cut }: Pick<Props, 'image' | 'recipe'> & { cut: number }) {
  const { frame, ready, error } = usePrintPreview(image, recipe);
  if (error) return <p role="alert">Comparison unavailable. Choose a different version.</p>;
  return ready && frame ? <Frame frame={frame} cut={cut} /> : <p role="status">Comparing…</p>;
}

type Update = (change: Partial<RecipeLayer>) => void;
function Adjustment({ layer, update }: { layer: RecipeLayer; update: Update }) {
  const [id, setId] = useState(OPACITY);
  const choices = parameters(layer.effectId).filter(
    p => !inactiveReason(layer.effectId, p.id, layer.settings)
  );
  const control = choices.find(p => p.id === id) ?? choices.find(p => p.id === OPACITY)!;
  const value = keyValue(layer, control.id);
  const change = (next: number) =>
    update(
      control.id === OPACITY
        ? { opacity: next }
        : { settings: { ...layer.settings, [control.id]: next } }
    );
  const options = control.id === 'matrixSize' ? [2, 4, 8] : control.names;
  const text = control.id === OPACITY ? percent(value) : String(Number(value.toFixed(4)));
  return (
    <div className="re-adjust">
      <select aria-label="Layer setting" value={control.id} onChange={e => setId(e.target.value)}>
        {choices.map(p => (
          <option value={p.id} key={p.id}>
            {p.id === OPACITY ? 'Opacity' : p.label}
          </option>
        ))}
      </select>
      {options ? (
        <select
          aria-label={control.label}
          value={value}
          onChange={e => change(Number(e.target.value))}
        >
          {options.map((option, i) => (
            <option key={i} value={typeof option === 'number' ? option : i}>
              {option}
            </option>
          ))}
        </select>
      ) : control.color ? (
        <input
          type="color"
          aria-label={control.label}
          value={'#' + value.toString(16).padStart(6, '0')}
          onChange={e => change(parseInt(e.target.value.slice(1), 16))}
        />
      ) : (
        <>
          <Range
            label={control.label}
            min={control.min}
            max={control.max}
            step={control.step}
            value={value}
            text={text}
            change={change}
          />
          <output>{text}</output>
        </>
      )}
    </div>
  );
}

export default function RecipeExplorer({ image, recipe, close, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<Edit[]>(() => [
    { ...initial(), recipe, active: recipe.layers.length - 1 },
  ]);
  const [current, choose] = useState(0);
  const [compare, setCompare] = useState('');
  const [cut, setCut] = useState(50);
  const [warning, warn] = useState('');
  const [failedFrame, markFailed] = useState<ImageData>();
  const edit = versions[current];
  const draft = edit.recipe;
  const count = draft.layers.length;
  const step = edit.active + 1;
  const layer = draft.layers[edit.active];
  const view = useMemo(() => throughStage(draft, step), [draft, step]);
  const preview = usePrintPreview(image, view);
  const changed = useMemo(() => JSON.stringify(draft) !== JSON.stringify(recipe), [draft, recipe]);
  const aspect = image.naturalWidth / image.naturalHeight;
  const final = view === draft;
  const selected = layer ? labelFor(layer.effectId) : 'Original';
  const reference = compare === 'original' ? 'Original' : versionName(Number(compare));
  function hint() {
    if (!count) return 'No layers yet.';
    if (layer && !layer.visible) return 'Show this layer to see your changes.';
    if (!draft.mix) return 'Raise Mix to see your changes.';
    if (step < count) return 'Branch here hides later unlocked layers.';
    return current
      ? 'Only the applied version returns to Studio.'
      : 'Adjust a layer to start a new version.';
  }

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function write(next: Edit, fork = current === 0) {
    warn('');
    if (fork) {
      setVersions([...versions, next]);
      choose(versions.length);
    } else setVersions(versions.map((item, i) => (i === current ? next : item)));
  }
  const select = (i: number) => write({ ...edit, active: i - 1 }, false);
  function update(change: Partial<RecipeLayer>) {
    try {
      write(replaceLayer(edit, edit.active, change));
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Cannot edit this setting.');
    }
  }

  return (
    <dialog className="hx-explorer" aria-labelledby="re-title" ref={dialog} onCancel={close}>
      <header>
        <Layers />
        <h2 id="re-title">Recipe explorer</h2>
        <div className="re-versions">
          <select
            aria-label="Recipe version"
            value={current}
            onChange={e => {
              const i = Number(e.target.value);
              choose(i);
              warn('');
              if (compare === String(i)) setCompare(String(current));
            }}
          >
            {versions.map((_, i) => (
              <option key={i} value={i}>
                {versionName(i)}
              </option>
            ))}
          </select>
          <button
            disabled={!count}
            title="Copy this version and hide later unlocked layers"
            onClick={() => write({ ...edit, recipe: branchAt(draft, step) }, true)}
          >
            <GitBranch /> Branch here
          </button>
          <label>
            <Columns2 />
            <select
              aria-label="Compare with"
              value={compare}
              onChange={e => {
                setCompare(e.target.value);
                setCut(50);
              }}
            >
              <option value="">Compare</option>
              <option value="original">Original</option>
              {versions.map(
                (_, i) =>
                  i !== current && (
                    <option key={i} value={i}>
                      {versionName(i)}
                    </option>
                  )
              )}
            </select>
          </label>
        </div>
        <button aria-label="Close recipe explorer" onClick={close}>
          <X />
        </button>
      </header>

      <section
        className="re-stage"
        aria-label="Selected stage"
        aria-busy={!preview.ready && !preview.error}
      >
        <div
          className="hx-photo"
          style={{ width: 'min(100cqw, ' + aspect * 100 + 'cqh)', aspectRatio: String(aspect) }}
        >
          {!preview.error && preview.frame && <Frame frame={preview.frame} onError={markFailed} />}
          {compare && preview.original && (
            <>
              {compare === 'original' ? (
                <Frame frame={preview.original} cut={cut} />
              ) : (
                <Comparison image={image} recipe={versions[Number(compare)].recipe} cut={cut} />
              )}
              <span className="hx-divider" style={{ left: cut + '%' }}>
                <Columns2 />
              </span>
              <input
                className="hx-split"
                aria-label="Comparison divider"
                type="range"
                min="0"
                max="100"
                value={cut}
                onChange={e => setCut(e.target.valueAsNumber)}
              />
              <span className="hx-caption">{reference}</span>
              <span className="hx-caption end">{versionName(current)}</span>
            </>
          )}
        </div>
        {preview.error ? (
          <p role="alert">{preview.error}</p>
        ) : (
          !preview.ready && <p role="status">Rendering…</p>
        )}
      </section>

      <div className="re-settings">
        <div className="re-selection">
          <small>
            {step}/{count}
          </small>
          <strong title={selected}>{selected}</strong>
          {layer && (
            <>
              <button
                aria-label={'Lock ' + selected + ' for remix'}
                aria-pressed={layer.locked}
                title="Keep this layer when branching or remixing"
                onClick={() => update({ locked: !layer.locked })}
              >
                {layer.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
              </button>
              <button
                aria-label={(layer.visible ? 'Hide ' : 'Show ') + selected}
                title={layer.visible ? 'Hide layer' : 'Show layer'}
                onClick={() => update({ visible: !layer.visible })}
              >
                {layer.visible ? <Eye /> : <EyeOff />}
              </button>
            </>
          )}
        </div>
        {layer ? (
          <Adjustment key={step} layer={layer} update={update} />
        ) : (
          <span>{count ? 'Pick a layer to adjust it.' : 'Add a layer in Studio to start.'}</span>
        )}
        <div className="re-mix">
          Mix
          <Range
            label="Recipe mix"
            value={draft.mix}
            text={percent(draft.mix)}
            change={mix => write({ ...edit, recipe: { ...draft, mix } })}
            disabled={!layer}
          />
          <output>{percent(draft.mix)}</output>
        </div>
      </div>
      <Filmstrip image={image} recipe={draft} step={step} select={select} />
      <footer>
        {warning ? <p role="alert">{warning}</p> : <p>{hint()}</p>}
        <button onClick={close}>Cancel</button>
        {final ? (
          <button
            className="hx-primary"
            disabled={!changed || !preview.ready || failedFrame === preview.frame || !!warning}
            onClick={() => apply(draft)}
          >
            Apply version
          </button>
        ) : (
          <button className="hx-primary" onClick={() => select(count)}>
            See final
          </button>
        )}
      </footer>
    </dialog>
  );
}

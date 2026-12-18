import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ScanSearch,
  Brush,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  Grid2X2,
  ImagePlus,
  Plus,
  RotateCcw,
  Undo2,
  X,
} from 'lucide-react';
import { LOOKS } from '@/lib/looks/looks';
import { parseRecipe, type Recipe } from '@/lib/recipe';
import type { SavedLook } from './savedLooks';
import { initial, layerKey, type Edit } from './document';
import { draw, blend, download } from './surface';
import { labelFor, Range } from './Controls';
import BrushDialog from './BrushDialog';
import { withPhoto, exportSheet } from './sheetExport';
import {
  adjust,
  emptySheet,
  frameRecipe,
  frameOverride,
  maskConflict,
  setFrameMask,
  type FrameMasks,
  MAX_PHOTOS,
  proofPrint,
  removePhoto,
  selectedFrames,
  type Preview,
  type Sheet,
} from './sheet';
import { canFindSubjects } from './subjectFinder';
import { excludeReview, fitSubjects, subjectPlan, undoFitting, type Fitting } from './refit';
import { useSheetPreviews } from './useSheetPreviews';
import Stage, { usePreviewSize } from './Stage';

import { SheetLooks, studies } from './Library';

function Miniature({ preview, mix }: { preview: Preview; mix: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    draw(ref.current!, blend(preview.source, preview.pixels, mix));
  }, [preview, mix]);
  return <canvas ref={ref} aria-hidden="true" />;
}

type FrameBrush = {
  file: File;
  image: HTMLImageElement;
  recipe: Recipe;
  index: number;
  previewEdge: number;
  trigger: HTMLButtonElement;
};
function Detail({
  file,
  recipe,
  index,
  select,
  masks,
  open,
  follow,
  strength,
  onError,
}: {
  file: File;
  recipe: Recipe;
  index: number;
  select: (index: number) => void;
  masks?: FrameMasks;
  open: (target: FrameBrush) => void;
  follow: () => void;
  strength: React.ReactNode;
  onError: (text: string) => void;
}) {
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const resolution = usePreviewSize(photo);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let live = true;
    void withPhoto(file, async image => {
      if (live) setPhoto(image);
    }).catch(() => {
      if (live) onError('Could not open this frame.');
    });
    return () => {
      live = false;
    };
  }, [file, onError]);
  const layer = recipe.layers[index];
  const local = layer && frameOverride(layer, masks) !== undefined;
  const blocked = !recipe.mix
    ? 'Raise the mix for this photo first.'
    : !layer?.opacity
      ? 'Raise the layer opacity in the shared look first.'
      : '';
  return (
    <>
      <Stage
        resolution={resolution}
        image={photo}
        recipe={recipe}
        held={held}
        setHeld={setHeld}
        onError={onError}
      />
      <div className="hx-frame-edit" role="group" aria-label="This photo">
        {strength}
        {layer && (
          <div className="hx-frame-mask">
            <select
              aria-label="Layer for this photo"
              title={local ? 'Custom mask on this photo' : 'Shared mask'}
              value={index}
              onChange={e => select(Number(e.target.value))}
            >
              {recipe.layers.map(
                (l, i) =>
                  l.visible && (
                    <option key={i} value={i}>
                      {String(i + 1).padStart(2, '0')}
                      {frameOverride(l, masks) !== undefined ? '*' : ''} / {labelFor(l.effectId)}
                    </option>
                  )
              )}
            </select>
            <button
              className={local ? 'hx-custom-mask' : ''}
              aria-label="Edit mask for this photo"
              aria-haspopup="dialog"
              title={blocked || 'Change the selected layer on this photo only'}
              disabled={!photo || !!blocked}
              onClick={e => {
                if (!photo) return;
                setHeld(false);
                open({
                  file,
                  recipe,
                  image: photo,
                  previewEdge: resolution.edge,
                  index,
                  trigger: e.currentTarget,
                });
              }}
            >
              <Brush />
              Edit mask
            </button>
            <button
              aria-label="Follow shared mask"
              title="Remove this photo’s change and follow the shared mask"
              disabled={!local}
              onClick={follow}
            >
              <RotateCcw />
              <span>Use shared</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}

type Props = {
  edit: Edit;
  apply: (next: Edit) => void;
  undo: () => void;
  canUndo: boolean;
  looks: SavedLook[];
  sheet: Sheet;
  change: (value: Sheet) => void;
  close: () => void;
  onEditPhoto: (file: File) => void;
  activeFile: File | null;
  initialError: string;
};

export default function ContactSheet({
  sheet,
  change,
  edit,
  looks,
  apply,
  undo,
  canUndo,
  close,
  activeFile,
  initialError,
  onEditPhoto,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [message, setMessage] = useState(initialError);
  const [detail, setDetail] = useState<File | null>(null);
  const [brush, setBrush] = useState<FrameBrush>();
  const [target, select] = useState<ReturnType<typeof layerKey>>();
  const [originals, setOriginals] = useState(false);
  const [clear, setClear] = useState(false);
  const [format, setFormat] = useState<'jpeg' | 'png' | 'proof'>('jpeg');
  const [progress, setProgress] = useState<number | null>(null);
  const [fitting, report] = useState<Fitting>();
  const fitButton = useRef<HTMLButtonElement>(null);
  const undoFitButton = useRef<HTMLButtonElement>(null);
  const cancelFitButton = useRef<HTMLButtonElement>(null);
  const { files, settings, masks } = sheet;
  const { recipe } = edit;
  const { preview, source } = useSheetPreviews(sheet, recipe.layers);
  const visible = recipe.layers
    .map((layer, i) => ({ layer, i }))
    .filter(({ layer }) => layer.visible);
  const overrides = detail ? masks.get(detail) : undefined;
  const maskIndex =
    (
      visible.find(({ layer }) => layerKey(layer) === target) ??
      visible.find(({ layer }) => frameOverride(layer, overrides) !== undefined) ??
      visible.find(({ layer }) => layer.mask && layer.opacity) ??
      visible.find(({ layer, i }) => i === edit.active && layer.opacity) ??
      visible.find(({ layer }) => layer.opacity) ??
      visible[0]
    )?.i ?? -1;
  function closeBrush() {
    setBrush(undefined);
    requestAnimationFrame(() => brush?.trigger.focus());
  }
  const selected = useMemo(() => selectedFrames(sheet, recipe), [sheet, recipe]);
  const conflict = maskConflict(selected);
  const fit = useMemo(() => subjectPlan(sheet, recipe), [sheet, recipe]);
  const working = progress !== null || !!fitting;
  const showFit = !detail && fit.available && canFindSubjects();
  const fittingBusy = !!fitting;
  const wasFitting = useRef(false);
  useLayoutEffect(() => {
    if (fittingBusy) cancelFitButton.current?.focus();
    else if (wasFitting.current) {
      const button = fitButton.current;
      if (button?.disabled) undoFitButton.current?.focus();
      else button?.focus();
    }
    wasFitting.current = fittingBusy;
  }, [fittingBusy]);
  const ready =
    !conflict &&
    selected.length > 0 &&
    selected.every(({ file }) => typeof preview(file) === 'object');
  const index = detail ? files.indexOf(detail) : -1;
  const navigable = files.some(f => f !== detail && typeof preview(f) === 'object');
  const completed = files.filter(file => preview(file) !== undefined).length;
  const custom = files.filter(file => settings.get(file)?.mix !== undefined).length;
  const grid = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      controller.current?.abort();
      el.close();
    };
  }, []);
  function leaveDetail() {
    setDetail(null);
    setMessage('');
    requestAnimationFrame(() =>
      grid.current?.querySelectorAll<HTMLButtonElement>('.hx-miniature')[index]?.focus()
    );
  }
  function exit() {
    if (working) controller.current?.abort();
    else if (detail) leaveDetail();
    else if (clear) setClear(false);
    else close();
  }
  function add(incoming: File[]) {
    if (!incoming.length || working) return;
    if (files.length + incoming.length > MAX_PHOTOS) {
      setMessage(
        'Choose up to ' +
          (MAX_PHOTOS - files.length) +
          ' more photos. The sheet holds ' +
          MAX_PHOTOS +
          '.'
      );
      return;
    }
    setMessage('');
    setClear(false);
    setDetail(null);
    change({ ...sheet, files: [...files, ...incoming] });
  }
  function choose(id: string) {
    const saved = looks.find(l => 'saved:' + l.id === id);
    const look = LOOKS.find(l => l.id === id);
    if (saved) apply(initial(saved.versions[0], saved.name));
    else if (look) apply(initial(parseRecipe({ version: 1, layers: look.layers }), look.name));
    setOriginals(false);
    setMessage('');
  }
  function navigate(by: number) {
    for (let step = 1; step < files.length; step++) {
      const next = files[(index + step * by + files.length) % files.length];
      if (typeof preview(next) === 'object') {
        setMessage('');
        setDetail(next);
        return;
      }
    }
  }
  function inspect(file: File, review = false) {
    setOriginals(false);
    const miss = review ? fit.review.get(file) : undefined;
    if (miss) select(miss.key);
    setMessage(
      miss
        ? miss.text + (miss.kept ? '. Shared mask kept.' : '. Check the edges before export.')
        : ''
    );
    setDetail(file);
    setClear(false);
    requestAnimationFrame(() => back.current?.focus());
  }
  async function fitSelected() {
    if (!fit.jobs.length || controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setClear(false);
    setMessage('');
    try {
      const result = await fitSubjects(sheet, recipe, job.signal, report);
      job.signal.throwIfAborted();
      change(result);
      setOriginals(false);
    } catch (e) {
      setMessage(
        job.signal.aborted
          ? 'Fitting canceled. No masks changed.'
          : (e instanceof Error ? e.message : 'Could not fit subjects.') + ' No masks changed.'
      );
    } finally {
      controller.current = null;
      report(undefined);
    }
  }
  async function save() {
    if (!ready || controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setProgress(0);
    setMessage('');
    try {
      const print = format === 'proof';
      const data = print
        ? await proofPrint(edit.name, selected, job.signal, setProgress)
        : await exportSheet(selected, format, job.signal, setProgress);
      job.signal.throwIfAborted();
      download(data, print ? 'imhax-contact-sheet.jpg' : 'imhax-photos.zip');
      setMessage(print ? 'Contact sheet ready.' : 'Photos and editable recipes exported.');
    } catch (e) {
      setMessage(
        job.signal.aborted
          ? 'Export canceled.'
          : e instanceof Error
            ? e.message
            : 'Could not export photos.'
      );
    } finally {
      controller.current = null;
      setProgress(null);
    }
  }
  function strength(file: File, i: number) {
    const override = settings.get(file)?.mix;
    const mix = override ?? recipe.mix;
    return (
      <div className="hx-row hx-strength">
        {detail === file && <span>This photo</span>}
        <Range
          label={'Mix for frame ' + (i + 1)}
          value={mix}
          text={Math.round(mix * 100) + '%'}
          change={value => {
            change(adjust(sheet, file, { mix: value }));
            setOriginals(false);
          }}
        />
        <output>{Math.round(mix * 100)}%</output>
        <button
          title="Follow the shared mix"
          aria-label={'Reset mix for frame ' + (i + 1)}
          disabled={override === undefined}
          onClick={() => {
            setOriginals(false);
            change(adjust(sheet, file, { mix: undefined }));
          }}
        >
          <RotateCcw />
        </button>
      </div>
    );
  }
  const sheetDialog = (
    <dialog
      className="hx-sheet"
      ref={dialog}
      aria-label="Contact sheet"
      onDragOver={e => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onDrop={e => {
        e.stopPropagation();
        e.preventDefault();
        add(Array.from(e.dataTransfer.files));
      }}
      onCancel={e => {
        e.preventDefault();
        exit();
      }}
      onKeyDown={e => {
        if (fitting && e.key === 'Escape') {
          e.preventDefault();
          controller.current?.abort();
          return;
        }
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          working
        )
          return;
        if (detail && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          navigate(e.key === 'ArrowLeft' ? -1 : 1);
        }
      }}
    >
      <div className={detail ? 'hx-sheet-bar hx-detail-bar' : 'hx-sheet-bar'}>
        <button
          ref={back}
          disabled={working}
          onClick={exit}
          aria-label={detail ? 'Back to sheet' : 'Back to editor'}
        >
          <ArrowLeft />
          {detail ? 'Sheet' : 'Editor'}
        </button>
        <h2>{detail ? detail.name : 'Contact sheet'}</h2>
        {detail ? (
          <>
            <button
              disabled={working}
              onClick={() => onEditPhoto(detail)}
              title="Use this photo in the editor to adjust the shared look"
            >
              Edit shared look
            </button>
            <button
              disabled={working || !navigable}
              aria-label="Previous frame"
              onClick={() => navigate(-1)}
            >
              <ChevronLeft />
            </button>
            <small>
              {index + 1} / {files.length}
            </small>
            <button
              disabled={working || !navigable}
              aria-label="Next frame"
              onClick={() => navigate(1)}
            >
              <ChevronRight />
            </button>
          </>
        ) : (
          <>
            <input
              ref={input}
              multiple
              hidden
              type="file"
              accept="image/*"
              aria-label="Add photos to sheet"
              onChange={e => {
                add(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
            {!!files.length && (
              <>
                <button
                  disabled={working}
                  aria-pressed={originals}
                  onClick={() => setOriginals(!originals)}
                >
                  <Eye />
                  Originals
                </button>
                <button
                  disabled={working || files.length >= MAX_PHOTOS}
                  onClick={() => input.current?.click()}
                >
                  <Plus />
                  Add photos
                </button>
              </>
            )}
          </>
        )}
      </div>
      <fieldset className="hx-sheet-body" disabled={working}>
        {!files.length ? (
          <div className="hx-start-sheet">
            <ImagePlus />
            <h3>Try one look across a shoot</h3>
            <p>
              Drop up to {MAX_PHOTOS} photos here. Photos stay on your device. Reloading clears the
              sheet.
            </p>
            <button className="hx-primary" onClick={() => input.current?.click()}>
              Choose photos
            </button>
            {activeFile && (
              <button onClick={() => add([activeFile])}>Start with the open photo</button>
            )}
          </div>
        ) : (
          <>
            <div className={detail ? 'hx-sheet-tools hx-detail-tools' : 'hx-sheet-tools'}>
              <select value="" aria-label="Sheet look" onChange={e => choose(e.target.value)}>
                <option value="" disabled>
                  {edit.name}
                </option>
                {!!looks.length && (
                  <optgroup label="My looks">
                    {looks.map(l => (
                      <option key={l.id} value={'saved:' + l.id}>
                        {l.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Start here">
                  {Array.from(studies).map(([id, hint]) => (
                    <option key={id} value={id}>
                      {LOOKS.find(l => l.id === id)?.name} / {hint}
                    </option>
                  ))}
                </optgroup>
                {['Looks', 'Mixes'].map(group => (
                  <optgroup key={group} label={group}>
                    {LOOKS.filter(
                      l => !studies.has(l.id) && l.id.startsWith('mix-') === (group === 'Mixes')
                    ).map(l => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                disabled={!canUndo}
                onClick={() => {
                  setOriginals(false);
                  undo();
                }}
                aria-label="Undo shared edit"
                title="Undo the last shared edit"
              >
                <Undo2 />
              </button>
              <div className="hx-row hx-shared">
                {detail ? 'All photos' : 'Mix'}
                <Range
                  label="Shared mix"
                  value={recipe.mix}
                  change={mix => {
                    apply({ ...edit, recipe: { ...recipe, mix } });
                    setOriginals(false);
                  }}
                />
                <output>{Math.round(recipe.mix * 100)}%</output>
              </div>
              {!!custom && (
                <button
                  onClick={() => {
                    const next = new Map(settings);
                    next.forEach((value, file) => next.set(file, { excluded: value.excluded }));
                    change({ ...sheet, settings: next });
                  }}
                >
                  Reset {custom} {custom === 1 ? 'mix' : 'mixes'}
                </button>
              )}
              {!detail && (
                <div className="hx-pick">
                  <button
                    onClick={() => {
                      const next = new Map(settings);
                      files.forEach(file =>
                        next.set(file, {
                          ...next.get(file),
                          excluded: selected.length === files.length,
                        })
                      );
                      change({ ...sheet, settings: next });
                    }}
                  >
                    {selected.length === files.length ? 'Select none' : 'Select all'}
                  </button>
                  <button onClick={() => setClear(!clear)}>Clear sheet</button>
                </div>
              )}
            </div>
            {showFit && (
              <div className="hx-fit">
                <button
                  ref={fitButton}
                  disabled={!fit.jobs.length || !!conflict}
                  title="Find each subject on selected photos. Keep custom masks."
                  onClick={() => void fitSelected()}
                >
                  <ScanSearch />
                  Fit subjects
                </button>
                <p className="hx-fit-summary" role="status">
                  {fit.fitted || fit.unchanged || fit.protectedCount ? (
                    <>
                      {fit.fitted} fitted
                      {!!fit.small && (
                        <span title="These matches cover less than 0.25% of the photo.">
                          {' '}
                          ({fit.small} small)
                        </span>
                      )}
                      {!!fit.unchanged && <span>, {fit.unchanged} unchanged</span>}
                      {!!fit.protectedCount && ', ' + fit.protectedCount + ' protected'}
                    </>
                  ) : fit.jobs.length ? (
                    'Find ' + fit.labels.join(', ') + ' on selected photos'
                  ) : (
                    'Select photos to fit'
                  )}
                </p>
                {!!fit.review.size && (
                  <button
                    className="hx-fit-exclude"
                    title={'Exclude ' + fit.review.size + ' photos marked Review from export'}
                    onClick={() => {
                      change(excludeReview(sheet, fit.review));
                      setMessage(
                        fit.review.size +
                          (fit.review.size === 1 ? ' photo excluded.' : ' photos excluded.') +
                          ' Use the checkboxes to include them again.'
                      );
                      requestAnimationFrame(() =>
                        grid.current?.querySelector<HTMLButtonElement>('.hx-frame button')?.focus()
                      );
                    }}
                  >
                    Exclude review
                  </button>
                )}
                {fit.canUndo && (
                  <button
                    ref={undoFitButton}
                    onClick={() => {
                      change(undoFitting(sheet));
                      setMessage('');
                      requestAnimationFrame(() => fitButton.current?.focus());
                    }}
                  >
                    <Undo2 /> Undo fitting
                  </button>
                )}
              </div>
            )}
            {clear && (
              <div className="hx-row hx-clear">
                <span>Remove all photos and frame edits from this sheet?</span>
                <button onClick={() => setClear(false)}>Cancel</button>
                <button
                  className="hx-primary"
                  onClick={() => {
                    change(emptySheet());
                    setClear(false);
                    setMessage('');
                  }}
                >
                  Remove all
                </button>
              </div>
            )}
            {detail && (
              <div className="hx-detail-view">
                <Detail
                  key={index}
                  file={detail}
                  recipe={frameRecipe(sheet, detail, recipe)}
                  onError={setMessage}
                  index={maskIndex}
                  select={i => select(layerKey(recipe.layers[i]))}
                  open={setBrush}
                  masks={overrides}
                  strength={strength(detail, index)}
                  follow={() => {
                    change(setFrameMask(sheet, detail, recipe.layers[maskIndex], undefined));
                    setMessage('');
                  }}
                />
              </div>
            )}
            <div
              className="hx-sheet-grid"
              ref={grid}
              hidden={!!detail}
              aria-busy={completed !== files.length}
            >
              {files.map((file, i) => {
                const result = preview(file);
                const options = settings.get(file);
                const included = !options?.excluded;
                const miss = fit.review.get(file);
                return (
                  <div className={'hx-shot' + (included ? '' : ' hx-omitted')} key={i}>
                    <div className="hx-row hx-frame">
                      <button
                        aria-label={'Include frame ' + (i + 1)}
                        aria-pressed={included}
                        onClick={() => change(adjust(sheet, file, { excluded: included }))}
                      >
                        <span>{included && <Check />}</span>
                        {String(i + 1).padStart(2, '0')}
                      </button>
                      <span title={file.name}>{file.name}</span>
                      {miss && (
                        <button
                          className="hx-fit-review"
                          aria-label={'Review frame ' + (i + 1)}
                          title={
                            file.name + ' / ' + miss.text + (miss.kept ? '. Shared mask kept.' : '')
                          }
                          disabled={typeof result !== 'object'}
                          onClick={() => inspect(file, true)}
                        >
                          Review
                        </button>
                      )}
                      {recipe.layers.some(
                        layer => frameOverride(layer, masks.get(file)) !== undefined
                      ) && (
                        <Brush
                          className="hx-custom-mask"
                          role="img"
                          aria-label={'Custom mask on frame ' + (i + 1)}
                        />
                      )}
                      <button
                        aria-label={'Remove frame ' + (i + 1)}
                        title="Remove from sheet"
                        onClick={() => change(removePhoto(sheet, file))}
                      >
                        <X />
                      </button>
                    </div>
                    <button
                      className="hx-miniature"
                      disabled={typeof result !== 'object'}
                      aria-label={'Inspect frame ' + (i + 1)}
                      onClick={() => inspect(file, !!miss)}
                    >
                      {!result ? (
                        'Rendering…'
                      ) : typeof result === 'string' ? (
                        result
                      ) : (
                        <Miniature
                          preview={result}
                          mix={originals ? 0 : (options?.mix ?? recipe.mix)}
                        />
                      )}
                    </button>
                    {strength(file, i)}
                  </div>
                );
              })}
            </div>
            {!detail && <SheetLooks source={source} edit={edit} choose={choose} />}
          </>
        )}
      </fieldset>
      {conflict && (
        <div role="alert" className="hx-sheet-message">
          Frame {conflict} exceeds the mask limit. Reset a mask or deselect this photo.
        </div>
      )}
      {message && !conflict && (
        <div role="status" className="hx-sheet-message">
          {message}
          <button aria-label="Dismiss message" onClick={() => setMessage('')}>
            <X />
          </button>
        </div>
      )}
      {!!files.length && (
        <div className="hx-sheet-bottom">
          <span>
            <Grid2X2 />
            {selected.length} of {files.length} selected
          </span>
          {fitting ? (
            <>
              <progress
                aria-label="Fitting progress"
                value={fitting.completed}
                max={fitting.total}
              />
              <span role="status" className="hx-fit-progress" title={fitting.label}>
                Fitting {fitting.completed + 1} / {fitting.total}
                {fitting.label && (
                  <span>
                    Frame {fitting.frame} / {fitting.label}
                  </span>
                )}
              </span>
              <button ref={cancelFitButton} onClick={() => controller.current?.abort()}>
                Cancel fitting
              </button>
            </>
          ) : working ? (
            <>
              <progress value={progress ?? 0} max={selected.length} />
              <span role="status">
                Exporting {progress} / {selected.length}
              </span>
              <button onClick={() => controller.current?.abort()}>Cancel export</button>
            </>
          ) : (
            <>
              <p>
                {completed < files.length
                  ? 'Rendering ' + completed + ' / ' + files.length
                  : conflict
                    ? 'Check the mask limit.'
                    : selected.length && !ready
                      ? 'Remove or deselect unreadable frames.'
                      : originals
                        ? 'Viewing originals. Export uses your edits.'
                        : format === 'proof'
                          ? 'One JPEG from the full-size edits'
                          : 'Full size with editable recipes'}
              </p>
              <select
                aria-label="Sheet format"
                value={format}
                onChange={e => setFormat(e.target.value as typeof format)}
              >
                <option value="jpeg">JPEG + JSON</option>
                <option value="png">PNG + JSON</option>
                <option value="proof">Contact sheet</option>
              </select>
              <button className="hx-primary" disabled={!ready} onClick={() => void save()}>
                {format === 'proof' ? 'Save sheet' : 'Export ZIP'}
              </button>
            </>
          )}
        </div>
      )}
    </dialog>
  );
  return (
    <>
      {sheetDialog}
      {brush && (
        <BrushDialog
          image={brush.image}
          previewEdge={brush.previewEdge}
          recipe={brush.recipe}
          index={brush.index}
          close={closeBrush}
          apply={mask => {
            const layer = brush.recipe.layers[brush.index];
            select(layerKey(layer));
            change(setFrameMask(sheet, brush.file, layer, mask ?? null));
            setOriginals(false);
            setMessage('');
            closeBrush();
          }}
        />
      )}
    </>
  );
}

import React, { useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  Brush,
  Eraser,
  FlipHorizontal2,
  Pipette,
  ScanLine,
  MoveRight,
  Hand,
  Maximize,
  Minus,
  Plus,
  Redo,
  RotateCcw,
  Undo,
  X,
} from 'lucide-react';
import {
  addSample,
  hasSelection,
  type BrushMask,
  type GradientMask,
  type LumaRange,
  type RGB,
  type BrushStroke,
  exceedsMaskBudget,
  MAX_MASK_STROKES,
  maskUsage,
} from '@/lib/mask';
import SubjectTools, { canFindSubjects, useSubjectPicker } from './SubjectTools';
import type { Subject } from '@/lib/subject';
import type { Recipe } from '@/lib/recipe';
import { labelFor, Range } from './Controls';
import {
  clearMarks,
  withoutSample,
  appendPoint,
  blank,
  draft,
  position,
  revise,
  startStroke,
  type Point,
  type Tool,
} from './brush';
import SpatialTools from './SpatialTools';
import { lumaAt } from '@/lib/effects/maskSelection';
import ColorTools, { hexColor } from './ColorTools';
import MaskMotionDialog from './MaskMotionDialog';
import { useBrushPreview, type View } from './brushPreview';

type Props = {
  image: HTMLImageElement;
  previewEdge: number;
  recipe: Recipe;
  index: number;
  close: () => void;
  apply: (mask?: BrushMask) => void;
};
type Gesture =
  | { id: number; picker: true }
  | { id: number; gradient: GradientMask }
  | { id: number; stroke: BrushStroke }
  | { id: number; x: number; y: number; left: number; top: number };
type Pen = React.PointerEvent<HTMLDivElement>;

function panelFor(mask?: BrushMask) {
  if (mask?.gradient || mask?.luma) return 'range';
  if (mask?.subject) return 'subject';
  if (mask?.color) return 'color';
  return 'brush';
}

export default function BrushDialog({ image, previewEdge, recipe, index, close, apply }: Props) {
  const layer = recipe.layers[index];
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef(0);
  const [state, change] = useReducer(revise, layer.mask ?? blank, draft);

  const [live, preview] = useState<BrushStroke>();
  const [cursor, move] = useState<Point>();
  const [selected, choose] = useState<Tool>('paint');
  const [placing, place] = useState<GradientMask>();
  const mask = useMemo(
    () => (placing ? { ...state.current, gradient: placing } : state.current),
    [state.current, placing]
  );
  const local = canFindSubjects();
  const [panel, setPanel] = useState<ReturnType<typeof panelFor>>(panelFor(layer.mask));
  const ranges = panel === 'range';
  const guide = ranges ? mask.gradient : undefined;
  const picking = panel === 'color';
  const subjects = panel === 'subject';
  const finder = useSubjectPicker(image);
  const finding = !!finder.pending;
  function switchPanel(next: typeof panel) {
    stop();
    finder.cancel();
    setPanel(next);
    setPan(false);
    warn('');
  }
  const [replace, setReplace] = useState(false);
  const [edge, setEdge] = useState(0);
  const [motion, setMotion] = useState<Recipe>();
  const animateButton = useRef<HTMLButtonElement>(null);
  const tool = hasSelection(mask) ? selected : mask.inverted ? 'erase' : 'paint';
  const [pan, setPan] = useState(false);
  const [view, see] = useState<View>('Result');
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState(18);
  const [soft, setSoft] = useState(50);
  const [strength, setStrength] = useState(100);
  const [warning, warn] = useState('');
  const ratio = image.naturalWidth / image.naturalHeight;
  const { photo, input, suggestions, map, showMap, busy, error, amount, pick, ready } =
    useBrushPreview(image, recipe, index, mask, live, view, previewEdge);
  const used = useMemo(
    () => maskUsage(recipe.layers.map((layer, i) => (i === index ? { mask } : layer))),
    [recipe, index, mask]
  );
  const empty = !mask.inverted && !hasSelection(mask);
  const hasMark = hasSelection(mask) && amount > 0;
  const tint = picking && cursor && !pan ? pick(...cursor) : undefined;
  const placement =
    amount > 0 && amount < 0.005
      ? '<1%'
      : amount > 0.995 && amount < 1
        ? '>99%'
        : Math.round(amount * 100) + '%';
  const name = labelFor(layer.effectId);

  function stop() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    gesture.current = null;
    place(undefined);
    preview(undefined);
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('blur', stop);
      cancelAnimationFrame(frame.current);
      el.close();
    };
  }, []);
  const center = useRef<Point>([0.5, 0.5]);
  const photoWidth = 'min(' + zoom * 100 + 'cqw, ' + zoom * 100 * ratio + 'cqh)';
  const photoHeight = 'min(' + (zoom * 100) / ratio + 'cqw, ' + zoom * 100 + 'cqh)';
  useLayoutEffect(() => {
    const el = viewport.current!;
    el.scrollLeft = el.scrollWidth * center.current[0] - el.clientWidth / 2;
    el.scrollTop = el.scrollHeight * center.current[1] - el.clientHeight / 2;
  }, [zoom]);
  function magnify(next: number) {
    const el = viewport.current!;
    center.current = [
      (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
      (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
    ];
    if (next === 1) setPan(false);
    move(undefined);
    setZoom(next);
  }

  function select(next: Tool) {
    switchPanel('brush');
    if (view === 'Input') see('Result');
    choose(next);
    if (!hasSelection(mask)) change({ start: next });
  }
  function edit(action: BrushMask | 'undo' | 'redo') {
    stop();
    finder.cancel();
    warn('');
    change(action);
  }
  function selectColor() {
    switchPanel('color');
    setReplace(false);
    see('Input');
    warn('');
    if (!hasSelection(mask)) change({ start: 'paint' });
  }
  function setSubject(shape?: Subject) {
    const next = {
      ...mask,
      subject: shape && mask.subject?.feather ? { ...shape, feather: mask.subject.feather } : shape,
    };
    if (
      exceedsMaskBudget({
        ...used,
        subjectBytes:
          (used.subjectBytes ?? 0) - (mask.subject?.alpha.length ?? 0) + (shape?.alpha.length ?? 0),
      })
    )
      return warn('Selection too large. Clear a mask to free space.');
    edit(hasSelection(next) ? next : clearMarks(next));
    see(shape ? 'Overlay' : 'Result');
  }
  function tuneRange(update: { luma?: LumaRange; gradient?: GradientMask }, continuation = false) {
    const next = { ...mask, ...update, inverted: hasSelection(mask) && mask.inverted };
    if (continuation) change({ adjust: next });
    else edit(hasSelection(next) ? next : clearMarks(next));
    if (view === 'Input') see('Overlay');
  }
  function sample(p: Point) {
    const color = pick(...p);
    if (!ranges) return addColor(color);
    if (!color) return warn('Choose a visible pixel in the photo.');
    const level = Math.round(lumaAt(color, 0) * 100);
    tuneRange({
      luma: {
        low: Math.max(0, level - 7) / 100,
        high: Math.min(100, level + 7) / 100,
        feather: 0.12,
      },
    });
  }
  function addColor(rgb?: RGB) {
    if (!rgb) return warn('Choose a visible pixel in the photo.');
    try {
      const next = addSample(mask, rgb, replace);
      if (next === mask) return warn('This color is already selected.');
      edit(next);
      setReplace(false);
      if (view === 'Input') see('Result');
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not select this color.');
    }
  }
  function copyFrom(i: number) {
    const source = recipe.layers[i].mask;
    if (!source) return;
    const budget = maskUsage(
      recipe.layers.map((layer, j) => (j === index ? { mask: source } : layer))
    );
    if (exceedsMaskBudget(budget) || budget.strokes > MAX_MASK_STROKES) {
      warn('This mask is too large to copy. Clear a mask to free space.');
      return;
    }
    edit(source);
    switchPanel(panelFor(source));
    see('Result');
  }
  function fits(stroke: BrushStroke) {
    if (
      used.strokes >= MAX_MASK_STROKES ||
      exceedsMaskBudget({ ...used, points: used.points + stroke.points.length })
    ) {
      stop();
      warn('Mask limit reached. Stroke skipped. Undo or clear a mask to free space.');
      return false;
    }
    return true;
  }
  function commit(stroke: BrushStroke) {
    if (!fits(stroke)) return;
    choose(tool);
    edit({ ...mask, strokes: [...mask.strokes, stroke] });
  }
  function point(e: Pen): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return position((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
  }
  function begin(e: Pen) {
    if (!e.isPrimary || gesture.current || e.button !== 0 || !ready || (subjects && !pan)) return;
    e.preventDefault();
    const el = viewport.current!;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pan) {
      gesture.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: el.scrollLeft,
        top: el.scrollTop,
      };
      return;
    }
    const p = point(e);
    if (guide) {
      if (view === 'Input') see('Overlay');
      const gradient = { ...guide, x: p[0], y: p[1] };
      gesture.current = { id: e.pointerId, gradient };
      place(gradient);
      return;
    }
    if (picking || ranges) {
      move(p);
      gesture.current = { id: e.pointerId, picker: true };
      return;
    }
    if (view === 'Input') see('Result');
    const stroke = startStroke(mask, tool, size, soft, strength, p, edge);
    if (!fits(stroke)) return;
    warn('');
    move(p);
    gesture.current = { id: e.pointerId, stroke };
    preview({ ...stroke, points: stroke.points.slice() });
  }
  function track(e: Pen) {
    const g = gesture.current;
    if (!e.isPrimary || (g && g.id !== e.pointerId)) return;
    if (g && 'left' in g) {
      const el = viewport.current!;
      el.scrollLeft = g.left + g.x - e.clientX;
      el.scrollTop = g.top + g.y - e.clientY;
      return;
    }
    const p = point(e);
    move(p);
    if (g && 'gradient' in g) {
      g.gradient = { ...g.gradient, x: p[0], y: p[1] };
      if (!frame.current)
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          place(g.gradient);
        });
      return;
    }
    if (!g || !('stroke' in g)) return;
    appendPoint(g.stroke, p, ratio, false);
    if (!fits(g.stroke) || frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      preview({ ...g.stroke, points: g.stroke.points.slice() });
    });
  }
  function finish(e: Pen) {
    const g = gesture.current;
    if (g?.id !== e.pointerId) return;
    if ('picker' in g) {
      stop();
      const rect = e.currentTarget.getBoundingClientRect();
      if (
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom
      )
        sample(point(e));
    } else if ('gradient' in g) {
      const [x, y] = point(e);
      const prev = state.current.gradient;
      if (prev?.x === x && prev.y === y) stop();
      else edit({ ...state.current, gradient: { ...g.gradient, x, y } });
    } else if ('stroke' in g) {
      appendPoint(g.stroke, point(e), ratio, true);
      commit(g.stroke);
    } else stop();
    if (e.pointerType === 'touch') move(undefined);
  }
  function cancel(e: Pen) {
    if (gesture.current?.id === e.pointerId) {
      stop();
      move(undefined);
    }
  }
  function shortcut(e: React.KeyboardEvent) {
    // Nested dialogs can share a single browser close request. Dismiss only this one.
    if (e.key === 'Escape' && !e.defaultPrevented && !(e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      if (!e.repeat) close();
      return;
    }
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (key === 'z' || key === 'y') {
        e.preventDefault();
        if (gesture.current) return stop();
        edit(key === 'y' || e.shiftKey ? 'redo' : 'undo');
      }
      return;
    }
    if (e.altKey || gesture.current || e.target instanceof HTMLSelectElement) return;
    if (key === 'i') selectColor();
    else if (key === 'b' || key === 'e') select(key === 'b' ? 'paint' : 'erase');
    else if (key === '[' || key === ']')
      setSize(v => Math.max(1, Math.min(100, v + (key === '[' ? -1 : 1))));
    else return;
    e.preventDefault();
  }
  function stamp(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!ready || pan || subjects || gesture.current || e.metaKey || e.ctrlKey || e.altKey) return;
    const [x, y] = guide ? [guide.x, guide.y] : (cursor ?? [0.5, 0.5]);
    const step = e.shiftKey ? 0.05 : 0.005;
    if (e.key === 'Enter' || e.key === ' ') {
      if (!e.repeat) {
        if (guide) return;
        if (picking || ranges) sample([x, y]);
        else {
          if (view === 'Input') see('Result');
          commit(startStroke(mask, tool, size, soft, strength, [x, y], edge));
        }
      }
    } else if (e.key.startsWith('Arrow')) {
      const p = position(
        x + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0),
        y + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0)
      );
      if (guide && (p[0] !== x || p[1] !== y))
        tuneRange({ gradient: { ...guide, x: p[0], y: p[1] } });
      move(p);
      const rect = e.currentTarget.getBoundingClientRect();
      const el = viewport.current!;
      const area = el.getBoundingClientRect();
      const dx = rect.left + p[0] * rect.width - area.left;
      const dy = rect.top + p[1] * rect.height - area.top;
      if (dx < 0 || dx > el.clientWidth) el.scrollLeft += dx - el.clientWidth / 2;
      if (dy < 0 || dy > el.clientHeight) el.scrollTop += dy - el.clientHeight / 2;
    } else return;
    e.preventDefault();
  }
  function maskHint() {
    if (pan) return 'Drag the photo to reposition.';
    if (subjects) {
      if (finding) return 'Selecting on this Mac…';
      if (mask.subject) return 'Use Paint or Erase to refine. Invert protects the subject.';
      return local ? 'Pick a subject in the original photo.' : 'Use Paint or Erase to refine.';
    }
    if (ranges) {
      if (!hasMark && hasSelection(mask))
        return 'Nothing selected. Widen the range or move the gradient.';
      return guide
        ? 'Drag to move the gradient. Arrow keys fine-tune its center.'
        : 'Tap a tone in the photo or choose a range.';
    }
    if (picking)
      return replace
        ? 'Pick a color to replace all samples.'
        : 'Pick a color in the photo or choose a swatch.';
    if (!hasMark && hasSelection(mask))
      return 'The mask is empty. Paint an area or undo the last change.';
    if (empty) return 'Paint to reveal this layer. Erase starts with the full photo.';
    if (view === 'Mask') return 'White shows the effect. Black hides it.';
    if (view === 'Overlay') return 'Orange shows where the effect is applied.';
    if (edge > 0) return 'Start inside an edge. Lift to select another area.';
    return tool === 'paint' ? 'Paint to reveal more of this layer.' : 'Erase to hide this layer.';
  }
  return (
    <>
      <dialog
        ref={dialog}
        className="hx-mask"
        aria-labelledby="mask-title"
        onCancel={close}
        onKeyDown={shortcut}
      >
        <span id="brush-navigation" hidden>
          Use arrows to move the brush, Shift for larger steps, and Enter to stamp. B paints and E
          erases. Press I to sample a color. In Range, Enter samples a tone or arrow keys move the
          active gradient.
        </span>
        <header>
          <Brush />
          <h2 id="mask-title">Layer mask</h2>
          <span>
            {previewEdge > 1440 ? 'Full res / ' : ''}
            {mask.motion ? 'Start / ' : ''}
            {name}
          </span>
          <button aria-label="Close mask editor" onClick={close}>
            <X />
          </button>
        </header>
        <div className="hx-mask-workspace">
          <div className="hx-mask-stage">
            <div className="hx-mask-tools">
              <div className="hx-mask-tabs" aria-label="Preview" role="group">
                {(['Result', 'Input', 'Overlay', 'Mask'] as const).map(mode => (
                  <button key={mode} aria-pressed={mode === view} onClick={() => see(mode)}>
                    {mode}
                  </button>
                ))}
              </div>
              <div>
                <button
                  aria-label="Undo stroke"
                  title="Undo (⌘Z)"
                  disabled={!state.past.length}
                  onClick={() => edit('undo')}
                >
                  <Undo />
                </button>
                <button
                  aria-label="Redo stroke"
                  title="Redo (⇧⌘Z)"
                  disabled={!state.future.length}
                  onClick={() => edit('redo')}
                >
                  <Redo />
                </button>
              </div>
            </div>
            <div ref={viewport} className="hx-mask-viewport">
              <div
                className="hx-mask-paper"
                style={{
                  width: 'max(100%, ' + photoWidth + ')',
                  height: 'max(100%, ' + photoHeight + ')',
                }}
              >
                <div
                  role="application"
                  aria-label="Paint on photo"
                  aria-describedby="brush-navigation"
                  tabIndex={0}
                  className={
                    'hx-mask-photo' +
                    (pan ? ' pan' : guide ? ' hx-placing' : picking || ranges ? ' picking' : '')
                  }
                  style={{
                    width: photoWidth,
                    aspectRatio: ratio,
                  }}
                  onPointerDown={begin}
                  onPointerMove={track}
                  onPointerUp={finish}
                  onPointerLeave={() => {
                    if (!gesture.current) move(undefined);
                  }}
                  onPointerCancel={cancel}
                  onLostPointerCapture={cancel}
                  onKeyDown={stamp}
                  onFocus={() => move(p => p ?? [0.5, 0.5])}
                  onBlur={() => move(undefined)}
                >
                  <canvas
                    ref={photo}
                    hidden={view === 'Input'}
                    aria-label="Masked result"
                    aria-busy={busy}
                  />
                  <canvas
                    ref={map}
                    hidden={!showMap}
                    aria-label={view === 'Input' ? 'Input to layer' : 'Mask coverage'}
                  />
                  {guide && !pan && (view === 'Overlay' || view === 'Mask' || placing) && (
                    <div
                      className={'hx-gradient-guide ' + guide.kind}
                      style={{
                        left: guide.x * 100 + '%',
                        top: guide.y * 100 + '%',
                        width: (200 * guide.radius) / Math.max(1, ratio) + '%',
                        transform: 'translate(-50%,-50%) rotate(' + guide.angle + 'deg)',
                      }}
                    />
                  )}
                  {cursor && !pan && (picking || (ranges && !guide)) && (
                    <div
                      className="hx-pick-point"
                      style={{
                        left: cursor[0] * 100 + '%',
                        top: cursor[1] * 100 + '%',
                        borderColor: tint ? hexColor(tint) : 'white',
                      }}
                    />
                  )}
                  {cursor && !pan && panel === 'brush' && (
                    <div
                      className="hx-mask-ring"
                      style={{
                        left: cursor[0] * 100 + '%',
                        top: cursor[1] * 100 + '%',
                        width: size / Math.max(1, ratio) + '%',
                      }}
                    >
                      <i style={{ width: 100 - soft + '%' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="hx-mask-zoom">
              <span className="hx-coverage" title="Average coverage of the mask">
                {tint ? (
                  <>
                    <i style={{ backgroundColor: hexColor(tint) }} />
                    {hexColor(tint)}
                  </>
                ) : ready ? (
                  placement + ' selected'
                ) : (
                  'Reading…'
                )}
              </span>
              <button
                aria-label="Pan photo"
                title="Pan photo"
                aria-pressed={pan}
                disabled={zoom === 1}
                onClick={() => setPan(v => !v)}
              >
                <Hand />
              </button>
              <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => magnify(zoom / 2)}>
                <Minus />
              </button>
              <output>{zoom}×</output>
              <button aria-label="Zoom in" disabled={zoom >= 8} onClick={() => magnify(zoom * 2)}>
                <Plus />
              </button>
              <button aria-label="Fit photo" title="Fit photo" onClick={() => magnify(1)}>
                <Maximize />
              </button>
            </div>
          </div>
          <div className="hx-mask-controls">
            <div className="hx-mask-tabs" role="group" aria-label="Brush tool">
              {(local || mask.subject || subjects) && (
                <button
                  aria-pressed={!pan && subjects}
                  onClick={() => {
                    switchPanel('subject');
                    if (!hasSelection(mask)) change({ start: 'paint' });
                    if (view === 'Input') see('Result');
                  }}
                >
                  Subject
                </button>
              )}
              <button title="Sample color (I)" aria-pressed={!pan && picking} onClick={selectColor}>
                <Pipette />
                Color
              </button>
              <button
                title="Luminosity and gradient masks"
                aria-pressed={!pan && ranges}
                onClick={() => {
                  switchPanel('range');
                  if (!hasSelection(mask)) change({ start: 'paint' });
                  see('Overlay');
                }}
              >
                Range
              </button>
              <button
                title="Paint (B)"
                aria-pressed={!pan && panel === 'brush' && tool === 'paint'}
                onClick={() => select('paint')}
              >
                <Brush />
                Paint
              </button>
              <button
                title="Erase (E)"
                aria-pressed={!pan && panel === 'brush' && tool === 'erase'}
                onClick={() => select('erase')}
              >
                <Eraser />
                Erase
              </button>
            </div>
            {ranges ? (
              <SpatialTools
                pixels={input}
                luma={mask.luma}
                gradient={mask.gradient}
                tune={tuneRange}
              />
            ) : subjects ? (
              <SubjectTools
                shape={mask.subject}
                find={label => void finder.find(label, setSubject, warn)}
                pending={finder.pending}
                cancel={finder.cancel}
                remove={() => setSubject()}
                tune={(feather, continuation) => {
                  if (!mask.subject) return;
                  const next = { ...mask, subject: { ...mask.subject, feather } };
                  if (continuation) change({ adjust: next });
                  else edit(next);
                }}
              />
            ) : picking ? (
              <ColorTools
                range={mask.color}
                replace={replace}
                suggestions={suggestions}
                sample={addColor}
                setReplace={value => {
                  setReplace(value);
                  setPan(false);
                  see('Input');
                }}
                remove={i => {
                  edit(withoutSample(mask, i));
                  setReplace(false);
                }}
                tune={(color, continuation) => {
                  const next = { ...mask, color };
                  if (continuation) change({ adjust: next });
                  else edit(next);
                }}
              />
            ) : (
              <>
                {(
                  [
                    ['Size', size, setSize, 1],
                    ['Softness', soft, setSoft, 0],
                    ['Strength', strength, setStrength, 1],
                  ] as const
                ).map(([label, value, set, min]) => (
                  <label key={label}>
                    {label}
                    <output>{value}%</output>
                    <Range
                      label={'Brush ' + label.toLowerCase()}
                      min={min}
                      max={100}
                      step={1}
                      value={value}
                      text={value + '%'}
                      change={set}
                    />
                  </label>
                ))}
                <div className="hx-edge-row">
                  <button
                    title="Keep new strokes inside connected edges"
                    aria-pressed={!!edge}
                    onClick={() => setEdge(edge ? 0 : 65)}
                  >
                    <ScanLine />
                    Protect edges
                  </button>
                  {edge > 0 && (
                    <>
                      <Range
                        label="Edge protection"
                        min={1}
                        max={100}
                        step={1}
                        value={edge}
                        change={setEdge}
                        text={edge + '%'}
                      />
                      <output>{edge}%</output>
                    </>
                  )}
                </div>
              </>
            )}
            <div className="hx-mask-actions">
              <button
                onClick={() =>
                  hasSelection(mask)
                    ? edit({ ...mask, inverted: !mask.inverted })
                    : select(mask.inverted ? 'paint' : 'erase')
                }
                aria-pressed={mask.inverted}
              >
                <FlipHorizontal2 />
                Invert
              </button>
              <button
                disabled={empty}
                onClick={() => {
                  edit(clearMarks(mask));
                  choose('paint');
                  if (picking) see('Input');
                  setPan(false);
                }}
              >
                <RotateCcw />
                Clear
              </button>
            </div>
            {recipe.layers.some((l, i) => i !== index && hasSelection(l.mask)) && (
              <select
                aria-label="Copy mask from layer"
                value=""
                onChange={e => copyFrom(Number(e.currentTarget.value))}
              >
                <option value="" disabled>
                  Copy mask from…
                </option>
                {recipe.layers.map((l, i) =>
                  i !== index && hasSelection(l.mask) ? (
                    <option key={i} value={i}>
                      {String(i + 1).padStart(2, '0')} / {labelFor(l.effectId)}
                      {l.mask?.motion ? ' + motion' : ''}
                    </option>
                  ) : null
                )}
              </select>
            )}
            <button
              className="hx-mask-animate"
              ref={animateButton}
              disabled={finding || !hasMark || !!live || !!placing || busy || !!error}
              onClick={() => {
                const layers = recipe.layers.slice();
                layers[index] = { ...layer, mask };
                setMotion({ ...recipe, layers });
              }}
            >
              <MoveRight />
              {mask.motion ? 'Edit motion' : 'Animate mask'}
            </button>
            <p className="hx-mask-keys">
              {ranges
                ? 'The range limits subjects and sampled colors. Paint or erase to refine the result.'
                : subjects
                  ? mask.subject && local
                    ? 'Saved shapes stay in place. Use Find again to fit a new photo.'
                    : 'Colors and strokes stay editable when you change a subject.'
                  : picking
                    ? 'Input shows the photo before this effect. Result shows the whole stack.'
                    : 'I picks a color. B paints and E erases. Use [ and ] to resize the brush.'}
            </p>
          </div>
        </div>
        <footer>
          <p role="status" className={error || warning ? 'hx-mask-warn' : ''}>
            {error || warning || (busy ? 'Updating preview…' : maskHint())}
          </p>
          <div>
            {layer.mask && (
              <button className="hx-unmask" onClick={() => apply()}>
                Remove mask
              </button>
            )}
            <button onClick={close}>Cancel</button>
            <button
              className="hx-mask-save"
              disabled={
                finding || !!error || busy || !!live || !!placing || !hasMark || !state.past.length
              }
              onClick={() => apply(mask)}
            >
              Apply mask
            </button>
          </div>
        </footer>
      </dialog>
      {motion && (
        <MaskMotionDialog
          image={image}
          recipe={motion}
          index={index}
          apply={apply}
          close={() => {
            setMotion(undefined);
            requestAnimationFrame(() => animateButton.current?.focus());
          }}
        />
      )}
    </>
  );
}

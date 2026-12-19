import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  exceedsMaskBudget,
  hasSelection,
  MAX_MASK_POINTS,
  MAX_MASK_STROKES,
  maskUsage,
  roundMaskCoordinate,
  type BrushMask,
  type BrushStroke,
} from '@/lib/mask';
import '../../styles/quiet-mask.css';

export type QuietMaskMode = 'whole' | 'subject' | 'backdrop' | 'brush';

export interface QuietBrushState {
  active: boolean;
  tool: 'paint' | 'erase';
  size: 's' | 'm' | 'l';
}

export const BRUSH_SIZE_RADII: Record<QuietBrushState['size'], number> = {
  s: 0.04,
  m: 0.085,
  l: 0.16,
};

const BRUSH_SIZES: readonly { key: QuietBrushState['size']; label: string; aria: string }[] = [
  { key: 's', label: 'S', aria: 'Small brush' },
  { key: 'm', label: 'M', aria: 'Medium brush' },
  { key: 'l', label: 'L', aria: 'Large brush' },
];

const MIN_POINT_STEP = 0.008;
const DEFAULT_STROKE_SOFTNESS = 0.45;

export interface QuietMaskBarProps {
  mask: BrushMask | undefined;
  brush: QuietBrushState;
  extracting?: boolean;
  onSelectWhole: () => void;
  onSelectSubject: (inverted: boolean) => void;
  onChangeBrush: (next: QuietBrushState) => void;
  onChangeMask: (next: BrushMask | undefined) => void;
}

export function resolveQuietMaskMode(
  mask: BrushMask | undefined,
  brush: QuietBrushState
): QuietMaskMode {
  if (brush.active) return 'brush';
  if (!hasSelection(mask)) return 'whole';
  return mask?.inverted ? 'backdrop' : 'subject';
}

export function QuietMaskBar({
  mask,
  brush,
  extracting = false,
  onSelectWhole,
  onSelectSubject,
  onChangeBrush,
  onChangeMask,
}: QuietMaskBarProps) {
  const mode = resolveQuietMaskMode(mask, brush);
  const canModifyMask = hasSelection(mask);

  const handleWhole = () => {
    if (brush.active) onChangeBrush({ ...brush, active: false });
    onSelectWhole();
  };

  const handleSubject = (inverted: boolean) => {
    if (brush.active) onChangeBrush({ ...brush, active: false });
    onSelectSubject(inverted);
  };

  const handleToggleBrush = () => {
    onChangeBrush({ ...brush, active: !brush.active });
  };

  const handleInvert = () => {
    if (!mask || !hasSelection(mask)) return;
    onChangeMask({ ...mask, inverted: !mask.inverted });
  };

  const handleClear = () => {
    onChangeMask(undefined);
  };

  const handleDone = () => {
    onChangeBrush({ ...brush, active: false });
  };

  return (
    <div className="hx-quiet-mask-wrap" role="region" aria-label="Mask controls">
      <div className="hx-quiet-mask-bar" role="group" aria-label="Effect area">
        <button
          type="button"
          className="hx-quiet-mask-btn"
          aria-pressed={mode === 'whole'}
          onClick={handleWhole}
        >
          Whole
        </button>
        <button
          type="button"
          className="hx-quiet-mask-btn"
          aria-pressed={mode === 'subject'}
          aria-busy={extracting || undefined}
          disabled={extracting}
          onClick={() => handleSubject(false)}
        >
          {extracting && <span className="hx-quiet-mask-spinner" aria-hidden="true" />}
          Subject
        </button>
        <button
          type="button"
          className="hx-quiet-mask-btn"
          aria-pressed={mode === 'backdrop'}
          disabled={extracting}
          onClick={() => handleSubject(true)}
        >
          Backdrop
        </button>
        <button
          type="button"
          className="hx-quiet-mask-btn"
          aria-pressed={brush.active}
          onClick={handleToggleBrush}
        >
          Brush
        </button>
      </div>

      {brush.active && (
        <div className="hx-quiet-brush-bar" role="group" aria-label="Brush controls">
          <div className="hx-quiet-mask-group" role="group" aria-label="Brush tool">
            <button
              type="button"
              className="hx-quiet-mask-btn"
              aria-pressed={brush.tool === 'paint'}
              onClick={() => onChangeBrush({ ...brush, tool: 'paint' })}
            >
              Paint
            </button>
            <button
              type="button"
              className="hx-quiet-mask-btn"
              aria-pressed={brush.tool === 'erase'}
              onClick={() => onChangeBrush({ ...brush, tool: 'erase' })}
            >
              Erase
            </button>
          </div>

          <span className="hx-quiet-mask-sep" aria-hidden="true" />

          <div className="hx-quiet-mask-group" role="group" aria-label="Brush size">
            {BRUSH_SIZES.map(({ key, label, aria }) => (
              <button
                key={key}
                type="button"
                className="hx-quiet-mask-btn hx-quiet-mask-btn--size"
                aria-label={aria}
                aria-pressed={brush.size === key}
                onClick={() => onChangeBrush({ ...brush, size: key })}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="hx-quiet-mask-sep" aria-hidden="true" />

          <button
            type="button"
            className="hx-quiet-mask-btn"
            disabled={!canModifyMask}
            onClick={handleInvert}
          >
            Invert
          </button>
          <button
            type="button"
            className="hx-quiet-mask-btn"
            disabled={!canModifyMask && !mask}
            onClick={handleClear}
          >
            Clear
          </button>
          <button
            type="button"
            className="hx-quiet-mask-btn hx-quiet-mask-btn--done"
            onClick={handleDone}
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}

export interface QuietBrushOverlayProps {
  brush: QuietBrushState;
  mask: BrushMask | undefined;
  /** Other layers' masks in the same recipe so brushing enforces the shared recipe budget. */
  otherLayers?: readonly { mask?: BrushMask }[];
  onBeginStroke: () => void;
  onEndStroke?: () => void;
  onChangeMask: (next: BrushMask) => void;
}

function clamp01(v: number): number {
  if (!(v > 0)) return 0;
  return v >= 1 ? 1 : v;
}

function recipeMaskUsage(mask: BrushMask, otherLayers?: readonly { mask?: BrushMask }[]) {
  return maskUsage([...(otherLayers ?? []), { mask }]);
}

function canAppendPoint(mask: BrushMask, otherLayers?: readonly { mask?: BrushMask }[]): boolean {
  const usage = recipeMaskUsage(mask, otherLayers);
  if (usage.points >= MAX_MASK_POINTS) return false;
  if (usage.subjectBytes && exceedsMaskBudget({ ...usage, points: usage.points + 1 })) {
    return false;
  }
  return true;
}

export function QuietBrushOverlay({
  brush,
  mask,
  otherLayers,
  onBeginStroke,
  onEndStroke,
  onChangeMask,
}: QuietBrushOverlayProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<number | null>(null);
  const activeMaskRef = useRef<BrushMask | null>(null);
  const lastPointRef = useRef<[number, number] | null>(null);
  const onEndStrokeRef = useRef(onEndStroke);
  const [cursorVisible, setCursorVisible] = useState(false);
  const [pointerType, setPointerType] = useState<string>('mouse');

  useEffect(() => {
    onEndStrokeRef.current = onEndStroke;
  }, [onEndStroke]);

  const radiusFraction = BRUSH_SIZE_RADII[brush.size];

  const updateCursorVisual = useCallback(
    (clientX: number, clientY: number) => {
      const el = overlayRef.current;
      const ring = cursorRef.current;
      if (!el || !ring) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const rPx = Math.max(4, radiusFraction * Math.min(rect.width, rect.height));
      const dPx = rPx * 2;
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      ring.style.width = `${dPx}px`;
      ring.style.height = `${dPx}px`;
      ring.style.transform = `translate3d(${lx - rPx}px, ${ly - rPx}px, 0)`;
    },
    [radiusFraction]
  );

  const endStroke = useCallback((pointerId?: number) => {
    if (activePointerRef.current === null) return;
    if (pointerId !== undefined && activePointerRef.current !== pointerId) return;
    const id = activePointerRef.current;
    activePointerRef.current = null;
    activeMaskRef.current = null;
    lastPointRef.current = null;
    const el = overlayRef.current;
    if (el && typeof el.releasePointerCapture === 'function') {
      try {
        if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id);
      } catch {
        // Ignore capture release errors on detached pointers
      }
    }
    onEndStrokeRef.current?.();
  }, []);

  useEffect(() => {
    if (!brush.active && activePointerRef.current !== null) {
      endStroke();
    }
  }, [brush.active, endStroke]);

  useEffect(() => {
    return () => {
      if (activePointerRef.current !== null) {
        activePointerRef.current = null;
        activeMaskRef.current = null;
        lastPointRef.current = null;
        onEndStrokeRef.current?.();
      }
    };
  }, []);

  const toNormalized = (clientX: number, clientY: number): [number, number] | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = roundMaskCoordinate(clamp01((clientX - rect.left) / rect.width));
    const ny = roundMaskCoordinate(clamp01((clientY - rect.top) / rect.height));
    return [nx, ny];
  };

  if (!brush.active) return null;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointerRef.current !== null) return;
    e.preventDefault();
    setPointerType(e.pointerType || 'mouse');
    updateCursorVisual(e.clientX, e.clientY);
    setCursorVisible(true);

    const point = toNormalized(e.clientX, e.clientY);
    if (!point) return;

    const baseMask: BrushMask = mask ?? { inverted: false, strokes: [] };
    const totalUsage = recipeMaskUsage(baseMask, otherLayers);
    if (totalUsage.strokes >= MAX_MASK_STROKES || !canAppendPoint(baseMask, otherLayers)) return;

    const el = overlayRef.current;
    if (el && typeof el.setPointerCapture === 'function') {
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore environments without pointer capture support (e.g. jsdom)
      }
    }

    onBeginStroke();

    // Respect inverted masks so "Paint" always adds effect visibly and "Erase" removes it
    const strokeMode: BrushStroke['mode'] = baseMask.inverted
      ? brush.tool === 'paint'
        ? 'erase'
        : 'paint'
      : brush.tool;

    const stroke: BrushStroke = {
      mode: strokeMode,
      radius: radiusFraction,
      softness: DEFAULT_STROKE_SOFTNESS,
      opacity: 1,
      points: [point],
    };

    const nextMask: BrushMask = {
      ...baseMask,
      strokes: [...baseMask.strokes, stroke],
    };

    activePointerRef.current = e.pointerId;
    activeMaskRef.current = nextMask;
    lastPointRef.current = point;
    onChangeMask(nextMask);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    setPointerType(e.pointerType || 'mouse');
    updateCursorVisual(e.clientX, e.clientY);
    if (!cursorVisible) setCursorVisible(true);

    if (activePointerRef.current !== e.pointerId) return;
    const current = activeMaskRef.current;
    const last = lastPointRef.current;
    if (!current || !last) return;

    const point = toNormalized(e.clientX, e.clientY);
    if (!point) return;

    const dist = Math.hypot(point[0] - last[0], point[1] - last[1]);
    if (dist < MIN_POINT_STEP) return;
    if (!canAppendPoint(current, otherLayers)) return;

    const lastIdx = current.strokes.length - 1;
    const prevStroke = current.strokes[lastIdx];
    const updatedStroke: BrushStroke = {
      ...prevStroke,
      points: [...prevStroke.points, point],
    };
    const strokes = current.strokes.slice();
    strokes[lastIdx] = updatedStroke;
    const nextMask: BrushMask = { ...current, strokes };

    activeMaskRef.current = nextMask;
    lastPointRef.current = point;
    onChangeMask(nextMask);
  };

  return (
    <div
      ref={overlayRef}
      className="hx-quiet-brush-overlay"
      role="presentation"
      aria-label="Mask brush canvas"
      data-pointer-type={pointerType}
      data-cursor-visible={cursorVisible ? 'true' : 'false'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={e => endStroke(e.pointerId)}
      onPointerCancel={e => endStroke(e.pointerId)}
      onLostPointerCapture={e => endStroke(e.pointerId)}
      onPointerLeave={() => {
        if (activePointerRef.current === null) setCursorVisible(false);
      }}
    >
      <div
        ref={cursorRef}
        className="hx-quiet-brush-cursor"
        data-tool={brush.tool}
        aria-hidden="true"
      />
    </div>
  );
}

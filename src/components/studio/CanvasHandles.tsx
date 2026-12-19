import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { X } from 'lucide-react';
import { finite } from '@/lib/effects/color-space';

const HANDLE_EFFECTS = new Set(['blindDeboss', 'thinFilm', 'refractiveGlass', 'engraving']);
const TEXT_EFFECTS = new Set(['kineticType', 'asciiArt']);

const TEXT_PLACEHOLDERS: Record<string, string> = {
  kineticType: 'Type phrase for Kinetic Type…',
  asciiArt: 'Type phrase for ASCII Art…',
};

export function supportsCanvasHandle(effectId?: string): boolean {
  return typeof effectId === 'string' && HANDLE_EFFECTS.has(effectId);
}

export function supportsCustomText(effectId?: string): boolean {
  return typeof effectId === 'string' && TEXT_EFFECTS.has(effectId);
}

export interface CanvasHandlesLayer {
  effectId: string;
  settings: Record<string, number>;
  visible: boolean;
  animation?: unknown;
  text?: string;
}

export interface CanvasHandlesProps {
  layer: CanvasHandlesLayer | undefined;
  onUpdateSettings: (patch: Record<string, number>) => void;
  onBeginDrag: () => void;
}

export interface CustomTextBarProps {
  value: string;
  effectId: string;
  onChange: (text: string) => void;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrap360(deg: number): number {
  const m = Math.round(deg) % 360;
  return m < 0 ? m + 360 : m;
}

function foldAxisAngle(deg: number): number {
  let a = deg;
  while (a > 90) a -= 180;
  while (a < -90) a += 180;
  return clamp(Math.round(a), -90, 90);
}

function stepRound(v: number, step: number): number {
  return Math.round(v / step) * step;
}

function pointerVector(
  container: HTMLElement | null,
  fallbackSize: { width: number; height: number },
  clientX: number,
  clientY: number
): { dx: number; dy: number; dist: number; angleDeg: number } {
  const rect = container?.getBoundingClientRect();
  const w = rect && rect.width > 0 ? rect.width : fallbackSize.width;
  const h = rect && rect.height > 0 ? rect.height : fallbackSize.height;
  const cx = rect ? rect.left + w / 2 : w / 2;
  const cy = rect ? rect.top + h / 2 : h / 2;
  const maxR = Math.max(24, Math.min(w, h) * 0.44);
  const dx = (clientX - cx) / maxR;
  const dy = (clientY - cy) / maxR;
  const dist = Math.hypot(dx, dy);
  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { dx, dy, dist, angleDeg };
}

export function CanvasHandles({ layer, onUpdateSettings, onBeginDrag }: CanvasHandlesProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const readoutId = useId();
  const [dragging, setDragging] = useState(false);
  const [size, setSize] = useState({ width: 300, height: 300 });

  const effectId = layer?.effectId ?? '';
  const settings = layer?.settings ?? {};
  const active = Boolean(
    layer && layer.visible && !layer.animation && supportsCanvasHandle(effectId)
  );

  useEffect(() => {
    if (!active) return;
    const el = overlayRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize(prev =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height }
        );
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);

  const applyPointer = useCallback(
    (clientX: number, clientY: number) => {
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
      const { dist, angleDeg } = pointerVector(overlayRef.current, size, clientX, clientY);
      const clampedDist = clamp(dist, 0, 1);

      if (effectId === 'blindDeboss') {
        const lightAngle = wrap360(angleDeg);
        const elevation = clamp(Math.round(85 - clampedDist * 75), 10, 85);
        onUpdateSettings({ lightAngle, elevation });
        return;
      }

      if (effectId === 'thinFilm') {
        const shifted = (((angleDeg + 90) % 360) + 360) % 360;
        const thickness = clamp(stepRound(100 + (shifted / 360) * 800, 5), 100, 900);
        const relief = clamp(Math.round(clampedDist * 100), 0, 100);
        onUpdateSettings({ thickness, relief });
        return;
      }

      if (effectId === 'refractiveGlass') {
        const angle = foldAxisAngle(angleDeg);
        const normSpan = clamp((dist - 0.12) / 0.88, 0, 1);
        const pitch = clamp(Math.round(6 + normSpan * 74), 6, 80);
        onUpdateSettings({ angle, pitch });
        return;
      }

      if (effectId === 'engraving') {
        const angle = foldAxisAngle(angleDeg);
        const normSpan = clamp((dist - 0.12) / 0.88, 0, 1);
        const density = clamp(Math.round(20 + normSpan * 140), 20, 160);
        onUpdateSettings({ angle, density });
      }
    },
    [effectId, onUpdateSettings, size]
  );

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      draggingRef.current = true;
      setDragging(true);
      onBeginDrag();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic pointer events in jsdom may not register a pointerId.
      }
      applyPointer(e.clientX, e.clientY);
    },
    [applyPointer, onBeginDrag]
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (!draggingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      applyPointer(e.clientX, e.clientY);
    },
    [applyPointer]
  );

  const endDrag = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore release errors for synthetic pointer events.
    }
  }, []);

  if (!active || !layer) {
    return null;
  }

  const cx = size.width / 2;
  const cy = size.height / 2;
  const maxR = Math.max(24, Math.min(size.width, size.height) * 0.44);

  let knobX = cx;
  let knobY = cy;
  let lineAngleDeg = 0;
  let radiusPx = maxR * 0.5;
  let readout = '';
  let ariaLabel = '';
  let handleVariant: 'light' | 'film' | 'vector' = 'vector';

  if (effectId === 'blindDeboss') {
    handleVariant = 'light';
    const lightAngle = wrap360(finite(settings.lightAngle, 38));
    const elevation = clamp(Math.round(finite(settings.elevation, 42)), 10, 85);
    const normR = clamp((85 - elevation) / 75, 0, 1);
    radiusPx = maxR * normR;
    const rad = (lightAngle * Math.PI) / 180;
    knobX = cx + Math.cos(rad) * radiusPx;
    knobY = cy + Math.sin(rad) * radiusPx;
    lineAngleDeg = lightAngle;
    readout = `Light ${lightAngle}° · ${elevation}°`;
    ariaLabel = 'Raking light handle';
  } else if (effectId === 'thinFilm') {
    handleVariant = 'film';
    const thickness = clamp(stepRound(finite(settings.thickness, 380), 5), 100, 900);
    const relief = clamp(Math.round(finite(settings.relief, 55)), 0, 100);
    const deg = ((thickness - 100) / 800) * 360 - 90;
    const normR = clamp(relief / 100, 0, 1);
    radiusPx = maxR * normR;
    const rad = (deg * Math.PI) / 180;
    knobX = cx + Math.cos(rad) * radiusPx;
    knobY = cy + Math.sin(rad) * radiusPx;
    lineAngleDeg = deg;
    readout = `${thickness} nm · ${relief}%`;
    ariaLabel = 'Thin-film interference handle';
  } else if (effectId === 'refractiveGlass') {
    handleVariant = 'vector';
    const angle = foldAxisAngle(finite(settings.angle, 0));
    const pitch = clamp(Math.round(finite(settings.pitch, 24)), 6, 80);
    const normR = clamp((pitch - 6) / 74, 0, 1);
    radiusPx = maxR * (0.12 + normR * 0.88);
    const rad = (angle * Math.PI) / 180;
    knobX = cx + Math.cos(rad) * radiusPx;
    knobY = cy + Math.sin(rad) * radiusPx;
    lineAngleDeg = angle;
    readout = `${angle}° · Pitch ${pitch}`;
    ariaLabel = 'Glass orientation and pitch handle';
  } else if (effectId === 'engraving') {
    handleVariant = 'vector';
    const angle = foldAxisAngle(finite(settings.angle, 22));
    const density = clamp(Math.round(finite(settings.density, 72)), 20, 160);
    const normR = clamp((density - 20) / 140, 0, 1);
    radiusPx = maxR * (0.12 + normR * 0.88);
    const rad = (angle * Math.PI) / 180;
    knobX = cx + Math.cos(rad) * radiusPx;
    knobY = cy + Math.sin(rad) * radiusPx;
    lineAngleDeg = angle;
    readout = `${angle}° · ${density} lpi`;
    ariaLabel = 'Engraving angle and density handle';
  }

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const isArrow =
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown';
    if (!isArrow) return;
    e.preventDefault();
    e.stopPropagation();

    const fast = e.shiftKey;
    if (effectId === 'blindDeboss') {
      const lightAngle = wrap360(finite(settings.lightAngle, 38));
      const elevation = clamp(Math.round(finite(settings.elevation, 42)), 10, 85);
      const aStep = fast ? 15 : 5;
      const eStep = fast ? 10 : 5;
      if (e.key === 'ArrowRight') onUpdateSettings({ lightAngle: wrap360(lightAngle + aStep) });
      if (e.key === 'ArrowLeft') onUpdateSettings({ lightAngle: wrap360(lightAngle - aStep) });
      if (e.key === 'ArrowUp') onUpdateSettings({ elevation: clamp(elevation + eStep, 10, 85) });
      if (e.key === 'ArrowDown') onUpdateSettings({ elevation: clamp(elevation - eStep, 10, 85) });
      return;
    }

    if (effectId === 'thinFilm') {
      const thickness = clamp(stepRound(finite(settings.thickness, 380), 5), 100, 900);
      const relief = clamp(Math.round(finite(settings.relief, 55)), 0, 100);
      const tStep = fast ? 50 : 15;
      const rStep = fast ? 10 : 5;
      if (e.key === 'ArrowRight')
        onUpdateSettings({ thickness: clamp(thickness + tStep, 100, 900) });
      if (e.key === 'ArrowLeft')
        onUpdateSettings({ thickness: clamp(thickness - tStep, 100, 900) });
      if (e.key === 'ArrowUp') onUpdateSettings({ relief: clamp(relief + rStep, 0, 100) });
      if (e.key === 'ArrowDown') onUpdateSettings({ relief: clamp(relief - rStep, 0, 100) });
      return;
    }

    if (effectId === 'refractiveGlass') {
      const angle = foldAxisAngle(finite(settings.angle, 0));
      const pitch = clamp(Math.round(finite(settings.pitch, 24)), 6, 80);
      const aStep = fast ? 15 : 5;
      const pStep = fast ? 10 : 4;
      if (e.key === 'ArrowRight') onUpdateSettings({ angle: clamp(angle + aStep, -90, 90) });
      if (e.key === 'ArrowLeft') onUpdateSettings({ angle: clamp(angle - aStep, -90, 90) });
      if (e.key === 'ArrowUp') onUpdateSettings({ pitch: clamp(pitch + pStep, 6, 80) });
      if (e.key === 'ArrowDown') onUpdateSettings({ pitch: clamp(pitch - pStep, 6, 80) });
      return;
    }

    if (effectId === 'engraving') {
      const angle = foldAxisAngle(finite(settings.angle, 22));
      const density = clamp(Math.round(finite(settings.density, 72)), 20, 160);
      const aStep = fast ? 15 : 5;
      const dStep = fast ? 20 : 8;
      if (e.key === 'ArrowRight') onUpdateSettings({ angle: clamp(angle + aStep, -90, 90) });
      if (e.key === 'ArrowLeft') onUpdateSettings({ angle: clamp(angle - aStep, -90, 90) });
      if (e.key === 'ArrowUp') onUpdateSettings({ density: clamp(density + dStep, 20, 160) });
      if (e.key === 'ArrowDown') onUpdateSettings({ density: clamp(density - dStep, 20, 160) });
    }
  };

  return (
    <div
      ref={overlayRef}
      className="hx-canvas-handles"
      data-effect={effectId}
      data-dragging={dragging || undefined}
    >
      {/* Center pivot anchor */}
      <span
        className="hx-handle-pivot"
        aria-hidden="true"
        style={{ left: `${cx}px`, top: `${cy}px` }}
      />

      {/* Hairline ray or full orientation axis */}
      <span
        className={`hx-handle-ray hx-handle-ray--${handleVariant}`}
        aria-hidden="true"
        style={{
          left: `${cx}px`,
          top: `${cy}px`,
          width: handleVariant === 'vector' ? `${radiusPx * 2}px` : `${radiusPx}px`,
          transform:
            handleVariant === 'vector'
              ? `translate3d(-50%, -50%, 0) rotate(${lineAngleDeg}deg)`
              : `translate3d(0, -50%, 0) rotate(${lineAngleDeg}deg)`,
        }}
      />

      {/* Tactile draggable physics knob */}
      <button
        type="button"
        className={`hx-handle-knob hx-handle-knob--${handleVariant}`}
        style={{ left: `${knobX}px`, top: `${knobY}px` }}
        aria-label={ariaLabel}
        aria-roledescription="draggable physics handle"
        aria-describedby={readoutId}
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onKeyDown={onKeyDown}
      >
        <span className="hx-handle-core" aria-hidden="true" />
        <span id={readoutId} className="hx-handle-readout" role="status" aria-live="polite">
          {readout}
        </span>
      </button>
    </div>
  );
}

export function CustomTextBar({ value, effectId, onChange }: CustomTextBarProps) {
  if (!supportsCustomText(effectId)) return null;

  const placeholder = TEXT_PLACEHOLDERS[effectId] ?? 'Type custom text…';
  const label =
    effectId === 'asciiArt' ? 'Custom text for ASCII Art' : 'Custom text for Kinetic Type';

  return (
    <div className="q-text-bar" role="region" aria-label={label}>
      <input
        type="text"
        className="q-text-input"
        value={value}
        maxLength={48}
        placeholder={placeholder}
        aria-label={label}
        onChange={e => onChange(e.target.value)}
      />
      {value.length > 0 && (
        <button
          type="button"
          className="q-text-clear"
          aria-label="Clear custom text"
          onClick={() => onChange('')}
        >
          <X size={13} strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
}

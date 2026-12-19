import { useEffect, useMemo, useRef, useState } from 'react';
import { Shuffle, X } from 'lucide-react';
import type { BlendMode, Tone } from '@/lib/effects/blend';
import { mulberry32 } from '@/lib/effects/color-space';
import { renderStackInto } from '@/lib/effects/renderStack';
import { PrefixRenderCache } from '@/lib/performance/LayerPipeline';
import { GpuStage, type GpuLayerSpec, type GpuThumbPreset } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuShaderLibrary';
import { raster } from './surface';

export interface DirectionPreset {
  id: string;
  title: string;
  subtitle: string;
  category: 'print' | 'optics' | 'vector';
  layers: Array<{
    effectId: string;
    settings: Record<string, number>;
    opacity?: number;
    blend?: BlendMode;
    tone?: Tone;
  }>;
  mix?: number;
}

export interface DirectionsWallProps {
  open: boolean;
  image: HTMLImageElement | null;
  onPick: (preset: DirectionPreset) => void;
  onClose: () => void;
}

type CategoryFilter = 'all' | 'print' | 'optics' | 'vector';

const CATEGORIES: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All 16' },
  { id: 'print', label: 'Print & Ink' },
  { id: 'optics', label: 'Optics & Foil' },
  { id: 'vector', label: 'Plotter & Vector' },
];

export const CURATED_DIRECTIONS: readonly DirectionPreset[] = [
  // Print & Ink (6)
  {
    id: 'zine-riso-cmy',
    title: 'Zine Riso CMY',
    subtitle: '3-drum soy overprint',
    category: 'print',
    layers: [{ effectId: 'risoPrint', settings: { palette: 4, screen: 0, dotSize: 5 } }],
  },
  {
    id: 'coral-turing',
    title: 'Coral Turing',
    subtitle: 'Vermilion reaction-diffusion',
    category: 'print',
    layers: [
      {
        effectId: 'turingPrint',
        settings: { style: 0, palette: 2, scale: 2, iterations: 90, influence: 74, seed: 42 },
      },
    ],
  },
  {
    id: 'prussian-cyanotype',
    title: 'Prussian Cyanotype',
    subtitle: 'UV contact rag print',
    category: 'print',
    layers: [
      {
        effectId: 'altDarkroom',
        settings: { process: 0, exposure: 0, contrast: 1.25, border: 40, grain: 32, seed: 17 },
      },
    ],
  },
  {
    id: 'banknote-copperplate',
    title: 'Banknote Copperplate',
    subtitle: 'Engraved currency waves',
    category: 'print',
    layers: [
      {
        effectId: 'engraving',
        settings: { mode: 1, palette: 0, density: 84, angle: 22, contrast: 1.3, paperGrain: 24 },
      },
    ],
  },
  {
    id: 'linear-atkinson',
    title: 'Linear Atkinson',
    subtitle: 'Crisp monochrome error diffusion',
    category: 'print',
    layers: [
      {
        effectId: 'advancedDithering',
        settings: { algorithm: 1, palette: 0, pixelSize: 2, threshold: 0.5, contrast: 1.15 },
      },
    ],
  },
  {
    id: 'gum-bichromate',
    title: 'Gum Bichromate',
    subtitle: 'Layered ochre & indigo wash',
    category: 'print',
    layers: [
      {
        effectId: 'altDarkroom',
        settings: { process: 2, exposure: 4, contrast: 1.18, border: 48, grain: 38, seed: 73 },
      },
    ],
  },

  // Optics & Foil (6)
  {
    id: 'reeded-daylight',
    title: 'Reeded Daylight',
    subtitle: 'Architectural fluted refraction',
    category: 'optics',
    layers: [
      {
        effectId: 'refractiveGlass',
        settings: { mode: 0, pitch: 26, refraction: 58, dispersion: 45, angle: 0, frost: 10 },
      },
    ],
  },
  {
    id: 'gold-letterpress',
    title: 'Gold Letterpress',
    subtitle: 'Raking foil studio relief',
    category: 'optics',
    layers: [
      {
        effectId: 'blindDeboss',
        settings: {
          material: 1,
          depth: 72,
          lightAngle: 38,
          elevation: 38,
          detail: 65,
          paperTooth: 36,
        },
      },
    ],
  },
  {
    id: 'oil-slick-chrome',
    title: 'Oil Slick Chrome',
    subtitle: '380 nm Airy interference',
    category: 'optics',
    layers: [
      {
        effectId: 'thinFilm',
        settings: {
          mode: 0,
          thickness: 380,
          relief: 62,
          iridescence: 86,
          metallic: 68,
          opacity: 1,
        },
      },
    ],
  },
  {
    id: 'silver-relief',
    title: 'Silver Relief',
    subtitle: 'Pressed cool metallic stamp',
    category: 'optics',
    layers: [
      {
        effectId: 'blindDeboss',
        settings: {
          material: 2,
          depth: 68,
          lightAngle: 142,
          elevation: 34,
          detail: 62,
          paperTooth: 28,
        },
      },
    ],
  },
  {
    id: 'prism-block',
    title: 'Prism Block',
    subtitle: 'Spectral glass dispersion',
    category: 'optics',
    layers: [
      {
        effectId: 'refractiveGlass',
        settings: { mode: 3, pitch: 20, refraction: 68, dispersion: 64, angle: 12, frost: 8 },
      },
    ],
  },
  {
    id: 'dct-brutalist',
    title: 'DCT Brutalist',
    subtitle: 'Quantized frequency sculpture',
    category: 'optics',
    layers: [
      {
        effectId: 'dctSculptor',
        settings: { mode: 1, strength: 74, freqCutoff: 4, chromaCrush: 58, ringing: 42 },
      },
    ],
  },

  // Plotter & Vector (4)
  {
    id: 'contour-plotter',
    title: 'Contour Plotter',
    subtitle: 'Technical ink streamlines',
    category: 'vector',
    layers: [
      {
        effectId: 'plotterFlow',
        settings: { mode: 0, palette: 0, density: 68, lineWeight: 1.2, smoothness: 70, seed: 42 },
      },
    ],
  },
  {
    id: 'hedcut-stipple',
    title: 'Hedcut Stipple',
    subtitle: 'Centroidal India ink dots',
    category: 'vector',
    layers: [
      {
        effectId: 'stippleField',
        settings: { mode: 0, palette: 0, dotCount: 5500, dotSize: 1.5, relaxation: 3, seed: 42 },
      },
    ],
  },
  {
    id: 'swiss-truchet',
    title: 'Swiss Truchet',
    subtitle: 'Connected poster geometry',
    category: 'vector',
    layers: [
      {
        effectId: 'kineticType',
        settings: { mode: 1, palette: 1, cellSize: 16, stroke: 56, contrast: 1.25, seed: 42 },
      },
    ],
  },
  {
    id: 'op-art-wave',
    title: 'Op-Art Wave',
    subtitle: 'Optical moiré line screen',
    category: 'vector',
    layers: [
      {
        effectId: 'threadLoom',
        settings: { mode: 2, palette: 0, threads: 900, weight: 46 },
      },
    ],
  },
];

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function buildShuffledDirections(shuffleSeed: number): readonly DirectionPreset[] {
  if (shuffleSeed === 0) return CURATED_DIRECTIONS;
  const rng = mulberry32(0x517cc1b7 ^ Math.imul(shuffleSeed, 0x9e3779b9));

  return CURATED_DIRECTIONS.map(preset => {
    const base = preset.layers[0];
    if (!base) return preset;
    const settings = { ...base.settings };
    let subtitle = preset.subtitle;

    switch (base.effectId) {
      case 'risoPrint': {
        const pal = randInt(rng, 0, 5);
        const screen = randInt(rng, 0, 2);
        const dotSize = randInt(rng, 3, 9);
        settings.palette = pal;
        settings.screen = screen;
        settings.dotSize = dotSize;
        subtitle = `Remix · Screen ${screen + 1} · Dot ${dotSize}`;
        break;
      }
      case 'turingPrint': {
        settings.style = randInt(rng, 0, 4);
        settings.palette = randInt(rng, 0, 5);
        settings.seed = randInt(rng, 1, 999);
        subtitle = `Remix · Seed ${settings.seed}`;
        break;
      }
      case 'altDarkroom': {
        settings.process = randInt(rng, 0, 4);
        settings.exposure = randInt(rng, -18, 18);
        settings.border = randInt(rng, 18, 64);
        settings.seed = randInt(rng, 1, 999);
        subtitle = `Remix · Exposure ${settings.exposure > 0 ? '+' : ''}${settings.exposure}`;
        break;
      }
      case 'engraving': {
        settings.mode = randInt(rng, 0, 2);
        settings.palette = randInt(rng, 0, 3);
        settings.angle = randInt(rng, -70, 70);
        settings.density = randInt(rng, 48, 120);
        subtitle = `Remix · ${settings.angle}° · ${settings.density} lpi`;
        break;
      }
      case 'advancedDithering': {
        const algos = [1, 2, 5, 6];
        settings.algorithm = algos[randInt(rng, 0, algos.length - 1)];
        settings.palette = [0, 4, 8, 9, 10, 11][randInt(rng, 0, 5)];
        settings.pixelSize = randInt(rng, 1, 4);
        subtitle = `Remix · Grid ${settings.pixelSize}px`;
        break;
      }
      case 'refractiveGlass': {
        settings.mode = randInt(rng, 0, 4);
        settings.pitch = randInt(rng, 12, 48);
        settings.angle = randInt(rng, -60, 60);
        settings.dispersion = randInt(rng, 20, 82);
        subtitle = `Remix · ${settings.angle}° · Pitch ${settings.pitch}`;
        break;
      }
      case 'blindDeboss': {
        settings.material = randInt(rng, 0, 4);
        settings.lightAngle = randInt(rng, 0, 355);
        settings.elevation = randInt(rng, 18, 62);
        settings.depth = randInt(rng, 48, 88);
        subtitle = `Remix · Light ${settings.lightAngle}° · ${settings.elevation}°`;
        break;
      }
      case 'thinFilm': {
        settings.mode = randInt(rng, 0, 4);
        settings.thickness = randInt(rng, 22, 168) * 5;
        settings.relief = randInt(rng, 32, 85);
        subtitle = `Remix · ${settings.thickness} nm · ${settings.relief}%`;
        break;
      }
      case 'dctSculptor': {
        settings.mode = randInt(rng, 0, 4);
        settings.strength = randInt(rng, 45, 92);
        settings.freqCutoff = randInt(rng, 2, 10);
        subtitle = `Remix · Cutoff ${settings.freqCutoff}`;
        break;
      }
      case 'plotterFlow': {
        settings.mode = randInt(rng, 0, 3);
        settings.palette = randInt(rng, 0, 4);
        settings.seed = randInt(rng, 1, 999);
        subtitle = `Remix · Seed ${settings.seed}`;
        break;
      }
      case 'stippleField': {
        settings.mode = randInt(rng, 0, 3);
        settings.palette = randInt(rng, 0, 4);
        settings.seed = randInt(rng, 1, 999);
        subtitle = `Remix · Seed ${settings.seed}`;
        break;
      }
      case 'kineticType': {
        settings.mode = randInt(rng, 0, 4);
        settings.palette = randInt(rng, 0, 5);
        settings.seed = randInt(rng, 1, 999);
        subtitle = `Remix · Seed ${settings.seed}`;
        break;
      }
      case 'threadLoom': {
        settings.mode = randInt(rng, 2, 3);
        settings.palette = randInt(rng, 0, 4);
        settings.threads = randInt(rng, 520, 1400);
        subtitle = `Remix · ${settings.threads} threads`;
        break;
      }
      default:
        break;
    }

    return {
      ...preset,
      id: `${preset.id}-s${shuffleSeed}`,
      subtitle,
      layers: [{ ...base, settings }, ...preset.layers.slice(1)],
    };
  });
}

function isGpuPreset(preset: DirectionPreset): boolean {
  return preset.layers.every(l => isGpuShaderEffect(l.effectId, l.settings));
}

function toGpuSpecs(preset: DirectionPreset): GpuLayerSpec[] {
  return preset.layers.map((l, idx) => ({
    sig: `${preset.id}:${idx}:${l.effectId}:${JSON.stringify(l.settings)}`,
    effectId: l.effectId,
    settings: l.settings,
    visible: true,
    opacity: l.opacity ?? 1,
    blend: l.blend ?? 'normal',
    tone: l.tone ?? 'all',
  }));
}

function drawImageData(canvas: HTMLCanvasElement, frame: ImageData) {
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.putImageData(frame, 0, 0);
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function DirectionsWall({ open, image, onPick, onClose }: DirectionsWallProps) {
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [rendering, setRendering] = useState(false);
  const canvasMapRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const thumbCacheRef = useRef<Map<string, ImageData>>(new Map());
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const directions = useMemo(() => buildShuffledDirections(shuffleSeed), [shuffleSeed]);

  const visibleDirections = useMemo(
    () => (category === 'all' ? directions : directions.filter(d => d.category === category)),
    [category, directions]
  );

  // Move focus into dialog on open, restore focus on close, trap Tab, and block background shortcuts.
  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();

    const dialog = dialogRef.current;
    const onCaptureKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialog) {
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        e.stopPropagation();
      }
    };

    // Stop global editor shortcuts (⌘Z, ⌘Y, single-key hotkeys) from bubbling behind the modal
    // while allowing native Enter/Space button activation to reach the focused target first.
    const onBubbleKey = (e: KeyboardEvent) => {
      e.stopPropagation();
    };

    window.addEventListener('keydown', onCaptureKey, true);
    dialog?.addEventListener('keydown', onBubbleKey);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      dialog?.removeEventListener('keydown', onBubbleKey);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, onClose]);

  // Paint cached frames immediately when switching categories
  useEffect(() => {
    if (!open) return;
    for (const preset of visibleDirections) {
      const cached = thumbCacheRef.current.get(preset.id);
      const canvas = canvasMapRef.current.get(preset.id);
      if (cached && canvas) drawImageData(canvas, cached);
    }
  }, [open, visibleDirections]);

  // Render all 16 thumbnails via GPU fast-path + async CPU fallback
  useEffect(() => {
    if (!open || !image) return;
    if (!image.naturalWidth || !image.naturalHeight) return;

    let cancelled = false;
    let stage: GpuStage | null = null;
    const cpuCache = new PrefixRenderCache(4);
    const closureCache = new Map();
    const t0 = nowMs();

    const run = async () => {
      let source: ImageData;
      try {
        source = raster(image, 280);
      } catch {
        // Canvas 2D unavailable (e.g. unmocked test DOM).
        return;
      }

      thumbCacheRef.current.clear();
      setRendering(true);
      setElapsedMs(null);

      const fallbackToCpu: DirectionPreset[] = [];

      if (typeof document !== 'undefined') {
        try {
          const glCanvas = document.createElement('canvas');
          glCanvas.width = source.width;
          glCanvas.height = source.height;
          stage = new GpuStage(glCanvas);

          const batchPresets: GpuThumbPreset[] = directions.map(p => ({
            id: p.id,
            layers: toGpuSpecs(p),
            mix: p.mix ?? 1,
          }));

          const batchOut = await stage.renderThumbBatch(source, batchPresets);
          if (cancelled) return;
          if (batchOut && batchOut.length === directions.length) {
            for (let i = 0; i < directions.length; i++) {
              if (cancelled) return;
              const entry = batchOut[i];
              const preset = directions[i];
              if (entry?.image) {
                thumbCacheRef.current.set(preset.id, entry.image);
                const target = canvasMapRef.current.get(preset.id);
                if (target) drawImageData(target, entry.image);
              } else {
                fallbackToCpu.push(preset);
              }
            }
          } else {
            // Fallback to single-stage renderStack loop if batch path returned null.
            const gpuPresets = directions.filter(isGpuPreset);
            const cpuPresets = directions.filter(p => !isGpuPreset(p));
            fallbackToCpu.push(...cpuPresets);
            if (gpuPresets.length > 0 && stage.setSource(source)) {
              for (const preset of gpuPresets) {
                if (cancelled) return;
                const result = await stage.renderStack(toGpuSpecs(preset), {
                  mix: preset.mix ?? 1,
                });
                const frame = result ? stage.readPixels() : null;
                if (frame) {
                  thumbCacheRef.current.set(preset.id, frame);
                  const target = canvasMapRef.current.get(preset.id);
                  if (target) drawImageData(target, frame);
                } else {
                  fallbackToCpu.push(preset);
                }
              }
            } else {
              fallbackToCpu.push(...gpuPresets);
            }
          }
        } catch {
          fallbackToCpu.push(...directions);
        } finally {
          stage?.dispose();
          stage = null;
        }
      } else {
        fallbackToCpu.push(...directions);
      }

      // Seamless asynchronous CPU fallback for plotter / stipple / kinetic / non-WebGL2 tiles.
      for (const preset of fallbackToCpu) {
        if (cancelled) return;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (cancelled) return;
        try {
          const data = source.data.slice();
          const frame = { width: source.width, height: source.height, data };
          await renderStackInto(frame, preset.layers, cpuCache, closureCache);
          const imageData = new ImageData(data, source.width, source.height);
          thumbCacheRef.current.set(preset.id, imageData);
          const target = canvasMapRef.current.get(preset.id);
          if (target) drawImageData(target, imageData);
        } catch {
          // Leave tile blank rather than breaking the whole wall.
        }
      }

      if (!cancelled) {
        setElapsedMs(Math.max(1, Math.round(nowMs() - t0)));
        setRendering(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
      stage?.dispose();
      cpuCache.clear();
    };
  }, [open, image, directions]);

  if (!open) return null;

  return (
    <div
      className="hx-dwall-backdrop"
      role="presentation"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="hx-dwall"
        role="dialog"
        aria-modal="true"
        aria-label="Directions Wall"
      >
        <header className="hx-dwall-head">
          <div className="hx-dwall-title-group">
            <h2>Directions Wall</h2>
            <span className="hx-dwall-timing" role="status" aria-live="polite">
              {rendering
                ? `Rendering ${directions.length} directions…`
                : elapsedMs !== null
                  ? `${directions.length} directions in ${elapsedMs} ms`
                  : `${directions.length} curated directions`}
            </span>
          </div>

          <div className="hx-dwall-actions">
            <button
              type="button"
              className="hx-dwall-shuffle"
              onClick={() => setShuffleSeed(s => s + 1)}
            >
              <Shuffle size={15} strokeWidth={2} />
              <span>Shuffle Wall</span>
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              className="hx-dwall-close"
              aria-label="Close directions wall"
              onClick={onClose}
            >
              <X size={20} strokeWidth={1.9} />
            </button>
          </div>
        </header>

        <div className="hx-dwall-filters" role="group" aria-label="Filter directions">
          {CATEGORIES.map(cat => (
            <button
              key={cat.id}
              type="button"
              className="hx-dwall-filter"
              aria-pressed={category === cat.id}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="hx-dwall-grid">
          {visibleDirections.map(preset => (
            <button
              key={preset.id}
              type="button"
              className="hx-dwall-tile"
              data-category={preset.category}
              data-preset-id={preset.id}
              onClick={() => {
                onPick(preset);
                onClose();
              }}
            >
              <span className="hx-dwall-thumb">
                <canvas
                  ref={el => {
                    if (el) canvasMapRef.current.set(preset.id, el);
                    else canvasMapRef.current.delete(preset.id);
                  }}
                />
              </span>
              <span className="hx-dwall-meta">
                <strong className="hx-dwall-name">{preset.title}</strong>
                <span className="hx-dwall-sub">{preset.subtitle}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

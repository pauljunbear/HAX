'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { renderStackInto } from '@/lib/effects/renderStack';
import { PrefixRenderCache } from '@/lib/performance/LayerPipeline';
import type { Recipe } from '@/lib/recipe';
import {
  analyzeReferenceImage,
  generateMatchedRecipes,
  generateStarterReference,
  STARTER_REFERENCES,
  type MatchedRecipeOption,
  type ReferenceFingerprint,
  type StarterReferenceId,
} from '@/lib/reference/matchReference';
import { GpuStage, type GpuLayerSpec, type GpuThumbPreset } from '@/lib/webgl/GpuStage';
import { isPhoto, loadImage, raster } from './surface';
import '../../styles/reference-match.css';

export interface ReferenceMatchDialogProps {
  open: boolean;
  image: HTMLImageElement | null;
  onApply: (recipe: Recipe, title: string) => void;
  onClose: () => void;
}

interface ActiveReference {
  id: string;
  label: string;
  starterId?: StarterReferenceId;
  frame: ImageData;
  fingerprint: ReferenceFingerprint;
  options: MatchedRecipeOption[];
  analysisMs: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function drawFrame(canvas: HTMLCanvasElement, frame: ImageData) {
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.putImageData(frame, 0, 0);
}

function toGpuSpecs(option: MatchedRecipeOption): GpuLayerSpec[] {
  return option.recipe.layers.map((layer, idx) => ({
    sig: `${option.id}:${idx}:${layer.effectId}:${JSON.stringify(layer.settings)}`,
    effectId: layer.effectId,
    settings: layer.settings,
    visible: layer.visible,
    opacity: layer.opacity,
    blend: layer.blend ?? 'normal',
    tone: layer.tone ?? 'all',
  }));
}

function analyzeFrame(
  id: string,
  label: string,
  frame: ImageData,
  starterId?: StarterReferenceId
): ActiveReference {
  const t0 = nowMs();
  const fingerprint = analyzeReferenceImage({
    width: frame.width,
    height: frame.height,
    data: frame.data,
  });
  const options = generateMatchedRecipes(fingerprint);
  const analysisMs = Math.max(1, Math.round(nowMs() - t0));
  return { id, label, starterId, frame, fingerprint, options, analysisMs };
}

export function ReferenceMatchDialog({ open, image, onApply, onClose }: ReferenceMatchDialogProps) {
  const [selectedRef, setSelectedRef] = useState<ActiveReference | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [renderMs, setRenderMs] = useState<number | null>(null);

  const defaultRef = useMemo(() => {
    if (!open) return null;
    const spec = STARTER_REFERENCES[0];
    return analyzeFrame(
      `starter:${spec.id}`,
      spec.title,
      generateStarterReference(spec.id),
      spec.id
    );
  }, [open]);

  const activeRef = selectedRef ?? defaultRef;

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const refCanvasRef = useRef<HTMLCanvasElement>(null);
  const cardCanvasMapRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const customCounterRef = useRef(0);

  const selectStarter = useCallback((starterId: StarterReferenceId) => {
    const spec = STARTER_REFERENCES.find(s => s.id === starterId);
    const frame = generateStarterReference(starterId);
    setError(null);
    setSelectedRef(
      analyzeFrame(`starter:${starterId}`, spec?.title ?? starterId, frame, starterId)
    );
  }, []);

  const ingestFile = useCallback(async (file: File) => {
    if (!isPhoto(file) && !file.type.startsWith('image/')) {
      setError('Drop or paste a JPEG, PNG, or WebP image.');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const frame = raster(img, 160);
      customCounterRef.current += 1;
      setError(null);
      setSelectedRef(
        analyzeFrame(`file:${customCounterRef.current}`, file.name || 'Dropped reference', frame)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read reference image.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }, []);

  // Draw the active reference thumbnail.
  useEffect(() => {
    if (!open || !activeRef || !refCanvasRef.current) return;
    try {
      drawFrame(refCanvasRef.current, activeRef.frame);
    } catch {
      // Canvas 2D unavailable in unmocked DOM tests.
    }
  }, [open, activeRef]);

  // Modal accessibility: focus move/restore, Escape close, Tab trap, and shortcut isolation.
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

    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void ingestFile(blob);
            return;
          }
        }
      }
    };

    window.addEventListener('keydown', onCaptureKey, true);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      window.removeEventListener('paste', onPaste);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) prev.focus();
      previousFocusRef.current = null;
    };
  }, [open, onClose, ingestFile]);

  // Render all 3 matched recipe previews live on the user's current photo.
  useEffect(() => {
    if (!open || !activeRef || !image) return;
    if (!image.naturalWidth || !image.naturalHeight) return;

    let cancelled = false;
    let stage: GpuStage | null = null;
    const cpuCache = new PrefixRenderCache(3);
    const closureCache = new Map();
    const t0 = nowMs();

    const run = async () => {
      let source: ImageData;
      try {
        source = raster(image, 320);
      } catch {
        // Canvas 2D unavailable (e.g. unmocked test DOM).
        return;
      }

      setRendering(true);
      setRenderMs(null);
      const fallbackOptions: MatchedRecipeOption[] = [];

      if (typeof document !== 'undefined') {
        try {
          const glCanvas = document.createElement('canvas');
          glCanvas.width = source.width;
          glCanvas.height = source.height;
          stage = new GpuStage(glCanvas);

          const presets: GpuThumbPreset[] = activeRef.options.map(opt => ({
            id: opt.id,
            layers: toGpuSpecs(opt),
            mix: opt.recipe.mix,
          }));

          const batchOut = await stage.renderThumbBatch(source, presets);
          if (cancelled) return;
          if (batchOut && batchOut.length === activeRef.options.length) {
            for (let i = 0; i < activeRef.options.length; i++) {
              if (cancelled) return;
              const entry = batchOut[i];
              const opt = activeRef.options[i];
              if (entry?.image) {
                const canvas = cardCanvasMapRef.current.get(opt.id);
                if (canvas) drawFrame(canvas, entry.image);
              } else {
                fallbackOptions.push(opt);
              }
            }
          } else {
            fallbackOptions.push(...activeRef.options);
          }
        } catch {
          fallbackOptions.push(...activeRef.options);
        } finally {
          stage?.dispose();
          stage = null;
        }
      } else {
        fallbackOptions.push(...activeRef.options);
      }

      for (const opt of fallbackOptions) {
        if (cancelled) return;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (cancelled) return;
        try {
          const data = source.data.slice();
          const frame = { width: source.width, height: source.height, data };
          await renderStackInto(frame, opt.recipe.layers, cpuCache, closureCache);
          const imageData =
            typeof ImageData !== 'undefined'
              ? new ImageData(data, source.width, source.height)
              : ({ width: source.width, height: source.height, data } as ImageData);
          const canvas = cardCanvasMapRef.current.get(opt.id);
          if (canvas) drawFrame(canvas, imageData);
        } catch {
          // Leave canvas blank rather than failing the whole modal.
        }
      }

      if (!cancelled) {
        setRenderMs(Math.max(1, Math.round(nowMs() - t0)));
        setRendering(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
      stage?.dispose();
      cpuCache.clear();
    };
  }, [open, image, activeRef]);

  const handleApply = useCallback(
    (option: MatchedRecipeOption) => {
      onApply(option.recipe, option.title);
      onClose();
    },
    [onApply, onClose]
  );

  if (!open) return null;

  return (
    <div
      className="hx-ref-backdrop"
      role="presentation"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="hx-ref-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Match Reference"
        onKeyDown={e => {
          // Runs on the React root (after inner child handlers like dropzone Enter/Space,
          // and before native window bubble listeners like global Studio shortcuts).
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
        }}
      >
        <header className="hx-ref-head">
          <div className="hx-ref-title-group">
            <div className="hx-ref-title-row">
              <h2>Match Reference</h2>
              <span className="hx-ref-badge" role="status" aria-live="polite">
                {activeRef
                  ? rendering
                    ? `Analyzed in ${activeRef.analysisMs} ms · Rendering…`
                    : renderMs !== null
                      ? `Analyzed in ${activeRef.analysisMs} ms · Previewed in ${renderMs} ms`
                      : `Analyzed in ${activeRef.analysisMs} ms`
                  : '100% on-device'}
              </span>
            </div>
            <p className="hx-ref-lead">
              Drop, paste, or pick any poster or photo to steal its look as 3 editable recipes.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="hx-ref-close"
            aria-label="Close Match Reference"
            onClick={onClose}
          >
            <X size={18} strokeWidth={1.9} />
          </button>
        </header>

        <div className="hx-ref-body">
          <div className="hx-ref-source-row">
            <div
              className="hx-ref-dropzone"
              data-dragging={dragging ? 'true' : 'false'}
              role="button"
              tabIndex={0}
              aria-label="Drop or choose reference image"
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={e => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDragging(false);
                }
              }}
              onDrop={e => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void ingestFile(file);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                aria-label="Upload reference image"
                onClick={e => e.stopPropagation()}
                onChange={e => {
                  const file = e.target.files?.[0];
                  if (file) void ingestFile(file);
                  e.target.value = '';
                }}
              />
              <ImagePlus size={22} strokeWidth={1.7} aria-hidden="true" />
              <span className="hx-ref-drop-title">Drop reference image</span>
              <span className="hx-ref-drop-sub">or paste with ⌘V / Ctrl+V</span>
              <span className="hx-ref-drop-btn">Choose File</span>
            </div>

            {activeRef && (
              <section className="hx-ref-inspector" aria-label="Extracted reference fingerprint">
                <div className="hx-ref-inspector-top">
                  <div className="hx-ref-preview-wrap">
                    <canvas
                      ref={refCanvasRef}
                      width={160}
                      height={110}
                      aria-label="Reference preview"
                    />
                  </div>
                  <div className="hx-ref-meta">
                    <div className="hx-ref-meta-head">
                      <span className="hx-ref-source-name">{activeRef.label}</span>
                    </div>
                    <div className="hx-ref-traits" aria-label="Reference traits">
                      {activeRef.fingerprint.traits.map(trait => (
                        <span key={trait} className="hx-ref-trait">
                          {trait}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="hx-ref-palette" aria-label="Extracted color palette">
                  {activeRef.fingerprint.palette.map((swatch, idx) => (
                    <div key={`${swatch.hex}-${idx}`} className="hx-ref-swatch">
                      <span
                        className="hx-ref-swatch-chip"
                        style={{ backgroundColor: swatch.hex }}
                        title={`${swatch.hex.toUpperCase()} (${Math.round(swatch.weight * 100)}%)`}
                      />
                      <span className="hx-ref-swatch-hex">{swatch.hex}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          {error && (
            <p className="hx-ref-error" role="alert">
              {error}
            </p>
          )}

          <div className="hx-ref-starters-block">
            <span className="hx-ref-section-label">One-click inspirations</span>
            <div className="hx-ref-starters">
              {STARTER_REFERENCES.map(starter => (
                <button
                  key={starter.id}
                  type="button"
                  className="hx-ref-starter"
                  aria-pressed={activeRef?.starterId === starter.id}
                  onClick={() => selectStarter(starter.id)}
                >
                  <span className="hx-ref-starter-dots" aria-hidden="true">
                    {starter.swatches.map((hex, i) => (
                      <span
                        key={`${starter.id}-${i}`}
                        className="hx-ref-starter-dot"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  <span className="hx-ref-starter-copy">
                    <span className="hx-ref-starter-title">{starter.title}</span>
                    <span className="hx-ref-starter-sub">{starter.subtitle}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {activeRef && (
            <div className="hx-ref-results" aria-label="Matched recipes">
              {activeRef.options.map(option => (
                <article
                  key={option.id}
                  className="hx-ref-card"
                  onClick={() => handleApply(option)}
                >
                  <div className="hx-ref-card-thumb">
                    <canvas
                      ref={node => {
                        if (node) cardCanvasMapRef.current.set(option.id, node);
                        else cardCanvasMapRef.current.delete(option.id);
                      }}
                      width={320}
                      height={240}
                      aria-label={`${option.title} preview`}
                    />
                    {!image && (
                      <span className="hx-ref-card-placeholder">
                        Open a photo to preview this recipe live
                      </span>
                    )}
                  </div>
                  <div className="hx-ref-card-body">
                    <div className="hx-ref-card-title">{option.title}</div>
                    <div className="hx-ref-card-sub">{option.subtitle}</div>
                    <p className="hx-ref-card-reason">{option.matchReason}</p>
                    <button
                      type="button"
                      className="hx-ref-apply-btn"
                      onClick={e => {
                        e.stopPropagation();
                        handleApply(option);
                      }}
                    >
                      Apply Recipe
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

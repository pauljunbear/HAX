'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Download, Layers, Trash2, X } from 'lucide-react';
import '../../styles/mockup-stage.css';
import type { Recipe } from '@/lib/recipe';
import { injectPngDpiBlob } from '@/lib/export/imageMetadata';
import {
  buildInkKitRecipe,
  deleteCustomInkKit,
  isValidHex,
  loadInkKits,
  normalizeHex,
  saveCustomInkKit,
  STARTER_INK_KITS,
  type InkPaperKit,
} from '@/lib/mockup/inkKit';
import {
  DEFAULT_PREVIEW_HEIGHT,
  DEFAULT_PREVIEW_WIDTH,
  EXPORT_MOCKUP_HEIGHT,
  EXPORT_MOCKUP_WIDTH,
  renderMockupScene,
  type MockupBackdrop,
  type MockupScene,
} from '@/lib/mockup/mockupRenderer';

export interface MockupStageModalProps {
  open: boolean;
  artCanvas: HTMLCanvasElement | null;
  recipeName: string;
  onApplyRecipe: (recipe: Recipe, name: string) => void;
  onClose: () => void;
}

const SCENE_TABS: readonly { id: MockupScene; label: string }[] = [
  { id: 'framed-print', label: 'Framed Print' },
  { id: 'riso-wall', label: 'Wall Poster' },
  { id: 'zine-spread', label: 'Zine Spread' },
  { id: 'vinyl-sleeve', label: 'Vinyl Sleeve' },
];

const BACKDROPS: readonly { id: MockupBackdrop; label: string; dot: string }[] = [
  { id: 'plaster', label: 'Plaster', dot: '#ded7ca' },
  { id: 'oak', label: 'Warm Oak', dot: '#b9966c' },
  { id: 'charcoal', label: 'Charcoal', dot: '#26272b' },
  { id: 'concrete', label: 'Concrete', dot: '#a8aba6' },
];

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'range' && type !== 'button' && type !== 'submit';
  }
  return target.isContentEditable;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selectors =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selectors)).filter(
    el => el.offsetParent !== null || el === document.activeElement
  );
}

function slugifyFilename(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'imhax-mockup';
}

export function MockupStageModal(props: MockupStageModalProps) {
  if (!props.open) return null;
  return (
    <MockupStageContent
      key={props.recipeName}
      artCanvas={props.artCanvas}
      recipeName={props.recipeName}
      onApplyRecipe={props.onApplyRecipe}
      onClose={props.onClose}
    />
  );
}

function MockupStageContent({
  artCanvas,
  recipeName,
  onApplyRecipe,
  onClose,
}: Omit<MockupStageModalProps, 'open'>) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [kits, setKits] = useState<InkPaperKit[]>(() => loadInkKits());
  const [selectedKitId, setSelectedKitId] = useState<string>(STARTER_INK_KITS[0].id);
  const [activeKit, setActiveKit] = useState<InkPaperKit>(() => ({ ...STARTER_INK_KITS[0] }));
  const [inkHexDraft, setInkHexDraft] = useState(STARTER_INK_KITS[0].inkHex);
  const [accentHexDraft, setAccentHexDraft] = useState(STARTER_INK_KITS[0].accentHex);
  const [paperHexDraft, setPaperHexDraft] = useState(STARTER_INK_KITS[0].paperHex);

  const [scene, setScene] = useState<MockupScene>('framed-print');
  const [backdrop, setBackdrop] = useState<MockupBackdrop>('plaster');
  const [applyKitToArt, setApplyKitToArt] = useState<boolean>(false);

  const [title, setTitle] = useState<string>(() => recipeName.trim() || 'Untitled Print');
  const [subtitle, setSubtitle] = useState<string>('Archival 2-Color Study');
  const [newKitName, setNewKitName] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const hasArt = Boolean(artCanvas && artCanvas.width > 0 && artCanvas.height > 0);

  // Move focus into the dialog on mount, trap Escape/Tab & isolate shortcuts in capture phase,
  // and restore focus on unmount.
  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    const onCaptureKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = getFocusableElements(dialogRef.current);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (e.shiftKey) {
          if (current === first || !dialogRef.current.contains(current)) {
            e.preventDefault();
            last.focus();
          }
        } else if (current === last || !dialogRef.current.contains(current)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (!isTextEditableTarget(e.target)) {
        e.stopPropagation();
      }
    };

    window.addEventListener('keydown', onCaptureKey, true);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      window.clearTimeout(timer);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [onClose]);

  // Render live mockup preview whenever scene/backdrop/kit/art/title changes.
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !artCanvas || artCanvas.width <= 0 || artCanvas.height <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderMockupScene(ctx, artCanvas, {
      scene,
      backdrop,
      title,
      subtitle,
      kit: activeKit,
      applyKitToArt,
      width: DEFAULT_PREVIEW_WIDTH,
      height: DEFAULT_PREVIEW_HEIGHT,
    });
  }, [artCanvas, scene, backdrop, title, subtitle, activeKit, applyKitToArt]);

  const selectKit = useCallback((kit: InkPaperKit) => {
    setSelectedKitId(kit.id);
    setActiveKit({ ...kit });
    setInkHexDraft(kit.inkHex);
    setAccentHexDraft(kit.accentHex);
    setPaperHexDraft(kit.paperHex);
    setFormError(null);
    setStatusMessage(null);
  }, []);

  const updateColor = useCallback(
    (field: 'inkHex' | 'accentHex' | 'paperHex', rawValue: string) => {
      if (field === 'inkHex') setInkHexDraft(rawValue);
      if (field === 'accentHex') setAccentHexDraft(rawValue);
      if (field === 'paperHex') setPaperHexDraft(rawValue);
      setStatusMessage(null);

      if (isValidHex(rawValue)) {
        const normalized = normalizeHex(rawValue);
        setActiveKit(prev => ({ ...prev, [field]: normalized, builtIn: false }));
        setFormError(null);
      }
    },
    []
  );

  const handleSaveKit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!isValidHex(inkHexDraft) || !isValidHex(accentHexDraft) || !isValidHex(paperHexDraft)) {
        setFormError('Enter valid 6-digit hex colors (e.g. #0b2c68).');
        return;
      }
      const cleanName = newKitName.trim() || `${activeKit.name} Custom`;
      const customKit: InkPaperKit = {
        ...activeKit,
        id: `custom-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`,
        name: cleanName,
        inkHex: normalizeHex(inkHexDraft),
        accentHex: normalizeHex(accentHexDraft),
        paperHex: normalizeHex(paperHexDraft),
        builtIn: false,
      };
      try {
        const updated = saveCustomInkKit(customKit);
        setKits(updated);
        const saved = updated.find(k => k.id === customKit.id) ?? customKit;
        selectKit(saved);
        setNewKitName('');
        setFormError(null);
        setStatusMessage(`Saved "${saved.name}".`);
      } catch (error) {
        setFormError(error instanceof Error ? error.message : 'Could not save custom kit.');
      }
    },
    [inkHexDraft, accentHexDraft, paperHexDraft, newKitName, activeKit, selectKit]
  );

  const handleDeleteKit = useCallback(
    (id: string) => {
      const updated = deleteCustomInkKit(id);
      setKits(updated);
      if (selectedKitId === id) {
        selectKit(updated[0] ?? STARTER_INK_KITS[0]);
      }
      setStatusMessage('Removed custom kit.');
    },
    [selectedKitId, selectKit]
  );

  const handleApplyToStudio = useCallback(() => {
    const recipe = buildInkKitRecipe(activeKit);
    onApplyRecipe(recipe, activeKit.name);
    setStatusMessage(`Applied "${activeKit.name}" tone to Studio.`);
  }, [activeKit, onApplyRecipe]);

  const handleExportMockup = useCallback(() => {
    if (!artCanvas || artCanvas.width <= 0 || artCanvas.height <= 0 || exporting) return;
    setExporting(true);
    setFormError(null);
    const exportCanvas = document.createElement('canvas');
    const releaseExportCanvas = () => {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    };
    try {
      exportCanvas.width = EXPORT_MOCKUP_WIDTH;
      exportCanvas.height = EXPORT_MOCKUP_HEIGHT;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) throw new Error('Canvas export context unavailable.');

      renderMockupScene(ctx, artCanvas, {
        scene,
        backdrop,
        title,
        subtitle,
        kit: activeKit,
        applyKitToArt,
        width: EXPORT_MOCKUP_WIDTH,
        height: EXPORT_MOCKUP_HEIGHT,
      });

      const filename = `${slugifyFilename(title)}-${scene}-2400px.png`;
      const triggerDownload = (href: string, revoke: boolean) => {
        const link = document.createElement('a');
        link.href = href;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        if (revoke) {
          window.setTimeout(() => URL.revokeObjectURL(href), 250);
        }
      };

      if (typeof exportCanvas.toBlob === 'function') {
        exportCanvas.toBlob(blob => {
          if (blob && typeof URL.createObjectURL === 'function') {
            if (typeof blob.arrayBuffer === 'function') {
              void injectPngDpiBlob(blob, 300)
                .catch(() => blob)
                .then(taggedBlob => {
                  triggerDownload(URL.createObjectURL(taggedBlob), true);
                  setStatusMessage(`Exported ${filename}.`);
                })
                .finally(() => {
                  releaseExportCanvas();
                  setExporting(false);
                });
              return;
            }
            try {
              triggerDownload(URL.createObjectURL(blob), true);
              setStatusMessage(`Exported ${filename}.`);
            } finally {
              releaseExportCanvas();
              setExporting(false);
            }
            return;
          }
          try {
            triggerDownload(exportCanvas.toDataURL('image/png'), false);
            setStatusMessage(`Exported ${filename}.`);
          } finally {
            releaseExportCanvas();
            setExporting(false);
          }
        }, 'image/png');
      } else {
        try {
          triggerDownload(exportCanvas.toDataURL('image/png'), false);
          setStatusMessage(`Exported ${filename}.`);
        } finally {
          releaseExportCanvas();
          setExporting(false);
        }
      }
    } catch (error) {
      releaseExportCanvas();
      setFormError(error instanceof Error ? error.message : 'Mockup export failed.');
      setExporting(false);
    }
  }, [artCanvas, exporting, scene, backdrop, title, subtitle, activeKit, applyKitToArt]);

  return (
    <div
      className="mk-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="mk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Ink Kit and Mockup Stage"
      >
        <header className="mk-header">
          <div className="mk-heading">
            <h2>Mockup Stage</h2>
            <p>Custom 2-ink &amp; paper palettes · Kubelka-Munk simulation</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="mk-close"
            onClick={onClose}
            aria-label="Close mockup stage"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="mk-body">
          {/* Left: Physical Mockup Canvas Stage */}
          <section className="mk-stage-col" aria-label="Mockup preview stage">
            <div className="mk-scene-tabs" role="tablist" aria-label="Mockup scenes">
              {SCENE_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  className="mk-scene-tab"
                  aria-selected={scene === tab.id}
                  onClick={() => setScene(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="mk-canvas-well">
              {hasArt ? (
                <canvas
                  ref={previewCanvasRef}
                  className="mk-preview-canvas"
                  width={DEFAULT_PREVIEW_WIDTH}
                  height={DEFAULT_PREVIEW_HEIGHT}
                  aria-label={`${SCENE_TABS.find(t => t.id === scene)?.label ?? 'Mockup'} preview`}
                />
              ) : (
                <div className="mk-stage-empty">
                  Load an artwork in Studio to preview physical mockups.
                </div>
              )}
            </div>

            <div className="mk-backdrop-bar">
              <div className="mk-backdrop-pills" role="group" aria-label="Backdrop surface">
                <span className="mk-backdrop-label">Surface</span>
                {BACKDROPS.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className="mk-pill"
                    aria-pressed={backdrop === item.id}
                    onClick={() => setBackdrop(item.id)}
                  >
                    <span
                      className="mk-pill-dot"
                      style={{ backgroundColor: item.dot }}
                      aria-hidden="true"
                    />
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="mk-resolution-tag">
                Export {EXPORT_MOCKUP_WIDTH}×{EXPORT_MOCKUP_HEIGHT}px PNG
              </span>
            </div>
          </section>

          {/* Right: Ink & Paper Brand Kit Controls */}
          <aside className="mk-sidebar" aria-label="Ink and paper kit controls">
            <div className="mk-section">
              <div className="mk-section-head">
                <h3 className="mk-section-title">Ink &amp; Paper Kits</h3>
              </div>
              <div className="mk-kit-grid" role="group" aria-label="Saved ink kits">
                {kits.map(kit => (
                  <div key={kit.id} className="mk-kit-card" data-active={selectedKitId === kit.id}>
                    <button
                      type="button"
                      className="mk-kit-select"
                      aria-pressed={selectedKitId === kit.id}
                      onClick={() => selectKit(kit)}
                    >
                      <span className="mk-kit-swatches" aria-hidden="true">
                        <span className="mk-kit-swatch" style={{ backgroundColor: kit.inkHex }} />
                        <span
                          className="mk-kit-swatch"
                          style={{ backgroundColor: kit.accentHex }}
                        />
                        <span className="mk-kit-swatch" style={{ backgroundColor: kit.paperHex }} />
                      </span>
                      <span className="mk-kit-name">{kit.name}</span>
                    </button>
                    {!kit.builtIn && (
                      <button
                        type="button"
                        className="mk-kit-delete"
                        aria-label={`Delete ${kit.name}`}
                        onClick={() => handleDeleteKit(kit.id)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="mk-section">
              <h3 className="mk-section-title">Palette Tokens</h3>
              <div className="mk-color-row">
                <div className="mk-color-field">
                  <label htmlFor="mk-ink-color">Ink</label>
                  <input
                    id="mk-ink-color"
                    type="color"
                    value={activeKit.inkHex}
                    onChange={e => updateColor('inkHex', e.target.value)}
                  />
                  <input
                    type="text"
                    className="mk-hex-input"
                    aria-label="Ink hex value"
                    value={inkHexDraft}
                    maxLength={7}
                    onChange={e => updateColor('inkHex', e.target.value)}
                  />
                </div>
                <div className="mk-color-field">
                  <label htmlFor="mk-accent-color">Accent</label>
                  <input
                    id="mk-accent-color"
                    type="color"
                    value={activeKit.accentHex}
                    onChange={e => updateColor('accentHex', e.target.value)}
                  />
                  <input
                    type="text"
                    className="mk-hex-input"
                    aria-label="Accent hex value"
                    value={accentHexDraft}
                    maxLength={7}
                    onChange={e => updateColor('accentHex', e.target.value)}
                  />
                </div>
                <div className="mk-color-field">
                  <label htmlFor="mk-paper-color">Paper</label>
                  <input
                    id="mk-paper-color"
                    type="color"
                    value={activeKit.paperHex}
                    onChange={e => updateColor('paperHex', e.target.value)}
                  />
                  <input
                    type="text"
                    className="mk-hex-input"
                    aria-label="Paper hex value"
                    value={paperHexDraft}
                    maxLength={7}
                    onChange={e => updateColor('paperHex', e.target.value)}
                  />
                </div>
              </div>

              <div className="mk-slider-row">
                <div className="mk-slider-meta">
                  <label htmlFor="mk-paper-tooth">Paper Tooth</label>
                  <output htmlFor="mk-paper-tooth">{activeKit.paperGrain}%</output>
                </div>
                <input
                  id="mk-paper-tooth"
                  type="range"
                  min={0}
                  max={100}
                  value={activeKit.paperGrain}
                  onChange={e =>
                    setActiveKit(prev => ({
                      ...prev,
                      paperGrain: Number(e.target.value),
                    }))
                  }
                />
              </div>

              <label className="mk-toggle-row">
                <input
                  type="checkbox"
                  checked={applyKitToArt}
                  onChange={e => setApplyKitToArt(e.target.checked)}
                />
                <span>Apply Kit Over Print</span>
              </label>
            </div>

            <div className="mk-section">
              <h3 className="mk-section-title">Save Custom Kit</h3>
              <form className="mk-save-form" onSubmit={handleSaveKit}>
                <input
                  type="text"
                  className="mk-text-input"
                  aria-label="Custom kit name"
                  placeholder="e.g. Kyoto Indigo"
                  maxLength={40}
                  value={newKitName}
                  onChange={e => setNewKitName(e.target.value)}
                />
                <button type="submit" className="mk-btn">
                  <BookmarkPlus size={14} aria-hidden="true" />
                  Save
                </button>
              </form>
              {formError && (
                <p className="mk-error" role="alert">
                  {formError}
                </p>
              )}
              {statusMessage && !formError && (
                <p className="mk-status" role="status">
                  {statusMessage}
                </p>
              )}
            </div>

            <div className="mk-section">
              <h3 className="mk-section-title">Edition Typography</h3>
              <div className="mk-text-field">
                <label htmlFor="mk-print-title">Print Title</label>
                <input
                  id="mk-print-title"
                  type="text"
                  className="mk-text-input"
                  maxLength={60}
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                />
              </div>
              <div className="mk-text-field">
                <label htmlFor="mk-print-subtitle">Subtitle</label>
                <input
                  id="mk-print-subtitle"
                  type="text"
                  className="mk-text-input"
                  maxLength={80}
                  value={subtitle}
                  onChange={e => setSubtitle(e.target.value)}
                />
              </div>
            </div>
          </aside>
        </div>

        <footer className="mk-footer">
          <p className="mk-footer-note">
            Active palette: <strong>{activeKit.name}</strong> ({activeKit.inkHex.toUpperCase()} ·{' '}
            {activeKit.accentHex.toUpperCase()} · {activeKit.paperHex.toUpperCase()})
          </p>
          <div className="mk-footer-actions">
            <button type="button" className="mk-btn" onClick={handleApplyToStudio}>
              <Layers size={14} aria-hidden="true" />
              Apply Kit Tone to Studio
            </button>
            <button
              type="button"
              className="mk-btn mk-btn-primary"
              onClick={handleExportMockup}
              disabled={!hasArt || exporting}
            >
              <Download size={14} aria-hidden="true" />
              {exporting ? 'Rendering…' : 'Export 2400px Mockup (.png)'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default MockupStageModal;

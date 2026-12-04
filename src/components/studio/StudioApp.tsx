'use client';

/**
 * STUDIO — the simplified HAX editor (Jun 2026 redesign).
 * Centered contained photo + ONE always-visible right panel:
 *   Your stack (decomposable) · full Effects menu (collapsible, live previews)
 *   · Looks (multi-layer presets) · Surprise (calm↔wild) + hover-Export.
 * Reuses the existing engine verbatim: store + useEffectLayers + ImageEditor + randomizer.compose.
 * Locked design spec: imager2/design-system/studio/.
 */

import React, { useState, useRef, useCallback, useMemo, useEffect, useLayoutEffect } from 'react';
import { useAppStore } from '@/lib/store';
import ImageEditor from '@/components/ImageEditor';
import type { ImageEditorHandle } from '@/components/ImageEditor';
import useEffectLayers from '@/hooks/useEffectLayers';
import type { EffectLayer } from '@/hooks/useEffectLayers';
import { compose } from '@/lib/randomizer/compose';
import { randSeed } from '@/lib/randomizer/seed';
import { effectCategories } from '@/lib/effects/categories';
import { effectsConfig, getEffectSettings } from '@/lib/effects';
import { useEffectPreview } from '@/hooks/useEffectPreview';
import { LOOKS, lookToStackLayers, getLook, type Look } from '@/lib/looks/looks';
import { MOOD_IDS } from '@/lib/randomizer/effectMeta';

const C = {
  void: '#0b0b0c',
  panel: '#0d0d0f',
  ink: '#eceae3',
  dim: '#8b8780',
  spark: '#f53001',
  raise: '#17171a',
  hair: 'rgba(236,234,227,0.09)',
};
const FONT = 'var(--font-hanken), system-ui, sans-serif';

const CSS = `
.haxr{ -webkit-appearance:none; appearance:none; height:4px; border-radius:999px; outline:none; cursor:pointer;
  background:linear-gradient(to right,#f53001 var(--pct,40%),rgba(236,234,227,.12) var(--pct,40%)); }
.haxr::-webkit-slider-thumb{ -webkit-appearance:none; width:13px; height:13px; border-radius:50%; background:#eceae3; box-shadow:0 1px 4px rgba(0,0,0,.55); cursor:pointer; }
.haxr::-moz-range-thumb{ width:13px; height:13px; border:0; border-radius:50%; background:#eceae3; box-shadow:0 1px 4px rgba(0,0,0,.55); cursor:pointer; }
.haxr::-moz-range-track{ height:4px; border-radius:999px; background:transparent; }
.studio-scroll::-webkit-scrollbar{ width:0; height:0; }
.studio-input::placeholder{ color:#8b8780; }
.studio-layer-button,.studio-setting-reset{ background:none; border:0; font:inherit; cursor:pointer; }
.studio-layer-button:focus-visible,.studio-setting-reset:focus-visible,.studio-setting .haxr:focus-visible{ outline:2px solid #eceae3; outline-offset:2px; }
.studio-setting{ display:grid; grid-template-columns:92px minmax(40px,1fr) 76px 104px; gap:8px; align-items:center; padding:2px 0; font-size:12px; }
.studio-setting .haxr{ min-width:0; width:100%; }
.studio-setting output{ overflow-wrap:anywhere; text-align:right; font-variant-numeric:tabular-nums; color:#eceae3; }
.studio-setting-reset{ justify-self:end; max-width:100%; padding:2px; min-height:25px; overflow-wrap:anywhere; text-align:right; font-size:11px; color:#eceae3; }
.studio-setting-reset:disabled{ visibility:hidden; }
.studio-stage{ padding:20px 36px; }
.studio-panel{ flex:0 0 392px; border-left:1px solid ${C.hair}; }
@media(max-width:900px){
  .studio-panel{ min-width:0; }
  .studio-setting{ grid-template-columns:78px minmax(38px,1fr) 56px 92px; gap:6px; }
}
@media(max-width:640px){
  .studio-workspace{ flex-direction:column; }
  .studio-stage{ padding:8px 12px; min-height:0; }
  .studio-panel{ flex:0 0 56%; width:100%; border-left:0; border-top:1px solid ${C.hair}; }
  .studio-setting{ grid-template-columns:minmax(62px,.8fr) minmax(52px,1fr) minmax(42px,.75fr); gap:2px 7px; padding:4px 0; }
  .studio-setting-reset{ grid-column:2/-1; }
  .studio-setting-reset:disabled{ display:none; }
}
`;

const effectLabel = (id: string): string =>
  (effectsConfig as Record<string, { label?: string }>)?.[id]?.label ?? id;

const ALL = Object.entries(effectCategories).flatMap(([cat, data]) =>
  (data.effects || []).map(id => ({ id, cat }))
);
const CATS = ['Looks', 'All', ...Object.keys(effectCategories)];
const STARTER_LOOKS = ['portra-soft', 'teal-and-orange'];

function settingValueLabel(
  setting: ReturnType<typeof getEffectSettings>[number],
  value: number,
  presetNames?: string[]
) {
  if (setting.id === 'preset' || setting.id === 'style') {
    return presetNames?.[value] ?? String(value);
  }
  if (/hex/i.test(setting.label)) return `#${Math.round(value).toString(16).padStart(6, '0')}`;
  return String(value);
}

/* ---------- styled slider (spark fill, ink thumb) ---------- */
function Slider({
  id,
  valueText,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id?: string;
  valueText?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  useEffect(() => {
    ref.current?.style.setProperty('--pct', `${pct}%`);
  }, [pct]);
  return (
    <input
      ref={ref}
      id={id}
      aria-valuetext={valueText}
      type="range"
      className="haxr"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={e => onChange(parseFloat(e.target.value))}
      style={{ flex: 1 }}
    />
  );
}

/* ---------- one live-preview tile (lazy via IntersectionObserver) ---------- */
function Tile({
  previewId,
  imageUrl,
  label,
  sublabel,
  applied,
  onClick,
}: {
  previewId: string;
  imageUrl: string | null;
  label: string;
  sublabel?: string;
  applied?: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      // Observe against the grid's own scroll container (the nearest .studio-scroll
      // ancestor) so the 160px preload margin applies to the grid edges, not the
      // viewport — otherwise it's inert while scrolling inside the grid. Falls back
      // to the viewport if no container is found.
      { root: el.closest('.studio-scroll'), rootMargin: '160px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const { canvas } = useEffectPreview(visible ? previewId : null, imageUrl, {
    width: 220,
    height: 150,
  });
  useEffect(() => {
    if (canvas) {
      try {
        setSrc(canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        /* tainted — ignore */
      }
    }
  }, [canvas]);

  return (
    <button
      ref={ref}
      onClick={onClick}
      style={{
        display: 'block',
        textAlign: 'left',
        background: 'none',
        border: 0,
        padding: 0,
        cursor: 'pointer',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '3 / 2',
          borderRadius: 10,
          overflow: 'hidden',
          background: C.raise,
          outline: applied ? `2px solid ${C.spark}` : 'none',
        }}
      >
        {src ? (
          <img
            src={src}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : null}
        {applied ? (
          <span
            style={{
              position: 'absolute',
              top: 6,
              right: 6,
              width: 17,
              height: 17,
              borderRadius: '50%',
              background: C.spark,
              color: '#fff',
              fontSize: 10,
              lineHeight: '17px',
              textAlign: 'center',
            }}
          >
            ✓
          </span>
        ) : null}
      </div>
      <div
        style={{
          marginTop: 6,
          fontSize: 12,
          color: applied ? C.ink : C.dim,
          fontWeight: applied ? 500 : 400,
        }}
      >
        {label}
      </div>
      {sublabel ? <div style={{ fontSize: 11, color: C.dim, marginTop: 1 }}>{sublabel}</div> : null}
    </button>
  );
}

/* ---------- a layer row in "Your stack" (decomposable: click → its controls) ---------- */
function StackRow({
  layer,
  active,
  onSelect,
  onRemove,
  onSetting,
}: {
  layer: EffectLayer;
  active: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onSetting: (settingId: string, value: number) => void;
}) {
  const settings = useMemo(() => getEffectSettings(layer.effectId), [layer.effectId]);
  const name = effectLabel(layer.effectId);
  const presetNames = effectsConfig[layer.effectId]?.presetNames;
  const resetFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (resetFocus.current) {
      document.getElementById(resetFocus.current)?.focus();
      resetFocus.current = null;
    }
  }, [layer.settings]);
  return (
    <div style={{ padding: '9px 0', borderTop: `1px solid ${C.hair}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
        <button
          type="button"
          className="studio-layer-button"
          aria-expanded={active}
          onClick={onSelect}
          style={{
            display: 'flex',
            flex: 1,
            alignItems: 'center',
            gap: 9,
            padding: 0,
            textAlign: 'left',
            fontWeight: 500,
            fontSize: 14,
            color: C.ink,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              color: C.dim,
              fontSize: 10,
              width: 10,
              transition: 'transform .15s',
              transform: active ? 'rotate(90deg)' : 'none',
            }}
          >
            ▸
          </span>
          {name}
        </button>
        <button
          type="button"
          className="studio-layer-button"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          title="Remove"
          style={{ color: C.dim, fontSize: 13, padding: '0 4px' }}
        >
          ✕
        </button>
      </div>
      {active && settings.length > 0 ? (
        <div
          style={{ margin: '9px 0 4px 19px', paddingLeft: 13, borderLeft: `1px solid ${C.hair}` }}
        >
          {settings.map(s => {
            const id = `${layer.id}-${s.id}`;
            const value = layer.settings[s.id] ?? s.defaultValue;
            const atDefault = value === s.defaultValue;
            const text = settingValueLabel(s, value, presetNames);
            const defaultText = settingValueLabel(s, s.defaultValue, presetNames);
            const resetLabel = `Reset ${s.label} to ${defaultText}`;
            return (
              <div key={s.id} className="studio-setting">
                <label htmlFor={id}>{s.label}</label>
                <Slider
                  id={id}
                  valueText={text}
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={value}
                  onChange={v => onSetting(s.id, v)}
                />
                <output htmlFor={id} aria-live="off">
                  {text}
                </output>
                <button
                  type="button"
                  className="studio-setting-reset"
                  aria-label={resetLabel}
                  title={resetLabel}
                  disabled={atDefault}
                  onClick={() => {
                    resetFocus.current = id;
                    onSetting(s.id, s.defaultValue);
                  }}
                >
                  Reset to {defaultText}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/* ---------- a curated Look (multi-layer recipe) — name + blurb, no fake single-effect preview ---------- */
function LookCard({ look, onApply }: { look: Look; onApply: (l: Look) => void }) {
  return (
    <button
      onClick={() => onApply(look)}
      title={look.blurb}
      style={{
        textAlign: 'left',
        background: C.raise,
        border: 0,
        borderRadius: 10,
        padding: '12px 14px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 500, color: C.ink }}>{look.name}</span>
      <span style={{ fontSize: 12, color: C.dim, lineHeight: 1.45 }}>{look.blurb}</span>
    </button>
  );
}

export default function StudioApp() {
  const selectedImage = useAppStore(state => state.selectedImage);
  const setSelectedImage = useAppStore(state => state.setSelectedImage);

  const {
    layers,
    activeLayerId,
    addLayer,
    removeLayer,
    setActiveLayer,
    updateLayerSettings,
    clearLayers,
    setStack,
  } = useEffectLayers();

  const imageEditorRef = useRef<ImageEditorHandle | null>(null);
  const appliedIds = useMemo(() => new Set(layers.map(l => l.effectId)), [layers]);

  const [query, setQuery] = useState('');
  const [chip, setChip] = useState(() =>
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('tab') === 'looks'
      ? 'Looks'
      : 'All'
  );
  const [fxCollapsed, setFxCollapsed] = useState(false);
  const [wildness, setWildness] = useState(0.42);
  const [moodId, setMoodId] = useState('faded');
  const [seed, setSeed] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  /* image load — object URL, not a base64 data URL: avoids inflating a multi-MB
     File into a ~33%-larger string duplicated through the store and every preview
     tile, plus the encode/re-decode round trip. Revoke the prior URL on swap. */
  const objectUrlRef = useRef<string | null>(null);
  const setImageUrl = useCallback(
    (url: string) => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = url;
      setSelectedImage(url);
    },
    [setSelectedImage]
  );
  const handleImageUpload = useCallback(
    (file: File) => {
      clearLayers();
      setImageUrl(URL.createObjectURL(file));
    },
    [clearLayers, setImageUrl]
  );
  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    },
    []
  );
  const pickImage = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = e => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) handleImageUpload(file);
    };
    input.click();
  }, [handleImageUpload]);

  /* drop / paste a photo anywhere → load the first image (swaps if one's open) */
  const loadFirstImageFile = useCallback(
    (files: FileList | null | undefined) => {
      if (!files) return false;
      const file = Array.from(files).find(f => f.type.startsWith('image/'));
      if (file) {
        handleImageUpload(file);
        return true;
      }
      return false;
    },
    [handleImageUpload]
  );
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      loadFirstImageFile(e.dataTransfer?.files);
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of Array.from(items)) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            handleImageUpload(f);
            e.preventDefault();
            break;
          }
        }
      }
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, [loadFirstImageFile, handleImageUpload]);

  /* atomic effect: toggle add/remove, instant */
  const toggleEffect = useCallback(
    (effectId: string) => {
      const existing = layers.find(l => l.effectId === effectId);
      if (existing) removeLayer(existing.id);
      else addLayer(effectId);
    },
    [layers, addLayer, removeLayer]
  );

  /* a Look replaces the stack with its decomposable layers (real curated recipes from looks.ts) */
  const applyLook = useCallback(
    (look: Look) => {
      setSeed('');
      setStack(lookToStackLayers(look));
    },
    [setStack]
  );

  /* empty the whole stack in one move (vs ✕-ing each layer by hand) */
  const clearAll = useCallback(() => {
    setSeed('');
    clearLayers();
  }, [clearLayers]);

  /* Surprise (mood + calm↔wild) */
  const handleSurprise = useCallback(() => {
    const s = randSeed();
    setSeed(s);
    setStack(compose(s, moodId, [], wildness).layers);
  }, [moodId, wildness, setStack]);
  const handleMood = useCallback(
    (id: string) => {
      setMoodId(id);
      if (layers.length) {
        const s = randSeed();
        setSeed(s);
        setStack(compose(s, id, [], wildness).layers);
      }
    },
    [layers.length, wildness, setStack]
  );
  const handleWildness = useCallback(
    (w: number) => {
      setWildness(w);
      if (seed && layers.length) setStack(compose(seed, moodId, [], w).layers);
    },
    [seed, moodId, layers.length, setStack]
  );

  /* export */
  const handleExport = useCallback((format: 'png' | 'jpeg') => {
    imageEditorRef.current?.exportImage({ format, quality: 95 });
    setShowExport(false);
  }, []);

  /* dev-only: /studio?demo loads a sample + a couple effects (StrictMode-guarded). */
  const demoRan = useRef(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const demo = new URLSearchParams(window.location.search).get('demo');
    if (demo === null) return;
    if (selectedImage || demoRan.current) return;
    demoRan.current = true;
    fetch('/studio-sample.jpg')
      .then(r => r.blob())
      .then(b => {
        setImageUrl(URL.createObjectURL(b));
        if (demo.startsWith('look:')) {
          const look = getLook(demo.slice(5));
          if (look) setTimeout(() => applyLook(look), 60);
        } else if (demo !== 'blank')
          setTimeout(() => {
            addLayer('unifiedVintage');
            addLayer('noise');
          }, 60);
      })
      .catch(() => {});
  }, []);

  const filteredEffects = useMemo(
    () =>
      ALL.filter(e => chip === 'All' || e.cat === chip).filter(
        e => !query || effectLabel(e.id).toLowerCase().includes(query.toLowerCase())
      ),
    [chip, query]
  );
  const filteredLooks = useMemo(() => {
    const q = query.toLowerCase();
    return LOOKS.filter(
      l => !q || l.name.toLowerCase().includes(q) || l.tags.some(t => t.includes(q))
    );
  }, [query]);
  const totalCount = ALL.length;

  /* ---------- editor (renders immediately; empty canvas IS the drop target) ---------- */
  return (
    <div
      style={{
        height: '100vh',
        background: C.void,
        color: C.ink,
        fontFamily: FONT,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* topbar */}
      <header
        style={{
          height: 54,
          flex: '0 0 54px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 22px',
          position: 'relative',
          zIndex: 40,
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 21, letterSpacing: '-0.03em' }}>
          HAX<span style={{ color: C.spark }}>.</span>
        </div>
        {selectedImage ? (
          <div
            style={{ position: 'relative' }}
            onMouseEnter={() => setShowExport(true)}
            onMouseLeave={() => setShowExport(false)}
          >
            <button
              style={{
                background: 'none',
                border: 0,
                color: C.ink,
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
                padding: '8px 14px',
                borderRadius: 10,
                fontFamily: FONT,
              }}
            >
              Export
            </button>
            {showExport ? (
              <div
                style={{
                  position: 'absolute',
                  top: 40,
                  right: 0,
                  width: 226,
                  background: '#141416',
                  border: `1px solid ${C.hair}`,
                  borderRadius: 10,
                  padding: 7,
                  boxShadow: '0 18px 50px rgba(0,0,0,.6)',
                }}
              >
                <div onClick={() => handleExport('png')} style={popOpt}>
                  <span style={{ fontWeight: 500, fontSize: 13 }}>PNG</span>
                  <span style={{ fontSize: 11, color: C.dim }}>lossless</span>
                </div>
                <div onClick={() => handleExport('jpeg')} style={popOpt}>
                  <span style={{ fontWeight: 500, fontSize: 13 }}>JPEG</span>
                  <span style={{ fontSize: 11, color: C.dim }}>smaller file</span>
                </div>
                <div
                  style={{
                    padding: '9px 11px 4px',
                    marginTop: 4,
                    borderTop: `1px solid ${C.hair}`,
                    fontSize: 11,
                    color: C.dim,
                  }}
                >
                  highest resolution
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="studio-workspace" style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* centered contained canvas */}
        <div
          className="studio-stage"
          style={{
            flex: 1,
            position: 'relative',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onPointerDown={() => selectedImage && layers.length && setComparing(true)}
          onPointerUp={() => setComparing(false)}
          onPointerLeave={() => setComparing(false)}
        >
          {selectedImage ? (
            <>
              <ImageEditor
                ref={imageEditorRef}
                selectedImage={selectedImage}
                effectLayers={comparing ? [] : layers}
                hideExport
              />
              {layers.length > 0 ? (
                <div
                  style={{
                    position: 'absolute',
                    bottom: 18,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    fontSize: 11,
                    color: C.dim,
                    pointerEvents: 'none',
                    userSelect: 'none',
                  }}
                >
                  {comparing ? 'Original' : 'Hold to compare'}
                </div>
              ) : null}
            </>
          ) : (
            <button
              onClick={pickImage}
              style={{
                width: '100%',
                height: '100%',
                background: 'none',
                border: 0,
                cursor: 'pointer',
                fontFamily: FONT,
                color: C.ink,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 18,
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 72, letterSpacing: '-0.04em' }}>
                HAX<span style={{ color: C.spark }}>.</span>
              </div>
              <div style={{ fontSize: 15, color: C.ink, fontWeight: 500 }}>
                Drop a photo to begin
              </div>
              <div style={{ fontSize: 12.5, color: C.dim, letterSpacing: '0.01em' }}>
                drag it anywhere &middot; click to browse &middot; or paste with{' '}
                <span style={{ color: C.ink }}>⌘V</span>
              </div>
            </button>
          )}
        </div>

        {/* the one control panel — appears once a photo is loaded */}
        {selectedImage ? (
          <aside
            className="studio-panel"
            style={{
              background: C.panel,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            {/* Your stack — sizes to its layers (own scroll past the 54% cap) so all
              layers stay visible without starving the Effects menu; fills all space
              when Effects is collapsed. (Tried flex '1 1 auto' to yield under
              pressure on short viewports, but flexbox then shrinks the stack even on
              normal viewports and re-clips the layers — so it stays '0 0 auto' for
              the common case, paired with the Effects grid's minHeight floor below
              which keeps the menu scrollable when the stack hits its 54% cap.) */}
            <div
              className="studio-scroll"
              style={{
                flex: fxCollapsed ? '1 1 auto' : '0 0 auto',
                maxHeight: fxCollapsed ? 'none' : '54%',
                overflow: 'auto',
                padding: '18px 20px 12px',
                borderBottom: `1px solid ${C.hair}`,
                minHeight: 96,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  marginBottom: 8,
                }}
              >
                <span style={{ fontWeight: 500, fontSize: 12, color: C.dim }}>Your stack</span>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 13 }}>
                  {layers.length > 0 ? (
                    <button
                      onClick={clearAll}
                      title="Remove all effects"
                      style={{
                        background: 'none',
                        border: 0,
                        padding: 0,
                        cursor: 'pointer',
                        fontFamily: FONT,
                        fontSize: 11,
                        color: C.dim,
                        transition: 'color .15s',
                      }}
                      onMouseEnter={e => {
                        e.currentTarget.style.color = C.spark;
                      }}
                      onMouseLeave={e => {
                        e.currentTarget.style.color = C.dim;
                      }}
                    >
                      Clear all
                    </button>
                  ) : null}
                  <span style={{ fontSize: 11, color: C.dim }}>
                    {layers.length === 0
                      ? 'empty'
                      : `${layers.length} effect${layers.length > 1 ? 's' : ''}`}
                  </span>
                </div>
              </div>
              {layers.length === 0 ? (
                <div style={{ padding: '2px 0 4px' }}>
                  <div style={{ fontSize: 13, color: C.dim, marginBottom: 9 }}>
                    Start with a look —
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                    {STARTER_LOOKS.map(id => {
                      const look = getLook(id);
                      return look ? (
                        <button
                          key={id}
                          onClick={() => applyLook(look)}
                          title={look.blurb}
                          style={starterChip}
                        >
                          {look.name}
                        </button>
                      ) : null;
                    })}
                    <button
                      onClick={handleSurprise}
                      style={{ ...starterChip, background: C.spark }}
                    >
                      Surprise me
                    </button>
                  </div>
                </div>
              ) : (
                layers.map(layer => (
                  <StackRow
                    key={layer.id}
                    layer={layer}
                    active={layer.id === activeLayerId}
                    onSelect={() => setActiveLayer(layer.id === activeLayerId ? '' : layer.id)}
                    onRemove={() => removeLayer(layer.id)}
                    onSetting={(sid, v) => updateLayerSettings(layer.id, sid, v)}
                  />
                ))
              )}
            </div>

            {/* Effects + Looks menu (collapsible) */}
            <div
              style={{
                flex: fxCollapsed ? '0 0 auto' : '1 1 auto',
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                padding: '13px 20px 0',
              }}
            >
              <div
                onClick={() => setFxCollapsed(c => !c)}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <span style={{ fontWeight: 500, fontSize: 12, color: C.dim }}>
                  <span
                    style={{
                      display: 'inline-block',
                      marginRight: 7,
                      transform: fxCollapsed ? 'none' : 'rotate(90deg)',
                      transition: 'transform .15s',
                    }}
                  >
                    ▸
                  </span>
                  {chip === 'Looks' ? 'Looks' : 'Effects'}
                </span>
                <span style={{ fontSize: 11, color: C.dim }}>
                  {chip === 'Looks' ? LOOKS.length : totalCount}
                </span>
              </div>
              {!fxCollapsed ? (
                <div
                  style={{
                    flex: '1 1 auto',
                    display: 'flex',
                    flexDirection: 'column',
                    minHeight: 0,
                    marginTop: 11,
                  }}
                >
                  <input
                    className="studio-input"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={chip === 'Looks' ? 'Search looks' : `Search ${totalCount} effects`}
                    style={{
                      background: C.raise,
                      border: 0,
                      outline: 'none',
                      borderRadius: 10,
                      padding: '0 12px',
                      height: 34,
                      color: C.ink,
                      fontSize: 13,
                      marginBottom: 11,
                      fontFamily: FONT,
                    }}
                  />
                  <div
                    className="studio-scroll"
                    style={{
                      display: 'flex',
                      gap: 6,
                      overflowX: 'auto',
                      marginBottom: 13,
                      paddingBottom: 2,
                    }}
                  >
                    {CATS.map(c => (
                      <button
                        key={c}
                        onClick={() => setChip(c)}
                        style={{
                          flex: '0 0 auto',
                          fontSize: 12,
                          fontWeight: 500,
                          fontFamily: FONT,
                          color: chip === c ? C.ink : C.dim,
                          background: chip === c ? C.raise : 'none',
                          border: 0,
                          borderRadius: 999,
                          padding: '7px 11px',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                  <div
                    className="studio-scroll"
                    style={{
                      flex: 1,
                      overflow: 'auto',
                      display: 'grid',
                      gridTemplateColumns: chip === 'Looks' ? '1fr' : '1fr 1fr',
                      gap: 11,
                      paddingBottom: 12,
                      alignContent: 'start',
                      minHeight: 160,
                    }}
                  >
                    {chip === 'Looks'
                      ? filteredLooks.map(look => (
                          <LookCard key={look.id} look={look} onApply={applyLook} />
                        ))
                      : filteredEffects.map(e => (
                          <Tile
                            key={e.id}
                            previewId={e.id}
                            imageUrl={selectedImage}
                            label={effectLabel(e.id)}
                            applied={appliedIds.has(e.id)}
                            onClick={() => toggleEffect(e.id)}
                          />
                        ))}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Compose footer — mood + Surprise + calm↔wild */}
            <div
              style={{
                flex: '0 0 auto',
                borderTop: `1px solid ${C.hair}`,
                padding: '12px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 11,
              }}
            >
              <div className="studio-scroll" style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>
                {MOOD_IDS.map(m => (
                  <button key={m} onClick={() => handleMood(m)} style={moodChipStyle(m === moodId)}>
                    {cap(m)}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 13 }}>
                <button
                  onClick={handleSurprise}
                  style={{
                    flex: '0 0 auto',
                    background: C.spark,
                    color: C.ink,
                    border: 0,
                    borderRadius: 10,
                    height: 36,
                    padding: '0 16px',
                    fontSize: 13,
                    fontWeight: 500,
                    cursor: 'pointer',
                    fontFamily: FONT,
                    boxShadow: '0 4px 16px rgba(245,48,1,.22)',
                  }}
                >
                  Surprise
                </button>
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 9 }}>
                  <span style={{ fontSize: 11, color: C.dim }}>calm</span>
                  <Slider min={0} max={1} step={0.01} value={wildness} onChange={handleWildness} />
                  <span style={{ fontSize: 11, color: C.dim }}>wild</span>
                </div>
              </div>
            </div>
          </aside>
        ) : null}
      </div>

      {/* drop-anywhere overlay — calm Cinnabar inset ring, no dashed box */}
      {dragging ? (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 80,
            pointerEvents: 'none',
            background: 'rgba(11,11,12,0.55)',
            boxShadow: `inset 0 0 0 2px ${C.spark}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 17, fontWeight: 500, color: C.ink }}>Release to open</div>
            <div style={{ fontSize: 12.5, color: C.dim, marginTop: 6 }}>
              {selectedImage ? 'replaces the current photo' : 'drop your photo'}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const popOpt: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '9px 11px',
  borderRadius: 8,
  cursor: 'pointer',
};

const starterChip: React.CSSProperties = {
  background: C.raise,
  color: C.ink,
  border: 0,
  borderRadius: 10,
  padding: '8px 14px',
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
  fontFamily: FONT,
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function moodChipStyle(active: boolean): React.CSSProperties {
  return {
    flex: '0 0 auto',
    fontSize: 12,
    fontWeight: 500,
    fontFamily: FONT,
    color: active ? C.ink : C.dim,
    background: active ? C.raise : 'none',
    border: 0,
    borderRadius: 999,
    padding: '6px 11px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

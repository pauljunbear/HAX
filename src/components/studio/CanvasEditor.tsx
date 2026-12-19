import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Check,
  ChevronDown,
  Ellipsis,
  Eye,
  EyeOff,
  FolderHeart,
  FolderOpen,
  Frame,
  Grid2X2,
  Images,
  Layers,
  LayoutGrid,
  Lock,
  PanelsTopLeft,
  Plus,
  Redo2,
  Scan,
  Shuffle,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import { BLENDS, TONES, type BlendMode, type Tone } from '@/lib/effects/blend';
import { hasSelection } from '@/lib/mask';
import type { Subject } from '@/lib/subject';
import { MOOD_IDS, MOODS } from '@/lib/randomizer/effectMeta';
import { MAX_LAYERS, parseLayer } from '@/lib/recipe';
import { effects, labelFor, mixes, type Choice } from './catalogChoices';
import { moveLayer, pairings, removeLayer, replaceLayer, type Edit } from './document';
import { EffectPicker } from './EffectPicker';
import { Tile, useThumbnails } from './useThumbnails';
import { CanvasHandles, CustomTextBar, supportsCustomText } from './CanvasHandles';
import { QuietBrushOverlay, QuietMaskBar, type QuietBrushState } from './QuietMaskBar';
import { QuickDial } from './QuickDial';
import { QuickPills } from './QuickPills';
import Stage, { type usePreviewSize } from './Stage';
import { raster } from './surface';
import {
  warmBatchShoot,
  warmBrushDialog,
  warmContactSheet,
  warmDirectionsWall,
  warmFullStudioWorkspace,
  warmMockupStage,
  warmMyLooks,
  warmQuickSubject,
  warmReferenceMatch,
} from './lazyDialogs';

const featured = [
  'unifiedGlitch',
  'linocut',
  'gradientMap',
  'unifiedPrint',
  'advancedDithering',
  'heatmap',
  'unifiedPattern',
  'cutout',
  'unifiedWarp',
].map(id => effects.find(item => item.id === id)!);

const graphicSpotlight = [
  'refractiveGlass',
  'turingPrint',
  'plotterFlow',
  'stippleField',
  'blindDeboss',
  'thinFilm',
  'kineticType',
  'dctSculptor',
  'altDarkroom',
  'threadLoom',
  'risoPrint',
  'engraving',
  'asciiArt',
  'pixelCascade',
  'overprint',
]
  .map(id => effects.find(item => item.id === id))
  .filter((item): item is Choice => !!item);

const prioritized = [...featured, ...graphicSpotlight];
const catalog = [...prioritized, ...effects.filter(item => !prioritized.includes(item))];

const formatBlend = (mode: BlendMode) =>
  mode
    .split('-')
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join(' ');

const formatTone = (tone: Tone) =>
  tone === 'all' ? 'All tones' : tone[0].toUpperCase() + tone.slice(1);

type Props = {
  brand: React.ReactNode;
  exportMenu: React.ReactNode;
  filename: string;
  image: HTMLImageElement | null;
  resolution: ReturnType<typeof usePreviewSize>;
  edit: Edit;
  previewRecipe?: Edit['recipe'];
  set: (edit: Edit) => void;
  warn: (text: string) => void;
  held: boolean;
  setHeld: (held: boolean) => void;
  begin: () => void;
  endDrag?: () => void;
  select: (index: number) => void;
  undo?: () => void;
  redo?: () => void;
  onRemix?: (mood?: string) => void;
  onMood?: (mood: string) => void;
  onDirections?: () => void;
  onMatch?: () => void;
  onBatch?: () => void;
  onMockup?: () => void;
  open: () => void;
  studio: () => void;
  sheet: () => void;
  looks: () => void;
  mask: (index: number, trigger: HTMLButtonElement) => void;
};

function PhotoGesture({
  edit,
  set,
  held,
  setHeld,
  begin,
}: Pick<Props, 'edit' | 'set' | 'held' | 'setHeld' | 'begin'>) {
  const layer = edit.recipe.layers[edit.active];
  const canDrag = layer?.visible && !layer.animation;
  const drag = useRef<{
    id: number;
    x: number;
    opacity: number;
    span: number;
    moved: boolean;
    timer: number;
  } | null>(null);
  const [adjusting, show] = useState(false);
  useEffect(() => {
    const release = () => {
      window.clearTimeout(drag.current?.timer);
      drag.current = null;
      setHeld(false);
      show(false);
    };
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z'))
        release();
    };
    window.addEventListener('blur', release);
    window.addEventListener('keydown', cancel);
    return () => {
      window.removeEventListener('blur', release);
      window.removeEventListener('keydown', cancel);
      window.clearTimeout(drag.current?.timer);
    };
  }, [setHeld]);
  const hint = canDrag
    ? 'Drag left or right for strength. Hold for original.'
    : 'Hold for original';
  return (
    <button
      className="q-touch"
      aria-label={hint}
      title={hint}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          opacity: layer?.opacity ?? 0,
          span: Math.min(360, event.currentTarget.clientWidth * 0.72),
          moved: false,
          timer: window.setTimeout(() => setHeld(true), 160),
        };
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (!start || event.pointerId !== start.id || !canDrag) return;
        const delta = event.clientX - start.x;
        if (!start.moved) {
          if (Math.abs(delta) < 4) return;
          window.clearTimeout(start.timer);
          start.moved = true;
          begin();
          setHeld(false);
          show(true);
        }
        const opacity = Math.min(
          1,
          Math.max(0, Math.round((start.opacity + delta / start.span) * 100) / 100)
        );
        if (opacity !== layer.opacity) set(replaceLayer(edit, edit.active, { opacity }));
      }}
      onLostPointerCapture={event => {
        if (event.pointerId !== drag.current?.id) return;
        window.clearTimeout(drag.current.timer);
        drag.current = null;
        setHeld(false);
        show(false);
      }}
      onKeyDown={e => {
        if (e.key === ' ' || e.key === 'Enter') setHeld(true);
        if (canDrag && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          const opacity = Math.min(
            1,
            Math.max(0, layer.opacity + (e.key === 'ArrowRight' ? 0.01 : -0.01))
          );
          if (opacity !== layer.opacity) set(replaceLayer(edit, edit.active, { opacity }));
        }
      }}
      onKeyUp={() => setHeld(false)}
      onBlur={() => setHeld(false)}
    >
      {adjusting && !held && <span>Strength {Math.round(layer.opacity * 100)}%</span>}
    </button>
  );
}

type Panel = 'more' | 'layers' | 'add' | 'replace' | 'mixes';

export default function CanvasEditor({
  brand,
  exportMenu,
  image,
  filename,
  resolution,
  edit,
  previewRecipe = edit.recipe,
  set,
  warn,
  held,
  setHeld,
  begin,
  endDrag,
  select,
  undo,
  redo,
  onRemix,
  onMood,
  onDirections,
  onMatch,
  onBatch,
  onMockup,
  open,
  studio,
  sheet,
  looks,
  mask,
}: Props) {
  const [panel, show] = useState<Panel>();
  const popup = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const stack = useRef<HTMLButtonElement>(null);
  const thumbs = useThumbnails(image);
  const { layers } = edit.recipe;
  const current = layers[edit.active];
  const canAdd = layers.length < MAX_LAYERS;
  const lockedCount = layers.filter(l => l.locked).length;
  const append = !current || !current.visible || !!current.animation || panel === 'add';

  const recommended = useMemo(() => {
    if (!layers.length) return [];
    return pairings(edit)
      .map(id => effects.find(e => e.id === id))
      .filter((e): e is Choice => !!e);
  }, [edit, layers.length]);

  useLayoutEffect(() => {
    if (panel !== 'more' && panel !== 'layers') return;
    const trigger = panel === 'more' ? more.current : stack.current;
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!popup.current?.contains(target) && !trigger?.contains(target)) show(undefined);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        show(undefined);
        trigger?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [panel]);

  function choose(item: Choice) {
    show(undefined);
    if (item.replace) {
      const nextLayers = item.layers.map(parseLayer);
      set({
        ...edit,
        name: item.title,
        active: nextLayers.length ? nextLayers.length - 1 : -1,
        recipe: {
          version: 1,
          mix: item.mix ?? 1,
          layers: nextLayers,
        },
      });
      return;
    }
    if (append && !canAdd) return warn('Remove a layer before adding another effect.');
    const layer = parseLayer(item.layers[0]);
    const name = layers.length + Number(append) === 1 ? item.title : 'Custom stack';
    if (append) {
      set({
        ...edit,
        name,
        active: layers.length,
        recipe: { ...edit.recipe, layers: [...layers, layer] },
      });
    } else {
      const next = replaceLayer(edit, edit.active, {
        effectId: layer.effectId,
        settings: layer.settings,
      });
      set({ ...next, name });
    }
  }

  function run(action: () => void) {
    show(undefined);
    action();
  }
  const selected = featured.findIndex(c => c.id === current?.effectId);
  const middle = Math.floor(featured.length / 2);
  const center = selected < 0 ? middle : selected;
  const prints = featured.map(
    (_, i) => featured[(i + center + featured.length - middle) % featured.length]
  );
  if (current && selected < 0) {
    const other = effects.find(c => c.id === current.effectId);
    if (other) {
      prints.splice(middle, 0, other);
      prints.pop();
    }
  }
  // Keep the base still while dragging. Only the large photo should redraw at pointer speed.
  const target = previewRecipe.layers[edit.active];
  const contextual =
    previewRecipe.layers.length > 1 ||
    previewRecipe.mix !== 1 ||
    target?.mask ||
    target?.blend ||
    target?.tone ||
    (target && target.opacity !== 1);
  const protect = !!target && (!target.visible || !!target.animation);
  const base = contextual || protect ? previewRecipe : undefined;
  const activePreview = useMemo(() => {
    if (!target || protect) return undefined;
    const effect = effects.find(c => c.id === target.effectId);
    return (
      effect && {
        ...effect,
        id: 'current:' + JSON.stringify([target.effectId, target.settings]),
        layers: [target],
      }
    );
  }, [target, protect]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const focusChoice = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    focusChoice.current?.focus({ preventScroll: true });
    focusChoice.current = null;
  });
  const hasLayer = !!current;
  const [quietBrush, setQuietBrush] = useState<QuietBrushState>({
    active: false,
    tool: 'paint',
    size: 'm',
  });
  const [extractingSubject, setExtractingSubject] = useState(false);
  const subjectCache = useRef<{ src: string; subject: Subject } | null>(null);
  const latestStateRef = useRef({ imageSrc: image?.src, edit });
  useLayoutEffect(() => {
    latestStateRef.current = { imageSrc: image?.src, edit };
  });
  const selectQuickSubject = async (inverted: boolean) => {
    if (!current || !image) return;
    const src = image.src;
    const targetLayerIdx = edit.active;
    if (subjectCache.current?.src === src) {
      set(
        replaceLayer(edit, targetLayerIdx, {
          mask: {
            inverted,
            strokes: current.mask?.strokes ?? [],
            subject: subjectCache.current.subject,
          },
        })
      );
      return;
    }
    setExtractingSubject(true);
    try {
      const { extractQuickSubject } = await import('@/lib/effects/quickSubject');
      const sample = raster(image, 480);
      const subject = extractQuickSubject(sample);
      if (!subject) {
        warn('Could not separate a clear subject. Try Brush mode to paint directly.');
        return;
      }
      subjectCache.current = { src, subject };
      const latest = latestStateRef.current;
      if (latest.imageSrc !== src) return;
      const latestLayer = latest.edit.recipe.layers[latest.edit.active];
      if (!latestLayer) return;
      set(
        replaceLayer(latest.edit, latest.edit.active, {
          mask: {
            inverted,
            strokes: latestLayer.mask?.strokes ?? [],
            subject,
          },
        })
      );
    } catch {
      warn('Subject split failed on this photo. Try Brush mode.');
    } finally {
      setExtractingSubject(false);
    }
  };
  const [taught, teach] = useState(false);
  useEffect(() => {
    if (taught || !hasLayer || !image) return;
    const id = window.setTimeout(() => teach(true), 4000);
    return () => window.clearTimeout(id);
  }, [taught, hasLayer, image]);
  const title = current ? labelFor(current.effectId) : 'Choose an effect';
  const pickerMode = panel === 'add' || protect || !current ? 'add' : 'replace';
  const pickerReplaceAt = panel === 'add' || protect || !current ? undefined : edit.active;
  const pickerBase =
    panel === 'add' && layers.length
      ? edit.recipe
      : protect
        ? previewRecipe
        : pickerMode === 'replace'
          ? base
          : undefined;
  return (
    <div
      className="q-editor"
      id="editor"
      tabIndex={-1}
      onPointerDown={() => teach(true)}
      onKeyDown={() => teach(true)}
      style={
        {
          '--photo-aspect': image ? image.naturalWidth / image.naturalHeight : 1,
        } as React.CSSProperties
      }
    >
      <header className="q-head">
        {brand}
        <button className="q-open" aria-label="Open photo or recipe" onClick={open}>
          <FolderOpen />
          <span>Open</span>
        </button>
        <div className="q-spacer" />
        <button aria-label="Undo" title="Undo (⌘Z)" disabled={!undo} onClick={undo}>
          <Undo2 />
        </button>
        <button aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!redo} onClick={redo}>
          <Redo2 />
        </button>
        {onDirections && (
          <button
            className="q-wall"
            aria-label="Directions Wall"
            title="Explore 16 live directions of this photo"
            disabled={!image}
            onPointerEnter={warmDirectionsWall}
            onFocus={warmDirectionsWall}
            onClick={onDirections}
          >
            <Grid2X2 />
            <span>Directions</span>
          </button>
        )}
        {onRemix && (
          <button
            className="q-remix"
            aria-label="Remix"
            title={
              lockedCount
                ? `Remix unlocked layers (${lockedCount} locked)`
                : `Remix (${MOODS[edit.mood]?.name ?? 'Graphic'})`
            }
            onClick={() => onRemix()}
          >
            <Shuffle />
            <span>Remix</span>
          </button>
        )}
        <div className="q-menu">
          <button
            ref={stack}
            className="q-layers"
            aria-label="Layers"
            aria-expanded={panel === 'layers'}
            onClick={() => show(panel === 'layers' ? undefined : 'layers')}
          >
            <Layers />
            {!!layers.length && <span>{layers.length}</span>}
          </button>
          {panel === 'layers' && (
            <div className="q-popup q-stack" ref={popup}>
              <h2>
                Layers{' '}
                <button aria-label="Close layers" onClick={() => run(() => stack.current?.focus())}>
                  <X />
                </button>
              </h2>
              <div className="q-list">
                {layers.map((l, i) => {
                  const name = labelFor(l.effectId);
                  return (
                    <div className="q-row" key={i} data-current={edit.active === i}>
                      <button
                        aria-label={(l.visible ? 'Hide ' : 'Show ') + name}
                        onClick={() => set(replaceLayer(edit, i, { visible: !l.visible }))}
                      >
                        {l.visible ? <Eye /> : <EyeOff />}
                      </button>
                      <button
                        className="q-row-title"
                        aria-pressed={edit.active === i}
                        onClick={() =>
                          run(() => {
                            select(i);
                            stack.current?.focus();
                          })
                        }
                      >
                        <span>{name}</span>
                        {l.mask && hasSelection(l.mask) && <Brush />}
                      </button>
                      <button
                        className={l.locked ? 'q-lock-on' : undefined}
                        aria-label={(l.locked ? 'Unlock ' : 'Lock ') + name}
                        aria-pressed={l.locked}
                        title={l.locked ? 'Locked for remix' : 'Lock for remix'}
                        onClick={() => set(replaceLayer(edit, i, { locked: !l.locked }))}
                      >
                        {l.locked ? <Lock /> : <Unlock />}
                      </button>
                      <button
                        title="Move earlier"
                        aria-label={'Move ' + name + ' earlier'}
                        disabled={!i}
                        onClick={() => set(moveLayer(edit, i, i - 1))}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        title="Move later"
                        aria-label={'Move ' + name + ' later'}
                        disabled={i === layers.length - 1}
                        onClick={() => set(moveLayer(edit, i, i + 1))}
                      >
                        <ArrowDown />
                      </button>
                      <button
                        aria-label={'Remove ' + name}
                        title="Remove"
                        onClick={() => set(removeLayer(edit, i))}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  );
                })}
              </div>
              {current && (
                <div className="q-compose">
                  <label>
                    <span>Blend</span>
                    <select
                      aria-label="Blend mode"
                      value={current.blend ?? 'normal'}
                      onChange={e => {
                        const blend = e.target.value as BlendMode;
                        set(
                          replaceLayer(edit, edit.active, {
                            blend: blend === 'normal' ? undefined : blend,
                          })
                        );
                      }}
                    >
                      {BLENDS.map(mode => (
                        <option key={mode} value={mode}>
                          {formatBlend(mode)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Tone</span>
                    <select
                      aria-label="Tone range"
                      value={current.tone ?? 'all'}
                      onChange={e => {
                        const tone = e.target.value as Tone;
                        set(
                          replaceLayer(edit, edit.active, {
                            tone: tone === 'all' ? undefined : tone,
                          })
                        );
                      }}
                    >
                      {TONES.map(tone => (
                        <option key={tone} value={tone}>
                          {formatTone(tone)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              {onRemix && (
                <div className="q-remix-box">
                  {onMood && (
                    <label>
                      <span>Remix mood</span>
                      <select
                        aria-label="Remix mood"
                        value={edit.mood}
                        onChange={e => onMood(e.target.value)}
                      >
                        {MOOD_IDS.map(id => (
                          <option key={id} value={id}>
                            {MOODS[id].name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <small>
                    {lockedCount
                      ? `${lockedCount} locked for remix.`
                      : 'Lock a layer to keep it when remixing.'}
                  </small>
                </div>
              )}
              <button
                disabled={!canAdd}
                onClick={() => {
                  stack.current?.focus();
                  show('add');
                }}
              >
                <Plus />
                Add layer
              </button>
              {current && (
                <button
                  disabled={!current.visible}
                  onPointerEnter={warmBrushDialog}
                  onFocus={warmBrushDialog}
                  onClick={() => run(() => mask(edit.active, stack.current!))}
                >
                  <Brush />
                  Paint mask
                </button>
              )}
            </div>
          )}
        </div>
        <div className="q-menu">
          <button
            aria-label="More options"
            title="More options"
            aria-expanded={panel === 'more'}
            ref={more}
            onClick={() => show(panel === 'more' ? undefined : 'more')}
          >
            <Ellipsis />
          </button>
          {panel === 'more' && (
            <div ref={popup} className="q-popup">
              <div className="q-info">
                <b>{filename}</b>
                {image && (
                  <small>
                    {image.naturalWidth} × {image.naturalHeight}
                  </small>
                )}
              </div>
              {onDirections && (
                <button
                  disabled={!image}
                  onPointerEnter={warmDirectionsWall}
                  onFocus={warmDirectionsWall}
                  onClick={() => run(onDirections)}
                >
                  <Grid2X2 />
                  Directions wall (16-up)
                </button>
              )}
              {onMatch && (
                <button
                  disabled={!image}
                  onPointerEnter={warmReferenceMatch}
                  onFocus={warmReferenceMatch}
                  onClick={() => run(onMatch)}
                >
                  <Wand2 />
                  Match reference photo
                </button>
              )}
              {onBatch && (
                <button
                  disabled={!image}
                  onPointerEnter={warmBatchShoot}
                  onFocus={warmBatchShoot}
                  onClick={() => run(onBatch)}
                >
                  <Images />
                  GPU batch shoot &amp; zine
                </button>
              )}
              {onMockup && (
                <button
                  disabled={!image}
                  onPointerEnter={warmMockupStage}
                  onFocus={warmMockupStage}
                  onClick={() => run(onMockup)}
                >
                  <Frame />
                  Ink kit &amp; physical mockup
                </button>
              )}
              <button
                onClick={() => {
                  more.current?.focus();
                  show('mixes');
                }}
              >
                <Sparkles />
                Graphic mixes
              </button>
              <button
                onPointerEnter={warmFullStudioWorkspace}
                onFocus={warmFullStudioWorkspace}
                onClick={studio}
              >
                <PanelsTopLeft />
                Full studio
              </button>
              <button onPointerEnter={warmMyLooks} onFocus={warmMyLooks} onClick={() => run(looks)}>
                <FolderHeart />
                My looks
              </button>
              <button
                onPointerEnter={warmContactSheet}
                onFocus={warmContactSheet}
                onClick={() => run(sheet)}
              >
                <Grid2X2 />
                Contact sheet
              </button>
              {resolution.canProof && (
                <button onClick={() => run(() => resolution.setFullSize(!resolution.fullSize))}>
                  <Scan />
                  Full resolution {resolution.fullSize && <Check />}
                </button>
              )}
              <div className="q-info">
                Hold the photo for the original.
                <br />
                Drag left or right for strength.
              </div>
            </div>
          )}
        </div>
        {exportMenu}
      </header>
      <Stage
        quiet
        key={image?.src}
        resolution={resolution}
        image={image}
        recipe={edit.recipe}
        held={held}
        setHeld={setHeld}
        onError={warn}
      >
        {quietBrush.active && current && current.visible && !current.animation ? (
          <QuietBrushOverlay
            brush={quietBrush}
            mask={current.mask}
            otherLayers={layers.filter((_, idx) => idx !== edit.active)}
            onBeginStroke={begin}
            onEndStroke={endDrag}
            onChangeMask={nextMask => set(replaceLayer(edit, edit.active, { mask: nextMask }))}
          />
        ) : (
          <>
            <PhotoGesture {...{ edit, set, begin, held, setHeld }} />
            <CanvasHandles
              layer={current}
              onBeginDrag={begin}
              onUpdateSettings={patch => {
                if (!current) return;
                set(
                  replaceLayer(edit, edit.active, {
                    settings: { ...current.settings, ...patch },
                  })
                );
              }}
            />
          </>
        )}
      </Stage>
      <div className="q-tools">
        {edit.recipe.mix === 0 ? (
          <button
            className="q-hint"
            onClick={() => set({ ...edit, recipe: { ...edit.recipe, mix: 1 } })}
          >
            Mix is off. Restore mix
          </button>
        ) : (
          !taught &&
          current?.visible &&
          !current.animation &&
          image && <span className="q-hint">Hold photo to compare. Drag to adjust strength.</span>
        )}
        <div className="q-controls">
          <button
            className="q-effect"
            title={title}
            aria-label={'Browse effects, ' + title}
            onClick={() => show(append ? 'add' : 'replace')}
          >
            <span>{title}</span>
            <ChevronDown />
          </button>
          {current &&
            (current.visible ? (
              <QuickDial edit={edit} set={set} />
            ) : (
              <button onClick={() => set(replaceLayer(edit, edit.active, { visible: true }))}>
                <EyeOff />
                Show layer
              </button>
            ))}
        </div>
        {current &&
          current.visible &&
          !current.animation &&
          supportsCustomText(current.effectId) && (
            <CustomTextBar
              value={current.text ?? ''}
              effectId={current.effectId}
              onChange={text =>
                set(
                  replaceLayer(edit, edit.active, {
                    text: text.trim().length > 0 ? text : undefined,
                  })
                )
              }
            />
          )}
        <div className="q-pills-slot">
          <QuickPills edit={edit} set={set} />
        </div>
        {current && current.visible && !current.animation && image && (
          <div onPointerEnter={warmQuickSubject} onFocus={warmQuickSubject}>
            <QuietMaskBar
              mask={current.mask}
              brush={quietBrush}
              extracting={extractingSubject}
              onSelectWhole={() => set(replaceLayer(edit, edit.active, { mask: undefined }))}
              onSelectSubject={inv => void selectQuickSubject(inv)}
              onChangeBrush={setQuietBrush}
              onChangeMask={nextMask => set(replaceLayer(edit, edit.active, { mask: nextMask }))}
            />
          </div>
        )}
        <div className="q-deck">
          <button
            className="q-edge"
            aria-label="All effects"
            title="All effects and mixes"
            onClick={() => show('replace')}
          >
            <LayoutGrid />
          </button>
          <div
            className="q-prints"
            key={image?.src}
            role="group"
            aria-label="Featured effects"
            onTouchStart={event => {
              const t = event.touches[0];
              swipe.current = event.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
            }}
            onTouchEnd={event => {
              const start = swipe.current;
              swipe.current = null;
              if (!start) return;
              const t = event.changedTouches[0];
              const dx = t.clientX - start.x;
              if (Math.abs(dx) < 26 || Math.abs(dx) < Math.abs(t.clientY - start.y)) return;
              choose(prints[middle + (dx < 0 ? 1 : -1)]);
            }}
            onKeyDown={e => {
              if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
              e.preventDefault();
              const tiles = Array.from(e.currentTarget.querySelectorAll('button'));
              const focused = tiles.indexOf(e.target as HTMLButtonElement);
              const step = e.key === 'ArrowRight' ? 1 : -1;
              const index = (focused + step + tiles.length) % tiles.length;
              focusChoice.current = tiles[index];
              choose(prints[index]);
            }}
          >
            {prints.map((item, i) => (
              <div
                key={item.id}
                className="q-print"
                style={{ '--i': i - middle, '--rise': (i - middle) ** 2 } as React.CSSProperties}
              >
                <Tile
                  thumbs={thumbs}
                  choice={item.id === current?.effectId && activePreview ? activePreview : item}
                  base={base}
                  replaceAt={protect || !current ? undefined : edit.active}
                  title={
                    protect || !current
                      ? 'Add ' + item.title
                      : item.id === current.effectId
                        ? title
                        : 'Replace ' + title + ' with ' + item.title
                  }
                  selected={item.id === current?.effectId}
                  apply={() => {
                    if (append || item.id !== current?.effectId) choose(item);
                  }}
                />
              </div>
            ))}
          </div>
          <button
            className="q-edge"
            aria-label="Add layer"
            title="Add layer"
            disabled={!canAdd}
            onClick={() => show('add')}
          >
            <Plus />
          </button>
        </div>
      </div>
      {(panel === 'replace' || panel === 'add' || panel === 'mixes') && (
        <EffectPicker
          mode={pickerMode}
          initialTab={panel === 'mixes' ? 'mixes' : 'effects'}
          base={pickerBase}
          replaceAt={pickerReplaceAt}
          thumbs={thumbs}
          choices={catalog}
          mixes={panel !== 'add' ? mixes : undefined}
          recommended={pickerMode === 'add' ? recommended : undefined}
          active={pickerMode === 'replace' ? current?.effectId : undefined}
          activeMix={edit.name}
          close={() => show(undefined)}
          choose={choose}
        />
      )}
    </div>
  );
}

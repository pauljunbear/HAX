'use client';

import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  Play,
  ListVideo,
  Aperture,
  Film,
  GalleryHorizontalEnd,
  Fingerprint,
  Grid2X2,
  FolderHeart,
  ArrowDownToLine,
  ChevronDown,
  FileJson,
  FolderOpen,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  Shuffle,
  Undo2,
  X,
  Bookmark,
  Undo,
  BookOpen,
  Wand2,
  Images,
  Frame,
} from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { getLook } from '@/lib/looks/looks';
import { parseLayer, parseRecipe, stringifyRecipe, MAX_LAYERS } from '@/lib/recipe';
import { MOOD_IDS, MOODS } from '@/lib/randomizer/effectMeta';
import { randSeed } from '@/lib/randomizer/seed';
import {
  timeline,
  preserveLayerKeys,
  history,
  initial,
  remix,
  replaceLayer,
  type Edit,
} from './document';
import {
  loadImage,
  isPhoto,
  download,
  exportFrame,
  exportSvgFrame,
  exportPlatesFrame,
} from './surface';
import type { DirectionPreset } from './DirectionsWall';
import { CanvasHandles } from './CanvasHandles';
import CanvasEditor from './CanvasEditor';
import Library from './Library';
import { useSavedLooks } from './savedLooks';
import { emptySheet, MAX_PHOTOS } from './sheet';
import Controls, { Range } from './Controls';
import Stage, { usePreviewSize } from './Stage';
import { hasSelection } from '@/lib/mask';
import { blockedPress } from './pressProof';
import { canUseTimeline, timelineTracks, effectTracks } from '@/lib/timeline';
import {
  LazyBatchShootDialog,
  LazyBrushDialog,
  LazyContactSheet,
  LazyDirectionsWall,
  LazyInspectDialog,
  LazyMaskMotionDialog,
  LazyMockupStageModal,
  LazyMyLooks,
  LazyPrintRoom,
  LazyRecipeExplorer,
  LazyReferenceMatchDialog,
  LazyStockLibrary,
  LazyTextureLab,
  LazyTimelineDialog,
  LazyTransitionDialog,
  warmBatchShoot,
  warmContactSheet,
  warmDirectionsWall,
  warmInspectDialog,
  warmMockupStage,
  warmMyLooks,
  warmPrintRoom,
  warmRecipeExplorer,
  warmReferenceMatch,
  warmStockLibrary,
  warmTextureLab,
  warmTimelineDialog,
  warmTransitionDialog,
} from './lazyDialogs';

const SVG_EFFECT_IDS = new Set(['plotterFlow', 'stippleField', 'kineticType', 'threadLoom']);
const PLATE_EFFECT_IDS = new Set(['risoPrint', 'overprint', 'altDarkroom', 'turingPrint']);
const canExportSvgFast = (
  layers: readonly { effectId: string; visible?: boolean; opacity?: number }[]
) =>
  layers.some(l => l.visible !== false && (l.opacity ?? 1) > 0 && SVG_EFFECT_IDS.has(l.effectId));
const canExportPlatesFast = (
  layers: readonly { effectId: string; visible?: boolean; opacity?: number }[]
) =>
  layers.some(l => l.visible !== false && (l.opacity ?? 1) > 0 && PLATE_EFFECT_IDS.has(l.effectId));

function lookEdit(id: string) {
  const look = getLook(id);
  return look ? initial(parseRecipe({ version: 1, layers: look.layers }), look.name) : initial();
}
function getParams() {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}
function defaultEdit(existing: string | null, simple: boolean) {
  const demo = getParams().get('demo');
  if (existing || demo === 'blank' || getParams().has('example'))
    return simple ? { ...initial(), mood: 'graphic' } : initial();
  if (simple && !demo)
    return {
      ...initial(
        { version: 1, mix: 1, layers: [parseLayer({ effectId: 'advancedDithering' })] },
        'Dithering'
      ),
      mood: 'graphic',
    };
  return lookEdit(demo?.startsWith('look:') ? demo.slice(5) : 'kodachrome-summer');
}
const message = (e: unknown) => (e instanceof Error ? e.message : 'Could not complete this edit.');
const isEditor = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.matches('input,select,textarea') || target.isContentEditable);

export default function StudioApp({ startSimple = false }: { startSimple?: boolean }) {
  const [simple, setSimple] = useState(
    () =>
      startSimple && !getParams().has('lab') && !getParams().has('sheet') && !getParams().has('tab')
  );
  const [existing] = useState(() => useAppStore.getState().selectedImage);
  const [state, dispatch] = useReducer(history, existing, x => timeline(defaultEdit(x, simple)));
  const edit = state.current;
  const { recipe } = edit;
  const { layers } = recipe;
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const resolution = usePreviewSize(image);
  const { setFullSize } = resolution;
  const [activeFile, setActiveFile] = useState<File | null>(null);
  const [filename, setFilename] = useState('Studio sample');
  const library = useSavedLooks();
  const [myLooks, manage] = useState(false);
  const [wallOpen, setWallOpen] = useState(false);
  const [sheet, setSheet] = useState(emptySheet);
  const stockFiles = React.useMemo(
    () => sheet.files.filter(f => !sheet.settings.get(f)?.excluded),
    [sheet]
  );
  const [showSheet, openSheet] = useState(false);
  const [sheetError, setSheetError] = useState('');
  const [inspect, setInspect] = useState(false);
  const [transition, setTransition] = useState(false);
  const [showTimeline, openTimeline] = useState(false);
  const timelineButton = useRef<HTMLButtonElement>(null);
  const trackCount = timelineTracks(recipe).length + effectTracks(recipe).length;
  const closeTimeline = () => {
    openTimeline(false);
    requestAnimationFrame(() => timelineButton.current?.focus());
  };
  const [exploring, explore] = useState(false);
  const explorerButton = useRef<HTMLButtonElement>(null);
  function closeExplorer() {
    explore(false);
    requestAnimationFrame(() => explorerButton.current?.focus());
  }
  const [stocks, openStocks] = useState<
    'library' | 'blind' | 'develop' | 'fitting' | 'collection'
  >();
  const stockButton = useRef<HTMLButtonElement>(null);
  const stockRoll = getParams().get('roll');
  const closeStocks = () => {
    openStocks(undefined);
    requestAnimationFrame(() => stockButton.current?.focus());
  };
  const [print, openPrint] = useState<string>();
  const printButton = useRef<HTMLButtonElement>(null);
  const closePrint = () => {
    openPrint(undefined);
    requestAnimationFrame(() => printButton.current?.focus());
  };
  const [lab, openLab] = useState(false);
  const [brush, setBrush] = useState<{
    index: number;
    trigger?: HTMLButtonElement;
    motion?: boolean;
    photo: HTMLImageElement;
    stack: Edit['recipe'];
  }>();
  const closeBrush = () => {
    setBrush(undefined);
    requestAnimationFrame(() =>
      (brush?.trigger?.isConnected ? brush.trigger : labButton.current)?.focus()
    );
  };
  const MaskEditor = brush?.motion ? LazyMaskMotionDialog : LazyBrushDialog;
  const [matchOpen, setMatchOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [mockupOpen, setMockupOpen] = useState(false);
  const [mockupArtCanvas, setMockupArtCanvas] = useState<HTMLCanvasElement | null>(null);
  const openMockup = () => {
    const liveCanvas =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLCanvasElement>('canvas[aria-label="Edited preview"]')
        : null;
    setMockupArtCanvas(liveCanvas);
    setMockupOpen(true);
  };
  const labButton = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState(false);
  const [menu, setMenu] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const { checkpoint } = state;
  const [example, setExample] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const transitionButton = useRef<HTMLButtonElement>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const currentURL = useRef<string | undefined>(undefined);
  const revision = useRef(0);
  const recipeRevision = useRef(0);
  const pendingPhoto = useRef<Promise<boolean>>(Promise.resolve(true));
  const stack = useRef<HTMLDivElement>(null);
  const pins = layers.filter(l => l.locked).length;
  const set = useCallback((value: Edit) => dispatch({ type: 'set', value }), []);
  const apply = (next: Edit) => {
    set(next);
    setFocus(false);
  };
  const name = filename.replace(/\.[^.]+$/, '') + '-imhax';
  const show = useCallback(
    async (
      source: string | HTMLImageElement,
      label: string,
      task: number,
      document?: Edit,
      file?: File
    ) => {
      const url = typeof source === 'string' ? source : '';
      const temporary = url.startsWith('blob:') && url !== existing;
      try {
        const img = typeof source === 'string' ? await loadImage(source) : source;
        if (task !== revision.current) return false;
        if (currentURL.current) URL.revokeObjectURL(currentURL.current);
        currentURL.current = temporary ? url : undefined;
        setBrush(undefined);
        openTimeline(false);
        explore(false);
        setFullSize(false);
        setImage(img);
        setActiveFile(file ?? null);
        setFilename(label);
        setHeld(false);
        setNotice('');
        if (document) {
          dispatch({ type: 'reset', value: document });
          if (
            url.startsWith('/examples/') &&
            getParams().get('sheet') !== 'study' &&
            document.recipe.mix
          ) {
            const tab = getParams().get('lab');
            if (tab === 'print') openPrint(getParams().get('print') ?? '');
            if (tab === 'timeline' && canUseTimeline(document.recipe)) openTimeline(true);
            const index = document.recipe.layers.findLastIndex(
              l => l.visible && l.opacity > 0 && hasSelection(l.mask)
            );
            if (index >= 0 && (tab === 'motion' || tab === 'mask'))
              setBrush({ photo: img, stack: document.recipe, index, motion: tab === 'motion' });
          }
        }
        return true;
      } catch (e) {
        if (task === revision.current) setNotice(message(e));
        return false;
      } finally {
        if (temporary && currentURL.current !== url) URL.revokeObjectURL(url);
      }
    },
    [setFullSize, existing, setNotice]
  );

  useEffect(() => {
    const task = ++revision.current;
    const slug = getParams().get('example');
    if (slug && /^[a-z0-9-]{1,100}$/.test(slug)) {
      pendingPhoto.current = fetch('/examples/' + slug + '.json')
        .then(r => {
          if (!r.ok) throw new Error('Example unavailable');
          return r.json();
        })
        .then(raw => {
          if (task !== revision.current) return false;
          const title = slug
            .replace(/^(effect|film|look|mix|preset|legacy)-/, '')
            .replace(/-/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());
          const doc = {
            ...initial(
              parseRecipe(raw),
              getLook(slug)?.name || getLook(slug.slice(5))?.name || title
            ),
            ...(startSimple ? { mood: 'graphic' } : {}),
          };
          const frame = getParams().get('frame');
          const photo =
            frame && /^(0[1-9]|10)$/.test(frame)
              ? '/examples/shoot/' + frame + '.jpg'
              : '/examples/source.jpg';
          return show(photo, 'Study photo', task, doc).then(ok => {
            if (ok) {
              setExample(true);
              if (
                getParams().get('lab') === 'texture' &&
                getParams().get('sheet') !== 'study' &&
                !blockedPress(doc.recipe)
              )
                openLab(true);
            }
            return ok;
          });
        })
        .catch(() => {
          if (task === revision.current) {
            setNotice('Could not load the example. Open a photo to continue.');
          }
          return false;
        });
    } else
      pendingPhoto.current = show(
        existing || '/studio-sample.jpg',
        existing ? 'Photo' : 'Studio sample',
        task
      );
    return () => {
      revision.current++;
      if (currentURL.current) URL.revokeObjectURL(currentURL.current);
    };
  }, [existing, show, startSimple]);

  const open = useCallback(
    async (file: File) => {
      const selection = ++recipeRevision.current;
      try {
        if (file.name.toLowerCase().endsWith('.json')) {
          if (file.size > 256 * 1024) throw new Error('Recipe exceeds 256 KB.');
          const task = revision.current;
          // The file picker can finish reading a recipe before its target photo decodes.
          const [text, loaded] = await Promise.all([file.text(), pendingPhoto.current]);
          if (!loaded || task !== revision.current || selection !== recipeRevision.current) return;
          const next = parseRecipe(JSON.parse(text));
          setBrush(undefined);
          openTimeline(false);
          explore(false);
          set({
            ...initial(next, file.name.replace(/\.json$/i, '')),
            ...(simple ? { mood: 'graphic' } : {}),
          });
          setNotice('');
          setFocus(false);
          return;
        }
        if (!isPhoto(file)) throw new Error('Open a photo or an imHAX JSON recipe.');
        pendingPhoto.current = show(
          URL.createObjectURL(file),
          file.name,
          ++revision.current,
          simple ? { ...initial(), mood: 'graphic' } : initial(),
          file
        );
        const pending = pendingPhoto.current;
        const loaded = await pending;
        if (!loaded && pending === pendingPhoto.current)
          pendingPhoto.current = Promise.resolve(true);
      } catch (e) {
        if (selection === recipeRevision.current) setNotice(message(e));
      }
    },
    [show, set, setNotice, simple]
  );

  function openFiles(list: FileList | null) {
    if (!list?.length) return;
    if (list.length === 1) {
      void open(list[0]);
      return;
    }
    if (list.length + sheet.files.length > MAX_PHOTOS) {
      setSheetError(
        'Choose up to ' +
          (MAX_PHOTOS - sheet.files.length) +
          ' more photos. The sheet holds ' +
          MAX_PHOTOS +
          '.'
      );
    } else {
      setSheetError('');
      setSheet({ ...sheet, files: [...sheet.files, ...Array.from(list)] });
    }
    openSheet(true);
  }

  function editFile(file: File) {
    recipeRevision.current++;
    pendingPhoto.current = show(
      URL.createObjectURL(file),
      file.name,
      ++revision.current,
      undefined,
      file
    );
    setFocus(false);
    return pendingPhoto.current;
  }

  useEffect(() => {
    const fitting = getParams().get('sheet') === 'fresh';
    const collection = getParams().get('sheet') === 'collection';
    if (!collection && !fitting && getParams().get('sheet') !== 'study') return;
    const controller = new AbortController();
    const { signal } = controller;
    async function study() {
      const files: File[] = [];
      const type = fitting || collection ? 'image/png' : 'image/jpeg';
      const base = collection
        ? '/examples/collection/'
        : fitting
          ? '/examples/fresh/'
          : '/examples/shoot/';
      for (let i = 1; i <= (fitting ? 16 : 10); i++) {
        const name = String(i).padStart(2, '0') + (fitting || collection ? '.png' : '.jpg');
        const result = await fetch(base + name, {
          signal,
        });
        if (!result.ok || !result.headers.get('content-type')?.startsWith(type)) throw new Error();
        files.push(new File([await result.blob()], name, { type }));
      }
      if (signal.aborted) return;
      setSheet(current => (current.files.length ? current : { ...current, files }));
      const lab = getParams().get('lab');
      if (
        lab === 'blind' ||
        lab === 'stocks' ||
        lab === 'develop' ||
        lab === 'fitting' ||
        lab === 'collection'
      ) {
        const ready = await pendingPhoto.current;
        if (ready && !signal.aborted) openStocks(lab === 'stocks' ? 'library' : lab);
      } else openSheet(true);
    }
    void study().catch(() => {
      if (!signal.aborted)
        setNotice('The photo study is only available on the local review server.');
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      const file = e.clipboardData?.files[0];
      if (file) {
        e.preventDefault();
        void open(file);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        manage(true);
        return;
      }
      if (e.key === 'Escape') {
        if (menuRef.current?.contains(document.activeElement)) exportButton.current?.focus();
        setHeld(false);
        setMenu(false);
        setNotice('');
        setFocus(false);
        dispatch({ type: 'cancel' });
        return;
      }
      if (
        isEditor(e.target) &&
        !(e.target instanceof HTMLInputElement && e.target.type === 'range')
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      }
      if (
        e.code === 'Space' &&
        !(e.target instanceof HTMLElement && e.target.closest('button,a'))
      ) {
        e.preventDefault();
        setHeld(true);
      }
    };
    const release = (e: KeyboardEvent) => {
      if (e.code === 'Space') setHeld(false);
    };
    const end = () => dispatch({ type: 'end' });
    const cancel = () => dispatch({ type: 'cancel' });
    const blur = () => {
      setHeld(false);
      end();
    };
    const dismiss = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('paste', paste);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', release);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', blur);
    window.addEventListener('pointerdown', dismiss);
    return () => {
      window.removeEventListener('paste', paste);
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', release);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pointerdown', dismiss);
    };
  }, [open]);
  useEffect(() => {
    const el = stack.current?.querySelector<HTMLElement>('.selected');
    const container = stack.current;
    if (!container || !el) return;
    const top = el.offsetTop;
    const first = el.querySelector<HTMLElement>('.hx-property');
    const bottom = first ? first.offsetTop + first.offsetHeight : top + el.offsetHeight;
    if (top < container.scrollTop || bottom > container.scrollTop + container.clientHeight)
      container.scrollTop = Math.max(top, bottom - container.clientHeight + 4);
  }, [edit.active, layers.length, focus]);
  const save = async (format: 'png' | 'jpeg' | 'svg' | 'plates' | 'json') => {
    setMenu(false);
    exportButton.current?.focus();
    if (format === 'json') {
      download(
        new Blob([stringifyRecipe(recipe)], { type: 'application/json' }),
        'imhax-recipe.json'
      );
      return;
    }
    if (!image || saving) return;
    setSaving(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 25));
      if (format === 'svg') {
        await exportSvgFrame(image, recipe, name.replace(/[/]/g, '-'));
      } else if (format === 'plates') {
        await exportPlatesFrame(image, recipe, name.replace(/[/]/g, '-'));
      } else {
        await exportFrame(image, recipe, format, name.replace(/[/]/g, '-'));
      }
    } catch (e) {
      setNotice(message(e));
    } finally {
      setSaving(false);
    }
  };
  const pickDirection = (preset: DirectionPreset) => {
    setWallOpen(false);
    const nextLayers = preset.layers.map(parseLayer);
    apply({
      ...edit,
      name: preset.title,
      active: nextLayers.length ? nextLayers.length - 1 : -1,
      recipe: {
        version: 1,
        mix: preset.mix ?? 1,
        layers: nextLayers,
      },
    });
  };
  const closeLab = () => {
    openLab(false);
    requestAnimationFrame(() => labButton.current?.focus());
  };
  const roll = (mood = edit.mood, wildness = edit.wildness, seed = randSeed()) => {
    if (pins > MAX_LAYERS - 6) {
      setNotice('Unlock a few layers to leave room for a remix.');
      return;
    }
    apply(remix(edit, seed, mood, wildness));
  };
  function switchMode(next: boolean) {
    setFocus(false);
    setMenu(false);
    setHeld(false);
    setSimple(next);
    requestAnimationFrame(() => document.getElementById('editor')?.focus({ preventScroll: true }));
  }
  const openMask = (index: number, trigger: HTMLButtonElement, motion?: boolean) => {
    if (!image) return setNotice('Open a photo first.');
    if (!layers[index].visible) return setNotice('Show this layer before painting.');
    if (!layers[index].opacity || !recipe.mix)
      return setNotice('Raise Opacity and Mix above zero to see this layer.');
    setHeld(false);
    setBrush({ index, trigger, photo: image, stack: recipe, motion });
  };
  const brand = (
    <h1>
      <svg viewBox="0 0 30 26" aria-hidden="true">
        <path fill="currentColor" d="M0 23 8 3h7L7 23zm10 0L18 3h7l-8 20zm10 0 5-12 5 12z" />
      </svg>
      imHAX
    </h1>
  );
  const exportMenu = (
    <div
      ref={menuRef}
      className="hx-export"
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false);
      }}
    >
      <button
        ref={exportButton}
        className="hx-primary"
        data-testid="export-button"
        disabled={!image || saving}
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        {saving ? 'Saving…' : 'Export'}
        <ChevronDown />
      </button>
      {menu && (
        <div className="hx-options">
          {(['png', 'jpeg', 'json'] as const).map(t => (
            <button key={t} onClick={() => void save(t)}>
              {t === 'json' ? <FileJson /> : <ArrowDownToLine />}
              {t === 'json' ? 'Editable recipe' : t.toUpperCase()}
              <small>{t === 'json' ? 'JSON' : t === 'png' ? 'Lossless' : '95%'}</small>
            </button>
          ))}
          {canExportSvgFast(recipe.layers) && (
            <button onClick={() => void save('svg')}>
              <ArrowDownToLine />
              SVG vector
              <small>AxiDraw</small>
            </button>
          )}
          {canExportPlatesFast(recipe.layers) && (
            <button onClick={() => void save('plates')}>
              <ArrowDownToLine />
              Ink plates
              <small>ZIP</small>
            </button>
          )}
          <button
            onClick={() => {
              setMenu(false);
              fileInput.current?.click();
            }}
          >
            <FolderOpen />
            Load recipe
          </button>
        </div>
      )}
    </div>
  );
  return (
    <div
      className={'hx' + (focus ? ' hx-focus' : '')}
      onPointerDownCapture={e => {
        if (
          e.target instanceof HTMLInputElement &&
          e.target.type === 'range' &&
          !e.target.closest('.hx-press, .hx-mask, .hx-print')
        )
          dispatch({ type: 'start' });
      }}
      onDragOver={e => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) setDragging(true);
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={e => {
        e.preventDefault();
        if (document.querySelector('dialog[open]')) {
          setDragging(false);
          return;
        }
        setDragging(false);
        openFiles(e.dataTransfer.files);
      }}
    >
      <a href="#editor" className="hx-skip">
        Skip to editor
      </a>
      <input
        ref={fileInput}
        hidden
        data-testid="file-input"
        accept="image/*,.json"
        multiple
        type="file"
        aria-label="Open photo or recipe"
        onChange={e => {
          openFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {simple ? (
        <CanvasEditor
          brand={brand}
          exportMenu={exportMenu}
          image={image}
          filename={filename}
          resolution={resolution}
          held={held}
          setHeld={setHeld}
          edit={edit.active < 0 && layers.length ? { ...edit, active: layers.length - 1 } : edit}
          set={set}
          warn={setNotice}
          previewRecipe={state.drag?.current.recipe}
          begin={() => dispatch({ type: 'start' })}
          endDrag={() => dispatch({ type: 'end' })}
          select={index => dispatch({ type: 'select', index })}
          undo={state.past.length ? () => dispatch({ type: 'undo' }) : undefined}
          redo={state.future.length ? () => dispatch({ type: 'redo' }) : undefined}
          onRemix={mood => roll(mood ?? edit.mood)}
          onMood={mood => set({ ...edit, mood })}
          onDirections={() => setWallOpen(true)}
          onMatch={() => setMatchOpen(true)}
          onBatch={() => setBatchOpen(true)}
          onMockup={openMockup}
          open={() => fileInput.current?.click()}
          studio={() => switchMode(false)}
          mask={openMask}
          looks={() => manage(true)}
          sheet={() => {
            setSheetError('');
            openSheet(true);
          }}
        />
      ) : (
        <>
          <header className="hx-header">
            {brand}
            <button
              className="hx-simple"
              aria-label="Simple"
              title="Return to the simple editor"
              onClick={() => switchMode(true)}
            >
              Simple
            </button>
            <button
              title="Open a photo or JSON recipe"
              aria-label="Open photo or recipe"
              onClick={() => fileInput.current?.click()}
            >
              <FolderOpen />
              <span>Open</span>
            </button>
            <button
              title="Explore 16 live directions of this photo"
              aria-label="Directions Wall"
              disabled={!image}
              onPointerEnter={warmDirectionsWall}
              onFocus={warmDirectionsWall}
              onClick={() => setWallOpen(true)}
            >
              <Grid2X2 />
              <span>Directions</span>
            </button>
            <button
              title="Contact sheet"
              aria-label="Contact sheet"
              className="hx-sheet-open"
              onPointerEnter={warmContactSheet}
              onFocus={warmContactSheet}
              onClick={() => {
                setSheetError('');
                openSheet(true);
              }}
            >
              <Grid2X2 />
              <span>Sheet</span>
              {!!sheet.files.length && <small>{sheet.files.length}</small>}
            </button>
            {example && (
              <a href="/examples/" title="All photo studies" aria-label="All photo studies">
                <BookOpen />
                <span>Studies</span>
              </a>
            )}
            <div className="hx-name">
              <span>{filename}</span>
              {image && (
                <small>
                  {image.naturalWidth} × {image.naturalHeight}
                </small>
              )}
            </div>
            <button
              title="Undo (⌘Z)"
              aria-label="Undo"
              disabled={!state.past.length}
              onClick={() => dispatch({ type: 'undo' })}
            >
              <Undo2 />
            </button>
            <button
              title="Redo (⇧⌘Z)"
              aria-label="Redo"
              disabled={!state.future.length}
              onClick={() => dispatch({ type: 'redo' })}
            >
              <Redo2 />
            </button>
            <button
              title={focus ? 'Show controls' : 'Focus on photo'}
              aria-label="Focus on photo"
              aria-pressed={focus}
              onClick={() => setFocus(!focus)}
            >
              {focus ? <PanelRightOpen /> : <PanelRightClose />}
            </button>
            <button
              ref={transitionButton}
              title="Loop between the original or a bookmark and this edit"
              aria-label="Transition"
              onPointerEnter={warmTransitionDialog}
              onFocus={warmTransitionDialog}
              onClick={() => setTransition(true)}
              disabled={!image || (!layers.length && !checkpoint)}
            >
              <Play />
              <span className="hx-transition-label">Loop</span>
            </button>
            {exportMenu}
          </header>
          <div className="hx-desk" tabIndex={-1} id="editor">
            <div className="hx-work">
              <Stage
                resolution={resolution}
                key={image?.src}
                image={image}
                recipe={recipe}
                held={held}
                setHeld={setHeld}
                onError={setNotice}
              >
                <CanvasHandles
                  layer={layers[edit.active]}
                  onBeginDrag={() => dispatch({ type: 'start' })}
                  onUpdateSettings={patch => {
                    const activeLayer = layers[edit.active];
                    if (!activeLayer) return;
                    set(
                      replaceLayer(edit, edit.active, {
                        settings: { ...activeLayer.settings, ...patch },
                      })
                    );
                  }}
                />
              </Stage>
              <Library
                key={example ? 'study' : 'editor'}
                image={image}
                edit={edit}
                saved={library.looks}
                manage={() => manage(true)}
                startEffects={!!existing && getParams().get('tab') !== 'looks'}
                apply={choice => {
                  if (choice.replace) {
                    apply(
                      initial(
                        { version: 1, layers: choice.layers, mix: choice.mix ?? 1 },
                        choice.title
                      )
                    );
                    return;
                  }
                  if (layers.length >= MAX_LAYERS) {
                    setNotice('Remove a layer to stay within the 64-layer limit.');
                    return;
                  }
                  apply({
                    ...edit,
                    name: layers.length ? 'Custom stack' : choice.title,
                    active: layers.length,
                    recipe: { ...recipe, layers: [...layers, ...choice.layers.map(parseLayer)] },
                  });
                }}
              />
            </div>
            <aside className="hx-inspector" aria-label="Recipe">
              <div className="hx-title">
                <div className="hx-row">
                  <h2 title={edit.name}>{edit.name}</h2>
                  <button
                    title="Save or manage looks (⌘S)"
                    aria-label="Save to My looks"
                    onPointerEnter={warmMyLooks}
                    onFocus={warmMyLooks}
                    onClick={() => manage(true)}
                  >
                    <FolderHeart />
                    <span>Save</span>
                  </button>
                  <button
                    title="Remember this version until you change photos"
                    aria-label="Bookmark version"
                    aria-pressed={!!checkpoint}
                    onClick={() => dispatch({ type: 'bookmark' })}
                  >
                    <Bookmark />
                  </button>
                  {checkpoint && (
                    <button
                      title="Swap the current and bookmarked versions"
                      aria-label="Swap versions"
                      onClick={() => dispatch({ type: 'swap' })}
                    >
                      <Undo />
                      Swap
                    </button>
                  )}
                </div>
                <div className="hx-row hx-mix">
                  <span>Mix</span>
                  <Range
                    label="Overall mix"
                    value={recipe.mix}
                    change={mix => set({ ...edit, recipe: { ...recipe, mix } })}
                  />
                  <output>{Math.round(recipe.mix * 100)}%</output>
                </div>
                <div className="hx-print-tools">
                  <button
                    ref={printButton}
                    aria-label="Print room"
                    aria-haspopup="dialog"
                    disabled={!image}
                    onPointerEnter={warmPrintRoom}
                    onFocus={warmPrintRoom}
                    onClick={() => openPrint('')}
                  >
                    <Aperture />
                    Print room
                  </button>
                  <button
                    className="hx-stocks-open"
                    title="Film stocks and blind comparisons"
                    aria-label="Film stocks"
                    aria-haspopup="dialog"
                    ref={stockButton}
                    disabled={!image}
                    onPointerEnter={warmStockLibrary}
                    onFocus={warmStockLibrary}
                    onClick={() => openStocks('library')}
                  >
                    <Film />
                    <span>Stocks</span>
                  </button>
                  <button
                    className="hx-stages-open"
                    aria-label="Explore recipe"
                    title="Explore stages and compare versions"
                    aria-haspopup="dialog"
                    ref={explorerButton}
                    disabled={!image || !layers.length}
                    onPointerEnter={warmRecipeExplorer}
                    onFocus={warmRecipeExplorer}
                    onClick={() => explore(true)}
                  >
                    <GalleryHorizontalEnd />
                    <span>Stages</span>
                  </button>
                  <button
                    aria-label="Match Reference"
                    title="Drop any reference image to extract 3 editable recipes"
                    aria-haspopup="dialog"
                    disabled={!image}
                    onPointerEnter={warmReferenceMatch}
                    onFocus={warmReferenceMatch}
                    onClick={() => setMatchOpen(true)}
                  >
                    <Wand2 />
                    <span>Match</span>
                  </button>
                  <button
                    aria-label="GPU Batch Shoot"
                    title="Apply this recipe to a whole shoot on GPU and publish a contact sheet or zine"
                    aria-haspopup="dialog"
                    disabled={!image}
                    onPointerEnter={warmBatchShoot}
                    onFocus={warmBatchShoot}
                    onClick={() => setBatchOpen(true)}
                  >
                    <Images />
                    <span>Batch</span>
                  </button>
                  <button
                    aria-label="Ink Kit and Mockup Stage"
                    title="Custom ink & paper kits and real-world physical mockups"
                    aria-haspopup="dialog"
                    disabled={!image}
                    onPointerEnter={warmMockupStage}
                    onFocus={warmMockupStage}
                    onClick={openMockup}
                  >
                    <Frame />
                    <span>Mockup</span>
                  </button>
                  {!!layers.length && (
                    <button
                      aria-label="Motion timeline"
                      title={trackCount ? 'Timeline / ' + trackCount + ' tracks' : 'Timeline'}
                      aria-haspopup="dialog"
                      ref={timelineButton}
                      onPointerEnter={warmTimelineDialog}
                      onFocus={warmTimelineDialog}
                      onClick={() => openTimeline(true)}
                      disabled={!image || !canUseTimeline(recipe)}
                    >
                      <ListVideo />
                    </button>
                  )}
                </div>
              </div>
              <div className="hx-row hx-heading">
                <Layers />
                <h3>Layers</h3>
                <small>{layers.length}</small>
                <button
                  ref={labButton}
                  className="hx-lab-open"
                  disabled={!image}
                  onPointerEnter={warmTextureLab}
                  onFocus={warmTextureLab}
                  onClick={() => {
                    const reason = blockedPress(recipe);
                    if (reason) setNotice(reason);
                    else {
                      setNotice('');
                      openLab(true);
                    }
                  }}
                >
                  <Fingerprint />
                  Texture lab
                </button>
                <button
                  disabled={!image || !layers.length}
                  title="See what each layer changes at any point in the photo"
                  onPointerEnter={warmInspectDialog}
                  onFocus={warmInspectDialog}
                  onClick={() => setInspect(true)}
                >
                  Inspect
                </button>
                <button disabled={!layers.length} onClick={() => apply(initial())}>
                  Clear all
                </button>
              </div>
              <div className="hx-scroll" ref={stack}>
                <Controls
                  edit={edit}
                  set={set}
                  select={index => dispatch({ type: 'select', index })}
                  warn={setNotice}
                  openMask={openMask}
                />
                {!layers.length && (
                  <p className="hx-empty">Choose a look below or add your first effect.</p>
                )}
              </div>
              <div className="hx-remix">
                <div className="hx-row">
                  <select
                    aria-label="Remix mood"
                    value={edit.mood}
                    onChange={e => roll(e.target.value)}
                  >
                    {MOOD_IDS.map(id => (
                      <option key={id} value={id}>
                        {MOODS[id].name}
                      </option>
                    ))}
                  </select>
                  <button className="hx-remix-button" onClick={() => roll()}>
                    <Shuffle />
                    Remix
                  </button>
                </div>
                <div className="hx-row hx-wild">
                  <span>Subtle</span>
                  <Range
                    label="Wildness"
                    value={edit.wildness}
                    change={v => roll(edit.mood, v, edit.seed || randSeed())}
                  />
                  <span>Wild</span>
                </div>
                <div className="hx-locks">
                  {pins ? pins + ' locked for remix' : 'Lock a layer to keep it when remixing.'}
                  {edit.seed && <small>{edit.seed}</small>}
                </div>
              </div>
            </aside>
          </div>
        </>
      )}
      {exploring && image && (
        <LazyRecipeExplorer
          image={image}
          recipe={recipe}
          close={closeExplorer}
          apply={next => {
            apply({
              ...edit,
              recipe: preserveLayerKeys(recipe, next, recipe.layers.length),
              active: Math.min(edit.active, next.layers.length - 1),
            });
            closeExplorer();
          }}
        />
      )}
      {stocks && image && (
        <LazyStockLibrary
          image={image}
          files={stockFiles}
          activeFile={activeFile}
          edit={edit}
          library={library}
          roll={stockRoll && /^\d{1,9}$/.test(stockRoll) ? Number(stockRoll) : undefined}
          blind={stocks === 'blind'}
          fitting={stocks === 'fitting'}
          collection={stocks === 'collection'}
          reviewSheet={getParams().get('sheet') ?? undefined}
          initialFinish={getParams().get('finish') ?? undefined}
          initialStock={stocks === 'develop' ? getParams().get('stock') || 'film-iris' : undefined}
          firstFrame={stocks === 'develop' ? Number(getParams().get('frame')) - 1 : 0}
          close={closeStocks}
          manage={() => {
            openStocks(undefined);
            manage(true);
          }}
          apply={(stock, decoded, file) => {
            if (file && file !== activeFile) {
              recipeRevision.current++;
              pendingPhoto.current = show(decoded, file.name, ++revision.current, undefined, file);
            }
            closeStocks();
            apply(initial(stock.recipe, stock.name));
          }}
        />
      )}
      {myLooks && (
        <LazyMyLooks
          edit={edit}
          library={library}
          named={name => dispatch({ type: 'named', name, recipe })}
          onClose={() => manage(false)}
          onApply={next => {
            manage(false);
            apply(next);
          }}
        />
      )}
      {showSheet && (
        <LazyContactSheet
          sheet={sheet}
          activeFile={activeFile}
          change={setSheet}
          onEditPhoto={file => {
            void editFile(file);
            openSheet(false);
          }}
          edit={edit}
          apply={apply}
          looks={library.looks}
          undo={() => dispatch({ type: 'undo' })}
          canUndo={!!state.past.length}
          initialError={sheetError}
          close={() => openSheet(false)}
        />
      )}
      {inspect && image && (
        <LazyInspectDialog
          image={image}
          recipe={recipe}
          onClose={() => setInspect(false)}
          onEdit={index => {
            setInspect(false);
            dispatch({ type: 'select', index });
          }}
        />
      )}
      {brush && brush.stack === recipe && brush.photo === image && (
        <MaskEditor
          previewEdge={resolution.edge}
          image={image}
          recipe={recipe}
          index={brush.index}
          close={closeBrush}
          apply={mask => {
            apply({
              ...replaceLayer(edit, brush.index, { mask }),
              active: brush.index,
              name: 'Custom stack',
            });
            closeBrush();
          }}
        />
      )}
      {print !== undefined && image && (
        <LazyPrintRoom
          image={image}
          base={recipe}
          initial={print}
          close={closePrint}
          apply={(next, name, keep) => {
            apply({
              ...edit,
              name,
              recipe: keep ? preserveLayerKeys(recipe, next, recipe.layers.length) : next,
              active: next.layers.length - 1,
            });
            closePrint();
          }}
        />
      )}
      {lab && image && (
        <LazyTextureLab
          image={image}
          recipe={recipe}
          name={edit.name}
          onClose={closeLab}
          onApply={(next, title) => {
            apply({
              ...edit,
              name: title,
              recipe: preserveLayerKeys(recipe, next, recipe.layers.length),
              active: next.layers.length - 1,
            });
            closeLab();
          }}
        />
      )}
      {showTimeline && image && (
        <LazyTimelineDialog
          image={image}
          recipe={recipe}
          initialLayer={edit.active}
          close={closeTimeline}
          apply={next => {
            apply({
              ...edit,
              name: 'Custom stack',
              recipe: preserveLayerKeys(recipe, next, recipe.layers.length),
            });
            closeTimeline();
          }}
        />
      )}
      {transition && image && (
        <LazyTransitionDialog
          image={image}
          a={checkpoint}
          b={edit}
          onClose={() => {
            setTransition(false);
            requestAnimationFrame(() => transitionButton.current?.focus());
          }}
        />
      )}
      {wallOpen && (
        <LazyDirectionsWall
          open={wallOpen}
          image={image}
          onPick={pickDirection}
          onClose={() => setWallOpen(false)}
        />
      )}
      {matchOpen && (
        <LazyReferenceMatchDialog
          open={matchOpen}
          image={image}
          onApply={(matched, title) => {
            apply(initial(matched, title));
            setMatchOpen(false);
          }}
          onClose={() => setMatchOpen(false)}
        />
      )}
      {batchOpen && (
        <LazyBatchShootDialog
          open={batchOpen}
          recipe={recipe}
          recipeName={edit.name}
          currentImage={image}
          currentFilename={filename}
          onClose={() => setBatchOpen(false)}
        />
      )}
      {mockupOpen && (
        <LazyMockupStageModal
          open={mockupOpen}
          artCanvas={mockupArtCanvas}
          recipeName={edit.name}
          onApplyRecipe={(next, title) => {
            apply(initial(next, title));
            setMockupOpen(false);
          }}
          onClose={() => setMockupOpen(false)}
        />
      )}
      {dragging && <div className="hx-drop">Drop a photo or recipe</div>}
      {notice && (
        <div role="alert" className="hx-notice">
          {notice}
          <button onClick={() => setNotice('')} aria-label="Dismiss">
            <X />
          </button>
        </div>
      )}
    </div>
  );
}

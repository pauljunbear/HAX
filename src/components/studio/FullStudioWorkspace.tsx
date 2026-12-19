'use client';

import React, { useEffect, useRef } from 'react';
import {
  Aperture,
  Bookmark,
  BookOpen,
  Film,
  Fingerprint,
  FolderHeart,
  FolderOpen,
  Frame,
  GalleryHorizontalEnd,
  Grid2X2,
  Images,
  Layers,
  ListVideo,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Redo2,
  Shuffle,
  Undo,
  Undo2,
  Wand2,
} from 'lucide-react';
import { MAX_LAYERS, parseLayer } from '@/lib/recipe';
import { MOOD_IDS, MOODS } from '@/lib/randomizer/effectMeta';
import { randSeed } from '@/lib/randomizer/seed';
import { canUseTimeline, effectTracks, timelineTracks } from '@/lib/timeline';
import { CanvasHandles } from './CanvasHandles';
import Controls, { Range } from './Controls';
import { initial, replaceLayer, type Edit } from './document';
import {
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
import Library from './Library';
import { blockedPress } from './pressProof';
import type { SavedLook } from './savedLooks';
import Stage, { type usePreviewSize } from './Stage';

export type FullStudioWorkspaceProps = {
  brand: React.ReactNode;
  exportMenu: React.ReactNode;
  edit: Edit;
  image: HTMLImageElement | null;
  resolution: ReturnType<typeof usePreviewSize>;
  filename: string;
  example: boolean;
  existing: string | null;
  focus: boolean;
  held: boolean;
  canUndo: boolean;
  canRedo: boolean;
  checkpoint: Edit | null;
  sheetCount: number;
  savedLooks: SavedLook[];
  transitionButton: React.RefObject<HTMLButtonElement | null>;
  printButton: React.RefObject<HTMLButtonElement | null>;
  stockButton: React.RefObject<HTMLButtonElement | null>;
  explorerButton: React.RefObject<HTMLButtonElement | null>;
  timelineButton: React.RefObject<HTMLButtonElement | null>;
  labButton: React.RefObject<HTMLButtonElement | null>;
  setHeld: (v: boolean) => void;
  setFocus: (v: boolean) => void;
  setNotice: (text: string) => void;
  set: (value: Edit) => void;
  apply: (next: Edit) => void;
  roll: (mood?: string, wildness?: number, seed?: string) => void;
  switchToSimple: () => void;
  openFilesDialog: () => void;
  openDirections: () => void;
  openSheet: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onStartDrag: () => void;
  onSelectLayer: (index: number) => void;
  onBookmark: () => void;
  onSwap: () => void;
  openTransition: () => void;
  openMyLooks: () => void;
  openPrint: () => void;
  openStocks: () => void;
  openExplorer: () => void;
  openMatch: () => void;
  openBatch: () => void;
  openMockup: () => void;
  openTimeline: () => void;
  openLab: () => void;
  openInspect: () => void;
  openMask: (index: number, trigger: HTMLButtonElement, motion?: boolean) => void;
};

function getTabParam() {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get(
    'tab'
  );
}

export default function FullStudioWorkspace({
  brand,
  exportMenu,
  edit,
  image,
  resolution,
  filename,
  example,
  existing,
  focus,
  held,
  canUndo,
  canRedo,
  checkpoint,
  sheetCount,
  savedLooks,
  transitionButton,
  printButton,
  stockButton,
  explorerButton,
  timelineButton,
  labButton,
  setHeld,
  setFocus,
  setNotice,
  set,
  apply,
  roll,
  switchToSimple,
  openFilesDialog,
  openDirections,
  openSheet,
  onUndo,
  onRedo,
  onStartDrag,
  onSelectLayer,
  onBookmark,
  onSwap,
  openTransition,
  openMyLooks,
  openPrint,
  openStocks,
  openExplorer,
  openMatch,
  openBatch,
  openMockup,
  openTimeline,
  openLab,
  openInspect,
  openMask,
}: FullStudioWorkspaceProps) {
  const { recipe } = edit;
  const { layers } = recipe;
  const pins = layers.filter(l => l.locked).length;
  const trackCount = timelineTracks(recipe).length + effectTracks(recipe).length;
  const stack = useRef<HTMLDivElement>(null);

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

  return (
    <>
      <header className="hx-header">
        {brand}
        <button
          className="hx-simple"
          aria-label="Simple"
          title="Return to the simple editor"
          onClick={switchToSimple}
        >
          Simple
        </button>
        <button
          title="Open a photo or JSON recipe"
          aria-label="Open photo or recipe"
          onClick={openFilesDialog}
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
          onClick={openDirections}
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
          onClick={openSheet}
        >
          <Grid2X2 />
          <span>Sheet</span>
          {!!sheetCount && <small>{sheetCount}</small>}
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
        <button title="Undo (⌘Z)" aria-label="Undo" disabled={!canUndo} onClick={onUndo}>
          <Undo2 />
        </button>
        <button title="Redo (⇧⌘Z)" aria-label="Redo" disabled={!canRedo} onClick={onRedo}>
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
          onClick={openTransition}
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
              onBeginDrag={onStartDrag}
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
            saved={savedLooks}
            manage={openMyLooks}
            startEffects={!!existing && getTabParam() !== 'looks'}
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
                onClick={openMyLooks}
              >
                <FolderHeart />
                <span>Save</span>
              </button>
              <button
                title="Remember this version until you change photos"
                aria-label="Bookmark version"
                aria-pressed={!!checkpoint}
                onClick={onBookmark}
              >
                <Bookmark />
              </button>
              {checkpoint && (
                <button
                  title="Swap the current and bookmarked versions"
                  aria-label="Swap versions"
                  onClick={onSwap}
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
                onClick={openPrint}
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
                onClick={openStocks}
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
                onClick={openExplorer}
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
                onClick={openMatch}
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
                onClick={openBatch}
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
                  onClick={openTimeline}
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
                  openLab();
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
              onClick={openInspect}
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
              select={onSelectLayer}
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
  );
}

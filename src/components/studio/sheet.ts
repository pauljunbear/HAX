import type { Subject } from '@/lib/subject';
import type { Recipe, RecipeLayer } from '@/lib/recipe';
import { type BrushMask, checkMaskUsage, maskUsage } from '@/lib/mask';
import { layerKey } from './document';
import { draw, renderPhoto } from './surface';
import { withPhoto } from './sheetExport';

export const MAX_PHOTOS = 30;
export type Adjustment = { excluded?: boolean; mix?: number };
// Missing entries inherit the shared mask. Null removes it for this frame only.
export type LayerKey = ReturnType<typeof layerKey>;
export type FittedMask = { fitted: Subject; small: boolean };
export type FrameMasks = Map<LayerKey, BrushMask | null | FittedMask>;
export type FitChanges = Map<File, { added: FrameMasks; before?: FrameMasks }>;
type FitMiss = { label: string; reason: 'No match' | 'Mask limit' | 'Unreadable photo' };
export type Sheet = {
  files: File[];
  settings: Map<File, Adjustment>;
  masks: Map<File, FrameMasks>;
  lastFit?: {
    changes: FitChanges;
    missed: Map<File, Map<LayerKey, FitMiss>>;
  };
};
export const emptySheet = (): Sheet => ({ files: [], settings: new Map(), masks: new Map() });

export function setFrameMask(
  sheet: Sheet,
  file: File,
  layer: RecipeLayer,
  mask: BrushMask | null | undefined
) {
  const overrides = new Map(sheet.masks.get(file));
  const key = layerKey(layer);
  if (mask === undefined) overrides.delete(key);
  else overrides.set(key, mask);
  const masks = new Map(sheet.masks);
  if (overrides.size) masks.set(file, overrides);
  else masks.delete(file);
  return { ...sheet, masks };
}

// A fitted photo inherits timing, strokes, inversion and feather from the shared layer.
// Changing the subject label invalidates that fit without losing it on Undo.
export function frameOverride(layer: RecipeLayer, overrides?: FrameMasks) {
  const value = overrides?.get(layerKey(layer));
  if (!value || !('fitted' in value)) return value;
  if (layer.mask?.subject?.label !== value.fitted.label) return undefined;
  return { ...layer.mask, subject: { ...value.fitted, feather: layer.mask.subject.feather } };
}

export function frameLayers(layers: RecipeLayer[], overrides?: FrameMasks) {
  if (!overrides) return layers;
  return layers.map(layer => {
    const mask = frameOverride(layer, overrides);
    return mask === undefined ? layer : { ...layer, mask: mask ?? undefined };
  });
}

export function frameRecipe(sheet: Sheet, file: File, recipe: Recipe): Recipe {
  return {
    ...recipe,
    layers: frameLayers(recipe.layers, sheet.masks.get(file)),
    mix: sheet.settings.get(file)?.mix ?? recipe.mix,
  };
}

// A later edit to the shared grade may consume space used by an existing photo mask.
export function maskConflict(frames: ReturnType<typeof selectedFrames>) {
  for (const frame of frames) {
    try {
      checkMaskUsage(maskUsage(frame.recipe.layers));
    } catch {
      return frame.number;
    }
  }
}

export function adjust(sheet: Sheet, file: File, change: Adjustment) {
  const settings = new Map(sheet.settings);
  settings.set(file, { ...settings.get(file), ...change });
  return { ...sheet, settings };
}

export function removePhoto(sheet: Sheet, file: File) {
  const settings = new Map(sheet.settings);
  settings.delete(file);
  const masks = new Map(sheet.masks);
  masks.delete(file);
  const next = { files: sheet.files.filter(item => item !== file), settings, masks };
  if (!sheet.lastFit) return next;
  const changes = new Map(sheet.lastFit.changes);
  const missed = new Map(sheet.lastFit.missed);
  changes.delete(file);
  missed.delete(file);
  return { ...next, lastFit: { changes, missed } };
}

export function selectedFrames(sheet: Sheet, recipe: Recipe) {
  return sheet.files
    .filter(file => !sheet.settings.get(file)?.excluded)
    .map(file => ({
      file,
      number: sheet.files.indexOf(file) + 1,
      recipe: frameRecipe(sheet, file, recipe),
    }));
}

export type Preview = { source: ImageData; pixels: Uint8ClampedArray };

export async function proofPrint(
  name: string,
  frames: ReturnType<typeof selectedFrames>,
  signal: AbortSignal,
  onProgress: (completed: number) => void
) {
  signal.throwIfAborted();
  const count = frames.length;
  if (!count) throw new Error('Select at least one photo.');
  const columns = count === 10 ? 5 : Math.min(5, Math.ceil(Math.sqrt(count)));
  const paper = document.createElement('canvas');
  paper.width = 80 + columns * 504;
  paper.height = 174 + Math.ceil(count / columns) * 530;
  const ctx = paper.getContext('2d');
  if (!ctx) throw new Error('Cannot draw the contact sheet.');
  ctx.fillStyle = '#101011';
  ctx.fillRect(0, 0, paper.width, paper.height);
  ctx.fillStyle = '#ff6139';
  ctx.font = 'bold 30px sans-serif';
  ctx.fillText('imHAX', 52, 79);
  ctx.fillStyle = '#f3f1eb';
  ctx.font = 'italic 42px Georgia,serif';
  ctx.fillText(name, 182, 80, paper.width - 238);
  ctx.imageSmoothingQuality = 'high';
  const tile = document.createElement('canvas');
  try {
    ctx.font = '18px monospace';
    for (const [i, { file, recipe, number }] of frames.entries()) {
      signal.throwIfAborted();
      const x = 52 + (i % columns) * 504;
      const y = 122 + Math.floor(i / columns) * 530;
      await withPhoto(file, async image => {
        const frame = await renderPhoto(image, recipe, signal);
        draw(tile, frame);
        const scale = 480 / Math.max(frame.width, frame.height);
        const w = frame.width * scale,
          h = frame.height * scale;
        ctx.drawImage(tile, x + (480 - w) / 2, y + (480 - h) / 2, w, h);
        tile.width = 0;
      });
      ctx.fillStyle = '#ff744c';
      ctx.fillText(String(number).padStart(2, '0'), x, y + 505);
      ctx.fillStyle = '#c1c0bc';
      ctx.fillText(Math.round(recipe.mix * 100) + '%', x + 44, y + 505);
      onProgress(i + 1);
    }
    const result = await new Promise<Blob | null>(resolve =>
      paper.toBlob(resolve, 'image/jpeg', 0.96)
    );
    signal.throwIfAborted();
    if (!result) throw new Error('Could not encode the sheet. Try a smaller selection.');
    return result;
  } finally {
    tile.width = 0;
    paper.width = 0;
  }
}

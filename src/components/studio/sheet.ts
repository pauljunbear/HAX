import type { Recipe } from '@/lib/recipe';
import { draw, renderPhoto } from './surface';
import { withPhoto } from './sheetExport';

export const MAX_PHOTOS = 30;
export type Adjustment = { excluded?: boolean; mix?: number };
export type Sheet = { files: File[]; settings: Map<File, Adjustment> };
export const emptySheet = (): Sheet => ({ files: [], settings: new Map() });

export function adjust(sheet: Sheet, file: File, change: Adjustment) {
  const settings = new Map(sheet.settings);
  settings.set(file, { ...settings.get(file), ...change });
  return { ...sheet, settings };
}

export function removePhoto(sheet: Sheet, file: File) {
  const settings = new Map(sheet.settings);
  settings.delete(file);
  return { files: sheet.files.filter(item => item !== file), settings };
}

export function selectedFrames(sheet: Sheet, recipe: Recipe) {
  return sheet.files
    .filter(file => !sheet.settings.get(file)?.excluded)
    .map(file => ({
      file,
      number: sheet.files.indexOf(file) + 1,
      recipe: { ...recipe, mix: sheet.settings.get(file)?.mix ?? recipe.mix },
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

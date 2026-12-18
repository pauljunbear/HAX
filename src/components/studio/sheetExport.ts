import { stringifyRecipe, type Recipe } from '@/lib/recipe';
import { encodePhoto, isPhoto, loadImage } from './surface';

export async function withPhoto<T>(
  file: File,
  read: (image: HTMLImageElement) => Promise<T>
): Promise<T> {
  if (!isPhoto(file)) throw new Error('Choose a JPEG, PNG or WebP photo.');
  const url = URL.createObjectURL(file);
  try {
    return await read(await loadImage(url));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function photoStem(name: string) {
  const safe = name
    .normalize('NFKC')
    .split(/[/\\]/)
    .pop()!
    .replace(/\.[^.]*$/, '')
    .replace(/[^\p{L}\p{M}\p{N}_ -]+/gu, '-')
    .trim();
  return [...safe].slice(0, 48).join('') || 'photo';
}

export async function exportSheet(
  frames: { file: File; recipe: Recipe; number?: number }[],
  format: 'jpeg' | 'png',
  signal: AbortSignal,
  onProgress: (completed: number) => void
): Promise<Blob> {
  signal.throwIfAborted();
  if (!frames.length) throw new Error('Select at least one photo to export.');

  const { Zip, ZipPassThrough, strToU8 } = await import('fflate');
  const parts: Blob[] = [];
  const archive = new Zip((error, chunk) => {
    if (error) throw error;
    parts.push(new Blob([chunk]));
  });
  const extension = format === 'jpeg' ? 'jpg' : format;
  const chunkSize = 1024 * 1024;
  const numbers = frames.map((frame, i) => frame.number ?? i + 1);
  const useSheetNumbers =
    numbers.every(n => Number.isSafeInteger(n) && n > 0) && new Set(numbers).size === frames.length;
  for (const [i, { file, recipe }] of frames.entries()) {
    signal.throwIfAborted();
    const number = useSheetNumbers ? numbers[i] : i + 1;
    const name = String(number).padStart(2, '0') + '-' + photoStem(file.name);
    try {
      const blob = await withPhoto(file, image => encodePhoto(image, recipe, format, signal));
      signal.throwIfAborted();
      const photo = new ZipPassThrough(name + '.' + extension);
      archive.add(photo);
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const end = offset + chunkSize;
        const bytes = await blob.slice(offset, end).arrayBuffer();
        signal.throwIfAborted();
        photo.push(new Uint8Array(bytes), end >= blob.size);
      }
      const settings = new ZipPassThrough(name + '.json');
      archive.add(settings);
      settings.push(strToU8(stringifyRecipe(recipe)), true);
    } catch (error) {
      signal.throwIfAborted();
      const detail = error instanceof Error ? error.message : 'Could not export this photo.';
      throw new Error(name + '. ' + detail);
    }
    onProgress(i + 1);
  }
  signal.throwIfAborted();
  archive.end();
  return new Blob(parts, { type: 'application/zip' });
}

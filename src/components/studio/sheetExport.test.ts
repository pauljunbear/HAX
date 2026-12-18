import { proofPrint, emptySheet, selectedFrames, setFrameMask } from './sheet';
import { Blob as NodeBlob } from 'node:buffer';
import { createCanvas, Image, loadImage } from 'canvas';
import { strFromU8, unzipSync } from 'fflate';
import { parseRecipe } from '@/lib/recipe';
import { exportSheet, withPhoto } from './sheetExport';

const createURL = jest.mocked(URL.createObjectURL);
const revokeURL = jest.mocked(URL.revokeObjectURL);
const recipe = parseRecipe({ version: 1, layers: [{ effectId: 'invert', locked: true }] });
const file = new File([], 'photo.png', { type: 'image/png' });

function source(width: number, height: number, color: string) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas.toDataURL();
}

beforeAll(() => {
  Object.defineProperty(window, 'Blob', { configurable: true, value: NodeBlob });
  Object.defineProperty(window, 'Image', { configurable: true, value: Image });
  const create = document.createElement.bind(document);
  Object.defineProperty(document, 'createElement', {
    configurable: true,
    value: (tag: string) => {
      if (tag !== 'canvas') return create(tag);
      const canvas = createCanvas(1, 1);
      return Object.assign(canvas, {
        toBlob(done: BlobCallback, type: string) {
          const bytes =
            type === 'image/jpeg' ? canvas.toBuffer('image/jpeg') : canvas.toBuffer('image/png');
          done(new Blob([new Uint8Array(bytes)], { type }));
        },
      });
    },
  });
});

beforeEach(() => {
  createURL.mockReset().mockReturnValue(source(12, 8, '#14283c'));
  revokeURL.mockClear();
});

test('each full-size PNG has its own matching editable recipe and unique safe name', async () => {
  createURL.mockReturnValueOnce(source(1600, 10, '#64503c'));
  const duplicate = new File([], '../../private\\photo.png', { type: 'image/png' });
  const frames = [
    { file, recipe, number: 1 },
    { file: duplicate, recipe: { ...recipe, mix: 0.25 }, number: 3 },
  ];
  const progress: number[] = [];
  const blob = await exportSheet(frames, 'png', new AbortController().signal, n =>
    progress.push(n)
  );
  expect(blob.type).toBe('application/zip');
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(Object.keys(files)).toEqual([
    '01-photo.png',
    '01-photo.json',
    '03-photo.png',
    '03-photo.json',
  ]);
  for (const [index, stem] of ['01-photo', '03-photo'].entries()) {
    expect(parseRecipe(JSON.parse(strFromU8(files[stem + '.json'])))).toEqual(frames[index].recipe);
    const image = await loadImage(Buffer.from(files[stem + '.png']));
    expect([image.width, image.height]).toEqual(index === 0 ? [1600, 10] : [12, 8]);
    const ctx = createCanvas(1, 1).getContext('2d');
    ctx.drawImage(image, 0, 0);
    expect(Array.from(ctx.getImageData(0, 0, 1, 1).data)).toEqual(
      index === 0 ? [155, 175, 195, 255] : [74, 84, 94, 255]
    );
  }
  expect(progress).toEqual([1, 2]);
  expect(revokeURL).toHaveBeenCalledTimes(2);
});

test.each([
  [3, 3],
  [NaN, -1],
])('invalid numbering %s and %s falls back to unique positions', async (a, b) => {
  const frames = [a, b].map(number => ({ file, recipe, number }));
  const blob = await exportSheet(frames, 'png', new AbortController().signal, jest.fn());
  expect(Object.keys(unzipSync(new Uint8Array(await blob.arrayBuffer())))).toEqual([
    '01-photo.png',
    '01-photo.json',
    '02-photo.png',
    '02-photo.json',
  ]);
});

test('JPEG uses the requested format and keeps non-Latin names', async () => {
  const portrait = new File([], '東京.png', { type: 'image/png' });
  const blob = await exportSheet(
    [{ file: portrait, recipe }],
    'jpeg',
    new AbortController().signal,
    jest.fn()
  );
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(Array.from(files['01-東京.jpg'].slice(0, 3))).toEqual([255, 216, 255]);
});

test('cancelling at the first complete photo leaves no partial archive or pending URL', async () => {
  const controller = new AbortController();
  const pending = exportSheet(
    [
      { file, recipe },
      { file, recipe },
    ],
    'png',
    controller.signal,
    () => controller.abort()
  );
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(createURL).toHaveBeenCalledTimes(1);
  expect(revokeURL).toHaveBeenCalledTimes(1);
});

test('empty selection and unsupported files fail before decoding', async () => {
  const signal = new AbortController().signal;
  await expect(exportSheet([], 'png', signal, jest.fn())).rejects.toThrow(/Select/);
  await expect(withPhoto(new File([], 'bad.txt'), jest.fn())).rejects.toThrow(/photo/);
  expect(createURL).not.toHaveBeenCalled();
});

test('a broken file is identified and its object URL is released', async () => {
  const bad = 'data:image/png;base64,YmFk';
  createURL.mockReturnValueOnce(bad);
  const progress = jest.fn();
  await expect(
    exportSheet([{ file, recipe }], 'png', new AbortController().signal, progress)
  ).rejects.toThrow(/01-photo.*read/);
  expect(revokeURL).toHaveBeenCalledWith(bad);
  expect(progress).not.toHaveBeenCalled();
});

test('the proof sheet renders the selected recipes in order and stops between frames', async () => {
  const frames = [
    { file, number: 1, recipe },
    { file, number: 3, recipe: { ...recipe, mix: 0 } },
  ];
  const progress: number[] = [];
  const blob = await proofPrint('Duet', frames, new AbortController().signal, n =>
    progress.push(n)
  );
  expect(progress).toEqual([1, 2]);
  const image = await loadImage(Buffer.from(await blob.arrayBuffer()));
  expect(image.width).toBeGreaterThan(image.height);
  const ctx = createCanvas(image.width, image.height).getContext('2d');
  ctx.drawImage(image, 0, 0);
  const center = (fraction: number) =>
    ctx.getImageData(image.width * fraction, image.height / 2, 1, 1).data;
  expect(center(0.25)[0]).toBeGreaterThan(225);
  expect(center(0.75)[0]).toBeLessThan(30);
  const controller = new AbortController();
  const cancel = jest.fn(() => controller.abort());
  await expect(proofPrint('Duet', frames, controller.signal, cancel)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('a brush exception exports matching pixels and JSON without changing an identically named sibling', async () => {
  const sibling = new File([], file.name, { type: file.type });
  const sheet = setFrameMask({ ...emptySheet(), files: [file, sibling] }, file, recipe.layers[0], {
    inverted: false,
    strokes: [{ mode: 'paint', points: [[0.5, 0.5]], opacity: 1, radius: 0.25, softness: 0 }],
  });
  const frames = selectedFrames(sheet, recipe);
  const blob = await exportSheet(frames, 'png', new AbortController().signal, jest.fn());
  const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  for (const [index, stem] of ['01-photo', '02-photo'].entries()) {
    const json = parseRecipe(JSON.parse(strFromU8(entries[stem + '.json'])));
    expect(json).toEqual(frames[index].recipe);
    expect(!!json.layers[0].mask).toBe(index === 0);
    const image = await loadImage(Buffer.from(entries[stem + '.png']));
    const ctx = createCanvas(image.width, image.height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    const value = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    expect(value(6, 4)).toEqual([235, 215, 195, 255]);
    expect(value(0, 0)).toEqual(index === 0 ? [20, 40, 60, 255] : [235, 215, 195, 255]);
  }
});

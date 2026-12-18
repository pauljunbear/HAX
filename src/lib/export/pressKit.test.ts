import { createCanvas, Image } from 'canvas';
import { runInNewContext } from 'node:vm';
import { strFromU8, unzipSync } from 'fflate';
import { pressRecipe } from '../press';
import { pressKit } from './pressKit';

const signal = new AbortController().signal;
const recipes = Array.from({ length: 21 }, (_, index) =>
  pressRecipe(
    { version: 1, layers: [], mix: 0.8 },
    { style: 3, density: 36, angle: 27, opacity: 0.65 },
    true,
    index * 5
  )
);
const frames = recipes.map((_, i) => {
  const frame = new ImageData(3, 2);
  frame.data.set([i, 42, 163, 255]);
  return frame;
});

beforeEach(() => {
  const create = document.createElement.bind(document);
  jest.spyOn(document, 'createElement').mockImplementation(tag => {
    if (tag !== 'canvas') return create(tag);
    const canvas = createCanvas(1, 1);
    return Object.assign(canvas, {
      toBlob(done: BlobCallback) {
        const bytes = new Uint8Array(canvas.toBuffer('image/png'));
        done(
          Object.assign(new Blob([bytes], { type: 'image/png' }), {
            arrayBuffer: async () => bytes.buffer,
          })
        );
      },
    }) as unknown as HTMLCanvasElement;
  });
});

afterEach(() => jest.restoreAllMocks());

function read(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });
}

test('the saved offline page respects reduced motion, scrubs in either direction and plays from the selected phase', async () => {
  const blob = await pressKit('html', frames, recipes, 2, signal);
  expect(blob.type).toBe('text/html');
  const page = new DOMParser().parseFromString(
    strFromU8(new Uint8Array(await read(blob))),
    'text/html'
  );
  const output = createCanvas(3, 2).getContext('2d');
  const canvas = page.querySelector('canvas')!;
  Object.defineProperty(canvas, 'getContext', { value: () => output });
  const button = page.querySelector('button')!;
  const range = page.querySelector('input')!;
  let tick: FrameRequestCallback | undefined;
  runInNewContext(
    page.querySelector('script')!.textContent!,
    {
      document: page,
      Image,
      matchMedia: () => ({ matches: true }),
      performance: { now: () => 0 },
      requestAnimationFrame: (fn: FrameRequestCallback) => {
        tick = fn;
        return 1;
      },
      cancelAnimationFrame: () => {
        tick = undefined;
      },
    },
    { timeout: 1000 }
  );
  expect(tick).toBeUndefined();
  expect(button.textContent).toBe('Play');
  const check = (index: number) => {
    expect(range.value).toBe(String(index * 5));
    expect(output.getImageData(0, 0, 3, 2).data).toEqual(frames[index].data);
  };
  check(0);
  for (const index of [20, 0, 18, 10]) {
    range.value = String(index * 5);
    range.dispatchEvent(new Event('input'));
    check(index);
  }
  button.click();
  tick!(500);
  check(20);
  tick!(1500);
  check(0);
  button.click();
  expect(tick).toBeUndefined();
});

test('the kit contains matching editable recipes and the exact group size', async () => {
  const blob = await pressKit('zip', frames, recipes, 3, signal);
  expect(blob.type).toBe('application/zip');
  const files = unzipSync(new Uint8Array(await read(blob)));
  expect(Object.keys(files)).toHaveLength(24);
  expect(strFromU8(files['README.txt'])).toContain('3 × 2 points');
  expect(JSON.parse(strFromU8(files['Recipes/050.json']))).toEqual(recipes[10]);
});

test('rejects incomplete, inconsistent and cancelled exports', async () => {
  await expect(pressKit('html', frames, recipes, NaN, signal)).rejects.toThrow();
  await expect(pressKit('zip', frames, recipes.slice(1), 1, signal)).rejects.toThrow();
  await expect(
    pressKit('html', [new ImageData(4, 4), ...frames.slice(1)], recipes, 1, signal)
  ).rejects.toThrow();
  const controller = new AbortController();
  const pending = pressKit('zip', frames, recipes, 1, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

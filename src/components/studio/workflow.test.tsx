import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCanvas, Image, type Canvas } from 'canvas';
import { useAppStore } from '@/lib/store';
import StudioApp from './StudioApp';

// Real CPU frames and PNG encoding. Supply only the browser host functions
// jsdom lacks. Native dialogs and the transferred worker buffers also run in Cypress.
const surfaces = new WeakMap<HTMLCanvasElement, Canvas>();
const source = createCanvas(48, 32);
const photo = source.getContext('2d');
photo.fillStyle = '#243870';
photo.fillRect(0, 0, 48, 32);
const url = source.toDataURL();
const blobs: Blob[] = [];
const downloads: string[] = [];
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
function surface(el: HTMLCanvasElement) {
  let canvas = surfaces.get(el);
  if (!canvas || canvas.width !== el.width || canvas.height !== el.height) {
    canvas = createCanvas(el.width, el.height);
    surfaces.set(el, canvas);
  }
  return canvas;
}

function file(content: unknown, name = 'Grade.json') {
  const blob = new File([JSON.stringify(content)], name, { type: 'application/json' });
  Object.defineProperty(blob, 'text', { value: async () => JSON.stringify(content) });
  return blob;
}
const negative = { version: 1, layers: [{ effectId: 'invert' }] };
const load = (item: File) =>
  fireEvent.change(screen.getByTestId('file-input'), { target: { files: [item] } });
async function pixels(expected: number[]) {
  await waitFor(() => {
    const image = screen.getByLabelText('Edited preview') as HTMLCanvasElement;
    const value = surface(image).getContext('2d').getImageData(12, 12, 1, 1);
    expect(Array.from(value.data)).toEqual(expected);
  });
}
const original = [36, 56, 112, 255],
  inverted = [219, 199, 143, 255];
beforeAll(() => {
  Object.defineProperty(window, 'Blob', { configurable: true, value: require('node:buffer').Blob });
  Object.defineProperty(window, 'Image', { configurable: true, writable: true, value: Image });
  Object.defineProperty(window, 'IntersectionObserver', { configurable: true, value: undefined });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: function (this: HTMLCanvasElement) {
      return surface(this).getContext('2d');
    },
  });
  HTMLCanvasElement.prototype.toBlob = function (callback, type) {
    callback(new Blob([new Uint8Array(surface(this).toBuffer('image/png'))], { type }));
  };
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLAnchorElement.prototype.click = function () {
    downloads.push(this.download);
  };
  window.URL.createObjectURL = object => {
    if (object instanceof Blob) blobs.push(object);
    return 'blob:fixture';
  };
});
beforeEach(async () => {
  blobs.length = downloads.length = 0;
  useAppStore.setState({ selectedImage: url });
  render(<StudioApp />);
  await pixels(original);
});
afterEach(() => act(() => useAppStore.setState({ selectedImage: null })));

test('pin, hide, change mood, swap and undo keep a complete editable photo', async () => {
  load(file(negative));
  await pixels(inverted);
  change('Invert blend mode', 'multiply');
  await pixels([31, 44, 63, 255]);
  change('Invert tone range', 'highlights');
  await pixels(original);
  click('Undo');
  await pixels([31, 44, 63, 255]);
  click('Lock Invert for remix');
  click('Bookmark version');
  click('Hide Invert');
  await pixels(original);
  click('Remix');
  change('Remix mood', 'noir');
  change('Wildness', '0.8');
  expect(button('Show Invert')).toBeVisible();
  click('Swap versions');
  await pixels([31, 44, 63, 255]);
  expect(screen.getByLabelText('Invert blend mode')).toHaveValue('multiply');
  fireEvent.keyDown(window, { metaKey: true, key: 'z' });
  expect(button('Show Invert')).toBeVisible();
  fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, key: 'Z' });
  await pixels([31, 44, 63, 255]);
  click('Remove Invert');
  await pixels(original);
});

test('drop and paste reject invalid documents and leave the last good edit intact', async () => {
  const el = screen.getByRole('heading', { level: 1 });
  fireEvent.dragOver(el, { dataTransfer: { types: ['Files'] } });
  expect(screen.getByText('Drop a photo or recipe')).toBeVisible();
  fireEvent.drop(el, { dataTransfer: { files: [file(negative)] } });
  await pixels(inverted);
  fireEvent.paste(window, { clipboardData: { files: [file({ version: 2 })] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('version 1');
  await pixels(inverted);
  click('Dismiss');
  load(new File(['a'], 'music.mp3', { type: 'audio/mpeg' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Open a photo');
  fireEvent.keyDown(window, { key: 'Escape' });
  load(file('x'.repeat(256 * 1024 + 1)));
  expect(await screen.findByRole('alert')).toHaveTextContent('256 KB');
  fireEvent.paste(window, {
    clipboardData: { files: [file({ ...negative, mix: 0.25 }, 'Quarter.json')] },
  });
  await pixels([82, 92, 120, 255]);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('search, add, reorder and hide stack layers, preview the original and return to fit', async () => {
  change('Search Effects', 'Invert');
  click('Invert');
  await pixels(inverted);
  change('Search Effects', 'Brightness');
  click('Brightness');
  click('Move Brightness up');
  click('Move Brightness down');
  click('Remove Brightness');
  await pixels(inverted);
  click('Split');
  change('Split position', '68');
  expect(screen.getByLabelText('Split position')).toHaveValue('68');
  click('Split');
  fireEvent.keyDown(window, { code: 'Space' });
  expect(screen.getByLabelText('Original photo')).toBeVisible();
  fireEvent.keyUp(window, { code: 'Space' });
  expect(screen.queryByLabelText('Original photo')).toBeNull();
  click('Zoom in');
  click('Zoom in');
  click('Zoom out');
  click('1.5×');
  expect(button('Zoom out')).toBeDisabled();
  click('Focus on photo');
  fireEvent.keyDown(window, { key: 'Escape' });
  click('Hide library');
  click('Show library');
  click(/^Pairings/);
  expect(screen.getAllByRole('button').length).toBeGreaterThan(5);
  click('Clear all');
  await pixels(original);
});

test('a drag is reversible and a cancelled drag never erases redo', async () => {
  load(file(negative));
  await pixels(inverted);
  const slider = screen.getByLabelText('Overall mix');
  fireEvent.pointerDown(slider);
  change('Overall mix', '0.7');
  change('Overall mix', '0');
  fireEvent.pointerUp(slider);
  await pixels(original);
  click('Undo');
  await pixels(inverted);
  fireEvent.pointerDown(slider);
  change('Overall mix', '0.3');
  fireEvent.pointerCancel(slider);
  await pixels(inverted);
  click('Redo');
  await pixels(original);
});

test('inspect a pixel, edit that layer, render the loop endpoints, then save a still', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Inspect');
  const cursor = await screen.findByLabelText('Sample a pixel');
  fireEvent.keyDown(cursor, { key: 'ArrowLeft', shiftKey: true });
  expect(screen.getByText(/14, 16 on/)).toBeVisible();
  click(/01.*Invert/);
  click('Edit layer');
  await pixels(inverted);
  click('Bookmark version');
  click(/^Mixes/);
  click('Signal red');
  click('Transition');
  await screen.findByLabelText('Transition preview');
  change('Start frame', 'original');
  await screen.findByLabelText('Transition preview');
  change('Loop duration', '3');
  click('Play');
  click('Pause');
  change('Transition progress', '0');
  click('Origami kit');
  await waitFor(() => expect(downloads).toContain('imhax-origami.zip'));
  expect(blobs[0].type).toBe('application/zip');
  click('Close transition');
  click('Export');
  click(/Editable recipe/);
  expect(blobs.at(-1)?.type).toBe('application/json');
  click('Export');
  click(/^PNG/);
  await waitFor(() => expect(downloads.at(-1)).toMatch(/\.png$/));
  expect(blobs.at(-1)?.type).toBe('image/png');
});

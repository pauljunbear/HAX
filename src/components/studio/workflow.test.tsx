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

test('personal looks preserve settings and prior versions without adding a naming step to undo', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Lock Invert for remix');
  click('Save to My looks');
  change('Look name', 'Paper negative');
  click('Save look');
  await screen.findByTitle('Apply Paper negative');
  click('Close my looks');
  expect(screen.getByRole('heading', { name: 'Paper negative' })).toBeVisible();
  click('Undo');
  expect(button('Lock Invert for remix')).toHaveAttribute('aria-pressed', 'false');
  click('Redo');
  change('Overall mix', '0');
  await pixels(original);
  click('Save to My looks');
  click('New version of Paper negative');
  click('Save version');
  await screen.findByLabelText('Load version of Paper negative');
  click('Rename Paper negative');
  change('New look name', 'First print');
  click('Rename');
  await screen.findByTitle('Apply First print');
  click('Back up all');
  const backup = JSON.parse(await blobs.at(-1)!.text());
  expect(backup.looks[0].versions.map((v: { mix: number }) => v.mix)).toEqual([0, 1]);
  change('Load version of First print', '1');
  await pixels(inverted);
  expect(button('Lock Invert for remix')).toHaveAttribute('aria-pressed', 'true');
  click(/^My looks/);
  click('First print');
  await pixels(original);
  click('Manage looks');
  click('Delete First print');
  click('Cancel');
  expect(screen.getByTitle('Apply First print')).toBeVisible();
  click('Delete First print');
  click('Delete');
  await waitFor(() => expect(screen.queryByTitle('Apply First print')).toBeNull());
  fireEvent.change(screen.getByLabelText('Looks backup file'), {
    target: { files: [file(backup)] },
  });
  await screen.findByTitle('Apply First print');
  click('Close my looks');
});

test('an empty sheet can recover from a failed import and leaves the active edit alone', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Contact sheet');
  expect(button('Choose photos')).toBeEnabled();
  const bad = new File(['bad'], 'bad.txt', { type: 'text/plain' });
  const input = screen.getByLabelText('Add photos to sheet');
  fireEvent.change(input, { target: { files: [bad] } });
  await screen.findByText(/Choose a JPEG/);
  expect(button('Export ZIP')).toBeDisabled();
  click('Select none');
  expect(button('Include frame 1')).toHaveAttribute('aria-pressed', 'false');
  click('Select all');
  click('Originals');
  change('Mix for frame 1', '0.4');
  expect(button('Originals')).toHaveAttribute('aria-pressed', 'false');
  change('Shared mix', '0.35');
  expect(screen.getByLabelText('Mix for frame 1')).toHaveValue('0.4');
  click('Reset mix for frame 1');
  expect(screen.getByLabelText('Mix for frame 1')).toHaveValue('0.35');
  click('Undo shared edit');
  click('Clear sheet');
  click('Cancel');
  click('Remove frame 1');
  fireEvent.change(input, { target: { files: Array(31).fill(bad) } });
  expect(screen.getByText(/holds 30/)).toBeVisible();
  click('Dismiss message');
  click('Back to editor');
  await pixels(inverted);
});

test('texture tuning stays local until Apply, then updates exactly one editable layer', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Lock Invert for remix');
  click('Texture lab');
  await screen.findByLabelText('Texture phase');
  click('Ripple');
  await waitFor(() => expect(button('Apply texture')).toBeEnabled());
  click('Before');
  expect(button('Apply texture')).toBeDisabled();
  click('Before');
  click('Keep color');
  click('Shuffle');
  change('Texture angle', '72');
  change('Texture density', '56');
  change('Texture amount', '45');
  change('Texture duration', '3');
  await waitFor(() => expect(screen.getByLabelText('Play texture')).toBeEnabled(), {
    timeout: 3000,
  });
  click('Play texture');
  click('Pause texture');
  change('Texture phase', '70');
  change('Motion format', 'zip');
  click('Download motion');
  await waitFor(() => expect(downloads).toContain('imhax-ripple.zip'));
  click('Apply texture');
  expect(button('Lock Invert for remix')).toHaveAttribute('aria-pressed', 'true');
  click('Texture lab');
  await screen.findByLabelText('Texture phase');
  expect(screen.getByLabelText('Texture phase')).toHaveValue('70');
  expect(screen.getByLabelText('Texture angle')).toHaveValue('72');
  expect(screen.getByLabelText('Texture density')).toHaveValue('56');
  expect(screen.getByLabelText('Texture amount')).toHaveValue('45');
  expect(button('Keep color')).toHaveAttribute('aria-pressed', 'false');
  click('Engraving');
  await waitFor(() => expect(button('Update texture')).toBeEnabled());
  click('Update texture');
  expect(screen.getAllByLabelText('Remove Press Screen')).toHaveLength(1);
  click('Undo');
  expect(screen.getByRole('heading', { name: 'Ripple' })).toBeInTheDocument();
  click('Undo');
  await pixels(inverted);
  expect(screen.queryByLabelText('Remove Press Screen')).not.toBeInTheDocument();
  click('Texture lab');
  await screen.findByLabelText('Texture phase');
  click('Close texture lab');
  click('Redo');
  expect(screen.getByRole('heading', { name: 'Ripple' })).toBeInTheDocument();
});

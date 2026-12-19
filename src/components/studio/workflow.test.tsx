import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createCanvas, Image, type Canvas } from 'canvas';
import { useAppStore } from '@/lib/store';
import StudioApp from './StudioApp';
import { warmAllStudioDialogs } from './lazyDialogs';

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
beforeAll(async () => {
  await warmAllStudioDialogs();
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

const brushPanel = () => within(screen.getByRole('dialog', { name: 'Layer mask' }));
const brushControl = (name: string) => fireEvent.click(brushPanel().getByRole('button', { name }));
const brushKey = (key: string) =>
  fireEvent.keyDown(brushPanel().getByLabelText('Paint on photo'), { key });
async function maskedPixel(x: number, y: number, expected: number[]) {
  await waitFor(() => {
    const canvas = screen.getByLabelText('Masked result') as HTMLCanvasElement;
    expect(canvas).toHaveAttribute('aria-busy', 'false');
    expect(Array.from(surface(canvas).getContext('2d').getImageData(x, y, 1, 1).data)).toEqual(
      expected
    );
  });
}

test('tone sampling and a focus mask can be tuned, undone and reopened without losing manual work', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Paint mask on Invert');
  await maskedPixel(12, 12, original);
  brushControl('Range');
  change('Luminosity', 'Highlights');
  await maskedPixel(24, 16, original);
  brushKey('Enter');
  await maskedPixel(24, 16, inverted);
  expect(screen.getByLabelText('Low tone')).toHaveValue('15');
  expect(screen.getByLabelText('High tone')).toHaveValue('29');
  change('Gradient', 'radial');
  const radius = screen.getByLabelText('Gradient radius');
  fireEvent.pointerDown(radius);
  change('Gradient radius', '25');
  change('Gradient radius', '10');
  fireEvent.pointerUp(radius);
  await maskedPixel(24, 16, inverted);
  await maskedPixel(18, 16, original);
  brushControl('Undo stroke');
  await maskedPixel(18, 16, inverted);
  expect(radius).toHaveValue('42');
  brushControl('Redo stroke');
  brushControl('Color');
  brushControl('Sample #243870');
  brushControl('Remove sample #243870');
  await maskedPixel(24, 16, inverted);
  await maskedPixel(12, 12, original);
  brushControl('Apply mask');
  await pixels(original);
  click('Edit mask on Invert');
  await maskedPixel(24, 16, inverted);
  expect(screen.getByLabelText('Gradient')).toHaveValue('radial');
  expect(screen.getByLabelText('Gradient radius')).toHaveValue('10');
  expect(screen.getByLabelText('Luminosity')).toHaveValue('Custom');
  brushControl('Erase');
  brushKey('Enter');
  await maskedPixel(24, 16, original);
  brushControl('Undo stroke');
  await maskedPixel(24, 16, inverted);
}, 10000);

test('a sampled layer stays editable through an erase, a cancelled animation and one applied move', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Paint mask on Invert');
  await maskedPixel(12, 12, original);
  brushKey('i');
  expect(screen.getByLabelText('Masked result')).not.toBeVisible();
  brushControl('Sample #243870');
  await maskedPixel(12, 12, inverted);
  brushControl('Mask');
  expect(screen.getByLabelText('Mask coverage')).toBeVisible();
  brushControl('Result');
  expect(screen.getByLabelText('Mask coverage')).not.toBeVisible();
  const slider = screen.getByLabelText('Color tolerance');
  fireEvent.pointerDown(slider);
  change('Color tolerance', '71');
  change('Color tolerance', '78');
  fireEvent.pointerUp(slider);
  brushControl('Undo stroke');
  expect(slider).toHaveValue('32');
  brushControl('Redo stroke');
  expect(slider).toHaveValue('78');
  brushControl('Remove sample #243870');
  await maskedPixel(12, 12, original);
  brushKey('Enter');
  await maskedPixel(12, 12, inverted);
  brushKey('e');
  brushControl('Protect edges');
  change('Edge protection', '72');
  change('Brush size', '50');
  change('Brush softness', '0');
  brushKey('Enter');
  await maskedPixel(24, 16, original);
  await maskedPixel(12, 12, inverted);
  brushControl('Animate mask');
  await screen.findByLabelText('Mask progress');
  click('Grow');
  click('Close mask motion');
  await maskedPixel(24, 16, original);
  brushControl('Apply mask');
  await pixels(inverted);
  click('Animate mask on Invert');
  await screen.findByLabelText('Mask progress');
  click('Left');
  change('End horizontal', '-25');
  change('Mask duration', '1');
  await waitFor(() => expect(button('Download motion')).toBeEnabled(), { timeout: 3000 });
  click('Go to start');
  change('Mask progress', '50');
  click('Overlay');
  click('Play mask');
  click('Pause mask');
  click('Go to end');
  change('Motion format', 'zip');
  click('Download motion');
  await waitFor(() => expect(downloads).toContain('imhax-mask.zip'));
  click('Apply motion');
  await pixels(original);
  click('Undo');
  await pixels(inverted);
  click('Redo');
  await pixels(original);
  click('Animate mask on Invert');
  await screen.findByLabelText('Mask progress');
  expect(screen.getByLabelText('End horizontal')).toHaveValue('-25');
  click('Remove motion');
  await pixels(inverted);
}, 15000);

test('a middle selection samples its input and recomputes later effects, including after undo', async () => {
  load(file({ version: 1, layers: [{ effectId: 'invert' }, { effectId: 'grayscale' }] }));
  await screen.findByLabelText('Paint mask on Invert');
  click('Paint mask on Invert');
  await waitFor(() =>
    expect(screen.getByLabelText('Masked result')).toHaveAttribute('aria-busy', 'false')
  );
  const tone = () => {
    const canvas = screen.getByLabelText('Masked result') as HTMLCanvasElement;
    const [r, g, b] = surface(canvas).getContext('2d').getImageData(24, 16, 1, 1).data;
    expect(r).toBe(g);
    expect(g).toBe(b);
    return r;
  };
  const dark = tone();
  expect(dark).toBeLessThan(128);
  brushControl('Color');
  brushControl('Sample #243870');
  await waitFor(() => expect(tone()).toBeGreaterThan(128));
  brushControl('Invert');
  await waitFor(() => expect(tone()).toEqual(dark));
  brushControl('Undo stroke');
  await waitFor(() => expect(tone()).toBeGreaterThan(128));
  brushControl('Apply mask');
  click('Paint mask on Grayscale');
  change('Copy mask from layer', '0');
  await maskedPixel(24, 16, inverted);
  brushControl('Color');
  brushControl('Replace');
  brushKey('Enter');
  expect(button('Remove sample #DBC78F')).toBeInTheDocument();
  brushControl('Cancel');
  click('Edit mask on Invert');
  await waitFor(() =>
    expect(screen.getByLabelText('Masked result')).toHaveAttribute('aria-busy', 'false')
  );
  brushControl('Remove mask');
  await screen.findByLabelText('Paint mask on Invert');
}, 10000);

test('a frame brush updates one thumbnail, survives navigation and resets to its shared grade', async () => {
  const files = [0, 1].map(() => new File([], 'same.png', { type: 'image/png' }));
  const fixture = jest.spyOn(URL, 'createObjectURL').mockReturnValue(url);
  try {
    load(file(negative));
    await pixels(inverted);
    fireEvent.change(screen.getByTestId('file-input'), { target: { files } });
    const sheet = within(await screen.findByRole('dialog', { name: 'Contact sheet' }));
    const at = (image: HTMLCanvasElement) =>
      Array.from(surface(image).getContext('2d').getImageData(12, 12, 1, 1).data);
    const frame = (n: number) => button('Inspect frame ' + n).querySelector('canvas')!;
    const detail = () => sheet.getByLabelText('Edited preview') as HTMLCanvasElement;
    await waitFor(() => expect(at(frame(1))).toEqual(inverted));
    click('Inspect frame 1');
    await waitFor(() => expect(at(detail())).toEqual(inverted));
    expect(button('Follow shared mask')).toBeDisabled();
    click('Edit mask for this photo');
    await maskedPixel(12, 12, original);
    brushKey('ArrowRight');
    brushKey('Enter');
    await maskedPixel(24, 16, inverted);
    brushControl('Apply mask');
    await waitFor(() => expect(at(detail())).toEqual(original));
    expect(button('Follow shared mask')).toBeEnabled();
    expect(
      sheet.getByLabelText('Mix for frame 1', { selector: '.hx-detail-view input' })
    ).toBeInTheDocument();
    click('Next frame');
    await waitFor(() => expect(at(detail())).toEqual(inverted));
    expect(button('Follow shared mask')).toBeDisabled();
    click('Back to sheet');
    await waitFor(() => expect(at(frame(1))).toEqual(original));
    expect(at(frame(2))).toEqual(inverted);
    expect(screen.getByLabelText('Custom mask on frame 1')).toBeVisible();
    click('Inspect frame 1');
    await waitFor(() => expect(at(detail())).toEqual(original));
    click('Follow shared mask');
    await waitFor(() => expect(at(detail())).toEqual(inverted));
    click('Back to sheet');
    await waitFor(() => expect(at(frame(1))).toEqual(inverted));
    expect(screen.queryByLabelText('Custom mask on frame 1')).toBeNull();
    click('Back to editor');
    await pixels(inverted);
    expect(button('Paint mask on Invert')).toBeEnabled();
  } finally {
    fixture.mockRestore();
  }
}, 10000);

test('a shared timeline animates a still mask, exports, and commits one editable history step', async () => {
  const brush = (x: number, y: number) => ({
    inverted: false,
    strokes: [{ mode: 'paint', radius: 0.18, softness: 0, opacity: 1, points: [[x, y]] }],
  });
  load(
    file({
      version: 1,
      layers: [
        {
          effectId: 'invert',
          mask: { ...brush(0.25, 0.375), motion: { x: 0.5, y: 0, scale: 1, progress: 0 } },
        },
        { effectId: 'grayscale', mask: brush(0.8, 0.8) },
      ],
    })
  );
  await pixels(inverted);
  click('Motion timeline');
  await screen.findByLabelText('Track start');
  click('Add motion to 2 Grayscale');
  change('Horizontal move', '-20');
  click('Stagger');
  expect(screen.getByLabelText('Track start')).toHaveValue('33.3');
  click('Together');
  expect(screen.getByLabelText('Track start')).toHaveValue('0');
  click('Track 1 Invert');
  change('Track end', '50');
  click('Track 2 Grayscale');
  change('Track start', '50');
  await waitFor(() => expect(button('Download timeline')).toBeEnabled(), { timeout: 3000 });
  click('Play timeline');
  click('Pause timeline');
  change('Timeline progress', '75');
  change('Timeline format', 'zip');
  click('Download timeline');
  await waitFor(() => expect(downloads).toContain('imhax-timeline.zip'));
  expect(blobs.at(-1)?.type).toBe('application/zip');
  click('Apply timeline');
  await pixels(original);
  click('Undo');
  await pixels(inverted);
  click('Redo');
  await pixels(original);
  click('Motion timeline');
  expect(await screen.findByLabelText('Timeline progress')).toHaveValue('75');
  expect(screen.getByLabelText('Track end')).toHaveValue('50');
  click('Track 2 Grayscale');
  expect(screen.getByLabelText('Track start')).toHaveValue('50');
  expect(screen.getByLabelText('Horizontal move')).toHaveValue('-20');
  click('Remove track motion');
  expect(button('Add motion to 2 Grayscale')).toBeEnabled();
  click('Reset timeline');
  expect(screen.getByLabelText('Track start')).toHaveValue('50');
  click('Close timeline');
  const recipe = async () => {
    click('Export');
    click(/Editable recipe/);
    return JSON.parse(await blobs.at(-1)!.text());
  };
  const { layers } = await recipe();
  expect(layers[0].mask.motion).toMatchObject({ at: 0.75, progress: 1, end: 0.5 });
  expect(layers[1].mask.motion).toMatchObject({ at: 0.75, progress: 0.5, start: 0.5 });
  click('Grayscale');
  click('Animate mask on Grayscale');
  await screen.findByLabelText('Mask progress');
  click('Grow');
  change('Mask progress', '20');
  await waitFor(() => expect(button('Apply motion')).toBeEnabled());
  click('Apply motion');
  const edited = (await recipe()).layers[1].mask.motion;
  expect(edited).toMatchObject({ start: 0.5, scale: 1.5 });
  expect(edited).not.toHaveProperty('at');
  click('Motion timeline');
  expect(await screen.findByLabelText('Timeline progress')).toHaveValue('60');
  click('Close timeline');
}, 15000);

test('effect-only timeline creates, retimes, deletes, exports, and restores keys without a mask', async () => {
  load(file(negative));
  await pixels(inverted);
  click('Motion timeline');
  await screen.findByLabelText('Keyframe layer');
  click('Fade in');
  change('Timeline progress', '50');
  change('Keyframe Layer opacity', '0.25');
  await waitFor(() => expect(button('Download timeline')).toBeEnabled(), { timeout: 3000 });
  expect(button('Delete keyframe')).toBeEnabled();
  fireEvent.keyDown(button('01 Invert / Layer opacity key at 50%'), { key: 'ArrowRight' });
  expect(screen.getByLabelText('Timeline progress')).toHaveValue('55');
  click('Previous keyframe');
  expect(screen.getByLabelText('Keyframe Layer opacity')).toHaveValue('0');
  click('Next keyframe');
  expect(screen.getByLabelText('Keyframe Layer opacity')).toHaveValue('0.25');
  click('Delete keyframe');
  change('Keyframe easing', 'linear');
  change('Timeline progress', '50');
  expect(screen.getByLabelText('Keyframe Layer opacity')).toHaveValue('0.5');
  await waitFor(() => expect(button('Download timeline')).toBeEnabled(), { timeout: 3000 });
  change('Timeline format', 'zip');
  click('Download timeline');
  await waitFor(() => expect(downloads).toContain('imhax-timeline.zip'));
  click('Apply timeline');
  expect(screen.getByLabelText('Invert layer opacity')).toHaveValue('0.5');
  click('Undo');
  await pixels(inverted);
  click('Redo');
  click('Motion timeline');
  expect(await screen.findByLabelText('Timeline progress')).toHaveValue('50');
  change('Timeline progress', '0');
  click('Remove effect track');
  click('Add effect track');
  expect(screen.getByLabelText('Keyframe Layer opacity')).toHaveValue('0');
  expect(screen.queryByLabelText('Previous keyframe')).toBeDisabled();
  click('Close timeline');
});

test('develop a reusable stock, version it and compare it against a starter without revealing names', async () => {
  localStorage.clear();
  click('Film stocks');
  const room = within(screen.getByRole('dialog'));
  const press = (name: string) => fireEvent.click(room.getByRole('button', { name }));
  press('My stocks (0)');
  expect(room.getByText('Your first stock')).toBeVisible();
  press('Browse stocks');
  press('Open Linen');
  const ready = () =>
    waitFor(() => expect(room.getByRole('button', { name: 'Apply to photo' })).toBeEnabled());
  await ready();
  expect(room.getByLabelText('Stock name')).toHaveValue('My Linen');
  fireEvent.change(room.getByLabelText('Exposure'), { target: { value: '0.5' } });
  await ready();
  press('Original');
  press('Show stock');
  press('Save to My stocks');
  await room.findByText('Saved in My stocks / Version 1');
  change('Grain', '125');
  await ready();
  press('Save new version');
  await room.findByText('Saved in My stocks / Version 2');
  press('Back to library');
  press('Clear selection');
  press('Compare Linen');
  expect(room.getByRole('button', { name: 'Blind comparison' })).toBeDisabled();
  press('Compare My Linen');
  press('Blind comparison');
  const choose = await room.findByRole('button', { name: 'Choose B' });
  await waitFor(() => expect(choose).toBeEnabled());
  expect(room.queryByText('My Linen')).toBeNull();
  fireEvent.keyDown(window, { key: 'b' });
  press('Previous pair');
  await waitFor(() => expect(room.getByRole('button', { name: 'Choose A' })).toBeEnabled());
  press('Tie');
  press('Reveal results');
  expect(room.getByText('No preferences recorded')).toBeVisible();
  press('Results');
  expect(downloads).toContain('imhax-comparison.json');
  press('Review pairs');
  await room.findByText('My Linen');
  press('Results');
  press('Open My Linen');
  await ready();
  press('Apply to photo');
  expect(screen.getByTitle('My Linen')).toBeVisible();
  click('Undo');
  await pixels(original);
  localStorage.clear();
});

test('a one percent imported emulsion is also one percent inside the stock controls', async () => {
  load(file({ version: 1, layers: [{ effectId: 'unifiedFilm', settings: { strength: 1 } }] }));
  await screen.findByTitle('Grade');
  click('Film stocks');
  click('Save current edit');
  const room = within(screen.getByRole('dialog'));
  expect(room.getByLabelText('Strength')).toHaveValue('1');
  expect(room.getByText('1%')).toBeVisible();
  click('Close film stocks');
});

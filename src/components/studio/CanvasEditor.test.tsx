import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MAX_LAYERS, parseLayer } from '@/lib/recipe';
import CanvasEditor from './CanvasEditor';
import { initial } from './document';
import StudioApp from './StudioApp';

// Leave the editor, gesture surface, dialogs and Studio history connected. Only skip photo decoding.
jest.mock('./Stage', () => ({
  __esModule: true,
  ...jest.requireActual('./Stage'),
  default: ({ children, held }: { children: ReactNode; held: boolean }) => (
    <section aria-label="Photo">
      {children}
      {held && <span>Original</span>}
    </section>
  ),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const strength = () => screen.getByRole('slider', { name: 'Strength' });
const dither = parseLayer({ effectId: 'advancedDithering' });

function canvas(layers = [dither]) {
  const actions = {
    set: jest.fn(),
    warn: jest.fn(),
    setHeld: jest.fn(),
    begin: jest.fn(),
    select: jest.fn(),
    open: jest.fn(),
    studio: jest.fn(),
    sheet: jest.fn(),
    looks: jest.fn(),
    mask: jest.fn(),
  };
  const setFullSize = jest.fn();
  render(
    <CanvasEditor
      {...actions}
      edit={initial({ version: 1, mix: 1, layers })}
      brand="imHAX"
      exportMenu={null}
      image={null}
      filename="Test.jpg"
      resolution={{ fullSize: false, canProof: true, edge: 1440, setFullSize }}
      held={false}
    />
  );
  return { ...actions, setFullSize };
}

test('adding, swapping, reordering and removing affect the intended layer, including after undo', async () => {
  const user = userEvent.setup();
  render(<StudioApp startSimple />);
  fireEvent.change(strength(), { target: { value: '0.43' } });
  click('Add layer');
  expect(screen.getByRole('dialog', { name: 'Add effect' })).toBeVisible();
  await user.keyboard('Brightness{Enter}');
  expect(button('Layers')).toHaveTextContent('2');
  expect(button('Browse effects, Brightness')).toBeVisible();
  click('Heatmap');
  expect(button('Layers')).toHaveTextContent('2');
  click('Layers');
  expect(button('Move Heatmap later')).toBeDisabled();
  click('Move Heatmap earlier');
  expect(button('Move Heatmap earlier')).toBeDisabled();
  click('Hide Heatmap');
  expect(button('Paint mask')).toBeDisabled();
  click('Close layers');
  click('Show layer');
  click('Layers');
  click('Remove Heatmap');
  click('Close layers');
  expect(strength()).toHaveValue('0.43');
  expect(button('Browse effects, Dithering')).toBeVisible();
  click('Undo');
  expect(button('Layers')).toHaveTextContent('2');
  expect(button('Browse effects, Heatmap')).toBeVisible();
  click('Redo');
  expect(button('Layers')).toHaveTextContent('1');
});

test('a searched variant replaces only the effect and keeps the existing mask, blend, and strength', () => {
  const base = parseLayer({
    effectId: 'brightness',
    opacity: 0.47,
    blend: 'multiply',
    mask: {
      inverted: false,
      strokes: [{ mode: 'paint', radius: 0.05, softness: 0.2, opacity: 1, points: [[0.5, 0.25]] }],
    },
  });
  const { set } = canvas([base, dither]);
  click('All effects');
  expect(screen.getByRole('dialog', { name: 'Replace effect' })).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ordered Dithering' } });
  const picker = screen.getByRole('dialog');
  fireEvent.click(within(picker).getByRole('button', { name: 'Ordered' }));
  const next = set.mock.calls[0][0];
  expect(next.active).toBe(0);
  expect(next.recipe.layers).toEqual([
    expect.objectContaining({
      effectId: 'advancedDithering',
      settings: expect.objectContaining({ algorithm: 2 }),
      opacity: base.opacity,
      blend: base.blend,
      mask: base.mask,
    }),
    dither,
  ]);
});

test.each<[string, typeof dither]>([
  ['hidden', { ...dither, visible: false }],
  [
    'animated',
    parseLayer({
      effectId: 'advancedDithering',
      animation: { at: 0, tracks: [{ setting: 'threshold', keys: [{ at: 0, value: 0.25 }] }] },
    }),
  ],
])('a %s layer stays intact when choosing another effect', (_, protectedLayer) => {
  const { set } = canvas([protectedLayer]);
  click('Heatmap');
  expect(set.mock.calls[0][0]).toMatchObject({
    active: 1,
    recipe: { layers: [protectedLayer, { effectId: 'heatmap' }] },
  });
});

test('an empty stack can start with a print', () => {
  const { set } = canvas([]);
  expect(screen.queryByRole('slider')).toBeNull();
  click('Dithering');
  expect(set.mock.calls[0][0]).toMatchObject({
    active: 0,
    recipe: { layers: [{ effectId: 'advancedDithering' }] },
  });
});

test('a full stack never overwrites a hidden layer or appends past the limit', () => {
  const { warn, set } = canvas(
    Array.from({ length: MAX_LAYERS }, () => ({ ...dither, visible: false }))
  );
  expect(button('Add layer')).toBeDisabled();
  click('Heatmap');
  expect(set).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/remove a layer/i));
});

test('selecting an existing layer closes the list and returns focus to its trigger', () => {
  const { select, set } = canvas([dither, parseLayer({ effectId: 'brightness' })]);
  click('Layers');
  click('Brightness');
  expect(select).toHaveBeenCalledWith(1);
  expect(set).not.toHaveBeenCalled();
  expect(button('Layers')).toHaveFocus();
  expect(button('Layers')).toHaveAttribute('aria-expanded', 'false');
});

test('menus dismiss on outside interaction or Escape and invoke the intended editor action', async () => {
  const user = userEvent.setup();
  const { open, sheet, studio, looks, mask, setFullSize } = canvas();
  await user.click(button('More options'));
  expect(screen.getByText('Test.jpg')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(button('More options')).toHaveFocus();
  expect(screen.queryByText('Test.jpg')).toBeNull();
  await user.click(button('Layers'));
  await user.click(button('Open photo or recipe'));
  expect(open).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Paint mask' })).toBeNull();
  click('Layers');
  click('Paint mask');
  expect(mask).toHaveBeenCalledWith(0, button('Layers'));
  click('More options');
  click('Contact sheet');
  expect(sheet).toHaveBeenCalledTimes(1);
  click('More options');
  click('My looks');
  expect(looks).toHaveBeenCalledTimes(1);
  click('More options');
  click('Full resolution');
  expect(setFullSize).toHaveBeenCalledWith(true);
  click('More options');
  click('Full studio');
  expect(studio).toHaveBeenCalledTimes(1);
});

test('keyboard arrows browse from the focused print, and adjust strength on the photo', async () => {
  const user = userEvent.setup();
  render(<StudioApp startSimple />);
  const prints = within(screen.getByRole('group', { name: 'Featured effects' })).getAllByRole(
    'button'
  );
  prints[0].focus();
  await user.keyboard('{ArrowRight}');
  expect(prints[1]).toHaveFocus();
  expect(prints[1]).toHaveAttribute('aria-pressed', 'true');
  button(/Drag left/i).focus();
  await user.keyboard('{ArrowLeft}');
  expect(strength()).toHaveAttribute('aria-valuetext', '99%');
  await user.keyboard('{Enter>}');
  expect(screen.getByText('Original')).toBeVisible();
  await user.keyboard('{/Enter}');
  expect(screen.queryByText('Original')).toBeNull();
});

function gesture() {
  const photo = button(/Drag left/i);
  photo.setPointerCapture = jest.fn();
  Object.defineProperty(photo, 'clientWidth', { value: 500 });
  // jsdom does not provide pointer capture or a layout width.
  return (type: string, x: number) =>
    fireEvent(
      photo,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x }), {
        pointerId: 7,
        isPrimary: true,
      })
    );
}

test('one horizontal drag creates one undo, and Escape rolls back an unfinished drag', () => {
  render(<StudioApp startSimple />);
  const pointer = gesture();
  pointer('pointerdown', 400);
  pointer('pointermove', 360);
  pointer('pointermove', 220);
  pointer('pointerup', 220);
  pointer('lostpointercapture', 220);
  expect(strength()).toHaveValue('0.5');
  click('Undo');
  expect(strength()).toHaveValue('1');
  expect(button('Undo')).toBeDisabled();
  click('Redo');
  expect(strength()).toHaveValue('0.5');
  pointer('pointerdown', 200);
  pointer('pointermove', 400);
  expect(strength()).toHaveValue('1');
  fireEvent.keyDown(window, { key: 'Escape' });
  pointer('pointermove', 100);
  pointer('pointerup', 100);
  expect(strength()).toHaveValue('0.5');
});

test('the native strength ruler shares the same one-step undo behavior', () => {
  render(<StudioApp startSimple />);
  const slider = strength();
  fireEvent.pointerDown(slider);
  fireEvent.change(slider, { target: { value: '0.9' } });
  fireEvent.change(slider, { target: { value: '0.26' } });
  fireEvent.pointerUp(slider);
  expect(slider).toHaveValue('0.26');
  click('Undo');
  expect(strength()).toHaveValue('1');
  expect(button('Undo')).toBeDisabled();
});

test('a stationary hold compares the original without starting an edit', () => {
  jest.useFakeTimers();
  try {
    render(<StudioApp startSimple />);
    const pointer = gesture();
    pointer('pointerdown', 100);
    pointer('pointermove', 102);
    act(() => jest.advanceTimersByTime(200));
    expect(screen.getByText('Original')).toBeVisible();
    pointer('pointerup', 102);
    pointer('lostpointercapture', 102);
    expect(screen.queryByText('Original')).toBeNull();
    expect(button('Undo')).toBeDisabled();
  } finally {
    jest.useRealTimers();
  }
});

test('a swipe chooses one neighboring effect but ignores vertical touches', () => {
  render(<StudioApp startSimple />);
  const deck = screen.getByRole('group', { name: 'Featured effects' });
  const swipe = (clientX: number, clientY: number) => {
    fireEvent.touchStart(deck, { touches: [{ clientX: 200, clientY: 400 }] });
    fireEvent.touchEnd(deck, { changedTouches: [{ clientX, clientY }] });
  };
  swipe(160, 312);
  expect(button('Undo')).toBeDisabled();
  swipe(135, 403);
  expect(button('Browse effects, Heatmap')).toBeVisible();
  click('Undo');
  expect(button('Browse effects, Dithering')).toBeVisible();
});

test('locking a layer preserves it during Remix and Blend/Tone update in the Layers popover', async () => {
  const user = userEvent.setup();
  render(<StudioApp startSimple />);

  // Pin Dithering and change its blend + tone inside Layers.
  await user.click(button('Layers'));
  await user.click(button('Lock Dithering'));
  expect(button('Unlock Dithering')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/1 locked for remix/i)).toBeVisible();

  await user.selectOptions(screen.getByLabelText('Blend mode'), 'multiply');
  await user.selectOptions(screen.getByLabelText('Tone range'), 'highlights');
  await user.selectOptions(screen.getByLabelText('Remix mood'), 'graphic');
  await user.click(button('Close layers'));

  // Trigger Remix from the top bar and confirm Dithering survived with its settings.
  await user.click(button('Remix'));
  expect(Number(button('Layers').textContent)).toBeGreaterThanOrEqual(2);
  await user.click(button('Layers'));
  const stackHeading = screen.getByRole('heading', { name: 'Layers' });
  const layersPopup = stackHeading.closest('.q-stack') as HTMLElement;
  expect(within(layersPopup).getByRole('button', { name: 'Unlock Dithering' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await user.click(within(layersPopup).getByRole('button', { name: 'Dithering' }));
  await user.click(button('Layers'));
  expect(screen.getByLabelText('Blend mode')).toHaveValue('multiply');
  expect(screen.getByLabelText('Tone range')).toHaveValue('highlights');
});

test('Graphic mixes replace the stack as one undoable step from the picker', async () => {
  const user = userEvent.setup();
  render(<StudioApp startSimple />);

  await user.click(button('More options'));
  await user.click(button('Graphic mixes'));
  const dialog = screen.getByRole('dialog', { name: 'Graphic mixes' });
  await user.click(within(dialog).getByRole('button', { name: 'Zine riso' }));

  expect(button('Layers')).toHaveTextContent('2');
  expect(button('Browse effects, Risograph')).toBeVisible();

  await user.click(button('Undo'));
  expect(button('Layers')).toHaveTextContent('1');
  expect(button('Browse effects, Dithering')).toBeVisible();
});

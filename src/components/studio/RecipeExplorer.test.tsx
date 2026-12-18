import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderFullFrame } from '@/lib/export/fullFrame';
import { MAX_LAYERS, parseRecipe, type Recipe } from '@/lib/recipe';
import { stageFrames } from './recipeStages';
import RecipeExplorer from './RecipeExplorer';

const mask = {
  inverted: false,
  strokes: [],
  gradient: { kind: 'linear', angle: 0, radius: 0.5, feather: 0.2, x: 0.5, y: 0.5 },
};
const source = new ImageData(16, 8);
for (let i = 0; i < source.data.length; i += 4) source.data.set([36, 56, 112, 255], i);

test.each([0, 0.35, 1])(
  'each thumbnail matches exporting the stack through that stage at mix %d',
  async mix => {
    const recipe = parseRecipe({
      version: 1,
      mix,
      layers: [
        { effectId: 'invert', mask },
        { effectId: 'brightness', settings: { value: 40 }, opacity: 0.7, blend: 'multiply' },
        { effectId: 'invert', visible: false },
        { effectId: 'contrast', opacity: 0 },
        { effectId: 'invert', tone: 'shadows' },
      ],
    });
    const frames = await stageFrames(source, recipe);
    expect(frames).toHaveLength(recipe.layers.length + 1);
    for (const [step, frame] of frames.entries()) {
      const expected = new ImageData(source.data.slice(), source.width, source.height);
      await renderFullFrame(expected, { ...recipe, layers: recipe.layers.slice(0, step) });
      expect(frame.data).toEqual(expected.data);
    }
    if (mix) expect(frames[1].data).not.toEqual(source.data);
  }
);

const getImageData = jest.fn(() => source);
const displayed = new WeakMap<HTMLCanvasElement, ImageData>();
const putImageData = jest.fn((canvas: HTMLCanvasElement, frame: ImageData) =>
  displayed.set(canvas, frame)
);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: function (this: HTMLCanvasElement) {
      return {
        getImageData,
        drawImage: jest.fn(),
        putImageData: (frame: ImageData) => putImageData(this, frame),
      };
    },
  });
});

const button = (name: RegExp | string) => screen.getByRole('button', { name });
const click = (name: RegExp | string) => fireEvent.click(button(name));
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
function open(recipe: Recipe) {
  const image = new Image();
  Object.defineProperties(image, {
    naturalWidth: { value: source.width },
    naturalHeight: { value: source.height },
  });
  const apply = jest.fn();
  const close = jest.fn();
  render(<RecipeExplorer image={image} recipe={recipe} apply={apply} close={close} />);
  return { apply, close };
}
function pixels(name: string) {
  const el = screen.getByLabelText(name) as HTMLCanvasElement;
  return Array.from(displayed.get(el)!.data.slice(0, 4));
}

test('branches from an earlier stage, compares another edit and applies only the selected version', async () => {
  const recipe = parseRecipe({
    version: 1,
    layers: [{ effectId: 'invert' }, { effectId: 'invert' }],
  });
  const { apply } = open(recipe);
  await waitFor(() => expect(pixels('Stage preview')).toEqual([36, 56, 112, 255]));
  const first = button('Stage 1, Invert');
  await waitFor(() => expect(displayed.get(first.querySelector('canvas')!)?.data[0]).toBe(219));
  fireEvent.click(first);
  await waitFor(() => expect(pixels('Stage preview')).toEqual([219, 199, 143, 255]));
  click('Branch here');
  expect(screen.getByLabelText('Recipe version')).toHaveDisplayValue('Version 1');
  expect(button('Stage 2, Invert, off')).toBeVisible();
  click('Branch here');
  change('Recipe mix', '0.25');
  change('Compare with', '1');
  change('Comparison divider', '72');
  await waitFor(() => expect(pixels('Comparison preview')).toEqual([219, 199, 143, 255]));
  expect(pixels('Stage preview')).toEqual([82, 92, 120, 255]);
  change('Recipe version', '1');
  expect(screen.getByLabelText('Recipe mix')).toHaveValue('1');
  expect(screen.getByLabelText('Compare with')).toHaveDisplayValue('Version 2');
  await waitFor(() => expect(button('Apply version')).toBeEnabled());
  expect(apply).not.toHaveBeenCalled();
  click('Apply version');
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith({
    ...recipe,
    layers: [recipe.layers[0], { ...recipe.layers[1], visible: false }],
  });
  expect(recipe.layers[1].visible).toBe(true);
});

test('a pinned later layer remains in the final preview, while the branch keeps masks and edits only its own keys', async () => {
  const recipe = parseRecipe({
    version: 1,
    mix: 0.7,
    layers: [
      {
        effectId: 'brightness',
        settings: { value: 20 },
        mask,
        animation: {
          at: 0.5,
          tracks: [
            {
              setting: 'value',
              keys: [
                { at: 0, value: 10 },
                { at: 1, value: 30 },
              ],
            },
          ],
        },
      },
      { effectId: 'invert', locked: true, mask },
    ],
  });
  const before = JSON.stringify(recipe);
  const { apply } = open(recipe);
  click(/^Stage 1,/);
  click('Branch here');
  change('Layer setting', 'value');
  change('Amount (%)', '35');
  click('See final');
  await waitFor(() => expect(button('Apply version')).toBeEnabled());
  click('Apply version');
  const result = parseRecipe(apply.mock.calls[0][0]);
  expect(result.layers[0].animation?.tracks[0].keys).toEqual([
    { at: 0, value: 10 },
    { at: 0.5, value: 35 },
    { at: 1, value: 30 },
  ]);
  expect(result.layers[0].mask).toEqual(mask);
  expect(result.layers[1]).toEqual(recipe.layers[1]);
  expect(JSON.stringify(recipe)).toBe(before);
});

test('the keyboard reaches both ends of a long stack, and cancel discards every change', () => {
  const recipe = parseRecipe({
    version: 1,
    layers: Array(MAX_LAYERS).fill({ effectId: 'invert' }),
  });
  const { apply, close } = open(recipe);
  const last = button('Stage ' + MAX_LAYERS + ', Invert');
  fireEvent.keyDown(last, { key: 'Home' });
  expect(button('Original')).toHaveFocus();
  fireEvent.keyDown(button('Original'), { key: 'ArrowRight' });
  expect(button('Stage 1, Invert')).toHaveFocus();
  fireEvent.keyDown(button('Stage 1, Invert'), { key: 'End' });
  expect(last).toHaveFocus();
  click('Lock Invert for remix');
  change('Layer opacity', '0.45');
  change('Recipe version', '0');
  expect(screen.getByLabelText('Layer opacity')).toHaveValue('1');
  expect(button('Lock Invert for remix')).toHaveAttribute('aria-pressed', 'false');
  click('Cancel');
  expect(apply).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

test('a failed read leaves the draft unapplied and the dialog escapable', () => {
  getImageData.mockImplementationOnce(() => {
    throw new Error('Image lost');
  });
  const { apply, close } = open(parseRecipe({ version: 1, layers: [{ effectId: 'invert' }] }));
  change('Layer opacity', '0.3');
  expect(screen.getByRole('alert')).toHaveTextContent('Cannot read');
  expect(button('Apply version')).toBeDisabled();
  fireEvent(screen.getByRole('dialog'), new Event('cancel'));
  expect(close).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
});

test('a lost drawing surface keeps an unseen edit from being applied', async () => {
  putImageData.mockImplementationOnce(() => {
    throw new Error('Canvas lost');
  });
  const { apply } = open(parseRecipe({ version: 1, layers: [{ effectId: 'invert' }] }));
  change('Layer opacity', '0.25');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not draw');
  expect(button('Apply version')).toBeDisabled();
  expect(apply).not.toHaveBeenCalled();
});

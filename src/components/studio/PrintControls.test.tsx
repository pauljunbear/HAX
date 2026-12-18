import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCanvas, Image } from 'canvas';
import { STARTER_STOCKS } from '@/lib/personalStocks';
import { PROFILE_FORMAT } from '@/lib/printProfile';
import { initial } from './document';
import { PrintControls } from './PrintControls';
import StockLibrary from './StockLibrary';
import { useSavedLooks } from './savedLooks';

const stock = STARTER_STOCKS[0];
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value(this: HTMLCanvasElement) {
      return createCanvas(this.width, this.height).getContext('2d');
    },
  });
});
afterEach(() => localStorage.removeItem(PROFILE_FORMAT));

test('without a reading, no finish or personal settings can be applied', () => {
  const props = { recipe: stock.recipe, pick: jest.fn(), update: jest.fn() };
  const view = render(<PrintControls {...props} personal={false} reading={undefined} />);
  expect(screen.getByRole('status')).toHaveTextContent('Reading the light');
  expect(screen.queryByRole('button', { name: 'My print' })).toBeNull();
  expect(button('Metered')).toBeDisabled();
  view.rerender(<PrintControls {...props} personal reading={null} />);
  expect(screen.getByRole('status')).toHaveTextContent('No visible samples');
  expect(button('My print')).toBeDisabled();
  click('My print');
  expect(props.pick).not.toHaveBeenCalled();
});

test('a saved profile meters the photo, keeps film intact, and can be tuned, removed or restored', async () => {
  const source = createCanvas(36, 24);
  const ctx = source.getContext('2d');
  ctx.fillStyle = '#444';
  ctx.fillRect(0, 0, 36, 24);
  const image = new Image();
  image.src = source.toDataURL();
  const profile = JSON.stringify({ format: PROFILE_FORMAT, scores: [3, -3, 3, 0] });
  localStorage.setItem(PROFILE_FORMAT, profile);
  const apply = jest.fn();
  function Library() {
    return (
      <StockLibrary
        image={image as unknown as HTMLImageElement}
        files={[]}
        activeFile={null}
        edit={initial()}
        library={useSavedLooks()}
        initialStock={stock.id}
        blind={false}
        close={jest.fn()}
        apply={apply}
        manage={jest.fn()}
      />
    );
  }
  render(<Library />);
  click('Metered');
  expect(screen.getByText('Adapts on each photo')).toBeVisible();
  expect(screen.getByLabelText('Push')).toHaveValue('0.5');
  click('My print');
  expect(button('My print')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByLabelText('Paper')).toHaveValue('60');
  expect(screen.getByLabelText('Split')).toHaveValue('-66');
  expect(screen.getByLabelText('Push')).toHaveValue('1.25');
  click('Fine print on');
  expect(screen.getByText('Fixed across photos')).toBeVisible();
  expect(button('My print')).toHaveAttribute('aria-pressed', 'false');
  click('Fine print off');
  fireEvent.change(screen.getByLabelText('Paper'), { target: { value: '-27' } });
  await waitFor(() => expect(button('Apply to photo')).toBeEnabled());
  click('Apply to photo');
  const { recipe } = apply.mock.calls[0][0];
  expect(recipe.layers.slice(0, -1)).toEqual(stock.recipe.layers);
  expect(recipe.layers.at(-1)).toMatchObject({
    effectId: 'darkroom',
    settings: { precision: 1, paper: -27, crossover: -66, push: 1.25 },
  });
  click('Remove print');
  expect(screen.queryByLabelText('Paper')).toBeNull();
  click('Slate');
  expect(screen.getByText('Fixed across photos')).toBeVisible();
  expect(screen.getByLabelText('Paper')).toHaveValue('-54');
  click('My print');
  expect(screen.getByText('Adapts on each photo')).toBeVisible();
  expect(screen.getByLabelText('Paper')).toHaveValue('60');
  expect(localStorage.getItem(PROFILE_FORMAT)).toEqual(profile);
  await waitFor(() => expect(button('Apply to photo')).toBeEnabled());
});

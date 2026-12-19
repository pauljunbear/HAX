import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EffectPicker } from './EffectPicker';
import { effects, mixes } from './Library';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

const dither = effects.find(choice => choice.id === 'advancedDithering')!;
const search = () => screen.getByRole('searchbox', { name: 'Search effects' });

it('shows the curated effects in order and returns the exact choice on replacement', async () => {
  const choose = jest.fn();
  const user = userEvent.setup();
  const choices = [dither, effects.find(choice => choice.id === 'brightness')!];
  render(
    <EffectPicker
      mode="replace"
      active={dither.id}
      thumbs={null}
      choices={choices}
      choose={choose}
      close={jest.fn()}
    />
  );
  expect(screen.getByRole('dialog', { name: 'Replace effect' })).toBeVisible();
  expect(search()).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('button', { name: 'Dithering', pressed: true })).toHaveFocus();
  await user.keyboard('{ArrowRight}{Enter}');
  expect(choose.mock.calls[0][0]).toBe(choices[1]);
  expect(choose).toHaveBeenCalledTimes(1);
});

it('finds named variants by family or directly and returns distinct renderable settings', () => {
  const choose = jest.fn();
  render(
    <EffectPicker mode="add" thumbs={null} choices={effects} choose={choose} close={jest.fn()} />
  );
  expect(screen.getByRole('dialog', { name: 'Add effect' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Atkinson' })).toBeNull();
  fireEvent.change(search(), { target: { value: 'dither' } });
  fireEvent.click(screen.getByRole('button', { name: 'Atkinson' }));
  fireEvent.change(search(), { target: { value: 'Floyd Steinberg' } });
  fireEvent.keyDown(search(), { key: 'Enter' });
  fireEvent.change(search(), { target: { value: 'GAMEBOY dither' } });
  fireEvent.keyDown(search(), { key: 'Enter' });
  const [atkinson, floyd, palette] = choose.mock.calls.map(([choice]) => choice);
  expect(atkinson.layers[0]).toMatchObject({ effectId: dither.id, settings: { algorithm: 1 } });
  expect(floyd.layers[0]).toMatchObject({ effectId: dither.id, settings: { algorithm: 0 } });
  expect(palette.layers[0]).toMatchObject({ effectId: dither.id, settings: { palette: 4 } });
  expect(new Set([dither.id, atkinson.id, floyd.id, palette.id]).size).toBe(4);
});

it('leaves the image untouched on an empty search result, then returns focus on Escape', async () => {
  const user = userEvent.setup();
  const choose = jest.fn();
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Browse</button>
        {open && (
          <EffectPicker
            mode="add"
            thumbs={null}
            choices={[dither]}
            choose={choose}
            close={() => setOpen(false)}
          />
        )}
      </>
    );
  }
  render(<Host />);
  const opener = screen.getByRole('button', { name: 'Browse' });
  await user.click(opener);
  await user.keyboard('zzz{Enter}');
  expect(screen.getByRole('status')).toHaveTextContent('No effects match');
  await user.keyboard('{Escape}');
  expect(choose).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(opener).toHaveFocus();
});

it('switches between Effects and Mixes tabs and finds mixes from unified search', async () => {
  const user = userEvent.setup();
  const choose = jest.fn();
  render(
    <EffectPicker
      mode="replace"
      active={dither.id}
      thumbs={null}
      choices={[dither]}
      mixes={mixes}
      choose={choose}
      close={jest.fn()}
    />
  );

  await user.click(screen.getByRole('tab', { name: 'Mixes' }));
  expect(screen.getByRole('dialog', { name: 'Graphic mixes' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Zine riso' }));
  expect(choose.mock.calls[0][0]).toMatchObject({ id: 'mix-zine-riso', replace: true });

  await user.click(screen.getByRole('tab', { name: 'Effects' }));
  await user.type(search(), 'Signal red{Enter}');
  expect(choose.mock.calls[1][0]).toMatchObject({ id: 'mix-signal-red', replace: true });
});

import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseRecipe } from '@/lib/recipe';
import { initial, type Edit } from './document';
import { QuickDial } from './QuickDial';

function editor(effectId = 'advancedDithering') {
  return initial(parseRecipe({ version: 1, layers: [{ effectId, opacity: 0.7 }] }));
}

function Harness({ edit, changed }: { edit: Edit; changed: (edit: Edit) => void }) {
  const [current, set] = useState(edit);
  return (
    <QuickDial
      edit={current}
      set={next => {
        set(next);
        changed(next);
      }}
    />
  );
}

const trigger = () => screen.getByRole('button', { name: /^Choose adjustment/ });
const item = (name: string) => screen.getByRole('menuitemradio', { name });

test('the ruler edits the layer independently of the effect and resets just that value', () => {
  const edit = editor('duotone');
  const changed = jest.fn();
  render(<Harness edit={edit} changed={changed} />);
  const slider = screen.getByRole('slider', { name: 'Strength' });
  expect(slider).toHaveAttribute('aria-valuetext', '70%');
  fireEvent.change(slider, { target: { value: '0.34' } });
  expect(changed.mock.calls[0][0].recipe.layers[0]).toEqual({
    ...edit.recipe.layers[0],
    opacity: 0.34,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reset Strength' }));
  expect(slider).toHaveFocus();
  expect(slider).toHaveValue('1');
});

test('changing the algorithm reveals only the settings that actually affect the image', async () => {
  const user = userEvent.setup();
  const changed = jest.fn();
  render(<Harness edit={editor()} changed={changed} />);
  await user.click(trigger());
  expect(screen.queryByText('Pattern Scale')).toBeNull();
  await user.click(item('Algorithm'));
  expect(screen.queryByRole('slider')).toBeNull();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Algorithm' }), 'Ordered');
  await user.click(trigger());
  await user.click(item('Pattern Scale'));
  const scale = screen.getByRole('slider', { name: 'Pattern Scale' });
  fireEvent.change(scale, { target: { value: '7' } });
  await user.click(trigger());
  await user.click(item('Palette'));
  await user.selectOptions(screen.getByRole('combobox'), 'Game Boy');
  expect(changed.mock.lastCall?.[0].recipe.layers[0]).toMatchObject({
    opacity: 0.7,
    settings: { algorithm: 2, palette: 4, patternScale: 7 },
  });
});

test('opening a fine imported value keeps its precision and double-click only resets that setting', async () => {
  const user = userEvent.setup();
  const changed = jest.fn();
  const edit = editor();
  edit.recipe.layers[0].settings.threshold = 0.3125;
  render(<Harness edit={edit} changed={changed} />);
  await user.click(trigger());
  await user.click(item('Threshold'));
  const slider = screen.getByRole('slider', { name: 'Threshold' });
  expect(slider).toHaveValue('0.3125');
  expect(changed).not.toHaveBeenCalled();
  await user.dblClick(slider);
  expect(changed.mock.lastCall?.[0].recipe.layers[0]).toMatchObject({
    opacity: 0.7,
    settings: { threshold: 0.5 },
  });
});

test('keyboard navigation keeps Escape local and returns to the setting picker', async () => {
  const user = userEvent.setup();
  const outside = jest.fn();
  render(
    <div
      onKeyDown={e => {
        if (e.key === 'Escape') outside();
      }}
    >
      <QuickDial edit={editor()} set={jest.fn()} />
    </div>
  );
  trigger().focus();
  await user.keyboard('{ArrowDown}');
  expect(item('Strength')).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(item('Algorithm')).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(outside).not.toHaveBeenCalled();
  expect(trigger()).toHaveFocus();
  expect(screen.queryByRole('menu')).toBeNull();
  await user.keyboard('{Enter}{ArrowDown}{Enter}');
  expect(trigger()).toHaveFocus();
  expect(screen.getByRole('combobox', { name: 'Algorithm' })).toBeInTheDocument();
  await user.click(trigger());
  await user.click(trigger());
  expect(screen.queryByRole('menu')).toBeNull();
});

test('color and Bayer size are edited with dedicated inputs and a fresh layer starts on Strength', async () => {
  const user = userEvent.setup();
  const set = jest.fn();
  const view = render(<QuickDial edit={editor('duotone')} set={set} />);
  await user.click(trigger());
  await user.click(item('Color 1'));
  fireEvent.change(screen.getByLabelText('Color 1'), { target: { value: '#123456' } });
  expect(set.mock.lastCall?.[0].recipe.layers[0].settings.color1).toBe(0x123456);
  view.rerender(<QuickDial edit={editor('orderedDithering')} set={set} />);
  expect(screen.getByRole('slider', { name: 'Strength' })).toBeInTheDocument();
  await user.click(trigger());
  await user.click(item('Matrix size'));
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
    '2 × 2',
    '4 × 4',
    '8 × 8',
  ]);
});

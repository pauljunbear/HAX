import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseRecipe } from '@/lib/recipe';
import { initial, type Edit } from './document';
import { QuickPills } from './QuickPills';

function Harness({ effectId, changed }: { effectId: string; changed: (edit: Edit) => void }) {
  const [edit, setEdit] = useState(() =>
    initial(parseRecipe({ version: 1, layers: [{ effectId }] }))
  );
  return (
    <QuickPills
      edit={edit}
      set={next => {
        setEdit(next);
        changed(next);
      }}
    />
  );
}

test('flips dithering algorithms and palette swatches in one tap and supports arrow keys', async () => {
  const user = userEvent.setup();
  const changed = jest.fn();
  render(<Harness effectId="advancedDithering" changed={changed} />);

  const atkinson = screen.getByRole('button', { name: 'Atkinson' });
  expect(atkinson).toHaveAttribute('aria-pressed', 'true');

  await user.click(screen.getByRole('button', { name: 'Blue noise' }));
  expect(changed.mock.lastCall?.[0].recipe.layers[0].settings.algorithm).toBe(6);

  await user.click(screen.getByRole('tab', { name: 'Palette' }));
  const photo8 = screen.getByRole('button', { name: 'Photo 8' });
  await user.click(photo8);
  expect(changed.mock.lastCall?.[0].recipe.layers[0].settings.palette).toBe(7);
  expect(photo8.querySelector('.q-swatch-adaptive')).not.toBeNull();

  photo8.focus();
  await user.keyboard('{ArrowRight}');
  expect(screen.getByRole('button', { name: 'Riso Ink' })).toHaveFocus();
  expect(changed.mock.lastCall?.[0].recipe.layers[0].settings.palette).toBe(8);
});

test('shows ink swatches for Risograph and hides cleanly for continuous-only effects', async () => {
  const user = userEvent.setup();
  const changed = jest.fn();
  const { unmount } = render(<Harness effectId="risoPrint" changed={changed} />);

  const rail = screen.getByRole('tabpanel', { name: 'Inks' });
  const cmy = within(rail).getByRole('button', { name: '3-Color CMY' });
  expect(cmy.querySelectorAll('.q-swatch')).toHaveLength(3);
  await user.click(cmy);
  expect(changed.mock.lastCall?.[0].recipe.layers[0].settings.palette).toBe(4);
  unmount();

  const empty = render(<Harness effectId="brightness" changed={jest.fn()} />);
  expect(empty.container).toBeEmptyDOMElement();
});

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffectFavorites } from '@/hooks/useEffectFavorites';
import { getEffectPreviewCache } from '@/lib/performance/EffectPreviewCache';
import AppleEffectsBrowser from './AppleEffectsBrowser';

const button = (name: string | RegExp) => screen.getByRole('button', { name });

afterEach(() => {
  jest.restoreAllMocks();
  act(() => {
    useEffectFavorites.getState().clearFavorites();
    useEffectFavorites.getState().clearRecent();
  });
});

it('offers a photo picker before displaying effects', async () => {
  const open = jest.fn();
  render(<AppleEffectsBrowser onNewImage={open} />);
  expect(screen.queryByRole('button', { name: 'Brightness' })).not.toBeInTheDocument();
  await userEvent.click(button('Choose Image'));
  expect(open).toHaveBeenCalledTimes(1);
});

it('stars an effect without applying it, then keeps search results separate from favorites and recents', async () => {
  // Framer Motion restores the viewport when its accordion changes height.
  jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const user = userEvent.setup();
  const apply = jest.fn();
  const { rerender } = render(<AppleEffectsBrowser hasImage onEffectChange={apply} />);
  await user.click(button('Add Brightness to favorites'));
  expect(apply).not.toHaveBeenCalled();
  expect(button(/^Favorites/)).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getAllByRole('button', { name: 'Brightness' })).toHaveLength(2);
  await user.click(screen.getAllByRole('button', { name: 'Brightness' })[0]);
  expect(apply).toHaveBeenCalledWith('brightness');
  expect(button(/^Recently Used/)).toBeInTheDocument();
  rerender(
    <AppleEffectsBrowser
      hasImage
      appliedEffectIds={new Set(['brightness'])}
      onEffectChange={apply}
    />
  );
  expect(screen.getAllByRole('button', { name: 'Brightness (applied)' })).toHaveLength(3);
  for (const label of [/^Favorites/, /^Recently Used/, /^Adjust/]) {
    const section = button(label);
    await user.click(section);
    expect(section).toHaveAttribute('aria-expanded', 'false');
    await user.click(section);
    expect(section).toHaveAttribute('aria-expanded', 'true');
  }
  const search = screen.getByRole('searchbox');
  await user.type(search, 'BrIGht');
  expect(button('Brightness (applied)')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: /^Recently Used/ })).not.toBeInTheDocument();
  await user.click(button('Remove Brightness from favorites'));
  await user.clear(search);
  expect(screen.queryByRole('button', { name: /^Favorites/ })).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Brightness (applied)' })).toHaveLength(2);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('only previews visible tiles and never swaps an old photo back into a tile', async () => {
  const observers = new Map<Element, (visible: boolean) => void>();
  jest.spyOn(window, 'IntersectionObserver').mockImplementation(notify => {
    const observer = {
      observe(target: Element) {
        observers.set(target, visible =>
          notify([{ target, isIntersecting: visible } as IntersectionObserverEntry], observer)
        );
      },
      disconnect: jest.fn(),
    } as unknown as IntersectionObserver;
    return observer;
  });
  const pending = new Map<string, (url: string) => void>();
  const renderPreview = jest
    .spyOn(getEffectPreviewCache(), 'generatePreview')
    .mockImplementation(src => new Promise(resolve => pending.set(src, resolve)));
  const { rerender } = render(<AppleEffectsBrowser hasImage />);
  const tile = button('Brightness');
  const visible = [...observers].find(([row]) => row.contains(tile))![1];
  act(() => visible(false));
  expect(renderPreview).not.toHaveBeenCalled();
  act(() => visible(true));
  expect(renderPreview).not.toHaveBeenCalled();
  const show = (name: string) => rerender(<AppleEffectsBrowser hasImage imageUrl={name} />);
  show('first');
  expect(renderPreview).toHaveBeenCalledTimes(1);
  expect(renderPreview).toHaveBeenCalledWith('first', 'brightness');
  const finish = async (name: string) => {
    await act(async () => pending.get(name)!(`data:image/png;base64,${name}`));
  };
  await finish('first');
  await waitFor(() =>
    expect(tile.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,first')
  );
  show('slow');
  expect(tile.querySelector('img')).toBeNull();
  show('current');
  await finish('current');
  await finish('slow');
  expect(tile.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,current');
});

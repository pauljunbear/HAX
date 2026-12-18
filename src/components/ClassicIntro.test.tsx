import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import IntroScreen from './IntroScreen';

const animationScript = () =>
  document.head.querySelector<HTMLScriptElement>('script[src*="unicornStudio"]')!;

it('keeps the photo picker usable without the animation library', async () => {
  const pick = jest.fn();
  const { unmount } = render(<IntroScreen onImageSelect={pick} />);
  const script = animationScript();
  fireEvent.load(script);
  await userEvent.click(screen.getByRole('button', { name: 'Choose Image' }));
  expect(pick).toHaveBeenCalledTimes(1);
  unmount();
  expect(script).not.toBeInTheDocument();
});

it('releases the animated scene when leaving Classic’s welcome screen', async () => {
  const destroy = jest.fn();
  const addScene = jest.fn().mockResolvedValue({ destroy });
  window.UnicornStudio = { addScene };
  try {
    const { unmount } = render(<IntroScreen onImageSelect={jest.fn()} />);
    const script = animationScript();
    await act(async () => {
      fireEvent.load(script);
    });
    expect(addScene).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/imhax-logo.json' })
    );
    expect(destroy).not.toHaveBeenCalled();
    unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(script).not.toBeInTheDocument();
  } finally {
    delete window.UnicornStudio;
  }
});

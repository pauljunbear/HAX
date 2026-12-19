import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useAppStore } from '@/lib/store';
import { warmFullStudioWorkspace } from './lazyDialogs';
import StudioApp from './StudioApp';

// This test exercises the actual layer controls and state. The raster output is
// checked separately in a browser with the shipped image and Canvas renderer.
describe('Studio property reset', () => {
  beforeAll(async () => {
    await warmFullStudioWorkspace();
  });

  beforeEach(() => {
    useAppStore.setState({ selectedImage: '/studio-sample.jpg' });
  });

  afterEach(() => {
    act(() => useAppStore.setState({ selectedImage: null }));
  });

  it('resets a discrete or continuous property without overwriting its siblings', async () => {
    const user = userEvent.setup();
    render(<StudioApp />);
    await user.click(screen.getByRole('button', { name: 'Brightness' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Amount (%)' }), {
      target: { value: '20' },
    });
    await user.click(screen.getByRole('button', { name: 'Vintage' }));
    const style = screen.getByRole('slider', { name: 'Style' });
    const intensity = screen.getByRole('slider', { name: 'Intensity' });
    fireEvent.change(style, { target: { value: '2' } });
    fireEvent.change(intensity, { target: { value: '0.2' } });
    expect(style).toHaveAttribute('aria-valuetext', 'Faded');

    style.focus();
    await user.tab();
    const resetStyle = screen.getByRole('button', { name: 'Reset Style to Sepia' });
    expect(resetStyle).toHaveFocus();
    expect(resetStyle).toHaveTextContent('Reset to Sepia');
    await user.keyboard('{Enter}');
    expect(style).toHaveFocus();
    expect(style).toHaveValue('0');
    expect(style).toHaveAttribute('aria-valuetext', 'Sepia');
    expect(intensity).toHaveValue('0.2');
    await user.tab();
    expect(intensity).toHaveFocus();
    const resetIntensity = screen.getByRole('button', { name: 'Reset Intensity to 0.7' });
    expect(resetIntensity).toBeEnabled();
    expect(resetIntensity).toHaveTextContent('Reset to 0.7');

    await user.click(screen.getByRole('button', { name: 'Brightness', expanded: false }));
    expect(screen.getByRole('slider', { name: 'Amount (%)' })).toHaveValue('20');
    await user.click(screen.getByRole('button', { name: 'Vintage', expanded: false }));
    await user.click(screen.getByRole('button', { name: 'Reset Intensity to 0.7' }));
    expect(screen.getByRole('slider', { name: 'Intensity' })).toHaveValue('0.7');
    expect(screen.getByRole('slider', { name: 'Intensity' })).toHaveFocus();
  });

  it('shows and restores a color using the configured hexadecimal value', async () => {
    const user = userEvent.setup();
    render(<StudioApp />);
    await user.click(screen.getByRole('button', { name: 'Gradient Map' }));
    const shadow = screen.getByRole('slider', { name: 'Shadow Color (Hex#)' });
    fireEvent.change(shadow, { target: { value: '1' } });
    expect(shadow).toHaveAttribute('aria-valuetext', '#000001');
    const resetShadow = screen.getByRole('button', {
      name: 'Reset Shadow Color (Hex#) to #1b1f3a',
    });
    expect(resetShadow).toHaveTextContent('Reset to #1b1f3a');
    await user.click(resetShadow);
    expect(shadow).toHaveAttribute('aria-valuetext', '#1b1f3a');
    expect(shadow).toHaveFocus();
    expect(screen.getByRole('slider', { name: 'Mid Color (Hex#)' })).toHaveAttribute(
      'aria-valuetext',
      '#b9c6d3'
    );
  });

  it('restores the actual number of Voronoi points to its displayed default', async () => {
    const user = userEvent.setup();
    render(<StudioApp />);
    await user.click(screen.getByRole('button', { name: 'Voronoi Pattern' }));
    const points = screen.getByRole('slider', { name: 'Number of Points' });
    expect(points).toHaveAttribute('step', '1');
    fireEvent.change(points, { target: { value: '103' } });
    await user.click(screen.getByRole('button', { name: 'Reset Number of Points to 100' }));
    expect(points).toHaveValue('100');
    expect(points).toHaveAttribute('aria-valuetext', '100');
  });

  it('explains a mode-specific control and preserves it through a mode change', async () => {
    const user = userEvent.setup();
    render(<StudioApp />);
    await user.click(screen.getByRole('button', { name: 'Dithering' }));
    const algo = screen.getByRole('combobox', { name: 'Algorithm menu' });
    expect(screen.queryByRole('slider', { name: 'Pattern Scale' })).not.toBeInTheDocument();
    expect(screen.getByText(/Try Ordered/)).toBeVisible();
    await user.selectOptions(algo, '2');
    fireEvent.change(screen.getByRole('slider', { name: 'Pattern Scale' }), {
      target: { value: '4' },
    });
    await user.selectOptions(algo, '0');
    await user.selectOptions(algo, '2');
    expect(screen.getByRole('slider', { name: 'Pattern Scale' })).toHaveValue('4');
  });
});

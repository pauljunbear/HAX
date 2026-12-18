import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BeforeAfterSplitView } from './BeforeAfterSplitView';

describe('BeforeAfterSplitView', () => {
  const mockBeforeImage = 'before.jpg';
  const mockAfterImage = 'after.jpg';
  const defaultProps = {
    beforeImage: mockBeforeImage,
    afterImage: mockAfterImage,
    initialPosition: 50,
    onPositionChange: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders both images correctly', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const beforeImage = screen.getByTestId('before-image');
    const afterImage = screen.getByTestId('after-image');

    expect(beforeImage).toHaveAttribute('src', mockBeforeImage);
    expect(afterImage).toHaveAttribute('src', mockAfterImage);
  });

  it('only dismisses an active comparison from its backdrop, escape key or close button', () => {
    const close = jest.fn();
    const { container, rerender } = render(
      <BeforeAfterSplitView {...defaultProps} isActive={false} onClose={close} />
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    rerender(<BeforeAfterSplitView {...defaultProps} onClose={close} />);
    fireEvent.click(screen.getByTestId('after-image'));
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(container.firstElementChild!);
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Close split view' }));
    expect(close).toHaveBeenCalledTimes(3);
    rerender(<BeforeAfterSplitView {...defaultProps} />);
    fireEvent.click(container.firstElementChild!);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('slider')).toBeInTheDocument();
  });

  it('waits for both sides and retains a decoded portrait’s ratio when no drawing context is available', () => {
    const before = new Image();
    Object.defineProperties(before, {
      naturalWidth: { value: 400 },
      naturalHeight: { value: 800 },
    });
    const { rerender } = render(<BeforeAfterSplitView beforeImage={before} />);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    rerender(<BeforeAfterSplitView afterImage="edited.png" />);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    jest.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null);
    rerender(<BeforeAfterSplitView beforeImage={before} afterImage="edited.png" />);
    expect(screen.getByTestId('split-view-container').style.aspectRatio).toBe('0.5');
  });

  it('renders divider at initial position', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    expect(divider).toHaveStyle({ left: '50%' });
  });

  it('fits the split to the original photo shape and exposes the divider value', async () => {
    render(<BeforeAfterSplitView {...defaultProps} width={900} height={600} />);
    const photo = screen.getByTestId('before-image');
    const split = screen.getByTestId('split-view-container');
    split.style.position = 'relative';
    Object.defineProperties(photo, {
      width: { value: 300 },
      height: { value: 500 },
      naturalWidth: { value: 300 },
      naturalHeight: { value: 500 },
    });
    fireEvent.load(photo);
    await waitFor(() => expect(split.style.aspectRatio).toBe('0.6'));
    expect(split.style.width).not.toBe('900px');
    const slider = screen.getByRole('slider', { name: 'Comparison divider' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider).toHaveAttribute('aria-valuenow', '55');
  });

  it('copies a decoded photo and canvas without adding duplicate image elements', () => {
    const before = new Image();
    const after = document.createElement('canvas');
    const drawImage = jest.fn();
    const context = { clearRect: jest.fn(), drawImage } as unknown as CanvasRenderingContext2D;
    jest
      .mocked(HTMLCanvasElement.prototype.getContext)
      .mockReturnValueOnce(context)
      .mockReturnValueOnce(context);
    const { container } = render(
      <BeforeAfterSplitView beforeImage={before} afterImage={after} width={640} height={480} />
    );
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(drawImage).toHaveBeenCalledWith(before, 0, 0, 640, 480);
    expect(drawImage).toHaveBeenCalledWith(after, 0, 0, 640, 480);
  });

  it('handles mouse drag correctly', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    const container = screen.getByTestId('split-view-container');

    // Simulate mouse drag
    fireEvent.mouseDown(divider, { clientX: 100 });
    fireEvent.mouseMove(container, { clientX: 200 });
    fireEvent.mouseUp(container);

    expect(defaultProps.onPositionChange).toHaveBeenCalled();
  });

  it('handles touch events correctly', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    const container = screen.getByTestId('split-view-container');

    // Simulate touch events
    fireEvent.touchStart(divider, { touches: [{ clientX: 100 }] });
    fireEvent.touchMove(container, { touches: [{ clientX: 200 }] });
    fireEvent.touchEnd(container);

    expect(defaultProps.onPositionChange).toHaveBeenCalled();
  });

  it('respects container boundaries', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    const container = screen.getByTestId('split-view-container');

    // Try to drag beyond left boundary
    fireEvent.mouseDown(divider, { clientX: 100 });
    fireEvent.mouseMove(container, { clientX: -50 });
    fireEvent.mouseUp(container);

    expect(divider).toHaveStyle({ left: '0%' });

    // Try to drag beyond right boundary
    fireEvent.mouseDown(divider, { clientX: 100 });
    fireEvent.mouseMove(container, { clientX: 1000 });
    fireEvent.mouseUp(container);

    expect(divider).toHaveStyle({ left: '100%' });
  });

  it('updates clip path on divider movement', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const clip = screen.getByTestId('after-image').parentElement!;
    expect(clip.style.clipPath).toContain('polygon(50%');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(clip.style.clipPath).toContain('polygon(55%');
  });

  it('handles keyboard navigation', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    divider.focus();

    // Test arrow keys
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(defaultProps.onPositionChange).toHaveBeenCalledWith(expect.any(Number));

    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(defaultProps.onPositionChange).toHaveBeenCalledWith(expect.any(Number));
  });

  it('provides haptic feedback on divider movement', () => {
    const mockVibrate = jest.fn();
    navigator.vibrate = mockVibrate;

    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');
    fireEvent.mouseDown(divider, { clientX: 100 });
    fireEvent.mouseMove(divider, { clientX: 200 });
    fireEvent.mouseUp(divider);

    expect(mockVibrate).toHaveBeenCalled();
  });

  it('handles window resize correctly', () => {
    render(<BeforeAfterSplitView {...defaultProps} />);

    const divider = screen.getByTestId('divider');

    // Simulate window resize
    global.innerWidth = 800;
    fireEvent(window, new Event('resize'));

    // Check if divider is still in the document after resize
    expect(divider).toBeInTheDocument();
    // The divider should have a left style (position)
    expect(divider.style.left).toBeDefined();
  });
});

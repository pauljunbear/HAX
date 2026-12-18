import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { TouchGestures } from './TouchGestures';

describe('TouchGestures', () => {
  const mockOnPinchZoom = jest.fn();
  const mockOnTap = jest.fn();
  const mockOnPan = jest.fn();
  const mockOnRotate = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders children correctly', () => {
    const { getByText } = render(
      <TouchGestures>
        <div>Test Content</div>
      </TouchGestures>
    );
    expect(getByText('Test Content')).toBeInTheDocument();
  });

  it('handles tap events', () => {
    const { container } = render(
      <TouchGestures onTap={mockOnTap}>
        <div>Test Content</div>
      </TouchGestures>
    );

    fireEvent.touchStart(container.firstChild!, {
      touches: [{ clientX: 0, clientY: 0 }],
    });

    expect(mockOnTap).toHaveBeenCalled();
  });

  it('handles pinch events', () => {
    const { container } = render(
      <TouchGestures onPinchZoom={mockOnPinchZoom}>
        <div>Test Content</div>
      </TouchGestures>
    );

    fireEvent.touchStart(container.firstChild!, {
      touches: [
        { clientX: 0, clientY: 0 },
        { clientX: 100, clientY: 100 },
      ],
    });

    expect(mockOnPinchZoom).toHaveBeenCalled();
  });

  it('handles pan events', () => {
    const { container } = render(
      <TouchGestures onPan={mockOnPan}>
        <div>Test Content</div>
      </TouchGestures>
    );

    fireEvent.touchStart(container.firstChild!, {
      touches: [{ clientX: 0, clientY: 0 }],
    });

    fireEvent.touchMove(container.firstChild!, {
      touches: [{ clientX: 100, clientY: 100 }],
    });

    expect(mockOnPan).toHaveBeenCalled();
  });

  it('handles rotate events', () => {
    const { container } = render(
      <TouchGestures onRotate={mockOnRotate}>
        <div>Test Content</div>
      </TouchGestures>
    );

    fireEvent.touchStart(container.firstChild!, {
      touches: [
        { clientX: 0, clientY: 0 },
        { clientX: 100, clientY: 100 },
      ],
    });

    fireEvent.touchMove(container.firstChild!, {
      touches: [
        { clientX: 100, clientY: 0 },
        { clientX: 0, clientY: 100 },
      ],
    });

    expect(mockOnRotate).toHaveBeenCalled();
  });

  it('disables gesture handling when disabled prop is true', () => {
    const { container } = render(
      <TouchGestures
        disabled
        onTap={mockOnTap}
        onPinchZoom={mockOnPinchZoom}
        onPan={mockOnPan}
        onRotate={mockOnRotate}
      >
        <div>Test Content</div>
      </TouchGestures>
    );

    fireEvent.touchStart(container.firstChild!, {
      touches: [{ clientX: 0, clientY: 0 }],
    });

    expect(mockOnTap).not.toHaveBeenCalled();
    expect(mockOnPinchZoom).not.toHaveBeenCalled();
    expect(mockOnPan).not.toHaveBeenCalled();
    expect(mockOnRotate).not.toHaveBeenCalled();
  });

  it('clamps a two-finger zoom, reports the midpoint and angle, then resets on cancellation', () => {
    const zoom = jest.fn();
    const { getByText } = render(
      <TouchGestures
        onZoom={zoom}
        onPinchZoom={mockOnPinchZoom}
        onRotate={mockOnRotate}
        onPan={mockOnPan}
        maxScale={2}
      >
        <span>Photo</span>
      </TouchGestures>
    );
    const photo = getByText('Photo');
    const start = [
      { clientX: 0, clientY: 0 },
      { clientX: 10, clientY: 0 },
    ];
    const rotated = [
      { clientX: 12, clientY: 4 },
      { clientX: 12, clientY: 44 },
    ];
    fireEvent.touchStart(photo, { touches: start });
    expect(zoom).toHaveBeenLastCalledWith(1);
    fireEvent.touchMove(photo, { touches: rotated });
    expect(zoom).toHaveBeenLastCalledWith(2);
    expect(mockOnPinchZoom).toHaveBeenLastCalledWith(2);
    expect(mockOnRotate).toHaveBeenLastCalledWith(Math.PI / 2);
    expect(mockOnPan).toHaveBeenLastCalledWith(7, 24);
    fireEvent.touchCancel(photo, { touches: [], changedTouches: rotated });
    expect(zoom).toHaveBeenLastCalledWith(1);
    expect(mockOnRotate).toHaveBeenLastCalledWith(0);
    expect(mockOnPan).toHaveBeenLastCalledWith(0, 0);
    fireEvent.touchStart(photo, { touches: start });
    fireEvent.touchMove(photo, { touches: [start[0], { clientX: 1, clientY: 0 }] });
    expect(zoom).toHaveBeenLastCalledWith(0.5);
  });

  it('keeps a pinch-only surface usable when one finger lifts and ignores extra fingers', () => {
    const { getByText } = render(
      <TouchGestures onPinchZoom={mockOnPinchZoom}>Photo</TouchGestures>
    );
    const photo = getByText('Photo');
    const a = { clientX: 0, clientY: 0 };
    const b = { clientX: 10, clientY: 0 };
    const c = { clientX: 20, clientY: 0 };
    fireEvent.touchStart(photo, { touches: [a, b, c] });
    fireEvent.touchMove(photo, { touches: [a, b, c] });
    expect(mockOnPinchZoom).not.toHaveBeenCalled();
    fireEvent.touchStart(photo, { touches: [a, b] });
    fireEvent.touchMove(photo, { touches: [a, c] });
    expect(mockOnPinchZoom).toHaveBeenLastCalledWith(2);
    fireEvent.touchEnd(photo, { touches: [a], changedTouches: [c] });
    fireEvent.touchMove(photo, { touches: [a] });
    fireEvent.touchEnd(photo, { touches: [], changedTouches: [a] });
    expect(mockOnPinchZoom).toHaveBeenCalledTimes(2);
    fireEvent.touchEnd(photo, { touches: [], changedTouches: [a, c] });
    fireEvent.touchStart(photo, { touches: [a, b] });
    expect(mockOnPinchZoom).toHaveBeenLastCalledWith(1);
  });

  it('stops reporting moves and reset events after controls disable the current gesture', () => {
    const props = { onPan: mockOnPan, onRotate: mockOnRotate };
    const { rerender, getByText } = render(<TouchGestures {...props}>Photo</TouchGestures>);
    const photo = getByText('Photo');
    const touches = [
      { clientX: 0, clientY: 0 },
      { clientX: 12, clientY: 0 },
    ];
    fireEvent.touchStart(photo, { touches });
    rerender(
      <TouchGestures {...props} enabled={false}>
        Photo
      </TouchGestures>
    );
    fireEvent.touchMove(photo, { touches });
    fireEvent.touchEnd(photo, { touches: [], changedTouches: touches });
    expect(mockOnPan).not.toHaveBeenCalled();
    expect(mockOnRotate).not.toHaveBeenCalled();
  });
});

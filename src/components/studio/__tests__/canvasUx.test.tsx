import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GpuStage } from '../../../lib/webgl/GpuStage';
import {
  CanvasHandles,
  CustomTextBar,
  supportsCanvasHandle,
  supportsCustomText,
} from '../CanvasHandles';
import { CURATED_DIRECTIONS, DirectionsWall } from '../DirectionsWall';

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  coords: { pointerId: number; clientX: number; clientY: number }
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.clientX,
    clientY: coords.clientY,
  });
  Object.defineProperty(event, 'pointerId', { value: coords.pointerId });
  fireEvent(target, event);
}

describe('capability helpers', () => {
  test('identifies canvas-handle and custom-text effects accurately', () => {
    expect(supportsCanvasHandle('blindDeboss')).toBe(true);
    expect(supportsCanvasHandle('thinFilm')).toBe(true);
    expect(supportsCanvasHandle('refractiveGlass')).toBe(true);
    expect(supportsCanvasHandle('engraving')).toBe(true);
    expect(supportsCanvasHandle('brightness')).toBe(false);
    expect(supportsCanvasHandle(undefined)).toBe(false);

    expect(supportsCustomText('kineticType')).toBe(true);
    expect(supportsCustomText('asciiArt')).toBe(true);
    expect(supportsCustomText('risoPrint')).toBe(false);
    expect(supportsCustomText(undefined)).toBe(false);
  });
});

describe('CanvasHandles', () => {
  test('renders raking light orb for blindDeboss and responds to keyboard arrows', async () => {
    const user = userEvent.setup();
    const onUpdateSettings = jest.fn();
    const onBeginDrag = jest.fn();

    render(
      <CanvasHandles
        layer={{
          effectId: 'blindDeboss',
          settings: { lightAngle: 38, elevation: 42 },
          visible: true,
        }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );

    const orb = screen.getByRole('button', { name: 'Raking light handle' });
    expect(orb).toHaveAccessibleDescription('Light 38° · 42°');

    orb.focus();
    await user.keyboard('{ArrowRight}');
    expect(onUpdateSettings).toHaveBeenLastCalledWith({ lightAngle: 43 });

    await user.keyboard('{ArrowUp}');
    expect(onUpdateSettings).toHaveBeenLastCalledWith({ elevation: 47 });

    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(onUpdateSettings).toHaveBeenLastCalledWith({ lightAngle: 23 });
  });

  test('supports pointer drag for blindDeboss with one onBeginDrag and bounded coordinates', () => {
    const onUpdateSettings = jest.fn();
    const onBeginDrag = jest.fn();

    const { container } = render(
      <CanvasHandles
        layer={{
          effectId: 'blindDeboss',
          settings: { lightAngle: 38, elevation: 42 },
          visible: true,
        }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );

    const overlay = container.querySelector('.hx-canvas-handles') as HTMLElement;
    jest.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const orb = screen.getByRole('button', { name: 'Raking light handle' });
    dispatchPointer(orb, 'pointerdown', { pointerId: 1, clientX: 320, clientY: 200 });
    dispatchPointer(orb, 'pointermove', { pointerId: 1, clientX: 200, clientY: 390 });
    dispatchPointer(orb, 'pointerup', { pointerId: 1, clientX: 200, clientY: 390 });

    expect(onBeginDrag).toHaveBeenCalledTimes(1);
    expect(onUpdateSettings).toHaveBeenCalledTimes(2);

    const first = onUpdateSettings.mock.calls[0][0];
    expect(first.lightAngle).toBe(0);
    expect(first.elevation).toBeGreaterThanOrEqual(10);
    expect(first.elevation).toBeLessThanOrEqual(85);

    const second = onUpdateSettings.mock.calls[1][0];
    expect(second.lightAngle).toBe(90);
    expect(second.elevation).toBe(10);
  });

  test('renders interference handle for thinFilm and updates bounded thickness & relief', async () => {
    const user = userEvent.setup();
    const onUpdateSettings = jest.fn();

    render(
      <CanvasHandles
        layer={{
          effectId: 'thinFilm',
          settings: { thickness: 895, relief: 98 },
          visible: true,
        }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={jest.fn()}
      />
    );

    const handle = screen.getByRole('button', { name: 'Thin-film interference handle' });
    expect(handle).toHaveAccessibleDescription('895 nm · 98%');

    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(onUpdateSettings).toHaveBeenLastCalledWith({ thickness: 900 });

    await user.keyboard('{ArrowUp}');
    expect(onUpdateSettings).toHaveBeenLastCalledWith({ relief: 100 });
  });

  test('renders orientation handle for refractiveGlass and updates angle & pitch on drag', () => {
    const onUpdateSettings = jest.fn();
    const onBeginDrag = jest.fn();

    const { container } = render(
      <CanvasHandles
        layer={{
          effectId: 'refractiveGlass',
          settings: { angle: 0, pitch: 24 },
          visible: true,
        }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );

    const overlay = container.querySelector('.hx-canvas-handles') as HTMLElement;
    jest.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const handle = screen.getByRole('button', { name: 'Glass orientation and pitch handle' });
    expect(handle).toHaveAccessibleDescription('0° · Pitch 24');

    dispatchPointer(handle, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 360 });
    dispatchPointer(handle, 'pointerup', { pointerId: 2, clientX: 200, clientY: 360 });

    expect(onBeginDrag).toHaveBeenCalledTimes(1);
    const patch = onUpdateSettings.mock.lastCall?.[0];
    expect(patch.angle).toBe(90);
    expect(patch.pitch).toBeGreaterThanOrEqual(6);
    expect(patch.pitch).toBeLessThanOrEqual(80);
  });

  test('supports pointer drag for thinFilm and engraving plus keyboard arrows for glass & engraving', async () => {
    const user = userEvent.setup();
    const onUpdateSettings = jest.fn();
    const onBeginDrag = jest.fn();

    const { container, rerender } = render(
      <CanvasHandles
        layer={{ effectId: 'thinFilm', settings: { thickness: 400, relief: 50 }, visible: true }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );
    const overlay = container.querySelector('.hx-canvas-handles') as HTMLElement;
    const rect = {
      left: 0,
      top: 0,
      right: 400,
      bottom: 400,
      width: 400,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    jest.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(rect);

    const filmHandle = screen.getByRole('button', { name: 'Thin-film interference handle' });
    dispatchPointer(filmHandle, 'pointerdown', { pointerId: 4, clientX: 300, clientY: 200 });
    dispatchPointer(filmHandle, 'pointermove', { pointerId: 4, clientX: 200, clientY: 320 });
    dispatchPointer(filmHandle, 'pointerup', { pointerId: 4, clientX: 200, clientY: 320 });
    expect(onBeginDrag).toHaveBeenCalledTimes(1);
    expect(onUpdateSettings.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ thickness: expect.any(Number), relief: expect.any(Number) })
    );

    rerender(
      <CanvasHandles
        layer={{ effectId: 'engraving', settings: { angle: 10, density: 72 }, visible: true }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );
    const engOverlay = container.querySelector('.hx-canvas-handles') as HTMLElement;
    jest.spyOn(engOverlay, 'getBoundingClientRect').mockReturnValue(rect);
    const engHandle = screen.getByRole('button', { name: 'Engraving angle and density handle' });
    dispatchPointer(engHandle, 'pointerdown', { pointerId: 5, clientX: 320, clientY: 260 });
    dispatchPointer(engHandle, 'pointerup', { pointerId: 5, clientX: 320, clientY: 260 });
    engHandle.focus();
    await user.keyboard('{ArrowLeft}{ArrowDown}{ArrowRight}{ArrowUp}');
    expect(onUpdateSettings).toHaveBeenCalled();

    rerender(
      <CanvasHandles
        layer={{ effectId: 'refractiveGlass', settings: { angle: 15, pitch: 24 }, visible: true }}
        onUpdateSettings={onUpdateSettings}
        onBeginDrag={onBeginDrag}
      />
    );
    const glassHandle = screen.getByRole('button', { name: 'Glass orientation and pitch handle' });
    glassHandle.focus();
    await user.keyboard('{ArrowLeft}{ArrowDown}{Shift>}{ArrowRight}{ArrowUp}{/Shift}');
    expect(onUpdateSettings).toHaveBeenCalled();
  });

  test('positions knob and ray in px off min dimension on non-square stages and clears drag on lostpointercapture', () => {
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.classList?.contains('hx-canvas-handles')) {
        return {
          left: 0,
          top: 0,
          right: 600,
          bottom: 300,
          width: 600,
          height: 300,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      }
      return origGetRect.call(this);
    });

    try {
      const { container } = render(
        <CanvasHandles
          layer={{
            effectId: 'blindDeboss',
            settings: { lightAngle: 0, elevation: 10 },
            visible: true,
          }}
          onUpdateSettings={jest.fn()}
          onBeginDrag={jest.fn()}
        />
      );

      // w=600, h=300 -> cx=300, cy=150, maxR=0.44*300=132; elevation=10 -> r=maxR=132, angle=0 -> (432px, 150px)
      const orb = screen.getByRole('button', { name: 'Raking light handle' });
      expect(orb.style.left).toBe('432px');
      expect(orb.style.top).toBe('150px');

      const ray = container.querySelector('.hx-handle-ray') as HTMLElement;
      expect(ray.style.left).toBe('300px');
      expect(ray.style.top).toBe('150px');
      expect(ray.style.width).toBe('132px');

      dispatchPointer(orb, 'pointerdown', { pointerId: 3, clientX: 432, clientY: 150 });
      expect(orb).toHaveAttribute('data-dragging', 'true');
      fireEvent(orb, new Event('lostpointercapture', { bubbles: true }));
      expect(orb).not.toHaveAttribute('data-dragging');
    } finally {
      jest.restoreAllMocks();
    }
  });

  test('renders null for unsupported, hidden, or animated layers', () => {
    const { container, rerender } = render(
      <CanvasHandles
        layer={{ effectId: 'brightness', settings: {}, visible: true }}
        onUpdateSettings={jest.fn()}
        onBeginDrag={jest.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <CanvasHandles
        layer={{ effectId: 'blindDeboss', settings: {}, visible: false }}
        onUpdateSettings={jest.fn()}
        onBeginDrag={jest.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <CanvasHandles
        layer={{ effectId: 'blindDeboss', settings: {}, visible: true, animation: {} }}
        onUpdateSettings={jest.fn()}
        onBeginDrag={jest.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('CustomTextBar', () => {
  function TextHarness({ effectId }: { effectId: string }) {
    const [text, setText] = useState('');
    return <CustomTextBar value={text} effectId={effectId} onChange={setText} />;
  }

  test('renders for kineticType and asciiArt, updates live, and clears in one click', async () => {
    const user = userEvent.setup();
    const { rerender, container } = render(<TextHarness effectId="kineticType" />);

    const input = screen.getByPlaceholderText('Type phrase for Kinetic Type…');
    expect(screen.queryByRole('button', { name: 'Clear custom text' })).not.toBeInTheDocument();

    await user.type(input, 'STUDIO 26');
    expect(input).toHaveValue('STUDIO 26');

    const clearBtn = screen.getByRole('button', { name: 'Clear custom text' });
    await user.click(clearBtn);
    expect(input).toHaveValue('');

    rerender(<TextHarness effectId="asciiArt" />);
    expect(screen.getByPlaceholderText('Type phrase for ASCII Art…')).toBeInTheDocument();

    rerender(<TextHarness effectId="brightness" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('DirectionsWall', () => {
  test('renders 16 curated tiles, filters categories, shuffles seeds, picks preset, and closes on Escape', async () => {
    const user = userEvent.setup();
    const onPick = jest.fn();
    const onClose = jest.fn();

    render(<DirectionsWall open image={null} onPick={onPick} onClose={onClose} />);

    expect(CURATED_DIRECTIONS).toHaveLength(16);
    const dialog = screen.getByRole('dialog', { name: 'Directions Wall' });
    expect(dialog).toBeInTheDocument();

    const getTiles = () => Array.from(dialog.querySelectorAll('.hx-dwall-tile'));
    expect(getTiles()).toHaveLength(16);

    await user.click(screen.getByRole('button', { name: 'Print & Ink' }));
    expect(getTiles()).toHaveLength(6);

    await user.click(screen.getByRole('button', { name: 'Optics & Foil' }));
    expect(getTiles()).toHaveLength(6);

    await user.click(screen.getByRole('button', { name: 'Plotter & Vector' }));
    expect(getTiles()).toHaveLength(4);

    await user.click(screen.getByRole('button', { name: 'All 16' }));
    expect(getTiles()).toHaveLength(16);

    const beforeIds = getTiles().map(el => el.getAttribute('data-preset-id'));
    await user.click(screen.getByRole('button', { name: 'Shuffle Wall' }));
    const afterIds = getTiles().map(el => el.getAttribute('data-preset-id'));
    expect(afterIds).toHaveLength(16);
    expect(afterIds).not.toEqual(beforeIds);

    await user.click(getTiles()[0]);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0].id).toBe(afterIds[0]);
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);

    // Clicking the backdrop closes the wall too
    const backdrop = dialog.closest('.hx-dwall-backdrop') as HTMLElement;
    await user.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  test('renders nothing when closed', () => {
    const { container } = render(
      <DirectionsWall open={false} image={null} onPick={jest.fn()} onClose={jest.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  test('focuses dialog on open, traps Tab, blocks bubbling shortcuts, and restores focus on close', async () => {
    const user = userEvent.setup();
    const onWindowKey = jest.fn();
    window.addEventListener('keydown', onWindowKey);

    function WallHost() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Wall
          </button>
          <DirectionsWall
            open={open}
            image={null}
            onPick={jest.fn()}
            onClose={() => setOpen(false)}
          />
        </>
      );
    }

    try {
      render(<WallHost />);
      const trigger = screen.getByRole('button', { name: 'Open Wall' });
      trigger.focus();
      await user.click(trigger);

      const dialog = screen.getByRole('dialog', { name: 'Directions Wall' });
      const closeBtn = screen.getByRole('button', { name: 'Close directions wall' });
      expect(closeBtn).toHaveFocus();

      // Shift+Tab from first focusable wraps to last tile inside the dialog
      const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'));
      buttons[0].focus();
      await user.keyboard('{Shift>}{Tab}{/Shift}');
      expect(buttons[buttons.length - 1]).toHaveFocus();

      // Tab from last wraps back to first
      await user.keyboard('{Tab}');
      expect(buttons[0]).toHaveFocus();

      // Background shortcut (⌘Z) must not bubble to window
      onWindowKey.mockClear();
      fireEvent.keyDown(closeBtn, { key: 'z', metaKey: true, bubbles: true });
      expect(onWindowKey).not.toHaveBeenCalled();

      // Escape closes and restores focus to trigger
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: 'Directions Wall' })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  test('renders GPU batch thumbnails and falls back cleanly for CPU presets', async () => {
    const fakePixels = new Uint8ClampedArray(16 * 16 * 4).fill(180);
    const fakeImageData = { width: 16, height: 16, data: fakePixels } as unknown as ImageData;
    const origImageData = globalThis.ImageData;
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as Record<string, unknown>).ImageData = class {
        width: number;
        height: number;
        data: Uint8ClampedArray;
        constructor(data: Uint8ClampedArray, w: number, h: number) {
          this.data = data;
          this.width = w;
          this.height = h;
        }
      };
    }

    const putImageData = jest.fn();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      kind: string
    ) {
      if (kind === '2d') {
        return {
          drawImage: jest.fn(),
          getImageData: () => fakeImageData,
          putImageData,
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        } as unknown as CanvasRenderingContext2D;
      }
      return origGetContext.call(this, kind as never);
    });

    const batchSpy = jest
      .spyOn(GpuStage.prototype, 'renderThumbBatch')
      .mockResolvedValue(
        CURATED_DIRECTIONS.map((preset, idx) =>
          idx < 14 ? { id: preset.id, image: fakeImageData } : null
        )
      );
    const disposeSpy = jest.spyOn(GpuStage.prototype, 'dispose').mockImplementation(() => {});

    const img = document.createElement('img');
    Object.defineProperty(img, 'naturalWidth', { value: 16 });
    Object.defineProperty(img, 'naturalHeight', { value: 16 });

    try {
      render(<DirectionsWall open image={img} onPick={jest.fn()} onClose={jest.fn()} />);

      await waitFor(() => {
        expect(batchSpy).toHaveBeenCalledTimes(1);
        expect(putImageData.mock.calls.length).toBeGreaterThanOrEqual(14);
      });
      expect(disposeSpy).toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      if (typeof origImageData === 'undefined') {
        delete (globalThis as Record<string, unknown>).ImageData;
      }
    }
  });
});

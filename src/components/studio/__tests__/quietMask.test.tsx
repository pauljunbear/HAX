import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { checkMaskUsage, MAX_MASK_POINTS, maskUsage, type BrushMask } from '@/lib/mask';
import { encodeSubjectAlpha } from '@/lib/effects/quickSubject';
import { parseSubject, type Subject } from '@/lib/subject';
import {
  BRUSH_SIZE_RADII,
  QuietBrushOverlay,
  QuietMaskBar,
  type QuietBrushState,
} from '../QuietMaskBar';

function makeSubject(): Subject {
  const bytes = new Uint8Array(16).fill(0);
  bytes[5] = 255;
  bytes[6] = 255;
  bytes[9] = 255;
  bytes[10] = 255;
  return parseSubject({
    label: 'Subject',
    width: 4,
    height: 4,
    alpha: encodeSubjectAlpha(bytes),
    feather: 1,
  });
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  coords: { pointerId: number; clientX: number; clientY: number; button?: number }
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.clientX,
    clientY: coords.clientY,
    button: coords.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: coords.pointerId });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  fireEvent(target, event);
}

function QuietMaskHarness({
  initialMask,
  subject = makeSubject(),
  onBeginStroke = jest.fn(),
}: {
  initialMask?: BrushMask;
  subject?: Subject;
  onBeginStroke?: () => void;
}) {
  const [mask, setMask] = useState<BrushMask | undefined>(initialMask);
  const [brush, setBrush] = useState<QuietBrushState>({
    active: false,
    tool: 'paint',
    size: 'm',
  });

  return (
    <div>
      <QuietMaskBar
        mask={mask}
        brush={brush}
        onSelectWhole={() => setMask(undefined)}
        onSelectSubject={inverted => setMask({ inverted, strokes: [], subject })}
        onChangeBrush={setBrush}
        onChangeMask={setMask}
      />
      <div className="hx-photo">
        <QuietBrushOverlay
          brush={brush}
          mask={mask}
          onBeginStroke={onBeginStroke}
          onChangeMask={next => setMask(next)}
        />
      </div>
      <output data-testid="mask-json">{JSON.stringify(mask ?? null)}</output>
    </div>
  );
}

describe('QuietMaskBar', () => {
  test('switches Whole -> Subject -> Backdrop -> Brush -> Done with aria-pressed states', async () => {
    const user = userEvent.setup();
    render(<QuietMaskHarness />);

    const whole = screen.getByRole('button', { name: 'Whole' });
    const subject = screen.getByRole('button', { name: 'Subject' });
    const backdrop = screen.getByRole('button', { name: 'Backdrop' });
    const brush = screen.getByRole('button', { name: 'Brush' });

    expect(whole).toHaveAttribute('aria-pressed', 'true');
    expect(subject).toHaveAttribute('aria-pressed', 'false');
    expect(backdrop).toHaveAttribute('aria-pressed', 'false');
    expect(brush).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('group', { name: 'Brush controls' })).not.toBeInTheDocument();

    // Subject
    await user.click(subject);
    expect(subject).toHaveAttribute('aria-pressed', 'true');
    expect(whole).toHaveAttribute('aria-pressed', 'false');
    const afterSubject = JSON.parse(screen.getByTestId('mask-json').textContent || 'null');
    expect(afterSubject.inverted).toBe(false);
    expect(afterSubject.subject.label).toBe('Subject');

    // Backdrop
    await user.click(backdrop);
    expect(backdrop).toHaveAttribute('aria-pressed', 'true');
    const afterBackdrop = JSON.parse(screen.getByTestId('mask-json').textContent || 'null');
    expect(afterBackdrop.inverted).toBe(true);

    // Brush
    await user.click(brush);
    expect(brush).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: 'Brush controls' })).toBeInTheDocument();

    // Done
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(brush).toHaveAttribute('aria-pressed', 'false');
    expect(backdrop).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('group', { name: 'Brush controls' })).not.toBeInTheDocument();
  });

  test('supports Paint/Erase, Size, Invert, and Clear controls', async () => {
    const user = userEvent.setup();
    render(
      <QuietMaskHarness initialMask={{ inverted: false, strokes: [], subject: makeSubject() }} />
    );

    await user.click(screen.getByRole('button', { name: 'Brush' }));

    const paintBtn = screen.getByRole('button', { name: 'Paint' });
    const eraseBtn = screen.getByRole('button', { name: 'Erase' });
    const sBtn = screen.getByRole('button', { name: 'Small brush' });
    const mBtn = screen.getByRole('button', { name: 'Medium brush' });
    const lBtn = screen.getByRole('button', { name: 'Large brush' });

    expect(paintBtn).toHaveAttribute('aria-pressed', 'true');
    expect(mBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(eraseBtn);
    expect(eraseBtn).toHaveAttribute('aria-pressed', 'true');
    expect(paintBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(sBtn);
    expect(sBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(lBtn);
    expect(lBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Invert' }));
    expect(JSON.parse(screen.getByTestId('mask-json').textContent || 'null').inverted).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(JSON.parse(screen.getByTestId('mask-json').textContent || 'null')).toBeNull();
  });

  test('shows extracting state and disables Subject/Backdrop while busy', () => {
    render(
      <QuietMaskBar
        mask={undefined}
        brush={{ active: false, tool: 'paint', size: 'm' }}
        extracting
        onSelectWhole={jest.fn()}
        onSelectSubject={jest.fn()}
        onChangeBrush={jest.fn()}
        onChangeMask={jest.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Subject' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Subject' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Backdrop' })).toBeDisabled();
  });
});

describe('QuietBrushOverlay', () => {
  test('is unmounted when inactive and records a valid BrushStroke with one onBeginStroke call', () => {
    const onBeginStroke = jest.fn();
    const onChangeMask = jest.fn();
    const subject = makeSubject();

    const { rerender } = render(
      <QuietBrushOverlay
        brush={{ active: false, tool: 'paint', size: 'm' }}
        mask={{ inverted: false, strokes: [], subject }}
        onBeginStroke={onBeginStroke}
        onChangeMask={onChangeMask}
      />
    );
    expect(screen.queryByTestId('quiet-brush-overlay')).not.toBeInTheDocument();
    expect(document.querySelector('.hx-quiet-brush-overlay')).toBeNull();

    rerender(
      <QuietBrushOverlay
        brush={{ active: true, tool: 'paint', size: 's' }}
        mask={{ inverted: false, strokes: [], subject }}
        onBeginStroke={onBeginStroke}
        onChangeMask={onChangeMask}
      />
    );

    const overlay = document.querySelector('.hx-quiet-brush-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();
    overlay.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        width: 400,
        height: 200,
        right: 500,
        bottom: 250,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;

    dispatchPointer(overlay, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
    // Tiny jitter below MIN_POINT_STEP should be decimated
    dispatchPointer(overlay, 'pointermove', { pointerId: 1, clientX: 201, clientY: 100 });
    // Meaningful move records new points
    dispatchPointer(overlay, 'pointermove', { pointerId: 1, clientX: 300, clientY: 150 });
    dispatchPointer(overlay, 'pointermove', { pointerId: 1, clientX: 600, clientY: 400 }); // clamped to [1, 1]
    dispatchPointer(overlay, 'pointerup', { pointerId: 1, clientX: 600, clientY: 400 });

    expect(onBeginStroke).toHaveBeenCalledTimes(1);
    const lastMask: BrushMask = onChangeMask.mock.calls[onChangeMask.mock.calls.length - 1][0];
    expect(lastMask.subject).toEqual(subject);
    expect(lastMask.inverted).toBe(false);
    expect(lastMask.strokes).toHaveLength(1);

    const stroke = lastMask.strokes[0];
    expect(stroke.mode).toBe('paint');
    expect(stroke.radius).toBe(BRUSH_SIZE_RADII.s);
    expect(stroke.points).toEqual([
      [0.25, 0.25],
      [0.5, 0.5],
      [1, 1],
    ]);
    expect(() => checkMaskUsage(maskUsage([{ mask: lastMask }]))).not.toThrow();

    // Cursor ring is positioned via GPU-composited translate3d
    const ring = document.querySelector('.hx-quiet-brush-cursor') as HTMLElement;
    expect(ring.style.transform).toContain('translate3d(');
  });

  test('flips stroke mode on inverted backdrop masks so Paint always adds visible effect', () => {
    const onBeginStroke = jest.fn();
    const onChangeMask = jest.fn();
    const subject = makeSubject();

    render(
      <QuietBrushOverlay
        brush={{ active: true, tool: 'paint', size: 'l' }}
        mask={{ inverted: true, strokes: [], subject }}
        onBeginStroke={onBeginStroke}
        onChangeMask={onChangeMask}
      />
    );

    const overlay = document.querySelector('.hx-quiet-brush-overlay') as HTMLElement;
    overlay.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 200,
        right: 200,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    dispatchPointer(overlay, 'pointerdown', { pointerId: 7, clientX: 50, clientY: 50 });
    dispatchPointer(overlay, 'pointerup', { pointerId: 7, clientX: 50, clientY: 50 });

    const lastMask: BrushMask = onChangeMask.mock.calls[onChangeMask.mock.calls.length - 1][0];
    expect(lastMask.strokes[0].mode).toBe('erase');
    expect(lastMask.strokes[0].radius).toBe(BRUSH_SIZE_RADII.l);
  });

  test('enforces shared recipe mask budget across otherLayers', () => {
    const onBeginStroke = jest.fn();
    const onChangeMask = jest.fn();
    const fullOtherMask: BrushMask = {
      inverted: false,
      strokes: [
        {
          mode: 'paint',
          radius: 0.05,
          softness: 0.4,
          opacity: 1,
          points: Array.from({ length: MAX_MASK_POINTS }, () => [0.5, 0.5] as [number, number]),
        },
      ],
    };

    render(
      <QuietBrushOverlay
        brush={{ active: true, tool: 'paint', size: 'm' }}
        mask={undefined}
        otherLayers={[{ mask: fullOtherMask }]}
        onBeginStroke={onBeginStroke}
        onChangeMask={onChangeMask}
      />
    );

    const overlay = document.querySelector('.hx-quiet-brush-overlay') as HTMLElement;
    overlay.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 200,
        right: 200,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    dispatchPointer(overlay, 'pointerdown', { pointerId: 3, clientX: 80, clientY: 80 });
    expect(onBeginStroke).not.toHaveBeenCalled();
    expect(onChangeMask).not.toHaveBeenCalled();
  });

  test('calls onEndStroke on pointerup and on unmount mid-stroke', () => {
    const onBeginStroke = jest.fn();
    const onEndStroke = jest.fn();
    const onChangeMask = jest.fn();

    const { unmount } = render(
      <QuietBrushOverlay
        brush={{ active: true, tool: 'paint', size: 'm' }}
        mask={undefined}
        onBeginStroke={onBeginStroke}
        onEndStroke={onEndStroke}
        onChangeMask={onChangeMask}
      />
    );

    const overlay = document.querySelector('.hx-quiet-brush-overlay') as HTMLElement;
    overlay.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 200,
        right: 200,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    // Normal complete stroke
    dispatchPointer(overlay, 'pointerdown', { pointerId: 1, clientX: 40, clientY: 40 });
    dispatchPointer(overlay, 'pointerup', { pointerId: 1, clientX: 40, clientY: 40 });
    expect(onEndStroke).toHaveBeenCalledTimes(1);

    // Unmount mid-stroke still closes the drag transaction
    dispatchPointer(overlay, 'pointerdown', { pointerId: 2, clientX: 100, clientY: 100 });
    unmount();
    expect(onEndStroke).toHaveBeenCalledTimes(2);
  });
});

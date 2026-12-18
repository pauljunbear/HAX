import { fireEvent, render, screen } from '@testing-library/react';
import { createCanvas } from 'canvas';
import { PrintPair } from './PrintPair';

function frame(color: string) {
  const ctx = createCanvas(1200, 800).getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1200, 800);
  return ctx.getImageData(0, 0, 1200, 800) as ImageData;
}
const frames: [ImageData, ImageData] = [frame('#410000'), frame('#420000')];
const button = (name: string) => screen.getByRole('button', { name });
const detail = () => fireEvent.click(button('1:1 detail'));

beforeAll(() => {
  Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
  const buffers = new WeakMap();
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value(this: HTMLCanvasElement) {
      if (!buffers.has(this))
        buffers.set(this, createCanvas(this.width, this.height).getContext('2d'));
      return buffers.get(this);
    },
  });
  jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 300, 200));
});

test('isolating an anonymous print never votes and only tapping the visible print picks it', () => {
  const onPick = jest.fn();
  const view = render(<PrintPair frames={frames} onPick={onPick} selected="A" />);
  expect(button('Pick print A')).toHaveAttribute('aria-pressed', 'true');
  const canvases = view.container.querySelectorAll('canvas');
  expect(Array.from(canvases, c => c.getContext('2d')!.getImageData(0, 0, 1, 1).data[0])).toEqual([
    65, 66,
  ]);
  fireEvent.click(button('Show B'));
  expect(screen.queryByRole('button', { name: 'Pick print A' })).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(button('Pick print B'));
  expect(onPick).toHaveBeenCalledWith('B');
  fireEvent.click(button('Both prints'));
  view.rerender(<PrintPair frames={frames} onPick={onPick} disabled />);
  fireEvent.click(button('Pick print A'));
  expect(onPick).toHaveBeenCalledTimes(1);
});

test('native detail pans both prints by physical pixels at double density and clamps to the source', () => {
  const onPick = jest.fn();
  const view = render(<PrintPair frames={frames} onPick={onPick} />);
  detail();
  const inspect = screen.getByRole('group', { name: /Print B/ });
  const canvases = view.container.querySelectorAll('canvas');
  for (const canvas of canvases)
    expect(canvas).toHaveStyle({ width: '600px', height: '400px', left: '-150px', top: '-100px' });
  expect(screen.queryByRole('button', { name: /Pick print/ })).toBeNull();
  fireEvent.keyDown(inspect, { key: 'ArrowRight', shiftKey: true });
  for (const canvas of canvases) expect(canvas.style.left).toBe('-150.5px');
  for (let i = 0; i < 8; i++) fireEvent.keyDown(inspect, { key: 'ArrowUp' });
  for (const canvas of canvases) expect(canvas.style.top).toBe('0px');
  fireEvent.click(button('Show A'));
  fireEvent.click(button('Show B'));
  expect(canvases[1].style.left).toBe('-150.5px');
  detail();
  expect(button('Pick print B')).toBeEnabled();
  expect(onPick).not.toHaveBeenCalled();
});

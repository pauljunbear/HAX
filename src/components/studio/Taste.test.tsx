import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCanvas, Image } from 'canvas';
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { STARTER_STOCKS } from '@/lib/personalStocks';
import { parseTaste, recommendStocks, TASTE_FORMAT } from '@/lib/taste';
import BlindStudy from './BlindStudy';
import { Taste } from './Taste';

const source = createCanvas(32, 24);
source.getContext('2d').fillRect(0, 0, 32, 24);
const img = new Image();
img.src = source.toDataURL();
const image = img as unknown as HTMLImageElement;
const file = new File([source.toDataURL()], 'private-file-name.jpg', { type: 'image/jpeg' });
Object.defineProperty(file, 'arrayBuffer', {
  value: () => new NodeBlob([source.toBuffer('image/png')]).arrayBuffer(),
});
const study = {
  stocks: STARTER_STOCKS.slice(0, 2),
  photos: [file],
  roll: 32,
  close: jest.fn(),
  browse: jest.fn(),
  develop: jest.fn(),
};
let exported: NodeBlob | undefined;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function choose(name: string) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

beforeAll(() => {
  Object.defineProperties(window, {
    Image: { value: Image, configurable: true },
    crypto: { value: webcrypto, configurable: true },
    TextEncoder: { value: TextEncoder, configurable: true },
    Blob: { value: NodeBlob, configurable: true },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value(this: HTMLCanvasElement) {
      return createCanvas(this.width, this.height).getContext('2d');
    },
    configurable: true,
  });
  HTMLAnchorElement.prototype.click = jest.fn();
  URL.createObjectURL = object => {
    if (object instanceof NodeBlob) exported = object;
    return source.toDataURL();
  };
});
beforeEach(() => {
  localStorage.clear();
  exported = undefined;
});

test('learning requires explicit consent after reveal, survives reopening and replaces a retaken ballot', async () => {
  const first = render(<BlindStudy {...study} />);
  await choose('Choose A');
  expect(screen.queryByText(/My taste|Learn from/)).toBeNull();
  click('Reveal results');
  expect(localStorage.getItem(TASTE_FORMAT)).toBeNull();
  click('Learn from these picks');
  await screen.findByText(/Saved to My taste/);
  const original = localStorage.getItem(TASTE_FORMAT);
  expect(original).not.toContain(file.name);
  const firstPick = screen.getAllByRole('button', { name: /^Open / })[0].getAttribute('aria-label');
  first.unmount();

  const next = render(<BlindStudy {...study} />);
  await screen.findByText(/Saved to My taste/);
  expect(screen.queryByText('Learn from these picks')).toBeNull();
  click('Start over');
  click('Clear and restart');
  await choose('Choose B');
  click('Reveal results');
  expect(localStorage.getItem(TASTE_FORMAT)).toBe(original);
  click('Update my taste');
  await screen.findByText(/Saved to My taste/);
  const selected = screen.getAllByRole('button', { name: /^Open / })[0].getAttribute('aria-label')!;
  expect(selected).not.toBe(firstPick);
  const name = selected.slice(5);
  const open = jest.fn();
  next.rerender(<Taste image={image} open={open} />);
  const favorite = screen.getByRole('button', { name: new RegExp(name + '.*Picked 1 of 1') });
  await waitFor(() => expect(favorite.querySelector('canvas')).toHaveAttribute('width', '32'));
  expect(favorite).toHaveTextContent('Early pick');
  fireEvent.click(favorite);
  expect(open).toHaveBeenCalledWith(STARTER_STOCKS.find(stock => stock.name === name));
  click('Details');
  click('Export taste');
  const text = await exported!.text();
  expect(text).not.toMatch(/private-file-name|imhax-pairs|data:image|photo|seed/);
  const profile = parseTaste(JSON.parse(text));
  expect(profile.samples).toHaveLength(1);
  expect(recommendStocks(profile).map(r => r.stock.name)).toEqual([name]);
  click('Clear My taste');
  click('Cancel');
  expect(localStorage.getItem(TASTE_FORMAT)).not.toBeNull();
  click('Clear My taste');
  click('Confirm clear');
  expect(screen.queryByText('My taste')).toBeNull();
  expect(localStorage.getItem(TASTE_FORMAT)).toBeNull();
  next.rerender(<BlindStudy {...study} />);
  await screen.findByText('Learn from these picks');
});

test('skips add no evidence and tied ballots can be inspected without inventing a favorite', async () => {
  const view = render(<BlindStudy {...study} />);
  await choose('Skip');
  click('Reveal results');
  expect(screen.queryByRole('region', { name: 'My taste' })).toBeNull();
  click('Start over');
  click('Clear and restart');
  await choose('Tie');
  click('Reveal results');
  click('Save ties');
  await screen.findByText(/Saved to My taste/);
  view.rerender(<Taste image={image} open={jest.fn()} />);
  expect(screen.getByText(/No clear favorites/)).toBeVisible();
  click('Details');
  expect(screen.getByRole('table')).toHaveTextContent('Linen001');
  view.rerender(<BlindStudy {...study} roll={39} />);
  await choose('Choose B');
  click('Reveal results');
  click('Learn from these picks');
  await screen.findByText(/Saved to My taste/);
  view.rerender(<Taste image={image} open={jest.fn()} />);
  expect(screen.getByText('1 tie')).toBeVisible();
  click('Details');
  click('Export taste');
  const profile = parseTaste(JSON.parse(await exported!.text()));
  expect(profile.samples).toHaveLength(2);
  expect(recommendStocks(profile)[0]).toMatchObject({ wins: 1, losses: 0, ties: 1 });
});

test('a changed ballot or unreadable profile is left intact', async () => {
  const view = render(<BlindStudy {...study} />);
  await choose('Choose B');
  click('Reveal results');
  const key = localStorage.key(0)!;
  localStorage.removeItem(key);
  click('Learn from these picks');
  expect(await screen.findByRole('alert')).toHaveTextContent('another tab');
  expect(localStorage.getItem(TASTE_FORMAT)).toBeNull();
  localStorage.setItem(TASTE_FORMAT, 'unreadable');
  view.rerender(<Taste image={image} open={jest.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent('unchanged');
  expect(localStorage.getItem(TASTE_FORMAT)).toBe('unreadable');
});

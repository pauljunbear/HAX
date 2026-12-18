import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCanvas, Image } from 'canvas';
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { PROFILE_FORMAT, fittingPlan } from '@/lib/printProfile';
import { StockCollection } from './StockCollection';
import { useSavedLooks } from './savedLooks';
import { PrintFitting, PrintPreferences } from './PrintFitting';
import { localPrint, prepareRoll } from './fitting';

const canvas = createCanvas(28, 24);
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#a78068';
ctx.fillRect(0, 0, 28, 24);
const file = new File([canvas.toDataURL()], 'private.png', { type: 'image/png' });
Object.defineProperty(file, 'arrayBuffer', {
  value: () => new NodeBlob([canvas.toBuffer('image/png')]).arrayBuffer(),
});
const props = { photos: [file], roll: 19, browse: jest.fn(), close: jest.fn(), apply: jest.fn() };
let elapsed = 0;
const clock = performance.now.bind(performance);
let download: NodeBlob | undefined;
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
async function ready(n: number) {
  await screen.findByText(String(n).padStart(2, '0') + ' / 04');
  await waitFor(() => expect(button('Keep B')).toBeEnabled());
  elapsed += 500;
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
  URL.createObjectURL = o => {
    if (o instanceof NodeBlob) download = o;
    return canvas.toDataURL();
  };
});
beforeEach(() => {
  localStorage.clear();
  jest.spyOn(performance, 'now').mockImplementation(() => clock() + elapsed);
});
afterEach(() => {
  jest.restoreAllMocks();
});

test('a blind review resumes, lets the photographer undo and does not learn until asked', async () => {
  const first = render(<PrintFitting {...props} />);
  await ready(1);
  expect(screen.queryByText(/Cool white/)).toBeNull();
  fireEvent.keyDown(window, { key: 'A', ctrlKey: true });
  fireEvent.keyDown(window, { key: 'b', repeat: true });
  fireEvent.keyDown(window, { key: 't' });
  await ready(2);
  first.unmount();
  render(<PrintFitting {...props} />);
  await ready(2);
  click('Undo last choice');
  await ready(1);
  click('Pick print A');
  await ready(2);
  click('Keep B');
  await ready(3);
  click('Tie');
  await ready(4);
  click('Skip');
  click('Reveal results');
  expect(localPrint()).toBeUndefined();
  click('Save my print');
  expect(localPrint()?.scores.slice(2)).toEqual([0, 0]);
  click('Export profile');
  const text = await download!.text();
  expect(JSON.parse(text)).toEqual(localPrint());
  expect(text).not.toMatch(/private|seed|filename|photo|vote|data:image/);
  click('Forget my print');
  expect(localPrint()).toBeUndefined();
  click('Try again');
  click('Cancel');
  click('Try again');
  click('Restart comparison');
  await ready(1);
  click('Close print comparison');
  expect(props.close).toHaveBeenCalled();
});
test('the same file cannot become its own validation photo, damaged and stale progress stay separate', async () => {
  const roll = await prepareRoll(Array(16).fill(file), 7);
  expect(roll.photos.length).toBe(1);
  expect(roll.plan).toEqual(fittingPlan(1, 7));
  localStorage.setItem(roll.key!, JSON.stringify({ seed: 7, revealed: true, votes: ['A'] }));
  expect((await prepareRoll([file], 7)).notice).toMatch(/Progress stays/);
  expect(localStorage.getItem(roll.key!)).toContain('revealed');
  const bad = new File(['x'], 'invalid.png');
  Object.defineProperty(bad, 'arrayBuffer', {
    value: async () => {
      throw Error('missing');
    },
  });
  render(<PrintFitting {...props} photos={[bad]} />);
  await screen.findByText(/identify the photos/);
  click('Back to stocks');
  expect(props.browse).toHaveBeenCalled();
});
test('all undecided choices yield no print, no accidental save and a reviewable recipe', async () => {
  render(<PrintFitting {...props} />);
  for (let i = 1; i <= 4; i++) {
    await ready(i);
    click(i === 4 ? 'Skip' : 'Tie');
  }
  click('Reveal results');
  expect(screen.getByText('No clear preference')).toBeVisible();
  expect(screen.queryByText('Save my print')).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: /01 A \/.*B \// })[0]);
  await screen.findByRole('button', { name: /Edit A/ });
  click('Download both recipes');
  expect(download?.type).toBe('application/zip');
  click('Next pair');
  await screen.findByRole('button', { name: /Edit B/ });
  click('Previous pair');
  click('Back to results');
  expect(screen.getByText('No clear preference')).toBeVisible();
});
test('import is a preview and never replaces another tab’s changes', async () => {
  const settings = { format: PROFILE_FORMAT, scores: [-2, 1, 0, 0] };
  render(<PrintPreferences />);
  fireEvent.click(screen.getByText('My print'));
  const upload = (value: unknown) =>
    fireEvent.change(screen.getByLabelText('Print profile file'), {
      target: { files: [{ size: 123, text: async () => JSON.stringify(value) }] },
    });
  upload({ ...settings, photos: [] });
  await screen.findByText(/Choose an exported/);
  expect(localPrint()).toBeUndefined();
  upload(settings);
  await screen.findByText('Use this profile');
  click('Cancel');
  expect(localPrint()).toBeUndefined();
  upload(settings);
  await screen.findByText('Use this profile');
  click('Use this profile');
  expect(localPrint()).toEqual(settings);
  click('Export profile');
  localStorage.setItem(PROFILE_FORMAT, JSON.stringify({ ...settings, scores: [1, 0, 0, 0] }));
  click('Forget my print');
  expect(screen.getByRole('status')).toHaveTextContent(/Unable to save/);
  expect(localPrint()?.scores[0]).toBe(1);
});

const openStock = jest.fn();
function Trio() {
  return (
    <StockCollection
      {...props}
      index={0}
      library={useSavedLooks()}
      fit={jest.fn()}
      edit={openStock}
      choose={jest.fn()}
    />
  );
}
test('blind collections store picks separately from print profiles and end voting on reveal', async () => {
  const view = render(<Trio />);
  const ready = async () => waitFor(() => expect(button('Pick print C')).toBeEnabled());
  await ready();
  expect(screen.queryByText(/Contact/)).toBeNull();
  elapsed += 350;
  click('Pick print C');
  expect(button('C')).toHaveAttribute('aria-pressed', 'true');
  click('Reveal names');
  expect(screen.getByText(/1 picked, 0 skipped/)).toBeVisible();
  expect(button('Pick print C')).toBeDisabled();
  click('Save all three');
  await screen.findByText(/All three prints/);
  fireEvent.click(screen.getByRole('button', { name: /Edit Contact/ }));
  expect(openStock).toHaveBeenCalledWith(expect.objectContaining({ id: 'film-contact' }));
  expect(localPrint()).toBeUndefined();
  view.unmount();
  render(<Trio />);
  await screen.findByText('Save all three');
  click('New round');
  click('Cancel');
  expect(button('Pick print C')).toBeDisabled();
  click('New round');
  click('Clear choices and restart');
  await ready();
  expect(button('C')).toHaveAttribute('aria-pressed', 'false');
});

test('existing choices preview before saving and a metered comparison cannot take votes', async () => {
  render(<Trio />);
  await screen.findByText('Metered samples');
  fireEvent.click(screen.getByText('Use existing picks'));
  const sample = fittingPlan(16, 19)
    .slice(0, 12)
    .map(p => p.positive)
    .join('');
  fireEvent.change(screen.getByLabelText(/First 12 picks/), { target: { value: sample } });
  click('Preview picks');
  await screen.findByText('Preview from picks');
  expect(localPrint()).toBeUndefined();
  await waitFor(() => expect(button('A')).toBeEnabled());
  click('Without picks');
  await screen.findByText(/Picks off/);
  expect(button('A')).toBeDisabled();
  expect(button('Skip')).toBeDisabled();
  click('Restore picks');
  click('Save my print');
  expect(localPrint()?.scores).toEqual([3, 3, 3, 3]);
  click('Reveal names');
  await screen.findByText('Save all three');
  click('Without picks');
  expect(screen.queryByText('Save all three')).toBeNull();
});

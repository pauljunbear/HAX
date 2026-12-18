import { act, fireEvent, render, screen } from '@testing-library/react';
import { PROFILE_FORMAT, fittingPlan } from '@/lib/printProfile';
import { CollectionInput } from './CollectionInput';
import { profileFromPicks } from './collectionProfile';

const roll = 50291;
const plan = fittingPlan(16, roll);
const sample = plan.slice(0, 12).map(({ positive }, i) => {
  if (i === 1) return 'T';
  if (i === 2) return 'S';
  if (i % 4 === 3) return positive === 'A' ? 'B' : 'A';
  return positive;
});
const picks = sample.join(', ').toLowerCase();
const expected = { format: PROFILE_FORMAT, scores: [3, 2, 2, -3] };

test('the first 12 choices follow the indicated roll, including ties, skips and reversed sides', () => {
  expect(profileFromPicks(picks, roll)).toEqual(expected);
  expect(profileFromPicks(sample.join(''), roll)).toEqual(expected);
  expect(profileFromPicks(picks, 7)).not.toEqual(expected);
});

test.each(['', 'A'.repeat(11), 'A'.repeat(11) + 'X', picks + 'A', picks + 'ABTS'])(
  'rejects invalid or extra picks %s',
  value => expect(() => profileFromPicks(value, roll)).toThrow(/exactly 12/)
);

function open(onPreview: jest.Mock, roll?: number) {
  render(<CollectionInput onPreview={onPreview} roll={roll} />);
  fireEvent.click(screen.getByText('Use existing picks'));
}

function upload(text: () => Promise<string>, size = 80) {
  fireEvent.change(screen.getByLabelText('Open print profile file'), {
    target: { files: [{ size, text }] },
  });
}

test('without a known roll only a valid exported profile can change the preview', async () => {
  const preview = jest.fn();
  open(preview);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open profile' }));
  const oversized = jest.fn();
  upload(oversized, 4097);
  await screen.findByText(/Choose a print profile/);
  expect(oversized).not.toHaveBeenCalled();
  for (const invalid of [
    '{',
    JSON.stringify({ ...expected, votes: sample }),
    JSON.stringify({ ...expected, scores: [4, 1, 2, 0] }),
  ]) {
    upload(async () => invalid);
    await screen.findByText(/Choose a print profile/);
  }
  expect(preview).not.toHaveBeenCalled();
  upload(async () => JSON.stringify(expected));
  await screen.findByText(/Profile applied/);
  expect(preview).toHaveBeenCalledWith(expected);
  expect(localStorage.getItem(PROFILE_FORMAT)).toBeNull();
});

test('manual choices supersede a slow import, preserve saved preferences and never invent a lean', async () => {
  const preview = jest.fn();
  open(preview, roll);
  const input = screen.getByLabelText('First 12 picks from roll 50291');
  function submit(value: string) {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview picks' }));
  }
  submit('A');
  expect(screen.getByRole('status')).toHaveTextContent(/exactly 12/);
  submit('TS'.repeat(6));
  expect(screen.getByRole('status')).toHaveTextContent(/No clear preference/);
  expect(preview).not.toHaveBeenCalled();
  let finish!: (value: string) => void;
  upload(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  submit(picks);
  await act(async () => finish(JSON.stringify({ ...expected, scores: [-2, 0, 1, 0] })));
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith(expected);
  expect(localStorage.length).toBe(0);
});

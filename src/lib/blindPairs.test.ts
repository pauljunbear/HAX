import { blindPairs, type Pair } from './blindPairs';

const opponents = ({ a, b }: Pair) => [Math.min(a, b), Math.max(a, b)].join('-');

test('the first ten choices cover the whole shoot and all twelve stocks in any shuffle', () => {
  for (const seed of [0, 1, 29, 4351, 0xffffffff]) {
    const pairs = blindPairs(12, 10, seed);
    const opening = pairs.slice(0, 10);
    expect(new Set(opening.map(p => p.photo)).size).toBe(10);
    expect(new Set(opening.flatMap(p => [p.a, p.b])).size).toBe(12);
    expect(pairs.some((p, i) => pairs[i + 1]?.photo === p.photo)).toBe(false);
    expect(pairs).toHaveLength(60);
    expect(new Set(pairs.map(opponents)).size).toBe(60);
    for (let i = 0; i < 12; i++) {
      expect(pairs.filter(p => p.a === i)).toHaveLength(5);
      expect(pairs.filter(p => p.b === i)).toHaveLength(5);
    }
  }
});

test('a seed restores photo order, opponents and A/B placement', () => {
  const saved = blindPairs(12, 10, 0);
  expect(blindPairs(12, 10, 1)).not.toEqual(saved);
  expect(blindPairs(12, 10, 0)).toEqual(saved);
});

test.each(Array.from({ length: 23 }, (_, index) => index + 2))(
  '%i stocks cover every photo, with balanced exposure and no early rematches',
  count => {
    const possiblePairs = (count * (count - 1)) / 2;
    for (let photos = 1; photos <= 30; photos++) {
      const pairs = blindPairs(count, photos, count * 100 + photos);
      expect(pairs).toHaveLength(Math.ceil(count / 2) * photos);
      expect(new Set(pairs.slice(0, possiblePairs).map(opponents)).size).toBe(
        Math.min(possiblePairs, pairs.length)
      );
      const seen = Array.from({ length: photos }, () => Array<number>(count).fill(0));
      const sides = Array<number>(count).fill(0);
      for (const { photo, a, b } of pairs) {
        if (a === b || a < 0 || b < 0 || a >= count || b >= count)
          throw new Error('Invalid opponents');
        seen[photo][a]++;
        seen[photo][b]++;
        sides[a]++;
        sides[b]--;
      }
      expect(Math.max(...sides.map(Math.abs))).toBeLessThanOrEqual(1);
      expect(Math.min(...seen.flat())).toBe(1);
      expect(Math.max(...seen.flat())).toBe(count % 2 ? 2 : 1);
      const totals = sides.map((_, i) => seen.reduce((sum, row) => sum + row[i], 0));
      expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(1);
    }
  }
);

test.each([
  [1, 1, 0],
  [25, 2, 1],
  [4, 0, 1],
  [5, 31, 1],
  [5.5, 1, 0],
  [2, 1.5, 1],
  [12, 10, NaN],
])('rejects unsupported inputs %i, %i, %i', (stocks, photos, seed) =>
  expect(() => blindPairs(stocks, photos, seed)).toThrow(RangeError)
);

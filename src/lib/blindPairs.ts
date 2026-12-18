import { makeRng } from './randomizer/seed';

export type Pair = { photo: number; a: number; b: number };

export function shuffledIndices(size: number, random: () => number) {
  const items = Array.from({ length: size }, (_, i) => i);
  for (let i = size - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function balanceSides(pairs: Pair[], stocks: number[]) {
  const edges = stocks.map(() => new Set<Pair>());
  for (const pair of pairs) {
    edges[pair.a].add(pair);
    edges[pair.b].add(pair);
  }
  for (;;) {
    const start = stocks.find(i => edges[i].size % 2) ?? stocks.find(i => edges[i].size);
    if (start === undefined) return;
    let stock = start;
    while (edges[stock].size) {
      const pair = edges[stock].values().next().value!;
      if (pair.a !== stock) [pair.a, pair.b] = [pair.b, pair.a];
      edges[pair.a].delete(pair);
      edges[pair.b].delete(pair);
      stock = pair.b;
    }
  }
}

export function blindPairs(stockCount: number, photoCount: number, seed: number): Pair[] {
  if (!Number.isInteger(stockCount) || stockCount < 2 || stockCount > 24)
    throw new RangeError('Compare 2 to 24 stocks.');
  if (!Number.isInteger(photoCount) || photoCount < 1 || photoCount > 30)
    throw new RangeError('Compare 1 to 30 photos.');
  if (!Number.isFinite(seed)) throw new RangeError('Invalid comparison seed.');
  const random = makeRng(String(seed));
  const stocks = shuffledIndices(stockCount, random);
  const photos = shuffledIndices(photoCount, random);
  const appearances = stocks.map(() => 0);
  const pairs: Pair[] = [];
  const rounds = stockCount - 1;
  const odd = stockCount % 2 === 1;
  for (let start = 0; start < photoCount; start += rounds) {
    const offset = start % stockCount;
    const group = [...stocks.slice(offset), ...stocks.slice(0, offset)];
    const extra = odd ? group.pop() : undefined;
    const ring = group.length - 1;
    const rows = photos.slice(start, start + rounds).map((photo, r) => {
      const row: Pair[] = [{ photo, a: group[ring], b: group[r % ring] }];
      for (let j = 1; j < group.length / 2; j++) {
        row.push({ photo, a: group[(r + ring - j) % ring], b: group[(r + j) % ring] });
      }
      if (extra !== undefined) row.push({ photo, a: extra, b: group[r] });
      return row;
    });
    let rematches: Pair[] = [];
    if (odd && rows.length === rounds) {
      const last = rows[ring];
      rematches = last.splice(0, last.length - 1);
    }
    const score = ({ a, b }: Pair) => appearances[a] + appearances[b];
    while (rows[0].length) {
      for (const row of rows) {
        if (!row.length) continue;
        row.sort((x, y) => score(x) - score(y));
        const pair = row.shift()!;
        pairs.push(pair);
        appearances[pair.a]++;
        appearances[pair.b]++;
      }
    }
    for (const pair of rematches) {
      appearances[pair.a]++;
      appearances[pair.b]++;
    }
    pairs.push(...rematches);
  }
  balanceSides(pairs, stocks);
  return pairs;
}

import {
  orderFor,
  readSheet,
  sides,
  totals,
  stockBackup,
  type RecordSheet,
} from './collectionStudy';
import { STARTER_STOCKS } from '@/lib/personalStocks';
import { importLooks, saveLook } from './savedLooks';

test('positions are balanced and wins follow the stock across shuffled frames', () => {
  for (let seed = 0; seed < 40; seed++) {
    const sheet: RecordSheet = { seed, revealed: true, choices: [] };
    for (let i = 0; i < 9; i++) {
      const order = orderFor(seed, i);
      expect(new Set(order).size).toBe(3);
      sheet.choices.push(sides[order.indexOf(2)]);
    }
    expect(sheet.choices.filter(s => s === 'B')).toHaveLength(3);
    sheet.choices.push('Skip', null);
    expect(totals(sheet)).toEqual({ picked: 9, skipped: 1, wins: [0, 0, 9] });
    expect(readSheet(JSON.stringify(sheet), 11)).toEqual(sheet);
  }
});

test('bad data cannot silently carry votes into a different study', () => {
  const valid = readSheet(null, 5);
  for (const patch of [
    { choices: ['C'] },
    { seed: -1 },
    { revealed: 'no' },
    { choices: ['X', 'B', null, 'Skip', 'A'] },
  ]) {
    expect(() => readSheet(JSON.stringify({ ...valid, ...patch }), 5)).toThrow();
  }
});

test('restoring the trio twice keeps the older stock and does not duplicate prints', () => {
  const stocks = STARTER_STOCKS.slice(0, 3);
  const text = stockBackup(stocks);
  const original = saveLook([], stocks[0].name, STARTER_STOCKS[4].recipe);
  const once = importLooks(original, text);
  expect(once).toHaveLength(4);
  expect(once[0].versions[0]).toEqual(stocks[0].recipe);
  expect(once[3]).toEqual(original[0]);
  expect(importLooks(once, text)).toEqual(once);
});

import { STARTER_STOCKS } from '@/lib/personalStocks';
import { parseRecipe } from '@/lib/recipe';
import {
  ballotRecipe,
  personalFilms,
  displayStock,
  uniqueFilms,
  tally,
  stockIssue,
  parseBallot,
} from './stockStudy';
import { renameLook, saveLook, reviseLook, importLooks, backupLooks } from './savedLooks';

const [first, second] = STARTER_STOCKS;
test('old darkroom ballots keep their identity without treating fine prints as the same recipe', () => {
  const classic = parseRecipe({
    version: 1,
    layers: [{ effectId: 'darkroom', settings: { paper: 21 } }],
  });
  const old = JSON.parse(JSON.stringify(classic));
  delete old.layers[0].settings.precision;
  expect(JSON.stringify(ballotRecipe(parseRecipe(old)))).toBe(JSON.stringify(old));
  const fine = parseRecipe({
    version: 1,
    layers: [{ effectId: 'darkroom', settings: { paper: 21, precision: 1 } }],
  });
  expect(ballotRecipe(fine)).not.toEqual(old);
});
test('keeps personal films editable across backups and retains a stable ballot after a rename', () => {
  const looks = saveLook(saveLook([], first.name, first.recipe), 'City', second.recipe);
  const films = (list: typeof looks) => uniqueFilms([...personalFilms(list), ...STARTER_STOCKS]);
  const before = films(looks);
  expect(before).toHaveLength(12);
  const copy = before.find(s => s.name === first.name)!;
  expect(displayStock(copy)).not.toBe(displayStock(first));
  const renamed = renameLook(looks, looks[1].id, 'Kitchen');
  const restored = importLooks([], backupLooks(renamed));
  expect(films(restored).map(s => [s.id, s.recipe])).toEqual(before.map(s => [s.id, s.recipe]));
  const revised = reviseLook(restored, looks[1].id, { ...first.recipe, mix: 0.45 });
  expect(films(revised)).toHaveLength(13);
  expect(personalFilms(revised)[0].recipe.mix).toBe(0.45);
  expect(revised[0].versions[1]).toEqual(first.recipe);
});
test('skip empty and local edits, keep reusable bright and dark selections', () => {
  const base = first.recipe.layers[0];
  const film = (settings: object) =>
    parseRecipe({ version: 1, layers: [{ ...base, ...settings }] });
  expect(stockIssue(film({ visible: false }))).toMatch(/visible/);
  expect(stockIssue(film({ opacity: 0 }))).toMatch(/visible/);
  expect(stockIssue({ ...first.recipe, mix: 0 })).toMatch(/Mix/);
  const local = film({
    mask: {
      strokes: [{ mode: 'paint', radius: 0.05, softness: 0.5, opacity: 1, points: [[0.2, 0.4]] }],
      inverted: false,
    },
  });
  expect(stockIssue(local)).toMatch(/brush/);
  expect(personalFilms(saveLook([], 'Only here', local))).toEqual([]);
  expect(
    stockIssue(
      film({ mask: { inverted: false, strokes: [], luma: { low: 0.3, high: 0.9, feather: 0.1 } } })
    )
  ).toBe('');
});
test('tallies preferences only on answered pairs and keeps ties separate from skips', () => {
  const stocks = STARTER_STOCKS.slice(0, 3);
  const schedule = [
    { a: 0, b: 1, photo: 0 },
    { a: 1, b: 0, photo: 1 },
    { a: 0, b: 1, photo: 2 },
    { a: 2, b: 1, photo: 3 },
  ];
  expect(
    tally(stocks, schedule, ['A', 'B', 'Tie', 'Skip']).map(({ index, wins, losses, ties }) => [
      index,
      wins,
      losses,
      ties,
    ])
  ).toEqual([
    [0, 2, 0, 1],
    [2, 0, 0, 0],
    [1, 0, 2, 1],
  ]);
  expect(tally(stocks, schedule, []).every(r => r.wins + r.losses + r.ties === 0)).toBe(true);
});
test('resumes only valid ballots, without counting missing or malformed choices', () => {
  const saved = { seed: 42, votes: ['A', 'B', 'Tie', 'Skip'], revealed: false };
  expect(parseBallot(null, 4, 22)).toEqual({ seed: 22, votes: [], revealed: false });
  expect(parseBallot(JSON.stringify(saved), 4, 0)).toEqual(saved);
  for (const change of [
    { votes: ['A', 'X'] },
    { votes: Array(5).fill('B') },
    { votes: [], revealed: true },
    { seed: -1 },
    { seed: 2 ** 32 },
    { revealed: 0 },
  ]) {
    expect(() => parseBallot(JSON.stringify({ ...saved, ...change }), 4, 12)).toThrow();
  }
});

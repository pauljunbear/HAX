import type { Recipe } from '@/lib/recipe';
import type { Pair } from '@/lib/blindPairs';
import { STARTER_STOCKS, type FilmStock } from '@/lib/personalStocks';
import type { SavedLook } from './savedLooks';

export type PickSide = 'A' | 'B' | 'Tie' | 'Skip';
export type Ballot = { seed: number; votes: PickSide[]; revealed: boolean };
export const newBallot = (seed: number): Ballot => ({ seed, votes: [], revealed: false });

export function displayStock(stock: FilmStock) {
  return stock.id.startsWith('saved-') &&
    STARTER_STOCKS.some(s => s.name.toLowerCase() === stock.name.toLowerCase())
    ? 'My stock / ' + stock.name
    : stock.name;
}

export function filmLayer(recipe: Recipe) {
  return recipe.layers.find(
    l => l.effectId === 'unifiedFilm' && l.visible && l.opacity && l.settings.strength
  );
}

export function stockIssue(recipe: Recipe) {
  if (!recipe.mix || !filmLayer(recipe))
    return 'Start with a visible Film layer and raise Mix to save a stock.';
  if (
    recipe.layers.some(
      l => l.animation || l.mask?.motion || l.mask?.subject || l.mask?.strokes.length
    )
  )
    return 'Keep photo-specific shapes, brush strokes and animation in My looks. Remove them to save a reusable stock.';
  return '';
}

export function personalFilms(looks: SavedLook[]): FilmStock[] {
  return looks.flatMap(({ id, name, versions }) =>
    stockIssue(versions[0])
      ? []
      : [
          {
            id: 'saved-' + id,
            name,
            description: 'My stock / Version ' + versions.length,
            recipe: versions[0],
          },
        ]
  );
}

export function uniqueFilms(stocks: FilmStock[]) {
  const used = new Set<string>();
  const personal = stocks
    .filter(s => s.id.startsWith('saved-'))
    .sort((a, b) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1));
  const starters = stocks.filter(s => !s.id.startsWith('saved-'));
  return [...personal, ...starters].filter(({ recipe }) => {
    const signature = JSON.stringify([
      recipe.mix,
      recipe.layers.filter(l => l.visible && l.opacity).map(l => ({ ...l, locked: false })),
    ]);
    if (used.has(signature)) return false;
    used.add(signature);
    return true;
  });
}

export function tally(stocks: FilmStock[], pairs: Pair[], votes: PickSide[]) {
  const rows = stocks.map((stock, index) => ({ stock, index, wins: 0, losses: 0, ties: 0 }));
  votes.forEach((vote, i) => {
    if (vote === 'Skip') return;
    const { a, b } = pairs[i];
    if (vote === 'Tie') {
      rows[a].ties++;
      rows[b].ties++;
    } else {
      rows[vote === 'A' ? a : b].wins++;
      rows[vote === 'A' ? b : a].losses++;
    }
  });
  return rows.sort((x, y) => y.wins - x.wins || x.losses - y.losses);
}

export function parseBallot(text: string | null, rounds: number, seed: number): Ballot {
  if (text === null) return newBallot(seed);
  const saved = JSON.parse(text);
  if (
    !Number.isSafeInteger(saved?.seed) ||
    saved.seed < 0 ||
    saved.seed > 0xffffffff ||
    !Array.isArray(saved.votes) ||
    saved.votes.length > rounds ||
    saved.votes.some((v: unknown) => v !== 'A' && v !== 'B' && v !== 'Tie' && v !== 'Skip') ||
    typeof saved.revealed !== 'boolean' ||
    (saved.revealed && !saved.votes.length)
  )
    throw new Error('Invalid blind comparison.');
  return { seed: saved.seed, votes: saved.votes, revealed: saved.revealed };
}

async function digest(data: BufferSource) {
  const result = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('');
}

export async function ballotKey(
  photos: (File | HTMLImageElement)[],
  stocks: FilmStock[],
  roll?: number
) {
  const ids: string[] = [];
  for (const photo of photos) {
    if (photo instanceof File) ids.push(await digest(await photo.arrayBuffer()));
    else {
      const res = await fetch(photo.src);
      if (!res.ok) throw new Error('Photo unavailable.');
      ids.push(await digest(await res.arrayBuffer()));
    }
  }
  return (
    'imhax-pairs-1-' +
    (await digest(
      new TextEncoder().encode(JSON.stringify([roll, ids, stocks.map(s => [s.id, s.recipe])]))
    ))
  );
}

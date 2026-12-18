import { shuffledIndices } from '@/lib/blindPairs';
import { makeRng } from '@/lib/randomizer/seed';
import type { FilmStock } from '@/lib/personalStocks';
import type { PrintProfile } from '@/lib/printProfile';
import { ballotKey, digest } from './stockStudy';
import { backupLooks, saveLook, type SavedLook } from './savedLooks';
import type { Photo } from './fitting';

export const sides = ['A', 'B', 'C'] as const;
export type Choice = (typeof sides)[number] | 'Skip';
export type RecordSheet = {
  seed: number;
  choices: (Choice | null)[];
  revealed: boolean;
};

export function orderFor(seed: number, index: number) {
  // Balance positions in each complete group of three photographs.
  const random = makeRng('stocks:' + seed + '/' + Math.floor(index / 3));
  const base = shuffledIndices(3, random);
  const offset = shuffledIndices(3, random)[index % 3];
  return sides.map((_, i) => base[(i + offset) % 3]);
}

export function totals(sheet: RecordSheet) {
  const wins = [0, 0, 0];
  let skipped = 0;
  sheet.choices.forEach((pick, i) => {
    if (pick === 'Skip') skipped++;
    else if (pick) wins[orderFor(sheet.seed, i)[sides.indexOf(pick)]]++;
  });
  return { wins, skipped, picked: wins.reduce((a, b) => a + b, 0) };
}

export function readSheet(raw: string | null, count: number): RecordSheet {
  if (!raw)
    return {
      seed: crypto.getRandomValues(new Uint32Array(1))[0],
      choices: Array(count).fill(null),
      revealed: false,
    };
  const { seed, choices, revealed } = JSON.parse(raw);
  if (
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    typeof revealed !== 'boolean' ||
    !Array.isArray(choices) ||
    choices.length !== count ||
    choices.some(c => c !== null && c !== 'Skip' && !sides.includes(c))
  )
    throw new Error('Invalid stock comparison.');
  return { seed, choices, revealed };
}

export async function collectionKey(photos: Photo[], profile?: PrintProfile) {
  const sources = await ballotKey(photos, []);
  const identity = JSON.stringify([sources, profile?.scores ?? null]);
  return 'imhax-collection-1-' + (await digest(new TextEncoder().encode(identity)));
}

export function stockBackup(stocks: FilmStock[]) {
  return backupLooks(
    stocks.reduceRight<SavedLook[]>((looks, s) => saveLook(looks, s.name, s.recipe), [])
  );
}

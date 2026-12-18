import { STARTER_STOCKS, stockIssue, stockSignature, type FilmStock } from './personalStocks';
import { parseRecipe } from './recipe';

export const TASTE_FORMAT = 'imhax-taste-1';
const PROFILE_LIMIT = 256 * 1024;
export type TasteRow = { stock: FilmStock; wins: number; losses: number; ties: number };
export type TasteSample = { rows: TasteRow[] };
export type TasteProfile = { format: typeof TASTE_FORMAT; samples: TasteSample[] };

function check(valid: boolean): asserts valid {
  if (!valid)
    throw new Error('Expected an imHAX taste profile with valid blind comparison counts.');
}

function fields(input: unknown, keys: string[]): Record<string, unknown> {
  check(!!input && typeof input === 'object' && !Array.isArray(input));
  check(Object.keys(input).every(key => keys.includes(key)));
  return input as Record<string, unknown>;
}

function readStock(input: unknown): FilmStock {
  if (typeof input === 'string') {
    const starter = STARTER_STOCKS.find(s => s.id === input);
    check(!!starter);
    return starter;
  }
  const { id, name, description, recipe } = fields(input, ['id', 'name', 'description', 'recipe']);
  check(typeof id === 'string' && /^saved-[a-zA-Z0-9_-]{1,64}$/.test(id));
  check(typeof name === 'string' && !!name.trim() && name.length <= 64);
  check(typeof description === 'string' && /^My stock \/ Version [1-9]\d{0,6}$/.test(description));
  const parsed = parseRecipe(recipe);
  check(!stockIssue(parsed));
  return { id, name, description, recipe: parsed };
}

function count(value: unknown): number {
  check(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 60);
  return value;
}

function readSample(input: unknown): TasteSample {
  const { rows } = fields(input, ['rows']);
  check(Array.isArray(rows) && rows.length >= 2 && rows.length <= 24);
  const seen = new Set<string>();
  const recipes = new Set<string>();
  let picks = 0,
    losses = 0,
    ties = 0;
  const results = Array.from(rows, item => {
    const row = fields(item, ['stock', 'wins', 'losses', 'ties']);
    const stock = readStock(row.stock);
    const signature = stockSignature(stock.recipe);
    check(!seen.has(stock.id) && !recipes.has(signature));
    seen.add(stock.id);
    recipes.add(signature);
    const wins = count(row.wins),
      lost = count(row.losses),
      tied = count(row.ties);
    const appearances = wins + lost + tied;
    check(appearances > 0 && appearances <= (rows.length === 2 ? 30 : 40));
    picks += wins;
    losses += lost;
    ties += tied;
    return { stock, wins, losses: lost, ties: tied };
  });
  check(picks === losses && ties % 2 === 0 && picks + ties / 2 <= 360);
  check(results.every(row => row.wins + row.losses <= picks && row.ties <= ties / 2));
  return { rows: results };
}

function checkSize(text: string) {
  if (text.length > PROFILE_LIMIT || new TextEncoder().encode(text).length > PROFILE_LIMIT)
    throw new Error('My taste holds up to 256 KB. Export your profile before clearing it.');
}

export function parseTaste(input: unknown): TasteProfile {
  const { format, samples } = fields(input, ['format', 'samples']);
  check(format === TASTE_FORMAT && Array.isArray(samples));
  checkSize(JSON.stringify(input));
  return { format, samples: Array.from(samples, readSample) };
}

export function stringifyTaste({ format, samples }: TasteProfile) {
  const text = JSON.stringify({
    format,
    samples: samples.map(({ rows }) => ({
      rows: rows.map(({ stock: { id, name, description, recipe }, wins, losses, ties }) => ({
        stock: id.startsWith('film-') ? id : { id, name, description, recipe },
        wins,
        losses,
        ties,
      })),
    })),
  });
  checkSize(text);
  return text;
}

function rating({ wins, losses }: TasteRow) {
  return (wins + 2) / (wins + losses + 4);
}

export function tasteScores(profile: TasteProfile): TasteRow[] {
  const totals = new Map<string, TasteRow>();
  for (const { rows } of profile.samples) {
    for (const { stock, wins, losses, ties } of rows) {
      const key = JSON.stringify([stock.id, stock.recipe]);
      const prior = totals.get(key);
      totals.set(key, {
        stock,
        wins: wins + (prior?.wins ?? 0),
        losses: losses + (prior?.losses ?? 0),
        ties: ties + (prior?.ties ?? 0),
      });
    }
  }
  return [...totals.values()].sort(
    (a, b) => rating(b) - rating(a) || b.wins - a.wins || a.stock.id.localeCompare(b.stock.id)
  );
}

export function recommendStocks(profile: TasteProfile, limit = 3): TasteRow[] {
  check(Number.isSafeInteger(limit) && limit >= 0);
  return tasteScores(profile)
    .filter(row => row.wins > row.losses)
    .slice(0, limit);
}

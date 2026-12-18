import { finishSettings, type Reading } from './development';
import { makeRng } from './randomizer/seed';
import { shuffledIndices } from './blindPairs';

export const PRINT_EDGE = 2400;
export const PROFILE_FORMAT = 'imhax-print-profile-1';
export const directions = [
  { name: 'Paper', low: 'Cool white', high: 'Warm ivory' },
  { name: 'Split tone', low: 'Warm shadows', high: 'Cool shadows' },
  { name: 'Density', low: 'Deeper', high: 'Brighter' },
  { name: 'Texture', low: 'Soft glow', high: 'Silver grain' },
] as const;

export type Vote = 'A' | 'B' | 'Tie' | 'Skip';
export type PrintProfile = { format: typeof PROFILE_FORMAT; scores: number[] };
export const hasPreference = (profile: PrintProfile) => profile.scores.some(n => n !== 0);
export function parsePrintProfile(raw: unknown): PrintProfile {
  const value = raw as Partial<PrintProfile>;
  if (
    value?.format !== PROFILE_FORMAT ||
    Object.keys(value).length !== 2 ||
    !Array.isArray(value.scores) ||
    value.scores.length !== directions.length ||
    !value.scores.every(x => Number.isInteger(x) && Math.abs(x) <= 3)
  )
    throw new Error('Open a print profile exported by imHAX.');
  return { format: PROFILE_FORMAT, scores: [...value.scores] };
}
export type Prompt = { photo: number; axis: number | null; positive: 'A' | 'B' };
export function fittingPlan(count: number, seed: number): Prompt[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('Choose a photo to compare.');
  const random = makeRng('print:' + seed);
  const length = Math.max(4, Math.min(16, count));
  const order = shuffledIndices(4, random);
  const flip = order.map(n => n < 2);
  const reverse = shuffledIndices(4, random);
  const extra = shuffledIndices(4, random);
  return Array.from({ length }, (_, i) => {
    const k = i % 4;
    const high = i >= 12 ? extra[k] < 2 : i >= 8 ? reverse[k] < 2 : i >= 4 ? !flip[k] : flip[k];
    return { photo: i % count, axis: i < 12 ? k : null, positive: high ? 'A' : 'B' };
  });
}
export function fitProfile(plan: Prompt[], votes: Vote[]) {
  const counts = directions.map(() => ({ low: 0, high: 0, ties: 0, skipped: 0 }));
  votes.forEach((side, i) => {
    const { axis, positive } = plan[i];
    if (axis === null) return;
    const row = counts[axis];
    if (side === 'Skip') row.skipped++;
    else if (side === 'Tie') row.ties++;
    else if (side === positive) row.high++;
    else row.low++;
  });
  const scores = counts.map(({ high, low }, i) => {
    const trials = plan.filter(p => p.axis === i).length;
    return trials >= 2 && Math.max(high, low) < 2 ? 0 : high - low;
  });
  const profile: PrintProfile = { format: PROFILE_FORMAT, scores };
  return { profile, counts };
}

export function myPrint(reading: Reading, profile: PrintProfile) {
  const print = { ...finishSettings('Metered', reading), precision: 1 };
  const [warmth, split, density, texture] = profile.scores;
  // A full consensus uses a smaller move than the deliberately wide comparison extremes.
  const steps = [0, 0.3, 0.55, 0.75];
  const strength = (n: number) => Math.sign(n) * steps[Math.abs(n)];
  return {
    ...print,
    paper: print.paper + Math.round(80 * strength(warmth)),
    crossover: print.crossover + Math.round(88 * strength(split)),
    push: print.push + Math.sign(density) * [0, 0.25, 0.5, 0.75][Math.abs(density)],
    silver:
      texture > 0
        ? print.silver + Math.round(93 * strength(texture))
        : Math.round(print.silver * (1 + strength(texture))),
    bloom:
      texture < 0
        ? print.bloom - Math.round(90 * strength(texture))
        : Math.round(print.bloom * (1 - strength(texture))),
  };
}

export function trialPrints(reading: Reading, prompt: Prompt, profile: PrintProfile) {
  const base = { ...finishSettings('Metered', reading), precision: 1 };
  function side(positive: boolean) {
    const offset = positive ? 1 : -1;
    switch (prompt.axis) {
      case 0:
        return { ...base, paper: 86 * offset };
      case 1:
        return { ...base, crossover: 94 * offset };
      case 2:
        return { ...base, push: base.push + offset };
      case 3:
        return { ...base, bloom: positive ? 0 : 96, silver: positive ? 96 : 0 };
      default:
        return positive ? myPrint(reading, profile) : base;
    }
  }
  return [side(prompt.positive === 'A'), side(prompt.positive === 'B')] as const;
}

import { fitProfile, fittingPlan, parsePrintProfile, type Vote } from '@/lib/printProfile';

export const voteKeys: Record<string, Vote> = { a: 'A', b: 'B', t: 'Tie', s: 'Skip' };

export async function readPrintProfile(input: File) {
  if (input.size > 4096) throw new Error('Choose an exported print profile.');
  return parsePrintProfile(JSON.parse(await input.text()));
}

export function profileFromPicks(text: string, roll: number) {
  const choices = text.replace(/[\s,]/g, '');
  if (!/^[abts]{12}$/i.test(choices)) {
    throw new Error('Enter exactly 12 letters using A, B, T or S.');
  }
  const votes = Array.from(choices.toLowerCase(), key => voteKeys[key]);
  return fitProfile(fittingPlan(16, roll), votes).profile;
}

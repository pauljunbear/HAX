import { useCallback } from 'react';
import { meterPhoto, setPrint } from '@/lib/development';
import { parseRecipe } from '@/lib/recipe';
import {
  PRINT_EDGE,
  fittingPlan,
  hasPreference,
  parsePrintProfile,
  PROFILE_FORMAT,
  trialPrints,
  fitProfile,
  type PrintProfile,
  type Prompt,
} from '@/lib/printProfile';
import { digest, newBallot, parseBallot, type Ballot } from './stockStudy';
import { usePrintProof } from './usePairFrames';

export type Photo = File | HTMLImageElement;
export type Roll = {
  photos: Photo[];
  plan: Prompt[];
  ballot: Ballot;
  key?: string;
  previous?: string | null;
  notice?: string;
};
export function endOfRoll(plan: Prompt[], profile: PrintProfile, answered: number) {
  return answered < 12 || hasPreference(profile) ? plan.length : Math.min(12, plan.length);
}

export async function prepareRoll(input: Photo[], roll?: number): Promise<Roll> {
  const photos: Photo[] = [];
  const ids = new Set<string>();
  const seed = roll ?? crypto.getRandomValues(new Uint32Array(1))[0];
  try {
    for (const photo of input) {
      const bytes = photo instanceof File ? photo : await fetch(photo.src);
      if ('ok' in bytes && !bytes.ok) throw new Error();
      const id = await digest(await bytes.arrayBuffer());
      if (ids.has(id)) continue;
      photos.push(photo);
      ids.add(id);
      if (photos.length === 16) break;
    }
  } catch {
    throw new Error("Couldn't identify the photos. Open them locally and try again.");
  }
  const plan = fittingPlan(photos.length, seed);
  try {
    const key =
      'imhax-fitting-1-' + (await digest(new TextEncoder().encode(JSON.stringify([roll, ...ids]))));
    const previous = localStorage.getItem(key);
    const ballot = parseBallot(previous, plan.length, seed);
    const restored = fittingPlan(photos.length, ballot.seed);
    const end = endOfRoll(
      restored,
      fitProfile(restored, ballot.votes).profile,
      ballot.votes.length
    );
    if (ballot.votes.length > end || (ballot.revealed && ballot.votes.length !== end))
      throw new Error();
    return { key, photos, plan: restored, ballot, previous };
  } catch {
    return {
      photos,
      plan,
      ballot: newBallot(seed),
      notice: 'Progress stays in this tab. Previous answers could not be read.',
    };
  }
}

export function changeRoll(roll: Roll, ballot: Ballot): Roll {
  const updated = { ...roll, ballot };
  if (!roll.key) return updated;
  try {
    if (localStorage.getItem(roll.key) !== roll.previous) throw new Error();
    const previous = JSON.stringify(ballot);
    localStorage.setItem(roll.key, previous);
    return { ...updated, previous };
  } catch {
    return {
      ...updated,
      key: undefined,
      notice: 'Progress stays in this tab. Storage changed or is unavailable.',
    };
  }
}

export function storeProfile(previous: PrintProfile | undefined, value?: PrintProfile) {
  if (JSON.stringify(previous) !== JSON.stringify(localPrint()))
    throw new Error('Your print changed in another tab. Reopen Stocks.');
  if (value) localStorage.setItem(PROFILE_FORMAT, JSON.stringify(value));
  else localStorage.removeItem(PROFILE_FORMAT);
}

export function localPrint(): PrintProfile | undefined {
  try {
    const value = localStorage.getItem(PROFILE_FORMAT);
    return value ? parsePrintProfile(JSON.parse(value)) : undefined;
  } catch {
    return undefined;
  }
}

export function useFittingProof(
  photos: Photo[],
  prompt: Prompt | undefined,
  next: Prompt | undefined,
  profile: PrintProfile
) {
  const develop = useCallback(
    (pair: Prompt, image: ImageData) => {
      const reading = meterPhoto(image);
      if (!reading) throw new Error('Empty image');
      const [a, b] = trialPrints(reading, pair, profile);
      const base = parseRecipe({ version: 1, layers: [] });
      return { recipes: [setPrint(base, a), setPrint(base, b)] as const, context: reading };
    },
    [profile]
  );
  return usePrintProof(photos, PRINT_EDGE, develop, prompt, next);
}

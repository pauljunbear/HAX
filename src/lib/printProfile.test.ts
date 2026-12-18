import {
  fitProfile,
  fittingPlan,
  myPrint,
  parsePrintProfile,
  PROFILE_FORMAT,
  trialPrints,
  type Vote,
} from './printProfile';
import { endOfRoll, changeRoll, type Roll } from '@/components/studio/fitting';
import { parseLayer } from './recipe';
import { newBallot } from '@/components/studio/stockStudy';
const reading = {
  low: 0,
  mid: 102,
  high: 249,
  monochrome: false,
  fineDetail: false,
  reason: 'Test',
};

test('each direction appears three times, on both sides, with four separate validation photos', () => {
  for (let seed = 0; seed < 32; seed++) {
    const plan = fittingPlan(16, seed);
    expect(plan).toEqual(fittingPlan(16, seed));
    expect(new Set(plan.map(p => p.photo)).size).toBe(16);
    for (const axis of [0, 1, 2, 3]) {
      const rows = plan.filter(p => p.axis === axis);
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map(r => r.positive)).size).toBe(2);
    }
    expect(plan.slice(12).filter(p => p.positive === 'A')).toHaveLength(2);
    expect(plan.slice(12).every(p => p.axis === null)).toBe(true);
  }
});
test('only learning choices inform the print, including on resume', () => {
  const plan = fittingPlan(16, 215);
  const votes = plan.slice(0, 12).map(p => p.positive);
  const { profile } = fitProfile(plan, votes);
  expect(profile.scores).toEqual([3, 3, 3, 3]);
  for (const side of ['A', 'B', 'Skip', 'Tie'] as const) {
    expect(fitProfile(plan, [...votes, side, side, side, side]).profile).toEqual(profile);
  }
  const fitted = myPrint(reading, profile);
  expect(fitted.precision).toBe(1);
  for (const prompt of plan.slice(12)) {
    const pair = trialPrints(reading, prompt, profile);
    expect(pair[prompt.positive === 'A' ? 0 : 1]).toEqual(fitted);
  }
  expect(myPrint({ ...reading, mid: 14 }, profile).push).toBeGreaterThan(fitted.push);
});
test('the counter never exposes a developing profile and the study skips identical validation pairs', () => {
  const plan = fittingPlan(16, 123);
  const votes: Vote[] = Array(12).fill('Tie');
  for (let i = 0; i < 12; i++) {
    for (const side of ['Skip', 'A', 'B', 'Tie'] as const)
      expect(endOfRoll(plan, fitProfile(plan, Array(i).fill(side)).profile, i)).toBe(16);
  }
  votes[0] = 'A';
  const { profile } = fitProfile(plan, votes);
  expect(profile.scores).toEqual([0, 0, 0, 0]);
  expect(endOfRoll(plan, profile, votes.length)).toBe(12);
  expect(fittingPlan(1, 7).map(x => x.photo)).toEqual([0, 0, 0, 0]);
});
test('a profile stores bounded settings with no photos, names or ballot identifiers', () => {
  const profile = { format: PROFILE_FORMAT, scores: [-2, -1, 1, 3] };
  expect(parsePrintProfile(profile)).toEqual(profile);
  for (const bad of [
    null,
    {},
    { ...profile, filename: 'private.png' },
    { ...profile, scores: [1, 1, 1] },
    { ...profile, scores: [-4, 0, 0, 0] },
    { ...profile, scores: [0, 0, 0, 1.2] },
  ])
    expect(() => parsePrintProfile(bad)).toThrow(/profile/);
  for (const level of [-3, -2, -1, 0, 1, 2, 3]) {
    const settings = myPrint(reading, { format: PROFILE_FORMAT, scores: Array(4).fill(level) });
    expect(parseLayer({ effectId: 'darkroom', settings }).settings).toEqual(settings);
  }
});
test('a stale tab cannot replace the answers of another tab', () => {
  const start: Roll = {
    key: 'test-trial',
    photos: [],
    previous: null,
    ballot: newBallot(18),
    plan: fittingPlan(12, 18),
  };
  const active = changeRoll(start, { ...start.ballot, votes: ['A'] });
  const stale = changeRoll(start, { ...start.ballot, votes: ['B'] });
  expect(stale.notice).toBeTruthy();
  expect(localStorage.getItem('test-trial')).toBe(active.previous);
  localStorage.removeItem('test-trial');
});

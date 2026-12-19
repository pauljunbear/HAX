import { changes } from '@/lib/presets';
import { effectsConfig } from '@/lib/effects/registry';
import { getAllEffects } from '@/lib/effects/categories';
import { MIXES } from '@/lib/looks/mixes';
import { parseLayer, type RecipeLayer } from '@/lib/recipe';

export type Choice = {
  id: string;
  title: string;
  hint: string;
  mix?: number;
  layers: RecipeLayer[];
  replace: boolean;
};

export const labelFor = (id: string) => effectsConfig[id].label;

export function stepFor(value: number, min: number, step: number) {
  const increment = step >= 1 ? 1 : Math.min(step, 0.01);
  const ticks = (value - min) / increment;
  return Math.abs(ticks - Math.round(ticks)) < 1e-8 ? increment : 'any';
}

export const mixes: Choice[] = MIXES.map(l => ({
  id: l.id,
  title: l.name,
  hint: l.blurb + ' ' + l.tags.join(' '),
  layers: l.layers.map(parseLayer),
  replace: true,
}));

export const effects: Choice[] = getAllEffects().map(id => ({
  id,
  title: labelFor(id),
  hint: 'Add ' + labelFor(id) + (changes[id] ? ' with example settings' : ''),
  layers: [parseLayer({ effectId: id, settings: changes[id] })],
  replace: false,
}));

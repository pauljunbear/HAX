import { recordChanges, checkAnimationBudget } from '@/lib/keyframes';
import { parseLayer, type Recipe, type RecipeLayer } from '@/lib/recipe';
import { compose } from '@/lib/randomizer/compose';
import { EFFECT_META, MOODS, RANDOMIZER_EFFECT_IDS } from '@/lib/randomizer/effectMeta';
import { hiddenLegacyEffects } from '@/lib/effects/registry';

export type Edit = {
  recipe: Recipe;
  mood: string;
  wildness: number;
  seed: string;
  name: string;
  active: number;
};

// Film and effect tiles are reused by the library. Each placement needs its own
// identity, even for two copies of the same preset. Keys never enter a saved file.
type Settings = RecipeLayer['settings'];
const originalSettings = new WeakMap<Settings, Settings>();
export function layerKey(layer: RecipeLayer) {
  return originalSettings.get(layer.settings) ?? layer.settings;
}

// Only use on updates that preserve existing rows (e.g. editing the final print).
// A replacement look, even one with identical effects, starts with fresh keys.
export function preserveLayerKeys(previous: Recipe, next: Recipe, count: number): Recipe {
  for (let i = 0; i < count; i++) {
    const before = previous.layers[i];
    const after = next.layers[i];
    if (before && after && before.effectId === after.effectId && before.settings !== after.settings)
      originalSettings.set(after.settings, layerKey(before));
  }
  return next;
}

export function initial(
  recipe: Recipe = { version: 1, layers: [], mix: 1 },
  name = 'Original'
): Edit {
  return {
    recipe: { ...recipe, layers: recipe.layers.map(l => ({ ...l, settings: { ...l.settings } })) },
    mood: 'faded',
    wildness: 0.42,
    seed: '',
    name,
    active: recipe.layers.length ? 0 : -1,
  };
}

export function remix(edit: Edit, seed: string, mood = edit.mood, wildness = edit.wildness): Edit {
  const pins = edit.recipe.layers.filter(l => l.locked);
  const layers = compose(seed, mood, pins, wildness).layers.map(
    layer => pins.find(pin => pin === layer) ?? parseLayer(layer)
  );
  return {
    ...edit,
    recipe: { ...edit.recipe, layers },
    seed,
    mood,
    wildness,
    name: MOODS[mood].name,
    active: layers.findIndex(l => !l.locked),
  };
}

// Like compatible patch selection, filter occupied roles and conflicts before ranking.
export function pairings({ recipe, mood }: Edit) {
  const present = recipe.layers.filter(l => l.visible).map(l => l.effectId);
  const score = (id: string) => (MOODS[mood].prefer[id] || 0) + EFFECT_META[id].weight * 0.1;
  return RANDOMIZER_EFFECT_IDS.filter(
    id =>
      !hiddenLegacyEffects.has(id) &&
      !present.some(
        other =>
          EFFECT_META[other]?.slot === EFFECT_META[id].slot ||
          EFFECT_META[other]?.excl?.includes(id) ||
          EFFECT_META[id].excl?.includes(other)
      )
  )
    .sort((a, b) => score(b) - score(a))
    .slice(0, 8);
}

export function replaceLayer(edit: Edit, index: number, change: Partial<RecipeLayer>) {
  const layers = edit.recipe.layers.slice();
  const before = layers[index];
  if (!before) return edit;
  const next = { ...before, ...change };
  if (change.settings || before.effectId !== next.effectId) {
    next.settings = { ...next.settings };
    if (before.effectId === next.effectId) originalSettings.set(next.settings, layerKey(before));
  }
  layers[index] = recordChanges(before, next);
  if (before.animation) checkAnimationBudget(layers);
  return { ...edit, recipe: { ...edit.recipe, layers } };
}

export function removeLayer(edit: Edit, index: number): Edit {
  const layers = edit.recipe.layers.filter((_, i) => i !== index);
  return {
    ...edit,
    active: edit.active > index ? edit.active - 1 : Math.min(edit.active, layers.length - 1),
    recipe: { ...edit.recipe, layers },
  };
}

export function moveLayer(edit: Edit, index: number, to: number): Edit {
  const layers = edit.recipe.layers.slice();
  if (!layers[index] || !layers[to] || index === to) return edit;
  const [layer] = layers.splice(index, 1);
  layers.splice(to, 0, layer);
  return {
    ...edit,
    active: layers.indexOf(edit.recipe.layers[edit.active]),
    recipe: { ...edit.recipe, layers },
  };
}

type Snapshot = { current: Edit; checkpoint: Edit | null };
export type Timeline = Snapshot & { past: Snapshot[]; future: Snapshot[]; drag: Snapshot | null };
type Action =
  | { type: 'named'; name: string; recipe: Recipe }
  | { type: 'set' | 'reset'; value: Edit }
  | { type: 'select'; index: number }
  | { type: 'undo' | 'redo' | 'start' | 'end' | 'cancel' | 'bookmark' | 'swap' };

export function timeline(current: Edit): Timeline {
  return { past: [], current, checkpoint: null, future: [], drag: null };
}
function snapshot({ current, checkpoint }: Timeline): Snapshot {
  return { current, checkpoint };
}
function commit(state: Timeline, next: Snapshot): Timeline {
  return {
    ...next,
    past: [...state.past.slice(-79), state.drag ?? snapshot(state)],
    future: [],
    drag: null,
  };
}

export function history(state: Timeline, action: Action): Timeline {
  const { past, current, future, drag, checkpoint } = state;
  switch (action.type) {
    case 'named':
      return current.recipe === action.recipe
        ? { ...state, current: { ...current, name: action.name } }
        : state;
    case 'reset':
      return timeline(action.value);
    case 'select':
      return { ...state, current: { ...current, active: action.index } };
    case 'bookmark':
      return checkpoint === current ? state : commit(state, { current, checkpoint: current });
    case 'swap':
      return checkpoint && checkpoint !== current
        ? commit(state, { current: checkpoint, checkpoint: current })
        : state;
    case 'start':
      return { ...state, drag: drag ?? snapshot(state) };
    case 'end':
      if (!drag) return state;
      if (current === drag.current || JSON.stringify(current) === JSON.stringify(drag.current))
        return { ...state, ...drag, drag: null };
      return commit(state, snapshot(state));
    case 'cancel':
      return drag ? { ...state, ...drag, drag: null } : state;
    case 'undo':
      if (drag) return { ...state, ...drag, drag: null };
      return past.length
        ? {
            past: past.slice(0, -1),
            ...past[past.length - 1],
            future: [snapshot(state), ...future],
            drag: null,
          }
        : state;
    case 'redo':
      return future.length
        ? { past: [...past, snapshot(state)], ...future[0], future: future.slice(1), drag: null }
        : state;
    case 'set':
      if (action.value === current) return state;
      if (drag) return { ...state, current: action.value };
      return commit(state, { current: action.value, checkpoint });
  }
}

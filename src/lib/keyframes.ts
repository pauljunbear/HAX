import { getEffectSettings } from './effects/registry';
import type { EffectSetting } from './effects/types';
import { variantNames } from './presets';
import type { RecipeLayer } from './recipe';

export const MAX_KEYFRAMES = 21;
export const MAX_KEY_TRACKS = 16;
export const EASINGS = ['linear', 'smooth', 'hold'] as const;
export const OPACITY = '$opacity';
export type Keyframe = { at: number; value: number };
export type KeyTrack = { setting: string; keys: Keyframe[]; easing?: (typeof EASINGS)[number] };
export type Animation = { at: number; tracks: KeyTrack[] };
export type Parameter = EffectSetting & { names?: string[]; color?: boolean; discrete?: boolean };

const alpha: Parameter = {
  id: OPACITY,
  label: 'Layer opacity',
  min: 0,
  max: 1,
  step: 0.01,
  defaultValue: 1,
};

export function menuNames(s: EffectSetting, presets?: string[]) {
  const options = s.label.match(/\d+=[^,)]+/g)?.map(part => part.split('=')[1]);
  return presets ?? (options?.length === s.max + 1 && s.min === 0 ? options : undefined);
}

export function parameters(effectId: string): Parameter[] {
  const variants = variantNames(effectId);
  return [
    ...getEffectSettings(effectId).map(s => {
      const names = menuNames(s, variants[s.id]);
      return {
        ...s,
        names,
        label: s.label.split(' (0=')[0].replace(' (Hex#)', ''),
        color: /hex/i.test(s.label),
        discrete:
          !!names ||
          s.id === 'matrixSize' ||
          s.id === 'seed' ||
          (s.step === 1 && s.max - s.min === 1),
      };
    }),
    alpha,
  ];
}

export function keyValue(layer: RecipeLayer, setting: string) {
  return setting === OPACITY ? layer.opacity : layer.settings[setting];
}

export function sampleTrack(track: KeyTrack, param: Parameter, at: number) {
  const { keys, easing } = track;
  const i = keys.findIndex(k => k.at >= at);
  if (i < 0) return keys[keys.length - 1].value;
  const right = keys[i];
  if (!i || right.at === at) return right.value;
  const left = keys[i - 1];
  if (param.discrete || easing === 'hold') return left.value;
  const t = (at - left.at) / (right.at - left.at);
  const u = easing === 'smooth' ? t * t * (3 - 2 * t) : t;
  const mix = (a: number, b: number) => a + (b - a) * u;
  if (param.color) {
    const channel = (shift: number) =>
      Math.round(mix((left.value >> shift) & 255, (right.value >> shift) & 255));
    return (channel(16) << 16) | (channel(8) << 8) | channel(0);
  }
  const value = mix(left.value, right.value);
  // Studio permits finer steps than the catalogue increments, including imported values.
  const step = param.step >= 1 ? 1 : Math.min(0.01, param.step);
  const snapped = Number((param.min + Math.round((value - param.min) / step) * step).toFixed(8));
  return Math.min(
    Math.max(left.value, right.value),
    Math.max(Math.min(left.value, right.value), snapped)
  );
}

export function projectAnimation(layer: RecipeLayer, animation: Animation): RecipeLayer {
  const controls = parameters(layer.effectId);
  const settings = { ...layer.settings };
  let opacity = layer.opacity;
  for (const track of animation.tracks) {
    const control = controls.find(c => c.id === track.setting)!;
    const value = sampleTrack(track, control, animation.at);
    if (track.setting === OPACITY) opacity = value;
    else settings[track.setting] = value;
  }
  return { ...layer, settings, opacity, animation };
}

export function putKey(track: KeyTrack, point: Keyframe) {
  const keys = track.keys.filter(k => k.at !== point.at);
  if (keys.length >= MAX_KEYFRAMES)
    throw new Error('Move or remove a keyframe first. Each control holds 21 keys.');
  return { ...track, keys: [...keys, point].sort((a, b) => a.at - b.at) };
}

// Removing a track freezes its control at the displayed value.
export function setKeyTrack(
  layer: RecipeLayer,
  setting: string,
  track: KeyTrack | undefined,
  at: number
): RecipeLayer {
  const current = layer.animation
    ? projectAnimation(layer, { ...layer.animation, at })
    : { ...layer };
  const tracks = current.animation?.tracks.slice() ?? [];
  const index = tracks.findIndex(t => t.setting === setting);
  if (track) {
    if (index < 0) tracks.push(track);
    else tracks[index] = track;
  } else if (index >= 0) tracks.splice(index, 1);
  if (tracks.length) return projectAnimation(current, { at, tracks });
  delete current.animation;
  return current;
}

export function recordChanges(before: RecipeLayer, next: RecipeLayer): RecipeLayer {
  const animation = before.animation;
  if (!animation || before.effectId !== next.effectId) return next;
  let changed = false;
  const tracks = animation.tracks.map(track => {
    const value = keyValue(next, track.setting);
    if (value === keyValue(before, track.setting)) return track;
    changed = true;
    return putKey(track, { at: animation.at, value });
  });
  return changed ? { ...next, animation: { ...animation, tracks } } : next;
}

// Reserve space for mask data and layer settings inside the 256 KiB import limit.
export function checkAnimationBudget(layers: readonly RecipeLayer[]) {
  let size = 0;
  for (const layer of layers)
    if (layer.animation) size += JSON.stringify(layer.animation.tracks).length;
  if (size > 40 * 1024) throw new Error('Timeline is full. Remove a track or a few keyframes.');
}

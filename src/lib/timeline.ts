import { OPACITY, projectAnimation } from './keyframes';
import { hasSelection, roundMaskCoordinate, type MaskMotion } from './mask';
import type { Recipe, RecipeLayer } from './recipe';

export function enabled(layer: RecipeLayer) {
  return (
    layer.visible &&
    (layer.opacity > 0 || !!layer.animation?.tracks.some(t => t.setting === OPACITY))
  );
}

function playable(layer: RecipeLayer) {
  return enabled(layer) && hasSelection(layer.mask);
}

export function canUseTimeline(recipe: Recipe) {
  return recipe.mix > 0 && recipe.layers.some(layer => layer.visible);
}

export function moving(motion?: MaskMotion): motion is MaskMotion {
  return !!motion && (motion.x !== 0 || motion.y !== 0 || motion.scale !== 1);
}

export function effectTracks(recipe: Recipe) {
  return recipe.layers.flatMap((layer, index) =>
    layer.visible && layer.animation ? layer.animation.tracks.map(track => ({ index, track })) : []
  );
}

export function hasTimelineMotion(recipe: Recipe) {
  return (
    recipe.mix > 0 &&
    (timelineTracks(recipe).some(t => moving(t.motion)) ||
      effectTracks(recipe).some(
        ({ index, track }) =>
          enabled(recipe.layers[index]) && track.keys.some(k => k.value !== track.keys[0].value)
      ))
  );
}

export function timelineTracks(recipe: Recipe) {
  return recipe.layers.flatMap((layer, index) =>
    playable(layer) ? [{ index, effectId: layer.effectId, motion: layer.mask?.motion }] : []
  );
}

// A standalone path stores local progress. Timeline files also store the global
// position, since a path held at either end can correspond to many different frames.
export function timelinePosition(recipe: Recipe) {
  const tracks = timelineTracks(recipe)
    .map(track => track.motion)
    .filter(moving);
  // A standalone edit removes its shared position. Open at the adjusted mask.
  const first = tracks.find(motion => motion.at === undefined) ?? tracks[0];
  if (!first) return recipe.layers.find(l => l.visible && l.animation)?.animation?.at ?? 0;
  const { at, start = 0, end = 1, progress } = first;
  return at ?? start + (end - start) * progress;
}

export function timelineAt(recipe: Recipe, at: number): Recipe {
  if (!Number.isFinite(at) || at < 0 || at > 1)
    throw new Error('Timeline position must be between 0 and 1.');
  if (!recipe.mix) return recipe;
  const layers = recipe.layers.map(source => {
    const layer =
      source.visible && source.animation && source.animation.at !== at
        ? projectAnimation(source, { ...source.animation, at })
        : source;
    const motion = layer.mask?.motion;
    if (!playable(layer) || !moving(motion)) return layer;
    const { start = 0, end = 1 } = motion;
    const progress = at <= start ? 0 : at >= end ? 1 : (at - start) / (end - start);
    if (motion.at === at && motion.progress === progress) return layer;
    return { ...layer, mask: { ...layer.mask!, motion: { ...motion, at, progress } } };
  });
  return { ...recipe, layers };
}

export function arrangeTracks(recipe: Recipe, stagger: boolean): Recipe {
  const count = timelineTracks(recipe).filter(track => moving(track.motion)).length;
  if (count < 2) return recipe;
  // Adjacent moves overlap by half their span, with the last ending at 100%.
  let order = 0;
  const layers = recipe.layers.map(layer => {
    const motion = layer.mask?.motion;
    if (!playable(layer) || !moving(motion)) return layer;
    const start = stagger ? roundMaskCoordinate(order / (count + 1)) : 0;
    const end = stagger ? roundMaskCoordinate((order + 2) / (count + 1)) : 1;
    order++;
    return { ...layer, mask: { ...layer.mask!, motion: { ...motion, start, end } } };
  });
  return { ...recipe, layers };
}

export function setTrack(recipe: Recipe, index: number, motion?: MaskMotion): Recipe {
  const layers = recipe.layers.slice();
  const layer = layers[index];
  if (!layer?.mask || !playable(layer)) throw new Error('Choose a visible mask.');
  const mask = { ...layer.mask };
  if (motion) mask.motion = motion;
  else delete mask.motion;
  layers[index] = { ...layer, mask };
  return { ...recipe, layers };
}

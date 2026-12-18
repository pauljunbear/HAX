import { roundMaskCoordinate, type MaskMotion } from '@/lib/mask';
import type { Recipe } from '@/lib/recipe';
import { timelineAt } from '@/lib/timeline';
import { blend, type Session } from './surface';

// Display an exact percent on the playback grid without rounding imported times.
export function phasePercent(at: number) {
  const percent = at * 100;
  const whole = Math.round(percent);
  return whole / 100 === at ? whole : percent;
}

// Preserve exact imported positions, including the switching instant of held values.
export function positionAt(recipe: Recipe, phase: number) {
  for (const layer of recipe.layers) {
    if (!layer.visible || !layer.animation) continue;
    for (const track of layer.animation.tracks) {
      const key = track.keys.find(k => phasePercent(k.at) === phase);
      if (key) return key.at;
    }
  }
  return phase / 100;
}

export function timelinePlan(session: Session, draft: Recipe) {
  const frames = new Map<string, ImageData>();
  return {
    recipeAt: (phase: number) => timelineAt(draft, positionAt(draft, phase)),
    errorMessage: 'Unable to render the timeline. Try fewer layers.',
    async renderFrame(recipe: Recipe) {
      // Key on resolved values so static holds share pixels, even on an animated layer.
      const key = JSON.stringify(
        recipe.layers.map(l => [l.mask?.motion?.progress, l.animation && [l.settings, l.opacity]])
      );
      const existing = frames.get(key);
      if (existing) return existing;
      const layers = recipe.layers.map(layer => {
        if (!layer.mask?.motion) return layer;
        const { x, y, scale, progress } = layer.mask.motion;
        return { ...layer, mask: { ...layer.mask, motion: { x, y, scale, progress } } };
      });
      const result = await session.render(layers);
      const frame = blend(session.source, result.data, recipe.mix);
      frames.set(key, frame);
      return frame;
    },
  };
}

export type Handle = 'start' | 'end' | 'slide';

export function trim(motion: MaskMotion, handle: Handle, delta: number): MaskMotion {
  const { start = 0, end = 1 } = motion;
  if (handle === 'start') {
    return {
      ...motion,
      start: Math.max(0, Math.min(end - 0.01, roundMaskCoordinate(start + delta))),
    };
  }
  if (handle === 'end') {
    return {
      ...motion,
      end: Math.min(1, Math.max(start + 0.01, roundMaskCoordinate(end + delta))),
    };
  }
  const by = Math.max(-start, Math.min(1 - end, delta));
  const from = Math.max(0, start + by);
  const to = Math.min(1, end + by);
  return to > from ? { ...motion, start: from, end: to } : motion;
}

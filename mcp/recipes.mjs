import { z } from 'zod';
import {
  BLENDS,
  TONES,
  MAX_LAYERS,
  MAX_KEYFRAMES,
  MAX_KEY_TRACKS,
  EASINGS,
  recordChanges,
  checkAnimationBudget,
  MAX_MASK_POINTS,
  MAX_SUBJECT_EDGE,
  MAX_SUBJECT_DATA,
  MAX_FEATHER,
  MAX_COLOR_SAMPLES,
  MIN_MASK_SCALE,
  MAX_MASK_SCALE,
  MAX_MASK_STROKES,
  MIN_BRUSH_RADIUS,
  MAX_BRUSH_RADIUS,
  parseLayer,
  parseRecipe,
  checkMaskUsage,
  maskUsage,
} from './engine.mjs';
import { readLocal, RECIPE_LIMIT } from './files.mjs';

export const amount = z.number().min(0).max(1);
export const id = z.string().min(1).max(80);
export const filename = z
  .string()
  .min(1)
  .max(180)
  .describe('Filename in the workspace, no folders.');
const settings = z.record(z.string().regex(/^[a-zA-Z]\w{0,79}$/), z.number());
const stroke = z.strictObject({
  mode: z.enum(['paint', 'erase']),
  radius: z
    .number()
    .min(MIN_BRUSH_RADIUS)
    .max(MAX_BRUSH_RADIUS)
    .describe('Fraction of the shorter image edge.'),
  softness: amount,
  opacity: amount,
  edge: amount
    .optional()
    .describe('Edge guidance from 0 (off) to 1 (strong). The first point seeds the selection.'),
  points: z
    .array(z.array(amount).length(2))
    .min(1)
    .max(MAX_MASK_POINTS)
    .describe('Pairs [x, y] from the left and top.'),
});
const color = z.strictObject({
  samples: z
    .array(z.array(z.int().min(0).max(255)).length(3))
    .min(1)
    .max(MAX_COLOR_SAMPLES)
    .describe('One or more [red, green, blue] samples taken before this layer.'),
  tolerance: amount,
  softness: amount,
});
const displacement = z.number().min(-1).max(1);
const motion = z.strictObject({
  start: amount.optional(),
  end: amount.optional(),
  at: amount.optional(),
  x: displacement.describe('Horizontal end displacement as a fraction of image width.'),
  y: displacement.describe('Vertical end displacement as a fraction of image height.'),
  scale: z
    .number()
    .min(MIN_MASK_SCALE)
    .max(MAX_MASK_SCALE)
    .describe('End scale about the image center.'),
  progress: amount.describe('Current fraction of travel. Use 0 for the start and 1 for the end.'),
});
const track = z.strictObject({
  setting: id.describe('Effect setting ID from describe_effect, or $opacity for layer opacity.'),
  keys: z
    .array(z.strictObject({ at: amount, value: z.number() }))
    .min(1)
    .max(MAX_KEYFRAMES)
    .describe('Keys in increasing time order. Use 0 for the start, 1 for the end.'),
  easing: z.enum(EASINGS).optional(),
});
const animation = z.strictObject({
  at: amount.describe('Position to show in the still.'),
  tracks: z.array(track).min(1).max(MAX_KEY_TRACKS),
});
const mask = z
  .strictObject({
    inverted: z.boolean(),
    strokes: z.array(stroke).max(MAX_MASK_STROKES),
    color: color.optional(),
    luma: z.strictObject({ low: amount, high: amount, feather: amount }).optional(),
    gradient: z
      .strictObject({
        kind: z.enum(['linear', 'radial', 'band']),
        x: amount,
        y: amount,
        radius: z.number().min(0.01).max(1.5),
        angle: z.number().min(-180).max(180),
        feather: amount,
      })
      .optional(),
    subject: z
      .strictObject({
        label: z.string().min(1).max(64),
        width: z.int().min(1).max(MAX_SUBJECT_EDGE),
        height: z.int().min(1).max(MAX_SUBJECT_EDGE),
        alpha: z.string().max(MAX_SUBJECT_DATA),
        feather: z.int().min(0).max(MAX_FEATHER).optional(),
      })
      .optional(),
    motion: motion.optional(),
  })
  .describe(
    `Constrain color or subject with optional luma and gradient ranges, then add strokes and finally invert if requested. Up to ${MAX_MASK_STROKES} strokes and ${MAX_MASK_POINTS} points across all layers.`
  );
const fields = {
  settings: settings.optional(),
  blend: z.enum(BLENDS).optional(),
  tone: z.enum(TONES).optional(),
  opacity: amount.optional(),
  visible: z.boolean().optional(),
};
const layer = z.strictObject({
  effectId: id,
  ...fields,
  mask: mask.optional(),
  animation: animation.optional(),
  locked: z.boolean().optional(),
});
export const inline = z.strictObject({
  version: z.literal(1),
  layers: z.array(layer).max(MAX_LAYERS),
  mix: amount.optional(),
});
export const recipeInput = z
  .union([inline, filename])
  .describe('A Studio recipe or a .json filename.');
export const index = z
  .int()
  .min(0)
  .max(MAX_LAYERS - 1);
export const edits = z
  .array(
    z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('append'), layer }),
      z.strictObject({
        op: z.literal('update'),
        index,
        ...fields,
        mask: mask.nullable().optional(),
        animation: animation.nullable().optional(),
      }),
      z.strictObject({ op: z.literal('lock'), index, locked: z.boolean() }),
      z.strictObject({ op: z.literal('motion'), index, motion: motion.nullable() }),
      z.strictObject({ op: z.literal('move'), index, to: index }),
      z.strictObject({ op: z.literal('remove'), index }),
    ])
  )
  .min(1)
  .max(MAX_LAYERS);

export async function readRecipe(recipe) {
  if (typeof recipe !== 'string') return parseRecipe(recipe);
  const bytes = await readLocal(recipe, ['.json'], RECIPE_LIMIT);
  try {
    return parseRecipe(JSON.parse(bytes.toString('utf8')));
  } catch {
    throw new Error('This file is not a valid imHAX v1 recipe.');
  }
}

// Validate each operation on a private copy. No partial result reaches the caller.
export async function editRecipe({ recipe, operations = [], mix }) {
  if (!operations.length && mix === undefined) throw new Error('Supply operations or mix.');
  const next = await readRecipe(recipe);
  if (mix !== undefined) next.mix = mix;
  const { layers } = next;
  for (const edit of operations) {
    if (edit.op === 'append') {
      if (layers.length >= MAX_LAYERS) throw new Error(`Maximum ${MAX_LAYERS} layers.`);
      layers.push(parseLayer(edit.layer));
      if (edit.layer.mask) checkMaskUsage(maskUsage(layers));
      continue;
    }
    const current = layers[edit.index];
    if (!current) throw new Error('No layer at this index.');
    if (edit.op === 'lock') {
      current.locked = edit.locked;
      continue;
    }
    if (current.locked) throw new Error('Unlock this layer before changing it.');
    if (edit.op === 'remove') {
      layers.splice(edit.index, 1);
    } else if (edit.op === 'motion') {
      if (!current.mask) throw new Error('Choose a layer with a mask before adding motion.');
      layers[edit.index] = parseLayer({
        ...current,
        mask: { ...current.mask, motion: edit.motion ?? undefined },
      });
    } else if (edit.op === 'move') {
      if (!layers[edit.to]) throw new Error('No layer at the target index.');
      layers.splice(edit.index, 1);
      layers.splice(edit.to, 0, current);
    } else {
      if (
        !edit.settings &&
        edit.opacity === undefined &&
        edit.visible === undefined &&
        edit.blend === undefined &&
        edit.tone === undefined &&
        edit.mask === undefined &&
        edit.animation === undefined
      ) {
        throw new Error(
          'Supply settings, opacity, blend, tone, mask, animation or visibility for this update.'
        );
      }
      const merged = {
        ...current,
        settings: { ...current.settings, ...edit.settings },
        blend: edit.blend ?? current.blend,
        tone: edit.tone ?? current.tone,
        mask: edit.mask === null ? undefined : (edit.mask ?? current.mask),
        opacity: edit.opacity ?? current.opacity,
        visible: edit.visible ?? current.visible,
      };
      layers[edit.index] = parseLayer(
        edit.animation === undefined
          ? recordChanges(current, merged)
          : { ...merged, animation: edit.animation ?? undefined }
      );
      if (edit.mask) checkMaskUsage(maskUsage(layers));
    }
  }
  checkAnimationBudget(layers);
  return { recipe: next };
}

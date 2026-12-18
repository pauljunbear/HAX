import { BLENDS, TONES, type Compositing, type BlendMode, type Tone } from './effects/blend';
import { effectsConfig } from './effects';

export const MAX_LAYERS = 64;
export interface RecipeLayer extends Compositing {
  effectId: string;
  settings: Record<string, number>;
  opacity: number;
  visible: boolean;
  locked: boolean;
}
export interface Recipe {
  version: 1;
  layers: RecipeLayer[];
  mix: number;
}

function record(input: unknown, name: string, keys?: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error(`Expected ${name} object`);
  if (keys)
    for (const k of Object.keys(input)) {
      if (!keys.includes(k)) throw new Error(`Unknown ${name} field: ${k}`);
    }
  return input as Record<string, unknown>;
}
function bounded(value: unknown, name: string, min = 0, max = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}
function flag(value: unknown, name: string, fallback: boolean) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${name} must be true or false`);
  return value;
}

export function parseLayer(input: unknown): RecipeLayer {
  const {
    effectId,
    settings = {},
    opacity = 1,
    blend,
    tone,
    visible,
    locked,
  } = record(input, 'layer', [
    'effectId',
    'settings',
    'opacity',
    'visible',
    'locked',
    'blend',
    'tone',
  ]);
  if (
    typeof effectId !== 'string' ||
    !Object.prototype.hasOwnProperty.call(effectsConfig, effectId)
  ) {
    throw new Error('Unknown effect ID');
  }
  if (blend !== undefined && !BLENDS.includes(blend as BlendMode))
    throw new Error('Unknown blend mode');
  if (tone !== undefined && !TONES.includes(tone as Tone)) throw new Error('Unknown tone range');
  const controls = effectsConfig[effectId].settings ?? [];
  const values = record(
    settings,
    effectId,
    controls.map(control => control.id)
  );
  const normalized: Record<string, number> = {};
  for (const { id, defaultValue, min, max, step } of controls) {
    const value = bounded(
      values[id] === undefined ? defaultValue : values[id],
      effectId + '.' + id,
      min,
      max
    );
    if (step >= 1 && !Number.isInteger(value))
      throw new Error(`${effectId}.${id} must be an integer`);
    // Legacy files offered 6, but Bayer thresholds have always mapped it to 8.
    normalized[id] =
      effectId === 'orderedDithering' && id === 'matrixSize'
        ? value <= 2
          ? 2
          : value <= 4
            ? 4
            : 8
        : value;
  }
  return {
    effectId,
    settings: normalized,
    ...(blend === undefined || blend === 'normal' ? {} : { blend: blend as BlendMode }),
    ...(tone === undefined || tone === 'all' ? {} : { tone: tone as Tone }),
    opacity: bounded(opacity, 'Opacity'),
    visible: flag(visible, 'Visible', true),
    locked: flag(locked, 'Locked', false),
  };
}

/** Shared trust boundary for drag/drop, saved looks and the local MCP server. */
export function parseRecipe(input: unknown): Recipe {
  const { version, layers, mix = 1 } = record(input, 'recipe', ['version', 'layers', 'mix']);
  if (version !== 1) throw new Error('Expected imHAX recipe version 1');
  if (!Array.isArray(layers) || layers.length > MAX_LAYERS)
    throw new Error(`Expected at most ${MAX_LAYERS} layers`);
  return { version, layers: Array.from(layers, parseLayer), mix: bounded(mix, 'Mix') };
}

/** Blend once after the full stack, never into a cached intermediate frame. */
export function mixPixels(source: Uint8ClampedArray, processed: Uint8ClampedArray, mix: number) {
  if (source.length !== processed.length) throw new Error('Frame sizes differ');
  bounded(mix, 'Mix');
  if (mix === 1) return;
  if (mix === 0) {
    processed.set(source);
    return;
  }
  for (let i = 0; i < processed.length; i++)
    processed[i] = source[i] + (processed[i] - source[i]) * mix;
}

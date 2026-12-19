import {
  checkAnimationBudget,
  parameters,
  projectAnimation,
  MAX_KEYFRAMES,
  MAX_KEY_TRACKS,
  EASINGS,
  type Animation,
  type KeyTrack,
} from './keyframes';
import { parseSubject } from './subject';
import { BLENDS, TONES, type Compositing, type BlendMode, type Tone } from './effects/blend';
import { effectsConfig } from './effects/registry';
import {
  MAX_BRUSH_RADIUS,
  MAX_COLOR_SAMPLES,
  MAX_MASK_SCALE,
  MIN_MASK_SCALE,
  MIN_BRUSH_RADIUS,
  checkMaskUsage,
  roundMaskCoordinate,
  type BrushMask,
  type BrushStroke,
  type ColorRange,
  type GradientMask,
  type LumaRange,
  MIN_GRADIENT_RADIUS,
  MAX_GRADIENT_RADIUS,
  type MaskMotion,
  type MaskUsage,
  type RGB,
} from './mask';

export const MAX_LAYERS = 64;
export interface RecipeLayer extends Compositing {
  animation?: Animation;
  effectId: string;
  settings: Record<string, number>;
  text?: string;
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

function coordinate(value: unknown) {
  return roundMaskCoordinate(bounded(value, 'Mask coordinate'));
}

function channel(value: unknown) {
  const byte = bounded(value, 'Color channel', 0, 255);
  if (!Number.isInteger(byte)) throw new Error('Color channels must be integers');
  return byte;
}

function parseColor(input: unknown): ColorRange {
  const { samples, tolerance, softness } = record(input, 'color range', [
    'samples',
    'tolerance',
    'softness',
  ]);
  if (!Array.isArray(samples) || !samples.length || samples.length > MAX_COLOR_SAMPLES)
    throw new Error(`Expected 1 to ${MAX_COLOR_SAMPLES} color samples`);
  return {
    samples: Array.from(samples, (sample): RGB => {
      if (!Array.isArray(sample) || sample.length !== 3) throw new Error('Expected an RGB color');
      return [channel(sample[0]), channel(sample[1]), channel(sample[2])];
    }),
    tolerance: bounded(tolerance, 'Color tolerance'),
    softness: bounded(softness, 'Color softness'),
  };
}

function parseLuma(input: unknown): LumaRange {
  const data = record(input, 'luminosity range', ['low', 'high', 'feather']);
  const low = bounded(data.low, 'Low tone'),
    high = bounded(data.high, 'High tone');
  if (low > high) throw new Error('Low tone must not exceed high tone.');
  return { low, high, feather: bounded(data.feather, 'Luminosity feather') };
}

function parseGradient(input: unknown): GradientMask {
  const { kind, x, y, angle, radius, feather } = record(input, 'mask gradient', [
    'kind',
    'x',
    'y',
    'angle',
    'radius',
    'feather',
  ]);
  if (kind !== 'linear' && kind !== 'radial' && kind !== 'band')
    throw new Error('Unknown mask gradient.');
  return {
    kind,
    x: bounded(x, 'Gradient center X'),
    y: bounded(y, 'Gradient center Y'),
    angle: bounded(angle, 'Gradient angle', -180, 180),
    radius: bounded(radius, 'Gradient radius', MIN_GRADIENT_RADIUS, MAX_GRADIENT_RADIUS),
    feather: bounded(feather, 'Gradient feather'),
  };
}

function parseMotion(input: unknown): MaskMotion {
  const { x, y, scale, progress, start, end, at } = record(input, 'mask motion', [
    'x',
    'y',
    'scale',
    'progress',
    'start',
    'end',
    'at',
  ]);
  const from = start === undefined ? 0 : bounded(start, 'Track start');
  const to = end === undefined ? 1 : bounded(end, 'Track end');
  if (from >= to) throw new Error('Track start must precede its end.');
  return {
    x: bounded(x, 'Horizontal mask travel', -1, 1),
    y: bounded(y, 'Vertical mask travel', -1, 1),
    scale: bounded(scale, 'Mask scale', MIN_MASK_SCALE, MAX_MASK_SCALE),
    progress: bounded(progress, 'Mask progress'),
    ...(start === undefined ? {} : { start: from }),
    ...(end === undefined ? {} : { end: to }),
    ...(at === undefined ? {} : { at: bounded(at, 'Playhead') }),
  };
}

function parseMask(input: unknown, used: MaskUsage): BrushMask {
  const { inverted, strokes, color, motion, subject, luma, gradient } = record(input, 'mask', [
    'inverted',
    'strokes',
    'color',
    'subject',
    'luma',
    'gradient',
    'motion',
  ]);
  if (typeof inverted !== 'boolean') throw new Error('Mask inverted must be true or false');
  if (!Array.isArray(strokes)) throw new Error('Expected a mask strokes array');
  const shape = subject === undefined ? undefined : parseSubject(subject);
  if (shape) used.subjectBytes = (used.subjectBytes ?? 0) + shape.alpha.length;
  used.strokes += strokes.length;
  checkMaskUsage(used);
  return {
    inverted,
    strokes: Array.from(strokes, (stroke): BrushStroke => {
      const { mode, radius, softness, opacity, edge, points } = record(stroke, 'stroke', [
        'mode',
        'radius',
        'softness',
        'opacity',
        'edge',
        'points',
      ]);
      if (mode !== 'paint' && mode !== 'erase') throw new Error('Unknown brush mode');
      if (!Array.isArray(points) || points.length === 0)
        throw new Error('Expected at least one mask point per stroke');
      used.points += points.length;
      checkMaskUsage(used);
      return {
        mode,
        radius: bounded(radius, 'Brush radius', MIN_BRUSH_RADIUS, MAX_BRUSH_RADIUS),
        softness: bounded(softness, 'Brush softness'),
        opacity: bounded(opacity, 'Brush opacity'),
        ...(edge === undefined ? {} : { edge: bounded(edge, 'Brush edge guidance') }),
        points: Array.from(points, (point): [number, number] => {
          if (!Array.isArray(point) || point.length !== 2)
            throw new Error('Expected an [x, y] point');
          return [coordinate(point[0]), coordinate(point[1])];
        }),
      };
    }),
    ...(shape ? { subject: shape } : {}),
    ...(luma === undefined ? {} : { luma: parseLuma(luma) }),
    ...(gradient === undefined ? {} : { gradient: parseGradient(gradient) }),
    ...(color === undefined ? {} : { color: parseColor(color) }),
    ...(motion === undefined ? {} : { motion: parseMotion(motion) }),
  };
}

function parseAnimation(input: unknown, effectId: string): Animation {
  const raw = record(input, 'animation', ['at', 'tracks']);
  const at = bounded(raw.at, 'Animation position');
  if (!Array.isArray(raw.tracks) || !raw.tracks.length || raw.tracks.length > MAX_KEY_TRACKS)
    throw new Error('Expected between 1 and ' + MAX_KEY_TRACKS + ' animation tracks.');
  const controls = parameters(effectId);
  const seen = new Set<string>();
  const tracks = Array.from(raw.tracks, (item): KeyTrack => {
    const { setting, keys, easing } = record(item, 'track', ['setting', 'keys', 'easing']);
    const control = controls.find(c => c.id === setting);
    if (!control || typeof setting !== 'string' || seen.has(setting))
      throw new Error('Unknown or duplicate animation setting.');
    seen.add(setting);
    const curve = EASINGS.find(name => name === easing);
    if (easing !== undefined && !curve) throw new Error('Unknown keyframe easing.');
    if (!Array.isArray(keys) || !keys.length || keys.length > MAX_KEYFRAMES)
      throw new Error('Expected 1 to ' + MAX_KEYFRAMES + ' keyframes.');
    let previous = -1;
    const points = Array.from(keys, point => {
      const data = record(point, 'keyframe', ['at', 'value']);
      const time = bounded(data.at, 'Keyframe position');
      if (time <= previous) throw new Error('Keyframes must be in increasing time order.');
      previous = time;
      const value = bounded(data.value, 'Keyframe value', control.min, control.max);
      if (control.step >= 1 && !Number.isInteger(value))
        throw new Error('Keyframe value must be an integer.');
      if (setting === 'matrixSize' && ![2, 4, 8].includes(value))
        throw new Error('Expected a Bayer matrix size of 2, 4 or 8.');
      return { at: time, value };
    });
    return { setting, keys: points, ...(curve ? { easing: curve } : {}) };
  });
  return { at, tracks };
}

function readLayer(input: unknown, used: MaskUsage): RecipeLayer {
  const {
    effectId,
    animation,
    settings = {},
    text,
    opacity = 1,
    blend,
    tone,
    mask,
    visible,
    locked,
  } = record(input, 'layer', [
    'effectId',
    'animation',
    'settings',
    'text',
    'opacity',
    'visible',
    'locked',
    'blend',
    'tone',
    'mask',
  ]);
  if (text !== undefined && (typeof text !== 'string' || text.length > 48)) {
    throw new Error('Layer text must be a string up to 48 characters');
  }
  const cleanText = typeof text === 'string' && text.trim().length > 0 ? text : undefined;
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
  const layer: RecipeLayer = {
    effectId,
    settings: normalized,
    ...(cleanText ? { text: cleanText } : {}),
    ...(blend === undefined || blend === 'normal' ? {} : { blend: blend as BlendMode }),
    ...(tone === undefined || tone === 'all' ? {} : { tone: tone as Tone }),
    ...(mask === undefined ? {} : { mask: parseMask(mask, used) }),
    opacity: bounded(opacity, 'Opacity'),
    visible: flag(visible, 'Visible', true),
    locked: flag(locked, 'Locked', false),
  };
  return animation === undefined
    ? layer
    : projectAnimation(layer, parseAnimation(animation, effectId));
}

export function parseLayer(input: unknown): RecipeLayer {
  return readLayer(input, { points: 0, strokes: 0 });
}

/** Shared trust boundary for drag/drop, saved looks and the local MCP server. */
export function parseRecipe(input: unknown): Recipe {
  const { version, layers, mix = 1 } = record(input, 'recipe', ['version', 'layers', 'mix']);
  if (version !== 1) throw new Error('Expected imHAX recipe version 1');
  if (!Array.isArray(layers) || layers.length > MAX_LAYERS)
    throw new Error(`Expected at most ${MAX_LAYERS} layers`);
  const used = { points: 0, strokes: 0 };
  const parsed = Array.from(layers, layer => readLayer(layer, used));
  checkAnimationBudget(parsed);
  return {
    version,
    layers: parsed,
    mix: bounded(mix, 'Mix'),
  };
}

/** Indenting every coordinate pair would push dense masks over the import limit. */
export function stringifyRecipe(recipe: Recipe): string {
  return JSON.stringify(
    recipe,
    null,
    recipe.layers.some(layer => layer.mask || layer.animation) ? undefined : 2
  );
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

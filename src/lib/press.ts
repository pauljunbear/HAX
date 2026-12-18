import { PRESS_STYLES } from './effects/pressScreen';
import type { PipelineImage } from './performance/LayerPipeline';
import { makeRng } from './randomizer/seed';
import { parseRecipe, type Recipe } from './recipe';

export const PRESS_PREVIEW_EDGE = 720;
export const PRESS_PHASES = Array.from({ length: 21 }, (_, i) => i * 5);

export interface PressStyle {
  style: number;
  density: number;
  angle: number;
  opacity: number;
}

function measure({ width, height, data }: PipelineImage) {
  const light = (i: number) => (299 * data[i] + 587 * data[i + 1] + 114 * data[i + 2]) / 1000;
  // Compare tones a fixed fraction of the frame apart, independent of preview size.
  const gap = Math.max(1, Math.round(Math.max(width, height) / 256));
  let weight = 0,
    sum = 0,
    squares = 0,
    shadows = 0,
    highlights = 0;
  let differences = 0,
    pairs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3];
      if (!alpha) continue;
      const tone = light(i);
      weight += alpha;
      sum += tone * alpha;
      squares += tone * tone * alpha;
      if (tone < 64) shadows += alpha;
      if (tone > 191) highlights += alpha;
      if (x >= gap) {
        const j = i - gap * 4;
        const pair = Math.min(alpha, data[j + 3]);
        differences += Math.abs(tone - light(j)) * pair;
        pairs += pair;
      }
      if (y >= gap) {
        const j = i - width * gap * 4;
        const pair = Math.min(alpha, data[j + 3]);
        differences += Math.abs(tone - light(j)) * pair;
        pairs += pair;
      }
    }
  }
  return {
    shadows: weight ? shadows / weight : 0,
    highlights: weight ? highlights / weight : 0,
    contrast: weight ? Math.sqrt(Math.max(0, squares / weight - (sum / weight) ** 2)) : 0,
    detail: pairs ? differences / pairs : 0,
  };
}

export function suggestPress(frame: PipelineImage, seed: string) {
  const { shadows, highlights, contrast, detail } = measure(frame);
  // A score above 1 favors a specific treatment over the general halftone.
  const options = {
    Halftone: {
      score: 1,
      density: 43,
      angle: 18,
      opacity: 55,
      reason: 'brings out shapes in the midtones.',
    },
    Engraving: {
      score: shadows / 0.36,
      density: 54,
      angle: 35,
      opacity: 58,
      reason: 'draws fine lines through the shadows.',
    },
    Weave: {
      score: 2 - contrast / 50,
      density: 48,
      angle: 13,
      opacity: 56,
      reason: 'adds structure to soft tonal shifts.',
    },
    Ripple: {
      score: highlights / 0.4,
      density: 43,
      angle: 50,
      opacity: 56,
      reason: 'gives the highlights a sense of motion.',
    },
    Mezzotint: {
      score: detail / 16,
      density: 54,
      angle: 7,
      opacity: 69,
      reason: 'keeps the grain fine in busy areas.',
    },
    Contour: {
      score: contrast / 66,
      density: 30,
      angle: 155,
      opacity: 65,
      reason: 'traces the strong shifts from light to dark.',
    },
  };
  const random = makeRng(seed);
  const fine = Math.min(1, detail / 20);
  const styles = PRESS_STYLES.map((name, style) => {
    const option = options[name];
    return {
      style,
      density: option.density + Math.round(8 * (fine + random() - 1)),
      angle: (option.angle + Math.round(60 * random() - 30) + 180) % 180,
      opacity: Math.max(50, option.opacity + Math.round(6 * (random() - fine))) / 100,
    };
  }).sort((a, b) => options[PRESS_STYLES[b.style]].score - options[PRESS_STYLES[a.style]].score);
  const descriptions = PRESS_STYLES.map(name => name + ' ' + options[name].reason);
  return { suggestion: descriptions[styles[0].style], styles, descriptions };
}

export function pressRecipe(
  base: Recipe,
  { style, density, angle, opacity }: PressStyle,
  keepColor: boolean,
  phase: number,
  mask?: Recipe['layers'][number]['mask']
): Recipe {
  return parseRecipe({
    ...base,
    layers: [
      ...base.layers,
      {
        effectId: 'pressScreen',
        ...(mask && { mask }),
        settings: { style, density, angle, keepColor: Number(keepColor), phase },
        opacity,
      },
    ],
  });
}

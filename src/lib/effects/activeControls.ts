import { effectsConfig } from './registry';
import { variantNames } from '../presets';

const FILM_PRESETS_WITH_HALATION = new Set([0, 1, 2, 3, 4, 10, 11, 16, 17, 18, 19]);

interface ModeRule {
  selector: string;
  active: Record<string, number[]>;
}

// These indices follow the renderer branches. Unlisted controls stay available.
const modeRules: Record<string, ModeRule> = {
  unifiedSketch: {
    selector: 'style',
    active: { lineWeight: [0, 1, 2, 4], seed: [3] },
  },
  unifiedPattern: {
    selector: 'pattern',
    active: { size: [0, 1, 2], angle: [0, 1, 2] },
  },
  unifiedGlitch: {
    selector: 'preset',
    active: {
      amount: [0, 1],
      direction: [0, 6],
      blockSize: [2, 4, 5],
      randomness: [3, 4],
      seed: [3, 4],
    },
  },
  unifiedVintage: {
    selector: 'preset',
    active: { scratches: [4], fade: [1, 2] },
  },
  unifiedWarp: {
    selector: 'preset',
    active: {
      amount: [0, 1, 3, 4, 5, 6, 7],
      centerX: [1, 2, 3, 4, 5],
      centerY: [1, 2, 3, 4, 5],
      segments: [2],
      radius: [1, 4, 5],
      frequency: [6],
      seed: [7],
    },
  },
  unifiedBlur: {
    selector: 'preset',
    active: { focusX: [4], focusY: [2, 4], focusSize: [2], angle: [3] },
  },
  unifiedPrint: {
    selector: 'preset',
    active: { colorCount: [0, 3], dotSize: [0, 1, 2], registration: [0], inkBleed: [0] },
  },
  advancedDithering: { selector: 'algorithm', active: { patternScale: [2, 5, 6] } },
  engraving: { selector: 'mode', active: { angle: [1, 2] } },
  atkinsonDithering: { selector: 'colorMode', active: { levels: [1, 2], threshold: [0, 1] } },
  orderedDithering: { selector: 'colorMode', active: { levels: [1, 2] } },
  blueNoiseDithering: { selector: 'colorMode', active: { levels: [1, 2] } },
  halftonePattern: { selector: 'colorMode', active: { contrast: [0] } },
};

function modeHint(effectId: string, selector: string, modes: number[]) {
  const names = variantNames(effectId)[selector];
  // Older filters describe color modes in the label instead of presetNames.
  const label = effectsConfig[effectId].settings?.find(s => s.id === selector)?.label;
  const options = names ?? label?.match(/\d+=[^,)]+/g)?.map(part => part.split('=')[1]);
  const examples = modes.slice(0, 2).map(mode => options?.[mode]);
  if (examples.some(name => !name)) return undefined;
  return 'Try ' + examples.join(' or ') + '.';
}

/** Give a way to activate a setting without changing its saved value. */
export function inactiveReason(
  effectId: string,
  property: string,
  settings: Record<string, number>
): string | undefined {
  const controls = effectsConfig[effectId]?.settings;
  if (!controls?.some(control => control.id === property)) return undefined;
  const read = (id: string) =>
    settings[id] ?? controls.find(control => control.id === id)?.defaultValue ?? 0;
  const rule = modeRules[effectId];
  const modes = rule?.active[property];
  if (modes && !modes.includes(Math.floor(read(rule.selector)))) {
    return modeHint(effectId, rule.selector, modes);
  }

  switch (effectId) {
    case 'unifiedSketch':
      if (property === 'seed' && read('density') === 100) return 'Lower Line Density below 100%.';
      break;
    case 'unifiedGlitch':
      if (
        read('preset') === 4 &&
        read('randomness') === 0 &&
        ['seed', 'blockSize'].includes(property)
      )
        return 'Increase Randomness.';
      break;
    case 'unifiedVintage':
      if (
        property === 'seed' &&
        read('grain') === 0 &&
        !(read('preset') === 4 && read('scratches') > 0)
      )
        return 'Add grain or use Scratched with scratches.';
      break;
    case 'unifiedPrint':
      if (
        property === 'seed' &&
        read('paperTexture') === 0 &&
        !(read('preset') === 0 && read('registration') > 0)
      )
        return 'Increase Paper Texture.';
      break;
    case 'risoPrint':
      if (property === 'seed' && read('misregistration') === 0) return 'Increase Misregistration.';
      break;
    case 'darkroom':
      if (property === 'seed' && read('silver') === 0) return 'Increase Silver grain.';
      break;
    case 'unifiedFilm': {
      const preset = read('preset');
      const resolved = preset >= 0 && preset < 28 ? preset : 0;
      if (property === 'halation' && !FILM_PRESETS_WITH_HALATION.has(resolved))
        return 'Try Portra 400 or Cinestill 800T.';
      if (property === 'seed' && read('grain') === 0) return 'Increase Film Grain.';
      break;
    }
    case 'clarity':
      if (['radius', 'protectTones'].includes(property) && read('amount') === 0)
        return 'Set Amount above or below zero.';
      break;
    case 'colorBalance':
      if (
        property === 'preserveLuminosity' &&
        controls.every(s => s.id === property || read(s.id) === 0)
      )
        return 'Adjust a color channel first.';
      break;
    case 'splitTone':
      if (property === 'shadowHue' && read('shadowSat') === 0) return 'Increase Shadow Saturation.';
      if (property === 'highlightHue' && read('highlightSat') === 0)
        return 'Increase Highlight Saturation.';
      if (property === 'balance' && read('shadowSat') === 0 && read('highlightSat') === 0)
        return 'Increase Shadow or Highlight Saturation.';
      break;
    case 'hslSecondary':
      if (
        ['targetHue', 'range', 'softness'].includes(property) &&
        read('hueShift') === 0 &&
        read('satShift') === 0 &&
        read('lumShift') === 0
      )
        return 'Adjust Hue Shift, Saturation or Lightness.';
      break;
    case 'gradND':
      if (property === 'tintHue' && read('tintStrength') === 0) return 'Increase Tint Strength.';
      if (
        ['angle', 'position', 'softness'].includes(property) &&
        read('exposure') === 0 &&
        read('tintStrength') === 0
      )
        return 'Adjust Exposure or Tint Strength.';
      break;
    case 'frostedGlass':
      if (property === 'claritySize' && read('clarity') === 0) return 'Increase Center Clarity.';
      break;
    case 'bioluminescence':
      if (property === 'seed' && Math.floor((read('glowIntensity') - 0.6) * 300) < 1)
        return 'Raise Glow Intensity to 0.65 or higher.';
      break;
  }
}

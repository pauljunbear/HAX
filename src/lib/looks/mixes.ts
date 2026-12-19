import type { Look, LookLayer } from './looks';
type Settings = Record<string, number>;
function layer(effectId: string, settings: Settings = {}, opacity = 1): LookLayer {
  return { effectId, settings, opacity };
}

function mix(name: string, blurb: string, ...layers: LookLayer[]): Look {
  return {
    id: 'mix-' + name.toLowerCase().replaceAll(' ', '-'),
    name,
    blurb,
    layers,
    tags: ['mix', ...layers.map(l => l.effectId)],
  };
}

export const MIXES: Look[] = [
  mix(
    'Signal red',
    'A hard cut between vermilion and midnight blue, printed on warm paper.',
    layer('clarity', { amount: 42 }),
    layer('cutout', { levels: 5, edgeStrength: 0.3, soften: 0.3 }),
    layer('gradientMap', {
      shadowColor: 0x121d31,
      midColor: 0xfa2e10,
      highlightColor: 0xffefd0,
      midpoint: 0.46,
    }),
    layer('unifiedPattern', { pattern: 0, size: 5, angle: 35 }, 0.09)
  ),
  mix(
    'Cold front',
    'A blue print with hard shadows and mist around the highlights.',
    layer('contrast', { value: 23 }),
    layer('gradientMap', {
      shadowColor: 0x0c1028,
      midColor: 0x2252c5,
      highlightColor: 0xe9f8ff,
      midpoint: 0.37,
    }),
    layer('proMist', { strength: 58, size: 34 }),
    layer('noise', { value: 0.08 }, 0.4)
  ),
  mix(
    'Closing time',
    'A darkroom print with a bright center and a rough charcoal edge.',
    layer('unifiedFilm', { preset: 27, grain: 165, seed: 625 }),
    layer('clarity', { amount: 65, radius: 50 }),
    layer('vignette', { amount: 0.69, falloff: 0.65 })
  ),
  mix(
    'Carbon copy',
    'Ink lines over a double exposure, with a slight horizontal slip.',
    layer('unifiedSketch', { style: 2, lineWeight: 2, density: 75 }),
    layer('doubleExposure', { offsetX: 0.05, offsetY: 0, opacity: 0.6, blendMode: 1 }),
    layer('gradientMap', { shadowColor: 0x102830, midColor: 0x73887f, highlightColor: 0xf9ecd3 })
  ),
  mix(
    'Rush hour',
    'A second frame drifts across the first. A soft red fringe follows the motion.',
    layer('unifiedFilm', { preset: 16, halation: 150, seed: 64 }),
    layer('temporalEcho', { echoes: 4, offset: 17, decay: 0.8 }, 0.72),
    layer('unifiedGlitch', { preset: 0, intensity: 0.85, amount: 10 }, 0.42)
  ),
  mix(
    'Butter yellow',
    'Screen dots in black ink with a yellow ground.',
    layer('contrast', { value: 18 }),
    layer('unifiedPattern', { pattern: 0, size: 10, density: 70, angle: 25 }, 0.85),
    layer('gradientMap', { shadowColor: 0x141210, midColor: 0xff9e16, highlightColor: 0xffed69 })
  ),
  mix(
    'Sidewalk chalk',
    'Powdery pinks and mint greens with a crisp edge.',
    layer('hue', { value: 138 }),
    layer('watercolor', { intensity: 0.9, edges: 0.45, texture: 0.35 }),
    layer('splitTone', { shadowHue: 334, shadowSat: 54, highlightHue: 168, highlightSat: 46 })
  ),
  mix(
    'Green glass',
    'The palette of a green bottle, broken into uneven panes.',
    layer('stainedGlass', { cellSize: 20, borderThickness: 1, borderDarkness: 0.55, seed: 73 }),
    layer('gradientMap', { shadowColor: 0x0d1820, midColor: 0x007550, highlightColor: 0xe1ff91 }),
    layer('proMist', { strength: 22 })
  ),
  mix(
    'Night bus',
    'An electric pink center tone with the highlights held in pale cyan.',
    layer('advancedDithering', { algorithm: 2, patternScale: 3, palette: 1 }, 0.5),
    layer('gradientMap', { shadowColor: 0x151238, midColor: 0xee389f, highlightColor: 0x73f7e3 }),
    layer('unifiedGlow', { preset: 2, intensity: 60, radius: 14 }, 0.33)
  ),
  mix(
    'Low sun',
    'A warm negative with a lighter edge and a soft roll into amber.',
    layer('unifiedFilm', { preset: 4, strength: 85, seed: 73 }),
    layer('splitTone', { shadowHue: 25, shadowSat: 25, highlightHue: 45, highlightSat: 41 }),
    layer('unifiedGlow', { preset: 4, intensity: 40, radius: 31 }, 0.6)
  ),
  mix(
    'Misprint',
    'A risograph with displaced plates and an ink bloom.',
    layer('unifiedPrint', { preset: 0, colorCount: 3, registration: 7, dotSize: 5, seed: 73 }),
    layer('inkBleed', { amount: 3, intensity: 0.45 }),
    layer('contrast', { value: 15 })
  ),

  mix(
    'Shadow ink',
    'Blue rises through the darkest parts of the street while the light stays warm.',
    layer('unifiedFilm', { preset: 2, strength: 74, seed: 407 }),
    {
      ...layer(
        'gradientMap',
        { shadowColor: 0x002ece, midColor: 0x005ee0, highlightColor: 0xd2d0df },
        0.82
      ),
      blend: 'screen',
      tone: 'shadows',
    },
    {
      ...layer('unifiedPattern', { pattern: 0, size: 7, angle: 30 }, 0.4),
      blend: 'multiply',
      tone: 'midtones',
    }
  ),
  mix(
    'Sun print',
    'A strip of orange light on the brightest surfaces. The darker edges keep their detail.',
    layer('unifiedMono', { tone: 0 }),
    {
      ...layer(
        'gradientMap',
        { shadowColor: 0x271f32, midColor: 0xff6842, highlightColor: 0xffbd34 },
        0.96
      ),
      blend: 'multiply',
      tone: 'highlights',
    },
    { ...layer('proMist', { strength: 50 }, 0.4), blend: 'screen', tone: 'midtones' }
  ),
  mix(
    'Blue hour',
    'A cool double image in the midtones with the black point held.',
    layer('contrast', { value: 14 }),
    {
      ...layer('temporalEcho', { echoes: 3, offset: 18, decay: 0.64 }, 0.55),
      blend: 'difference',
      tone: 'midtones',
    },
    {
      ...layer(
        'gradientMap',
        { shadowColor: 0x101738, midColor: 0x008df7, highlightColor: 0xa8fffa },
        0.95
      ),
      blend: 'soft-light',
    },
    {
      ...layer('unifiedGlow', { preset: 0, intensity: 65, radius: 25 }, 0.34),
      blend: 'lighten',
      tone: 'highlights',
    }
  ),
  mix(
    'Zine riso',
    'Fluorescent pink and federal blue soy drums with crisp halftone rosettes and paper tooth.',
    layer('clarity', { amount: 34 }),
    layer('risoPrint', {
      palette: 0,
      screen: 0,
      dotSize: 5,
      misregistration: 34,
      paperGrain: 34,
      contrast: 1.2,
      seed: 19,
    })
  ),
  mix(
    'Photo dither',
    'Adaptive eight-color palette extracted straight from the photo through crisp blue-noise dither.',
    layer('contrast', { value: 16 }),
    layer('advancedDithering', {
      algorithm: 6,
      palette: 7,
      pixelSize: 2,
      patternScale: 1,
      contrast: 1.15,
    })
  ),
  mix(
    'Typewriter',
    'High-contrast editorial glyph portrait colored directly from the photograph.',
    layer('clarity', { amount: 28 }),
    layer('asciiArt', {
      scale: 2,
      charset: 1,
      colorMode: 3,
      contrast: 1.25,
      edgeBoost: 24,
    })
  ),
  mix(
    'Pixel melt',
    'Edge-protected vertical pixel cascades with subtle chromatic separation.',
    layer('pixelCascade', {
      direction: 0,
      sortBy: 0,
      lowThreshold: 0.34,
      highThreshold: 0.78,
      spanLimit: 24,
      edgeBreak: 42,
      reverse: 1,
    }),
    {
      ...layer('unifiedGlitch', { preset: 0, intensity: 0.55, amount: 7 }, 0.32),
      blend: 'screen',
      tone: 'highlights',
    }
  ),
  mix(
    'Currency print',
    'Flow-bent banknote line engraving over deep archival shadow contrast.',
    layer('clarity', { amount: 40 }),
    layer('engraving', {
      mode: 1,
      palette: 0,
      density: 84,
      angle: 20,
      contrast: 1.3,
      paperGrain: 26,
    })
  ),
];

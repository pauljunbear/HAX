import { FILM_STOCKS } from './effects/filmStocksData';
import { parseRecipe, type Recipe } from './recipe';

export type FilmStock = {
  id: string;
  name: string;
  description: string;
  recipe: Recipe;
};

type Layer = { effectId: string; settings: Record<string, number>; opacity?: number };

export function stock(
  id: string,
  name: string,
  description: string,
  emulsion: string,
  settings: Record<string, number>,
  ...finish: Layer[]
): FilmStock {
  const preset = FILM_STOCKS.findIndex(film => film.name === emulsion);
  if (preset < 0) throw new Error('Unknown film stock ' + emulsion);
  return {
    id,
    name,
    description,
    recipe: parseRecipe({
      version: 1,
      layers: [{ effectId: 'unifiedFilm', settings: { ...settings, preset } }, ...finish],
    }),
  };
}

export const STARTER_STOCKS: FilmStock[] = [
  stock(
    'film-linen',
    'Linen',
    'Soft window light and clean skin tones.',
    'portra160',
    { strength: 85, grain: 75, halation: 60, seed: 160 },
    { effectId: 'proMist', settings: { strength: 36, size: 40, threshold: 64, blackRetention: 80 } }
  ),
  stock(
    'film-willow',
    'Willow',
    'Light jade shadows and airy whites.',
    'pro400h',
    { strength: 100, exposure: 0.25, grain: 75, seed: 411 },
    {
      effectId: 'splitTone',
      settings: { shadowHue: 164, shadowSat: 9, highlightHue: 68, highlightSat: 4 },
    }
  ),
  stock(
    'film-beeswax',
    'Beeswax',
    'Honey highlights and warm, lifted blacks.',
    'gold200',
    { strength: 95, grain: 120, fade: 20, seed: 210 },
    {
      effectId: 'splitTone',
      settings: { shadowHue: 12, shadowSat: 6, highlightHue: 41, highlightSat: 11 },
    }
  ),
  stock(
    'film-breakwater',
    'Breakwater',
    'Cool whites, deep blues and crisp edges.',
    'ektachrome100vs',
    { strength: 75, grain: 65, seed: 114 },
    { effectId: 'clarity', settings: { amount: 14, radius: 9, protectTones: 98 }, opacity: 0.48 },
    { effectId: 'colorBalance', settings: { shadowYB: 13, midYB: 7, highCR: -8 } }
  ),
  stock(
    'film-brick',
    'Brick',
    'Dense reds with a plum tint in the shade.',
    'kodachrome64',
    { strength: 75, grain: 110, seed: 64 },
    {
      effectId: 'dyeTransfer',
      settings: { contrast: 55, density: 68, balance: 20, fade: 10 },
      opacity: 0.48,
    },
    { effectId: 'colorBalance', settings: { shadowCR: 11, shadowMG: -9, shadowYB: 9, midCR: 10 } }
  ),
  stock(
    'film-marquee',
    'Marquee',
    'Blue night shadows and a red halo around lights.',
    'cinestill800t',
    { strength: 95, exposure: -0.25, grain: 80, halation: 135, seed: 817 },
    {
      effectId: 'splitTone',
      settings: { shadowHue: 210, shadowSat: 14, highlightHue: 30, highlightSat: 5 },
    }
  ),
  stock(
    'film-olive',
    'Olive',
    'Muted greens and the dry grain of a faded print.',
    'vision3_250d',
    { strength: 90, grain: 145, fade: 20, seed: 251 },
    { effectId: 'bleachBypass', settings: { strength: 32, contrast: 42, saturation: 55 } },
    {
      effectId: 'splitTone',
      settings: { shadowHue: 80, shadowSat: 8, highlightHue: 39, highlightSat: 7 },
    }
  ),
  stock(
    'film-iris',
    'Iris',
    'Lavender shadows and a soft pink glow.',
    'astia100f',
    { strength: 95, grain: 80, fade: 15, seed: 115 },
    {
      effectId: 'proMist',
      settings: { strength: 42, threshold: 43, size: 54, blackRetention: 52 },
    },
    {
      effectId: 'splitTone',
      settings: { shadowHue: 258, shadowSat: 12, highlightHue: 339, highlightSat: 9 },
    }
  ),
  stock(
    'film-palm',
    'Palm',
    'Sea green shadows against lemon light.',
    'crossProcess',
    { strength: 55, grain: 85, seed: 105 },
    { effectId: 'colorBalance', settings: { shadowCR: -12, midMG: 4, highYB: -8 } }
  ),
  stock(
    'film-newsprint',
    'Newsprint',
    'Hard black and white with bold grain.',
    'trix400',
    { grain: 130, seed: 409 },
    { effectId: 'clarity', settings: { amount: 18, radius: 14, protectTones: 96 }, opacity: 0.48 }
  ),
  stock(
    'film-pewter',
    'Pewter',
    'Fine silver tones on a cool gray scale.',
    'acros100',
    { grain: 90, seed: 101 },
    {
      effectId: 'gradientMap',
      settings: {
        shadowColor: 0x142337,
        midColor: 0x8796a4,
        highlightColor: 0xf2f6ff,
        midpoint: 0.48,
      },
      opacity: 0.65,
    }
  ),
  stock(
    'film-walnut',
    'Walnut',
    'Brown shadows and coarse grain on warm paper.',
    'delta3200',
    { grain: 115, seed: 3200 },
    {
      effectId: 'gradientMap',
      settings: {
        shadowColor: 0x271716,
        midColor: 0x946a49,
        highlightColor: 0xffeed0,
        midpoint: 0.53,
      },
      opacity: 0.63,
    }
  ),
];

export function filmLayer(recipe: Recipe) {
  return recipe.layers.find(
    l => l.effectId === 'unifiedFilm' && l.visible && l.opacity && l.settings.strength
  );
}

export function stockIssue(recipe: Recipe) {
  if (!recipe.mix || !filmLayer(recipe))
    return 'Start with a visible Film layer and raise Mix to save a stock.';
  if (
    recipe.layers.some(
      l => l.animation || l.mask?.motion || l.mask?.subject || l.mask?.strokes.length
    )
  )
    return 'Keep photo-specific shapes, brush strokes and animation in My looks. Remove them to save a reusable stock.';
  return '';
}

export function stockSignature(recipe: Recipe) {
  return JSON.stringify([
    recipe.mix,
    recipe.layers.filter(l => l.visible && l.opacity).map(l => ({ ...l, locked: false })),
  ]);
}

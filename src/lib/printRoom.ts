import { parseRecipe, type Recipe } from './recipe';
import type { BlendMode, Compositing } from './effects/blend';

export const PRINT_EFFECTS = [
  'dyeTransfer',
  'crossScreen',
  'silverPrint',
  'overprint',
  'linocut',
] as const;
type Finish = (typeof PRINT_EFFECTS)[number];
export type PrintOptions = {
  first?: number;
  second?: number;
  finish?: { effectId: Finish; opacity: number; blend: BlendMode };
};

function layer(
  effectId: string,
  settings: Record<string, number>,
  opacity = 1,
  composite: Compositing = {}
) {
  return { effectId, settings, opacity, ...composite };
}

// A normalized control drives several independent ranges, including reversed ranges.
type MapRange = (from: number, to: number) => number;
function dial(value: number): MapRange {
  if (!Number.isFinite(value) || value < 0 || value > 100)
    throw new Error('Print controls run from 0 to 100.');
  return (from, to) => Math.round(from + ((to - from) * value) / 100);
}
type Print = {
  id: string;
  name: string;
  description: string;
  controls: [string, string];
  build: (a: MapRange, b: MapRange) => ReturnType<typeof layer>[];
};

export const PRINTS: Print[] = [
  {
    id: 'flame',
    name: 'Flame red',
    description: 'Vermilion over navy. Slide the two ink plates apart to reveal an edge of color.',
    controls: ['Red ink', 'Plate drift'],
    build: (a, b) => [
      layer('dyeTransfer', { contrast: a(42, 76), balance: 30, density: 80 }),
      layer('overprint', {
        inkColor: 0x101d3c,
        accentColor: 0xff3219,
        paperColor: 0xffeec6,
        separation: a(24, 88),
        registration: b(0, 46),
        grain: b(9, 47),
      }),
    ],
  },
  {
    id: 'petrol',
    name: 'Petrol blue',
    description: 'Deep blue shadows and warm light, with a soft flare around the brightest points.',
    controls: ['Dye density', 'Light scatter'],
    build: (a, b) => [
      layer('crossScreen', {
        angle: 19,
        reach: b(6, 30),
        intensity: b(68, 100),
        threshold: b(100, 74),
        warmth: 45,
      }),
      layer('dyeTransfer', {
        contrast: a(40, 94),
        density: a(76, 100),
        balance: a(-56, -100),
        exposure: -0.42,
        fade: a(22, 2),
      }),
    ],
  },
  {
    id: 'citron',
    name: 'Citron',
    description: 'Dark green cuts follow the grain of the photograph on yellow stock.',
    controls: ['Line weight', 'Bend'],
    build: (a, b) => [
      layer('toneCurve', { amount: a(-25, 48) / 100 }),
      layer('linocut', {
        inkColor: 0x092b2c,
        paperColor: 0xefff67,
        density: a(114, 40),
        angle: b(-35, 12),
        flow: b(45, 100),
        carving: a(62, 34),
      }),
    ],
  },
  {
    id: 'violet',
    name: 'Violet wash',
    description: 'A violet plate fills the middle tones. A faint cut texture stays in the shadows.',
    controls: ['Purple ink', 'Impression'],
    build: (a, b) => [
      layer('overprint', {
        inkColor: 0x15214e,
        accentColor: 0xac61f4,
        paperColor: 0xffe7db,
        separation: a(43, 95),
        registration: b(2, 36),
        grain: b(5, 54),
      }),
      layer(
        'linocut',
        {
          inkColor: 0x211441,
          paperColor: 0xffede8,
          angle: -34,
          density: 125,
          flow: 65,
          carving: 59,
        },
        b(8, 49) / 100,
        { blend: 'multiply', tone: 'shadows' }
      ),
    ],
  },
  {
    id: 'selenium',
    name: 'Selenium',
    description:
      'Silver edges and reversed highlights. The dark areas keep their photographic detail.',
    controls: ['Flash point', 'Toning'],
    build: (a, b) => [
      layer('silverPrint', {
        pivot: a(26, 78),
        reversal: 98,
        edge: a(88, 46),
        tint: b(-96, 76),
        color: 4,
      }),
      layer('toneCurve', { amount: b(58, 22) / 100 }),
      layer('noise', { value: 0.055, seed: 381 }, 0.35),
    ],
  },
  {
    id: 'cherry',
    name: 'Cherry glass',
    description: 'Crimson shadows, pink highlights and points of warm reflected light.',
    controls: ['Rose tint', 'Glare'],
    build: (a, b) => [
      layer(
        'gradientMap',
        {
          shadowColor: 0x22122e,
          midColor: 0xe64650,
          highlightColor: 0xffe4ac,
          midpoint: a(61, 38) / 100,
        },
        a(37, 100) / 100
      ),
      layer('crossScreen', {
        threshold: b(78, 49),
        reach: b(6, 23),
        intensity: b(24, 100),
        angle: 42,
        warmth: 32,
      }),
    ],
  },
  {
    id: 'marine',
    name: 'Cobalt',
    description: 'A cool blue wash sits over a fine, pale relief print.',
    controls: ['Blue wash', 'Engraving'],
    build: (a, b) => [
      layer(
        'linocut',
        { inkColor: 0x001a58, paperColor: 0xeff5ff, density: b(159, 80), flow: 85, carving: 58 },
        b(19, 82) / 100
      ),
      layer(
        'gradientMap',
        {
          shadowColor: 0x040c32,
          midColor: 0x104ffe,
          highlightColor: 0xf7f6e1,
          midpoint: a(32, 61) / 100,
        },
        a(63, 100) / 100
      ),
    ],
  },
  {
    id: 'apricot',
    name: 'Apricot',
    description:
      'A lifted black point and warm paper soften contrast. Only the lights catch the haze.',
    controls: ['Paper warmth', 'Haze'],
    build: (a, b) => [
      layer('dyeTransfer', { contrast: 52, density: 54, fade: b(18, 56), balance: a(30, 94) }),
      layer(
        'gradientMap',
        { shadowColor: 0x332136, midColor: 0xfc9147, highlightColor: 0xfff1ca },
        a(15, 74) / 100,
        { blend: 'soft-light' }
      ),
      layer('proMist', { strength: b(20, 93), size: 53 }, 1, { tone: 'highlights' }),
    ],
  },
];

export const SINGLES: Print[] = [
  {
    id: 'dyeTransfer',
    name: 'Dye Transfer',
    description: 'Vary the three dye curves and shift the balance between warm and cool.',
    controls: ['Contrast', 'Balance'],
    build: (a, b) => [layer('dyeTransfer', { contrast: a(10, 100), balance: b(-10, 100) })],
  },
  {
    id: 'crossScreen',
    name: 'Cross Screen',
    description: 'Pull star-shaped rays out of bright reflections.',
    controls: ['Reach', 'Intensity'],
    build: (a, b) => [layer('crossScreen', { reach: a(1, 23), intensity: b(30, 100) })],
  },
  {
    id: 'silverPrint',
    name: 'Silver Reversal',
    description: 'Turn highlights back toward black around a chosen tone.',
    controls: ['Flash point', 'Reversal'],
    build: (a, b) => [layer('silverPrint', { pivot: a(26, 90), reversal: b(80, 100) })],
  },
  {
    id: 'overprint',
    name: 'Overprint',
    description: 'Lay a colored plate over a dark key plate on warm stock.',
    controls: ['Separation', 'Registration'],
    build: (a, b) => [layer('overprint', { separation: a(10, 100), registration: b(-36, 64) })],
  },
  {
    id: 'linocut',
    name: 'Linocut',
    description: 'Carve closely spaced lines along local edges and contours.',
    controls: ['Density', 'Carving'],
    build: (a, b) => [layer('linocut', { density: a(32, 160), carving: b(0, 100) })],
  },
];

export const PRINT_CATALOG = [...PRINTS, ...SINGLES];

export function printRecipe(
  id: string,
  { first = 50, second = 50, finish }: PrintOptions = {},
  base?: Recipe
) {
  const print = PRINT_CATALOG.find(item => item.id === id);
  if (!print) throw new Error('Unknown print.');
  if (base?.mix === 0) throw new Error('Raise Mix above zero or start with the original.');
  const added = print.build(dial(first), dial(second));
  if (finish) {
    if (!PRINT_EFFECTS.includes(finish.effectId)) throw new Error('Unknown finishing effect.');
    added.push(layer(finish.effectId, {}, finish.opacity, { blend: finish.blend }));
  }
  return parseRecipe({
    version: 1,
    mix: base?.mix ?? 1,
    layers: [...(base?.layers ?? []), ...added],
  });
}

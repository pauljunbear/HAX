// Pure metadata tables for preset labels and UI swatches.
// Zero runtime pixel engine imports; parity-verified in registryParity.test.ts.

export type PaletteRgb = readonly [number, number, number];

export const ASCII_CHARSET_NAMES: string[] = [
  'Classic',
  'Dense Type',
  'Blocks',
  'Swiss Dots',
  'Technical',
];
export const ASCII_COLOR_NAMES: string[] = [
  'Ink on Paper',
  'Inverted',
  'Photo Dark',
  'Photo Light',
  'Phosphor',
  'Amber',
];

export const DITHER_ALGORITHM_NAMES: string[] = [
  'Floyd-Steinberg',
  'Atkinson',
  'Ordered',
  'Stucki',
  'Sierra',
  'Gradient noise',
  'Blue noise',
  'Serpentine FS',
];
export const DITHER_PALETTE_NAMES: string[] = [
  'B&W',
  '4-color',
  '8-color',
  '16-color',
  'Game Boy',
  'CGA',
  'Photo 4',
  'Photo 8',
  'Riso Ink',
  'Warm Paper',
  'Thermal',
  'Cyber Ink',
];
export const DITHER_FIXED_PALETTES: Record<number, readonly PaletteRgb[]> = {
  '0': [
    [0, 0, 0],
    [255, 255, 255],
  ],
  '1': [
    [0, 0, 0],
    [168, 0, 32],
    [168, 228, 252],
    [252, 252, 252],
  ],
  '2': [
    [0, 0, 0],
    [0, 0, 255],
    [0, 255, 0],
    [0, 255, 255],
    [255, 0, 0],
    [255, 0, 255],
    [255, 255, 0],
    [255, 255, 255],
  ],
  '3': [
    [0, 0, 0],
    [0, 0, 170],
    [0, 170, 0],
    [0, 170, 170],
    [170, 0, 0],
    [170, 0, 170],
    [170, 85, 0],
    [170, 170, 170],
    [85, 85, 85],
    [85, 85, 255],
    [85, 255, 85],
    [85, 255, 255],
    [255, 85, 85],
    [255, 85, 255],
    [255, 255, 85],
    [255, 255, 255],
  ],
  '4': [
    [15, 56, 15],
    [48, 98, 48],
    [139, 172, 15],
    [155, 188, 15],
  ],
  '5': [
    [0, 0, 0],
    [85, 255, 255],
    [255, 85, 255],
    [255, 255, 255],
  ],
  '8': [
    [21, 22, 26],
    [22, 51, 107],
    [242, 59, 46],
    [247, 241, 225],
  ],
  '9': [
    [23, 20, 18],
    [92, 67, 50],
    [199, 158, 116],
    [246, 238, 220],
  ],
  '10': [
    [16, 21, 28],
    [43, 108, 176],
    [143, 227, 245],
    [244, 247, 250],
  ],
  '11': [
    [11, 11, 20],
    [255, 42, 133],
    [0, 229, 255],
    [255, 243, 107],
    [248, 250, 252],
  ],
};

export const ENGRAVING_MODE_NAMES: string[] = [
  'Mezzotint Stipple',
  'Currency Lines',
  'Crosshatch Etch',
];
export const ENGRAVING_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'Banknote', ink: [19, 32, 27], paper: [244, 239, 227] },
  { name: 'Proof Black', ink: [20, 20, 20], paper: [250, 248, 243] },
  { name: 'Blueprint', ink: [20, 58, 110], paper: [242, 247, 251] },
  { name: 'Sanguine', ink: [142, 41, 31], paper: [247, 238, 219] },
];

export const PIXEL_SORT_DIRECTION_NAMES: string[] = ['Down', 'Up', 'Right', 'Diagonal'];
export const PIXEL_SORT_KEY_NAMES: string[] = ['Luminance', 'Color Hue', 'Chroma', 'Warmth'];
export const PIXEL_SORT_ORDER_NAMES: string[] = ['Dark to Light', 'Light to Dark'];

export const RISO_SCREEN_NAMES: string[] = ['Halftone Dots', 'Grainy Stipple', 'Line Screen'];
export const RISO_PALETTES: readonly {
  readonly name: string;
  readonly inks: readonly PaletteRgb[];
}[] = [
  {
    name: 'Pink & Blue',
    inks: [
      [0, 114, 188],
      [255, 72, 176],
    ],
  },
  {
    name: 'Red & Black',
    inks: [
      [30, 30, 34],
      [241, 64, 62],
    ],
  },
  {
    name: 'Teal & Orange',
    inks: [
      [0, 131, 138],
      [255, 108, 47],
    ],
  },
  {
    name: 'Blue & Gold',
    inks: [
      [35, 91, 168],
      [255, 181, 17],
    ],
  },
  {
    name: '3-Color CMY',
    inks: [
      [0, 120, 191],
      [255, 72, 176],
      [255, 209, 0],
    ],
  },
  {
    name: 'Matcha & Berry',
    inks: [
      [48, 126, 62],
      [158, 34, 72],
    ],
  },
];

export const TURING_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly accent?: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'Obsidian Gold', ink: [20, 22, 26], accent: [214, 152, 34], paper: [244, 238, 224] },
  { name: 'Prussian Vermilion', ink: [18, 48, 108], accent: [208, 48, 34], paper: [242, 238, 226] },
  { name: 'Teal Fluo Pink', ink: [12, 82, 92], accent: [236, 48, 128], paper: [246, 241, 232] },
  { name: 'Forest Ochre', ink: [22, 72, 48], accent: [206, 134, 28], paper: [243, 233, 206] },
  { name: 'Ultraviolet Cyan', ink: [64, 22, 138], accent: [18, 184, 212], paper: [244, 238, 250] },
  { name: 'Photo Ink', ink: [24, 24, 28], accent: [120, 120, 128], paper: [246, 242, 232] },
];

export const PLOTTER_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'Technical Ink', ink: [18, 22, 28], paper: [248, 246, 240] },
  { name: 'Architect Blue', ink: [236, 244, 255], paper: [18, 56, 112] },
  { name: 'Sepia Quill', ink: [64, 38, 22], paper: [245, 236, 214] },
  { name: 'Chalk on Slate', ink: [236, 236, 232], paper: [28, 32, 36] },
  { name: 'Photo Strokes', ink: [26, 26, 30], paper: [247, 243, 234] },
];

export const STIPPLE_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'India Ink', ink: [18, 18, 22], paper: [248, 244, 234] },
  { name: 'Newspaper Rag', ink: [34, 32, 28], paper: [236, 228, 208] },
  { name: 'Indigo Print', ink: [22, 42, 108], paper: [244, 244, 240] },
  { name: 'Silver on Black', ink: [236, 238, 244], paper: [16, 18, 22] },
  { name: 'Photo Dots', ink: [24, 24, 28], paper: [248, 245, 238] },
];

export const KINETIC_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'Swiss Black', ink: [18, 18, 20], paper: [246, 242, 232] },
  { name: 'Poster Red', ink: [214, 36, 28], paper: [248, 242, 224] },
  { name: 'Blueprint', ink: [240, 246, 255], paper: [16, 56, 128] },
  { name: 'Terminal Green', ink: [72, 255, 128], paper: [10, 18, 14] },
  { name: 'Photo Dark', ink: [240, 238, 232], paper: [14, 14, 18] },
  { name: 'Photo Light', ink: [22, 22, 26], paper: [248, 246, 240] },
];

export const THREAD_PALETTES: readonly {
  readonly name: string;
  readonly ink: PaletteRgb;
  readonly accent?: PaletteRgb;
  readonly paper: PaletteRgb;
}[] = [
  { name: 'Charcoal Vermilion', ink: [20, 20, 24], accent: [208, 52, 34], paper: [244, 238, 224] },
  { name: 'Cobalt Amber', ink: [18, 52, 148], accent: [228, 138, 24], paper: [246, 244, 236] },
  { name: 'Crimson Indigo', ink: [176, 24, 38], accent: [34, 42, 118], paper: [247, 241, 228] },
  { name: 'Silver Cyan Noir', ink: [228, 234, 244], accent: [24, 198, 228], paper: [12, 14, 20] },
  { name: 'Gold Magenta Noir', ink: [236, 190, 72], accent: [228, 56, 152], paper: [16, 12, 18] },
];

export const THIN_FILM_SWATCHES: Record<number, readonly string[]> = {
  '0': ['#1a1033', '#22b8cf', '#f7b731'],
  '1': ['#4b5563', '#6366f1', '#d6b47c'],
  '2': ['#f7e8e3', '#cfeae4', '#dfd7f2'],
  '3': ['#d4a13e', '#d63384', '#1aa7b8'],
  '4': ['#0f172a', '#e11d74', '#06b6d4'],
};
export const BLIND_DEBOSS_SWATCHES: Record<number, readonly string[]> = {
  '0': ['#f3ede2', '#c8bba7', '#7b6d5d'],
  '1': ['#fce08b', '#c6932e', '#4f350d'],
  '2': ['#eef1f6', '#a4acb8', '#434a54'],
  '3': ['#f5f1e8', '#d5cdc0', '#8d867b'],
  '4': ['#ebe4d6', '#334155', '#172030'],
};
export const ALT_DARKROOM_SWATCHES: Record<number, readonly string[]> = {
  '0': ['#0c2d5c', '#1a6c94', '#f5f0e5'],
  '1': ['#141619', '#c8cdd4', '#ece8df'],
  '2': ['#162248', '#984226', '#d4a242'],
  '3': ['#221e1b', '#584c42', '#f2ecdf'],
  '4': ['#241c15', '#8b775f', '#e4d9c2'],
};

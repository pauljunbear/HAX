import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { getPaperFiberTile, sampleFiberTile, type RGB } from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

export interface KineticPalette {
  name: string;
  ink: RGB;
  paper: RGB;
  accent?: RGB;
  photoColor?: boolean;
}

export const KINETIC_MODE_NAMES = [
  'Directional Type',
  'Connected Truchet',
  'Bauhaus Grid',
  'Swiss Signal',
  'Braille Matrix',
] as const;

export const KINETIC_PALETTES: readonly KineticPalette[] = [
  { name: 'Swiss Black', ink: [18, 18, 20], paper: [246, 242, 232], accent: [220, 44, 34] },
  { name: 'Poster Red', ink: [214, 36, 28], paper: [248, 242, 224], accent: [24, 24, 28] },
  { name: 'Blueprint', ink: [240, 246, 255], paper: [16, 56, 128], accent: [124, 198, 255] },
  { name: 'Terminal Green', ink: [72, 255, 128], paper: [10, 18, 14], accent: [20, 148, 72] },
  {
    name: 'Photo Dark',
    ink: [240, 238, 232],
    paper: [14, 14, 18],
    accent: [180, 180, 186],
    photoColor: true,
  },
  {
    name: 'Photo Light',
    ink: [22, 22, 26],
    paper: [248, 246, 240],
    accent: [100, 100, 108],
    photoColor: true,
  },
];

export const KINETIC_TYPE_EFFECT: EffectConfig = {
  label: 'Kinetic Type',
  category: 'Special FX',
  settings: [
    {
      id: 'mode',
      label:
        'Mode (0=Directional Type, 1=Connected Truchet, 2=Bauhaus Grid, 3=Swiss Signal, 4=Braille Matrix)',
      min: 0,
      max: KINETIC_MODE_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Orientation-aware geometric glyph system driven by image flow and tone',
    },
    {
      id: 'palette',
      label:
        'Palette (0=Swiss Black, 1=Poster Red, 2=Blueprint, 3=Terminal Green, 4=Photo Dark, 5=Photo Light)',
      min: 0,
      max: KINETIC_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Swiss poster ink and ground color pairing',
    },
    {
      id: 'cellSize',
      label: 'Cell Size',
      min: 8,
      max: 36,
      defaultValue: 14,
      step: 1,
      description: 'Grid module size in pixels',
    },
    {
      id: 'stroke',
      label: 'Stroke Weight',
      min: 15,
      max: 95,
      defaultValue: 52,
      step: 1,
      description: 'Relative thickness and boldness of geometric primitives',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0.6,
      max: 2.2,
      defaultValue: 1.2,
      step: 0.05,
      description: 'Tonal contrast mapping photo luminance to glyph density',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed controlling subtle geometric accent variation',
    },
  ],
};

export interface KineticTypeSettings {
  mode?: number;
  palette?: number;
  cellSize?: number;
  stroke?: number;
  contrast?: number;
  seed?: number;
}

type StrokePoly = readonly (readonly [number, number])[];
type StrokeGlyph = readonly StrokePoly[];

// Single-stroke Hershey-style vector polyline font in normalized [0..1] x [0..1] coordinates.
// Keeps glyphs legible and AxiDraw pen-plotter ready with minimal pen lifts.
const STROKE_FONT: Record<string, StrokeGlyph> = {
  ' ': [],
  A: [
    [
      [0.18, 0.86],
      [0.5, 0.14],
      [0.82, 0.86],
    ],
    [
      [0.29, 0.62],
      [0.71, 0.62],
    ],
  ],
  B: [
    [
      [0.24, 0.86],
      [0.24, 0.14],
      [0.64, 0.14],
      [0.78, 0.26],
      [0.78, 0.39],
      [0.64, 0.49],
      [0.24, 0.49],
    ],
    [
      [0.64, 0.49],
      [0.8, 0.61],
      [0.8, 0.74],
      [0.64, 0.86],
      [0.24, 0.86],
    ],
  ],
  C: [
    [
      [0.8, 0.28],
      [0.64, 0.14],
      [0.36, 0.14],
      [0.2, 0.3],
      [0.2, 0.7],
      [0.36, 0.86],
      [0.64, 0.86],
      [0.8, 0.72],
    ],
  ],
  D: [
    [
      [0.24, 0.14],
      [0.24, 0.86],
      [0.58, 0.86],
      [0.78, 0.7],
      [0.78, 0.3],
      [0.58, 0.14],
      [0.24, 0.14],
    ],
  ],
  E: [
    [
      [0.78, 0.14],
      [0.24, 0.14],
      [0.24, 0.86],
      [0.78, 0.86],
    ],
    [
      [0.24, 0.49],
      [0.68, 0.49],
    ],
  ],
  F: [
    [
      [0.78, 0.14],
      [0.24, 0.14],
      [0.24, 0.86],
    ],
    [
      [0.24, 0.49],
      [0.66, 0.49],
    ],
  ],
  G: [
    [
      [0.8, 0.28],
      [0.64, 0.14],
      [0.36, 0.14],
      [0.2, 0.3],
      [0.2, 0.7],
      [0.36, 0.86],
      [0.66, 0.86],
      [0.8, 0.72],
      [0.8, 0.52],
      [0.52, 0.52],
    ],
  ],
  H: [
    [
      [0.22, 0.14],
      [0.22, 0.86],
    ],
    [
      [0.78, 0.14],
      [0.78, 0.86],
    ],
    [
      [0.22, 0.5],
      [0.78, 0.5],
    ],
  ],
  I: [
    [
      [0.3, 0.14],
      [0.7, 0.14],
    ],
    [
      [0.5, 0.14],
      [0.5, 0.86],
    ],
    [
      [0.3, 0.86],
      [0.7, 0.86],
    ],
  ],
  J: [
    [
      [0.72, 0.14],
      [0.72, 0.72],
      [0.58, 0.86],
      [0.34, 0.86],
      [0.2, 0.72],
    ],
  ],
  K: [
    [
      [0.24, 0.14],
      [0.24, 0.86],
    ],
    [
      [0.78, 0.14],
      [0.24, 0.54],
      [0.78, 0.86],
    ],
  ],
  L: [
    [
      [0.26, 0.14],
      [0.26, 0.86],
      [0.78, 0.86],
    ],
  ],
  M: [
    [
      [0.18, 0.86],
      [0.18, 0.14],
      [0.5, 0.56],
      [0.82, 0.14],
      [0.82, 0.86],
    ],
  ],
  N: [
    [
      [0.22, 0.86],
      [0.22, 0.14],
      [0.78, 0.86],
      [0.78, 0.14],
    ],
  ],
  O: [
    [
      [0.36, 0.14],
      [0.64, 0.14],
      [0.8, 0.3],
      [0.8, 0.7],
      [0.64, 0.86],
      [0.36, 0.86],
      [0.2, 0.7],
      [0.2, 0.3],
      [0.36, 0.14],
    ],
  ],
  P: [
    [
      [0.24, 0.86],
      [0.24, 0.14],
      [0.64, 0.14],
      [0.78, 0.27],
      [0.78, 0.41],
      [0.64, 0.54],
      [0.24, 0.54],
    ],
  ],
  Q: [
    [
      [0.36, 0.14],
      [0.64, 0.14],
      [0.8, 0.3],
      [0.8, 0.7],
      [0.64, 0.86],
      [0.36, 0.86],
      [0.2, 0.7],
      [0.2, 0.3],
      [0.36, 0.14],
    ],
    [
      [0.56, 0.66],
      [0.84, 0.9],
    ],
  ],
  R: [
    [
      [0.24, 0.86],
      [0.24, 0.14],
      [0.64, 0.14],
      [0.78, 0.26],
      [0.78, 0.4],
      [0.64, 0.52],
      [0.24, 0.52],
    ],
    [
      [0.5, 0.52],
      [0.78, 0.86],
    ],
  ],
  S: [
    [
      [0.78, 0.26],
      [0.62, 0.14],
      [0.34, 0.14],
      [0.2, 0.26],
      [0.2, 0.39],
      [0.34, 0.49],
      [0.66, 0.52],
      [0.8, 0.63],
      [0.8, 0.74],
      [0.66, 0.86],
      [0.34, 0.86],
      [0.2, 0.74],
    ],
  ],
  T: [
    [
      [0.18, 0.14],
      [0.82, 0.14],
    ],
    [
      [0.5, 0.14],
      [0.5, 0.86],
    ],
  ],
  U: [
    [
      [0.22, 0.14],
      [0.22, 0.7],
      [0.36, 0.86],
      [0.64, 0.86],
      [0.78, 0.7],
      [0.78, 0.14],
    ],
  ],
  V: [
    [
      [0.18, 0.14],
      [0.5, 0.86],
      [0.82, 0.14],
    ],
  ],
  W: [
    [
      [0.14, 0.14],
      [0.3, 0.86],
      [0.5, 0.46],
      [0.7, 0.86],
      [0.86, 0.14],
    ],
  ],
  X: [
    [
      [0.2, 0.14],
      [0.8, 0.86],
    ],
    [
      [0.8, 0.14],
      [0.2, 0.86],
    ],
  ],
  Y: [
    [
      [0.2, 0.14],
      [0.5, 0.5],
      [0.8, 0.14],
    ],
    [
      [0.5, 0.5],
      [0.5, 0.86],
    ],
  ],
  Z: [
    [
      [0.2, 0.14],
      [0.8, 0.14],
      [0.2, 0.86],
      [0.8, 0.86],
    ],
  ],
  '0': [
    [
      [0.36, 0.14],
      [0.64, 0.14],
      [0.8, 0.3],
      [0.8, 0.7],
      [0.64, 0.86],
      [0.36, 0.86],
      [0.2, 0.7],
      [0.2, 0.3],
      [0.36, 0.14],
    ],
    [
      [0.26, 0.76],
      [0.74, 0.24],
    ],
  ],
  '1': [
    [
      [0.34, 0.28],
      [0.52, 0.14],
      [0.52, 0.86],
    ],
    [
      [0.3, 0.86],
      [0.74, 0.86],
    ],
  ],
  '2': [
    [
      [0.22, 0.28],
      [0.38, 0.14],
      [0.66, 0.14],
      [0.78, 0.28],
      [0.78, 0.42],
      [0.2, 0.86],
      [0.8, 0.86],
    ],
  ],
  '3': [
    [
      [0.22, 0.26],
      [0.38, 0.14],
      [0.66, 0.14],
      [0.78, 0.28],
      [0.78, 0.39],
      [0.62, 0.49],
      [0.44, 0.49],
    ],
    [
      [0.62, 0.49],
      [0.8, 0.6],
      [0.8, 0.74],
      [0.64, 0.86],
      [0.36, 0.86],
      [0.2, 0.74],
    ],
  ],
  '4': [
    [
      [0.66, 0.86],
      [0.66, 0.14],
      [0.18, 0.62],
      [0.82, 0.62],
    ],
  ],
  '5': [
    [
      [0.76, 0.14],
      [0.24, 0.14],
      [0.22, 0.48],
      [0.62, 0.48],
      [0.78, 0.6],
      [0.78, 0.74],
      [0.64, 0.86],
      [0.34, 0.86],
      [0.2, 0.74],
    ],
  ],
  '6': [
    [
      [0.74, 0.22],
      [0.58, 0.14],
      [0.36, 0.14],
      [0.2, 0.32],
      [0.2, 0.72],
      [0.36, 0.86],
      [0.64, 0.86],
      [0.78, 0.72],
      [0.78, 0.58],
      [0.64, 0.48],
      [0.2, 0.48],
    ],
  ],
  '7': [
    [
      [0.2, 0.14],
      [0.8, 0.14],
      [0.38, 0.86],
    ],
  ],
  '8': [
    [
      [0.36, 0.49],
      [0.24, 0.39],
      [0.24, 0.26],
      [0.38, 0.14],
      [0.62, 0.14],
      [0.76, 0.26],
      [0.76, 0.39],
      [0.64, 0.49],
      [0.36, 0.49],
      [0.2, 0.6],
      [0.2, 0.74],
      [0.36, 0.86],
      [0.64, 0.86],
      [0.8, 0.74],
      [0.8, 0.6],
      [0.64, 0.49],
    ],
  ],
  '9': [
    [
      [0.78, 0.48],
      [0.36, 0.48],
      [0.22, 0.38],
      [0.22, 0.24],
      [0.36, 0.14],
      [0.64, 0.14],
      [0.78, 0.28],
      [0.78, 0.68],
      [0.62, 0.86],
      [0.38, 0.86],
      [0.24, 0.78],
    ],
  ],
  '!': [
    [
      [0.5, 0.14],
      [0.5, 0.64],
    ],
    [
      [0.5, 0.8],
      [0.5, 0.86],
    ],
  ],
  '?': [
    [
      [0.24, 0.28],
      [0.38, 0.14],
      [0.64, 0.14],
      [0.78, 0.28],
      [0.78, 0.4],
      [0.5, 0.54],
      [0.5, 0.66],
    ],
    [
      [0.5, 0.8],
      [0.5, 0.86],
    ],
  ],
  '&': [
    [
      [0.82, 0.84],
      [0.26, 0.34],
      [0.26, 0.22],
      [0.4, 0.14],
      [0.58, 0.14],
      [0.66, 0.26],
      [0.6, 0.38],
      [0.22, 0.62],
      [0.22, 0.76],
      [0.38, 0.86],
      [0.6, 0.86],
      [0.78, 0.62],
    ],
  ],
  '*': [
    [
      [0.5, 0.2],
      [0.5, 0.8],
    ],
    [
      [0.24, 0.35],
      [0.76, 0.65],
    ],
    [
      [0.76, 0.35],
      [0.24, 0.65],
    ],
  ],
  '+': [
    [
      [0.5, 0.24],
      [0.5, 0.76],
    ],
    [
      [0.24, 0.5],
      [0.76, 0.5],
    ],
  ],
  '-': [
    [
      [0.24, 0.5],
      [0.76, 0.5],
    ],
  ],
  '/': [
    [
      [0.22, 0.86],
      [0.78, 0.14],
    ],
  ],
  ':': [
    [
      [0.5, 0.34],
      [0.5, 0.38],
    ],
    [
      [0.5, 0.68],
      [0.5, 0.72],
    ],
  ],
  '#': [
    [
      [0.36, 0.18],
      [0.3, 0.82],
    ],
    [
      [0.7, 0.18],
      [0.64, 0.82],
    ],
    [
      [0.18, 0.38],
      [0.82, 0.38],
    ],
    [
      [0.18, 0.62],
      [0.82, 0.62],
    ],
  ],
  '@': [
    [
      [0.62, 0.58],
      [0.56, 0.38],
      [0.4, 0.38],
      [0.34, 0.56],
      [0.44, 0.66],
      [0.62, 0.58],
      [0.74, 0.62],
      [0.82, 0.48],
      [0.8, 0.28],
      [0.64, 0.14],
      [0.36, 0.14],
      [0.18, 0.32],
      [0.18, 0.68],
      [0.36, 0.86],
      [0.68, 0.86],
    ],
  ],
  '.': [
    [
      [0.5, 0.8],
      [0.5, 0.84],
    ],
  ],
};

function sanitizeCustomKineticText(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9 !?&*+\-/:#@.]/g, '')
    .slice(0, 48);
  return cleaned.trim().length > 0 ? cleaned : '';
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

type CellShape =
  | {
      kind: 'bars';
      cx: number;
      cy: number;
      angle: number;
      halfLen: number;
      halfW: number;
      count: number;
      color: RGB;
    }
  | {
      kind: 'truchet';
      x0: number;
      y0: number;
      size: number;
      flip: boolean;
      halfW: number;
      color: RGB;
    }
  | { kind: 'circle'; cx: number; cy: number; r: number; innerR: number; color: RGB }
  | {
      kind: 'wedge';
      cx: number;
      cy: number;
      r: number;
      startAngle: number;
      sweep: number;
      color: RGB;
    }
  | { kind: 'tri'; x0: number; y0: number; size: number; corner: number; color: RGB }
  | {
      kind: 'glyph';
      cx: number;
      cy: number;
      size: number;
      angle: number;
      strokeW: number;
      polylines: StrokeGlyph;
      color: RGB;
    };

interface KineticScene {
  width: number;
  height: number;
  paper: RGB;
  isDarkPaper: boolean;
  shapes: CellShape[];
  customText?: string;
}

function paperIsDark(paper: RGB): boolean {
  return paper[0] * 0.299 + paper[1] * 0.587 + paper[2] * 0.114 < 128;
}

function applyContrast(v: number, contrast: number): number {
  return clamp01((v - 0.5) * contrast + 0.5);
}

function generateKineticScene(
  imageData: KonvaImageData,
  settings: KineticTypeSettings = {},
  customText?: string
): KineticScene {
  const activeText = sanitizeCustomKineticText(customText);
  const { width, height, data } = imageData;
  const mode = Math.max(
    0,
    Math.min(KINETIC_MODE_NAMES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const palIdx = Math.max(
    0,
    Math.min(KINETIC_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
  );
  const cellSize = Math.max(8, Math.min(36, Math.round(finite(settings.cellSize, 14))));
  const strokeNorm = clamp01(finite(settings.stroke, 52) / 100);
  const contrast = Math.max(0.6, Math.min(2.2, finite(settings.contrast, 1.2)));
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const pal = KINETIC_PALETTES[palIdx];
  const isDarkPaper = paperIsDark(pal.paper);
  const accent: RGB = pal.accent ?? pal.ink;
  const atlas = getImageAtlas(imageData);
  const { luma, tensor } = atlas;
  const rng = mulberry32(seed * 4999 + mode * 17911 + 13);

  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const shapes: CellShape[] = [];

  for (let gy = 0; gy < rows; gy++) {
    const y0 = gy * cellSize;
    const y1 = Math.min(height, y0 + cellSize);
    const cy = y0 + cellSize * 0.5;

    for (let gx = 0; gx < cols; gx++) {
      const x0 = gx * cellSize;
      const x1 = Math.min(width, x0 + cellSize);
      const cx = x0 + cellSize * 0.5;

      // Aggregate cell mean luma, photo RGB, and structure tensor orientation
      let sumL = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumTx2 = 0;
      let sumTy2 = 0;
      let sumCoh = 0;
      let n = 0;

      for (let py = y0; py < y1; py++) {
        const row = py * width;
        for (let px = x0; px < x1; px++) {
          const pIdx = row + px;
          const off = pIdx * 4;
          if (data[off + 3] === 0) continue;
          sumL += Math.sqrt(clamp01(luma[pIdx]));
          sumR += data[off];
          sumG += data[off + 1];
          sumB += data[off + 2];
          const tOff = pIdx * 4;
          const tx = tensor[tOff];
          const ty = tensor[tOff + 1];
          const coh = tensor[tOff + 2];
          // Double-angle structure orientation averaging (mod pi)
          sumTx2 += (tx * tx - ty * ty) * (0.2 + coh);
          sumTy2 += 2 * tx * ty * (0.2 + coh);
          sumCoh += coh;
          n++;
        }
      }
      if (n === 0) continue;

      const avgLum = applyContrast(sumL / n, contrast);
      const tone = isDarkPaper ? avgLum : 1 - avgLum;
      const avgCoh = sumCoh / n;
      const angle = 0.5 * Math.atan2(sumTy2, sumTx2);
      const baseColor: RGB = pal.photoColor
        ? [clampByteRound(sumR / n), clampByteRound(sumG / n), clampByteRound(sumB / n)]
        : pal.ink;

      const isAccentHit =
        !pal.photoColor && pal.accent !== undefined && avgCoh > 0.62 && tone > 0.45 && rng() < 0.14;
      const color: RGB = isAccentHit ? accent : baseColor;

      if (activeText) {
        if (tone < 0.14) continue;
        const ch = activeText[(gy * cols + gx) % activeText.length];
        const polylines = STROKE_FONT[ch];
        if (!polylines || polylines.length === 0) continue;
        // Subtle contour-hugging tilt bounded to ±35° so letters remain legible on portraits.
        const wrapped = Math.atan2(Math.sin(angle), Math.cos(angle));
        const tilt = Math.max(-0.61, Math.min(0.61, wrapped * 0.45));
        const tNorm = clamp01((tone - 0.14) / 0.86);
        const strokeW = Math.max(
          0.55,
          cellSize * (0.03 + Math.pow(tNorm, 1.35) * (0.1 + strokeNorm * 0.2))
        );
        shapes.push({
          kind: 'glyph',
          cx,
          cy,
          size: cellSize * (0.62 + tNorm * 0.36),
          angle: tilt,
          strokeW,
          polylines,
          color,
        });
      } else if (mode === 0) {
        // Directional Type: orientation-locked typographic strokes/slashes/crossbars
        if (tone < 0.08) continue;
        const halfLen = cellSize * (0.28 + tone * 0.22);
        const halfW = Math.max(0.55, cellSize * (0.04 + tone * strokeNorm * 0.24));
        const count = tone > 0.78 ? 3 : tone > 0.52 ? 2 : 1;
        shapes.push({ kind: 'bars', cx, cy, angle, halfLen, halfW, count, color });
      } else if (mode === 1) {
        // Connected Truchet: parity coupled to tensor direction for continuous flowing labyrinth
        if (tone < 0.06) continue;
        const flip = Math.sin(2 * angle) + (gx + gy) * 0.001 + (rng() - 0.5) * 0.12 > 0;
        const halfW = Math.max(
          0.65,
          cellSize * (0.06 + Math.pow(tone, 0.95) * (0.14 + strokeNorm * 0.24))
        );
        shapes.push({ kind: 'truchet', x0, y0, size: cellSize, flip, halfW, color });
      } else if (mode === 2) {
        // Bauhaus Grid: bold modernist circles, half-moons, quarter wedges, bullseyes
        if (tone < 0.07) continue;
        const r = cellSize * (0.22 + tone * (0.18 + strokeNorm * 0.12));
        if (tone > 0.8) {
          shapes.push({
            kind: 'circle',
            cx,
            cy,
            r: cellSize * 0.48,
            innerR: cellSize * (0.16 + (1 - strokeNorm) * 0.1),
            color,
          });
        } else if (tone > 0.54) {
          const snappedAngle = Math.round(angle / (Math.PI * 0.5)) * (Math.PI * 0.5);
          shapes.push({
            kind: 'wedge',
            cx,
            cy,
            r: cellSize * 0.48,
            startAngle: snappedAngle,
            sweep: Math.PI,
            color,
          });
          shapes.push({
            kind: 'circle',
            cx,
            cy,
            r: r * 0.38,
            innerR: 0,
            color: isAccentHit ? pal.ink : accent,
          });
        } else if (tone > 0.3) {
          shapes.push({ kind: 'circle', cx, cy, r, innerR: tone < 0.42 ? r * 0.45 : 0, color });
        } else {
          shapes.push({ kind: 'circle', cx, cy, r: r * 0.55, innerR: 0, color });
        }
      } else if (mode === 3) {
        // Swiss Signal: crisp International Typographic Style triangles, rings, diagonal bars
        if (tone < 0.07) continue;
        if (tone > 0.72) {
          const corner = Math.abs(Math.round((angle * 2) / Math.PI) + gx + gy) & 3;
          shapes.push({ kind: 'tri', x0, y0, size: cellSize, corner, color });
          if (tone > 0.88) {
            shapes.push({ kind: 'tri', x0, y0, size: cellSize, corner: (corner + 2) & 3, color });
          }
        } else if (tone > 0.42) {
          const halfW = Math.max(0.75, cellSize * (0.09 + strokeNorm * 0.16));
          shapes.push({
            kind: 'bars',
            cx,
            cy,
            angle: Math.round(angle / (Math.PI * 0.25)) * (Math.PI * 0.25),
            halfLen: cellSize * 0.46,
            halfW,
            count: 1,
            color,
          });
        } else {
          shapes.push({
            kind: 'circle',
            cx,
            cy,
            r: cellSize * (0.14 + tone * 0.32),
            innerR: cellSize * 0.08,
            color,
          });
        }
      } else {
        // Braille Matrix: tactile 2x3 dot matrix sampling sub-cell photo tone
        const dotR = Math.max(0.7, cellSize * (0.095 + strokeNorm * 0.065));
        const colOffsets = [0.3, 0.7];
        const rowOffsets = [0.22, 0.5, 0.78];
        for (let br = 0; br < 3; br++) {
          for (let bc = 0; bc < 2; bc++) {
            const dx = x0 + cellSize * colOffsets[bc];
            const dy = y0 + cellSize * rowOffsets[br];
            const ix = Math.max(0, Math.min(width - 1, Math.round(dx)));
            const iy = Math.max(0, Math.min(height - 1, Math.round(dy)));
            const subL = applyContrast(Math.sqrt(clamp01(luma[iy * width + ix])), contrast);
            const subTone = isDarkPaper ? subL : 1 - subL;
            const threshold = 0.18 + (1 - strokeNorm) * 0.22;
            if (subTone > threshold) {
              const rScaled = dotR * (0.65 + clamp01(subTone) * 0.45);
              shapes.push({ kind: 'circle', cx: dx, cy: dy, r: rScaled, innerR: 0, color });
            }
          }
        }
      }
    }
  }

  return activeText
    ? { width, height, paper: pal.paper, isDarkPaper, shapes, customText: activeText }
    : { width, height, paper: pal.paper, isDarkPaper, shapes };
}

function blendPixel(
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  idx: number,
  cov: number,
  color: RGB
): void {
  if (cov <= 0.002) return;
  const c = cov > 1 ? 1 : cov;
  rBuf[idx] = rBuf[idx] + (color[0] - rBuf[idx]) * c;
  gBuf[idx] = gBuf[idx] + (color[1] - gBuf[idx]) * c;
  bBuf[idx] = bBuf[idx] + (color[2] - bBuf[idx]) * c;
}

function distToSegment(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return Math.hypot(px - x0, py - y0);
  const t = Math.max(0, Math.min(1, ((px - x0) * vx + (py - y0) * vy) / lenSq));
  return Math.hypot(px - (x0 + vx * t), py - (y0 + vy * t));
}

function rasterizeShape(
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  width: number,
  height: number,
  s: CellShape
): void {
  if (s.kind === 'bars') {
    const cosA = Math.cos(s.angle);
    const sinA = Math.sin(s.angle);
    const pad = s.halfLen + s.halfW + 1.5;
    const minX = Math.max(0, Math.floor(s.cx - pad));
    const maxX = Math.min(width - 1, Math.ceil(s.cx + pad));
    const minY = Math.max(0, Math.floor(s.cy - pad));
    const maxY = Math.min(height - 1, Math.ceil(s.cy + pad));
    const spacing = s.halfW * 2.85;

    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      const dy = y - s.cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - s.cx;
        const lx = dx * cosA + dy * sinA;
        const ly = -dx * sinA + dy * cosA;
        const dAlong = Math.abs(lx) - s.halfLen;
        if (dAlong > 0.7) continue;

        let bestDist = Infinity;
        if (s.count === 1) {
          bestDist = Math.max(dAlong, Math.abs(ly) - s.halfW);
        } else if (s.count === 2) {
          const d1 = Math.abs(ly - spacing * 0.5) - s.halfW;
          const d2 = Math.abs(ly + spacing * 0.5) - s.halfW;
          bestDist = Math.max(dAlong, Math.min(d1, d2));
        } else {
          // Bold crossbars for darkest shadows
          const dMain = Math.max(dAlong, Math.abs(ly) - s.halfW);
          const dCross = Math.max(Math.abs(ly) - s.halfLen * 0.9, Math.abs(lx) - s.halfW * 0.9);
          bestDist = Math.min(dMain, dCross);
        }
        if (bestDist < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - bestDist, s.color);
        }
      }
    }
  } else if (s.kind === 'truchet') {
    const minX = Math.max(0, Math.floor(s.x0));
    const maxX = Math.min(width - 1, Math.ceil(s.x0 + s.size));
    const minY = Math.max(0, Math.floor(s.y0));
    const maxY = Math.min(height - 1, Math.ceil(s.y0 + s.size));
    const rArc = s.size * 0.5;
    const c1x = s.x0;
    const c1y = s.flip ? s.y0 + s.size : s.y0;
    const c2x = s.x0 + s.size;
    const c2y = s.flip ? s.y0 : s.y0 + s.size;

    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      for (let x = minX; x <= maxX; x++) {
        const d1 = Math.abs(Math.hypot(x - c1x, y - c1y) - rArc) - s.halfW;
        const d2 = Math.abs(Math.hypot(x - c2x, y - c2y) - rArc) - s.halfW;
        const d = Math.min(d1, d2);
        if (d < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - d, s.color);
        }
      }
    }
  } else if (s.kind === 'circle') {
    const pad = s.r + 1.0;
    const minX = Math.max(0, Math.floor(s.cx - pad));
    const maxX = Math.min(width - 1, Math.ceil(s.cx + pad));
    const minY = Math.max(0, Math.floor(s.cy - pad));
    const maxY = Math.min(height - 1, Math.ceil(s.cy + pad));
    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      const dy = y - s.cy;
      for (let x = minX; x <= maxX; x++) {
        const dist = Math.hypot(x - s.cx, dy);
        const outerD = dist - s.r;
        const d = s.innerR > 0 ? Math.max(outerD, s.innerR - dist) : outerD;
        if (d < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - d, s.color);
        }
      }
    }
  } else if (s.kind === 'wedge') {
    const pad = s.r + 1.0;
    const minX = Math.max(0, Math.floor(s.cx - pad));
    const maxX = Math.min(width - 1, Math.ceil(s.cx + pad));
    const minY = Math.max(0, Math.floor(s.cy - pad));
    const maxY = Math.min(height - 1, Math.ceil(s.cy + pad));
    const nx = Math.cos(s.startAngle + s.sweep * 0.5);
    const ny = Math.sin(s.startAngle + s.sweep * 0.5);
    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      const dy = y - s.cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - s.cx;
        const dRad = Math.hypot(dx, dy) - s.r;
        if (dRad >= 0.65) continue;
        const halfPlane = -(dx * nx + dy * ny);
        const d = Math.max(dRad, halfPlane);
        if (d < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - d, s.color);
        }
      }
    }
  } else if (s.kind === 'tri') {
    const minX = Math.max(0, Math.floor(s.x0));
    const maxX = Math.min(width - 1, Math.ceil(s.x0 + s.size));
    const minY = Math.max(0, Math.floor(s.y0));
    const maxY = Math.min(height - 1, Math.ceil(s.y0 + s.size));
    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      const v = (y - s.y0) / s.size;
      for (let x = minX; x <= maxX; x++) {
        const u = (x - s.x0) / s.size;
        let sd = 1;
        if (s.corner === 0) sd = u + v - 1;
        else if (s.corner === 1) sd = 1 - u + v - 1;
        else if (s.corner === 2) sd = 1 - u + (1 - v) - 1;
        else sd = u + (1 - v) - 1;
        const dPx = sd * s.size * 0.7071;
        if (dPx < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - dPx, s.color);
        }
      }
    }
  } else if (s.kind === 'glyph') {
    const cosA = Math.cos(s.angle);
    const sinA = Math.sin(s.angle);
    const halfW = s.strokeW * 0.5;
    const pad = s.size * 0.72 + halfW + 1.5;
    const minX = Math.max(0, Math.floor(s.cx - pad));
    const maxX = Math.min(width - 1, Math.ceil(s.cx + pad));
    const minY = Math.max(0, Math.floor(s.cy - pad));
    const maxY = Math.min(height - 1, Math.ceil(s.cy + pad));

    const worldPolys: [number, number][][] = s.polylines.map(poly =>
      poly.map(([ux, uy]) => {
        const lx = (ux - 0.5) * s.size;
        const ly = (uy - 0.5) * s.size;
        return [s.cx + lx * cosA - ly * sinA, s.cy + lx * sinA + ly * cosA];
      })
    );

    for (let y = minY; y <= maxY; y++) {
      const row = y * width;
      for (let x = minX; x <= maxX; x++) {
        let best = Infinity;
        for (let p = 0; p < worldPolys.length; p++) {
          const poly = worldPolys[p];
          for (let j = 0; j < poly.length - 1; j++) {
            const d = distToSegment(x, y, poly[j][0], poly[j][1], poly[j + 1][0], poly[j + 1][1]);
            if (d < best) best = d;
          }
        }
        const dEdge = best - halfW;
        if (dEdge < 0.65) {
          blendPixel(rBuf, gBuf, bBuf, row + x, 0.65 - dEdge, s.color);
        }
      }
    }
  }
}

export function createKineticType(
  settings: KineticTypeSettings = {},
  customText?: string
): KonvaFilterFunction {
  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const scene = generateKineticScene(imageData, settings, customText);
    const count = width * height;
    const rBuf = new Float32Array(count).fill(scene.paper[0]);
    const gBuf = new Float32Array(count).fill(scene.paper[1]);
    const bBuf = new Float32Array(count).fill(scene.paper[2]);

    for (let i = 0; i < scene.shapes.length; i++) {
      rasterizeShape(rBuf, gBuf, bBuf, width, height, scene.shapes[i]);
    }

    const fiberTile = getPaperFiberTile();
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const off = idx * 4;
        const alpha = data[off + 3];
        if (alpha === 0) continue;

        const fiber = sampleFiberTile(fiberTile, x, y, 0.9);
        const grain = 1 + fiber * (scene.isDarkPaper ? 0.035 : 0.022);
        data[off] = clampByteRound(rBuf[idx] * grain);
        data[off + 1] = clampByteRound(gBuf[idx] * grain);
        data[off + 2] = clampByteRound(bBuf[idx] * grain);
        data[off + 3] = alpha;
      }
    }
  };
}

function fmt(v: number): string {
  return (Math.round(v * 10) / 10).toString();
}

function rgbStr(c: RGB): string {
  return `rgb(${clampByteRound(c[0])},${clampByteRound(c[1])},${clampByteRound(c[2])})`;
}

export function buildKineticSvg(
  imageData: KonvaImageData,
  settings: KineticTypeSettings = {},
  customText?: string
): string {
  const { width, height, data } = imageData;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>';
  }
  const scene = generateKineticScene(imageData, settings, customText);
  const groupOpen = scene.customText
    ? `<g data-custom-text="${escapeXml(scene.customText)}">`
    : `<g>`;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}">`,
    `<rect width="${scene.width}" height="${scene.height}" fill="${rgbStr(scene.paper)}"/>`,
    groupOpen,
  ];

  for (let i = 0; i < scene.shapes.length; i++) {
    const s = scene.shapes[i];
    const fill = rgbStr(s.color);
    if (s.kind === 'bars') {
      const deg = fmt((s.angle * 180) / Math.PI);
      const spacing = s.halfW * 2.85;
      const w = fmt(s.halfLen * 2);
      const h = fmt(s.halfW * 2);
      if (s.count === 1) {
        parts.push(
          `<rect x="${fmt(s.cx - s.halfLen)}" y="${fmt(s.cy - s.halfW)}" width="${w}" height="${h}" fill="${fill}" transform="rotate(${deg} ${fmt(s.cx)} ${fmt(s.cy)})"/>`
        );
      } else if (s.count === 2) {
        parts.push(
          `<g fill="${fill}" transform="rotate(${deg} ${fmt(s.cx)} ${fmt(s.cy)})"><rect x="${fmt(s.cx - s.halfLen)}" y="${fmt(s.cy - spacing * 0.5 - s.halfW)}" width="${w}" height="${h}"/><rect x="${fmt(s.cx - s.halfLen)}" y="${fmt(s.cy + spacing * 0.5 - s.halfW)}" width="${w}" height="${h}"/></g>`
        );
      } else {
        parts.push(
          `<g fill="${fill}" transform="rotate(${deg} ${fmt(s.cx)} ${fmt(s.cy)})"><rect x="${fmt(s.cx - s.halfLen)}" y="${fmt(s.cy - s.halfW)}" width="${w}" height="${h}"/><rect x="${fmt(s.cx - s.halfW * 0.9)}" y="${fmt(s.cy - s.halfLen * 0.9)}" width="${fmt(s.halfW * 1.8)}" height="${fmt(s.halfLen * 1.8)}"/></g>`
        );
      }
    } else if (s.kind === 'truchet') {
      const r = s.size * 0.5;
      const sw = fmt(s.halfW * 2);
      let d: string;
      if (s.flip) {
        d = `M${fmt(s.x0)} ${fmt(s.y0 + r)} A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(s.x0 + r)} ${fmt(s.y0 + s.size)} M${fmt(s.x0 + r)} ${fmt(s.y0)} A${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(s.x0 + s.size)} ${fmt(s.y0 + r)}`;
      } else {
        d = `M${fmt(s.x0 + r)} ${fmt(s.y0)} A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(s.x0)} ${fmt(s.y0 + r)} M${fmt(s.x0 + s.size)} ${fmt(s.y0 + r)} A${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(s.x0 + r)} ${fmt(s.y0 + s.size)}`;
      }
      parts.push(
        `<path d="${d}" fill="none" stroke="${fill}" stroke-width="${sw}" stroke-linecap="round"/>`
      );
    } else if (s.kind === 'circle') {
      if (s.innerR <= 0) {
        parts.push(`<circle cx="${fmt(s.cx)}" cy="${fmt(s.cy)}" r="${fmt(s.r)}" fill="${fill}"/>`);
      } else {
        const ringR = (s.r + s.innerR) * 0.5;
        const sw = Math.max(0.5, s.r - s.innerR);
        parts.push(
          `<circle cx="${fmt(s.cx)}" cy="${fmt(s.cy)}" r="${fmt(ringR)}" fill="none" stroke="${fill}" stroke-width="${fmt(sw)}"/>`
        );
      }
    } else if (s.kind === 'wedge') {
      const a0 = s.startAngle;
      const a1 = s.startAngle + s.sweep;
      const x0 = s.cx + Math.cos(a0) * s.r;
      const y0 = s.cy + Math.sin(a0) * s.r;
      const x1 = s.cx + Math.cos(a1) * s.r;
      const y1 = s.cy + Math.sin(a1) * s.r;
      parts.push(
        `<path d="M${fmt(x0)} ${fmt(y0)} A${fmt(s.r)} ${fmt(s.r)} 0 0 1 ${fmt(x1)} ${fmt(y1)} Z" fill="${fill}"/>`
      );
    } else if (s.kind === 'tri') {
      const x0 = s.x0;
      const y0 = s.y0;
      const x1 = s.x0 + s.size;
      const y1 = s.y0 + s.size;
      let pts: string;
      if (s.corner === 0) pts = `${fmt(x0)},${fmt(y0)} ${fmt(x1)},${fmt(y0)} ${fmt(x0)},${fmt(y1)}`;
      else if (s.corner === 1)
        pts = `${fmt(x0)},${fmt(y0)} ${fmt(x1)},${fmt(y0)} ${fmt(x1)},${fmt(y1)}`;
      else if (s.corner === 2)
        pts = `${fmt(x1)},${fmt(y0)} ${fmt(x1)},${fmt(y1)} ${fmt(x0)},${fmt(y1)}`;
      else pts = `${fmt(x0)},${fmt(y0)} ${fmt(x1)},${fmt(y1)} ${fmt(x0)},${fmt(y1)}`;
      parts.push(`<polygon points="${pts}" fill="${fill}"/>`);
    } else if (s.kind === 'glyph') {
      const cosA = Math.cos(s.angle);
      const sinA = Math.sin(s.angle);
      const sw = fmt(s.strokeW);
      for (let p = 0; p < s.polylines.length; p++) {
        const poly = s.polylines[p];
        if (poly.length < 2) continue;
        const cmds: string[] = [];
        for (let j = 0; j < poly.length; j++) {
          const lx = (poly[j][0] - 0.5) * s.size;
          const ly = (poly[j][1] - 0.5) * s.size;
          const wx = s.cx + lx * cosA - ly * sinA;
          const wy = s.cy + lx * sinA + ly * cosA;
          cmds.push(`${j === 0 ? 'M' : 'L'}${fmt(wx)} ${fmt(wy)}`);
        }
        parts.push(
          `<path d="${cmds.join(' ')}" fill="none" stroke="${fill}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`
        );
      }
    }
  }

  parts.push(`</g></svg>`);
  return parts.join('');
}

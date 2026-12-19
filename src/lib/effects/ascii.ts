import { clamp01, clampByteRound, finite } from './color-space';
import type { EffectConfig, KonvaFilterFunction } from './types';

type RGB = readonly [number, number, number];

// Crisp 8x8 bitmap glyphs encoded as 8 row bitmasks (MSB = left pixel).
// Typewriter glyphs keep clean 1px right/bottom gutters so characters stay legible in shadows.
const CLASSIC_GLYPHS: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00], // '.'
  [0x00, 0x18, 0x18, 0x00, 0x00, 0x18, 0x18, 0x00], // ':'
  [0x00, 0x00, 0x00, 0x7c, 0x00, 0x00, 0x00, 0x00], // '-'
  [0x00, 0x00, 0x7c, 0x00, 0x7c, 0x00, 0x00, 0x00], // '='
  [0x00, 0x10, 0x10, 0x7c, 0x10, 0x10, 0x00, 0x00], // '+'
  [0x00, 0x54, 0x38, 0x7c, 0x38, 0x54, 0x00, 0x00], // '*'
  [0x24, 0x24, 0x7e, 0x24, 0x7e, 0x24, 0x24, 0x00], // '#'
  [0x62, 0x64, 0x08, 0x10, 0x26, 0x46, 0x00, 0x00], // '%'
  [0x3c, 0x42, 0x5e, 0x56, 0x5e, 0x40, 0x3c, 0x00], // '@'
];

const DENSE_TYPE_GLYPHS: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x10, 0x00], // '.'
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x20], // ','
  [0x00, 0x18, 0x18, 0x00, 0x00, 0x18, 0x18, 0x00], // ':'
  [0x00, 0x00, 0x00, 0x3c, 0x00, 0x00, 0x00, 0x00], // '-'
  [0x00, 0x04, 0x08, 0x10, 0x20, 0x40, 0x00, 0x00], // '/'
  [0x00, 0x00, 0x3c, 0x00, 0x3c, 0x00, 0x00, 0x00], // '='
  [0x00, 0x10, 0x10, 0x7c, 0x10, 0x10, 0x00, 0x00], // '+'
  [0x00, 0x00, 0x38, 0x44, 0x40, 0x44, 0x38, 0x00], // 'c'
  [0x00, 0x00, 0x38, 0x44, 0x44, 0x44, 0x38, 0x00], // 'o'
  [0x00, 0x44, 0x28, 0x10, 0x28, 0x44, 0x00, 0x00], // 'x'
  [0x38, 0x44, 0x44, 0x7c, 0x44, 0x44, 0x44, 0x00], // 'A'
  [0x78, 0x44, 0x78, 0x44, 0x44, 0x78, 0x00, 0x00], // 'B'
  [0x24, 0x7e, 0x24, 0x24, 0x7e, 0x24, 0x24, 0x00], // '#'
  [0x66, 0x7e, 0x7e, 0x5a, 0x66, 0x66, 0x66, 0x00], // 'M'
  [0x3c, 0x66, 0x6e, 0x6a, 0x6e, 0x60, 0x3e, 0x00], // '@'
];

const BLOCK_GLYPHS: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  [0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00],
  [0x88, 0x00, 0x22, 0x00, 0x88, 0x00, 0x22, 0x00], // light shade
  [0xaa, 0x00, 0x55, 0x00, 0xaa, 0x00, 0x55, 0x00], // sparse dither
  [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55], // medium shade
  [0xee, 0xbb, 0xee, 0xbb, 0xee, 0xbb, 0xee, 0xbb], // dark shade
  [0x00, 0x7e, 0x7e, 0x7e, 0x7e, 0x7e, 0x7e, 0x00], // inset block
  [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], // full block
];

const SWISS_DOT_GLYPHS: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  [0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00], // tiny dot
  [0x00, 0x00, 0x18, 0x3c, 0x3c, 0x18, 0x00, 0x00], // diamond
  [0x00, 0x18, 0x18, 0x7e, 0x7e, 0x18, 0x18, 0x00], // swiss cross
  [0x00, 0x3c, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x00], // ring
  [0x00, 0x3c, 0x7e, 0x7e, 0x7e, 0x7e, 0x3c, 0x00], // solid circle
  [0x3c, 0x7e, 0xff, 0xff, 0xff, 0xff, 0x7e, 0x3c], // large circle
  [0x7e, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7e], // rounded square
];

const TECHNICAL_GLYPHS: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  [0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00], // node
  [0x00, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00], // ─
  [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18], // │
  [0x18, 0x18, 0x18, 0xff, 0x18, 0x18, 0x18, 0x18], // ┼
  [0xff, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0xff], // □
  [0xff, 0x81, 0xbd, 0xa5, 0xa5, 0xbd, 0x81, 0xff], // ▣
  [0xff, 0xff, 0xdb, 0xdb, 0xdb, 0xdb, 0xff, 0xff], // heavy grid
];

const CHARSETS = [
  CLASSIC_GLYPHS,
  DENSE_TYPE_GLYPHS,
  BLOCK_GLYPHS,
  SWISS_DOT_GLYPHS,
  TECHNICAL_GLYPHS,
];

export const ASCII_CHARSET_NAMES = ['Classic', 'Dense Type', 'Blocks', 'Swiss Dots', 'Technical'];

export const ASCII_COLOR_NAMES = [
  'Ink on Paper',
  'Inverted',
  'Photo Dark',
  'Photo Light',
  'Phosphor',
  'Amber',
];

export const ASCII_ART_EFFECT: EffectConfig = {
  label: 'ASCII Art',
  category: 'Special FX',
  settings: [
    {
      id: 'scale',
      label: 'Cell Size',
      min: 1,
      max: 10,
      defaultValue: 3,
      step: 1,
      description: 'Size of each typographic character cell',
    },
    {
      id: 'charset',
      label: 'Glyph Set (0=Classic, 1=Dense Type, 2=Blocks, 3=Swiss Dots, 4=Technical)',
      min: 0,
      max: CHARSETS.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Typographic glyph family used to reconstruct tones',
    },
    {
      id: 'colorMode',
      label:
        'Color Mode (0=Ink on Paper, 1=Inverted, 2=Photo Dark, 3=Photo Light, 4=Phosphor, 5=Amber)',
      min: 0,
      max: ASCII_COLOR_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Paper, inverted, photo-tinted, or monochrome CRT color treatment',
    },
    {
      id: 'contrast',
      label: 'Contrast',
      min: 0.5,
      max: 2.5,
      defaultValue: 1.2,
      step: 0.05,
      description: 'Tone contrast before assigning glyphs',
    },
    {
      id: 'edgeBoost',
      label: 'Edge Snap',
      min: 0,
      max: 100,
      defaultValue: 0,
      step: 1,
      description: 'Boost glyph density along strong subject outlines',
    },
  ],
};

export function createAsciiArt(settings: Record<string, number>): KonvaFilterFunction {
  const scaleInput = Math.max(1, Math.min(10, finite(settings.scale, 3)));
  const charsetIdx = Math.max(
    0,
    Math.min(CHARSETS.length - 1, Math.floor(finite(settings.charset, 0)))
  );
  const colorMode = Math.max(
    0,
    Math.min(ASCII_COLOR_NAMES.length - 1, Math.floor(finite(settings.colorMode, 0)))
  );
  const contrast = Math.max(0.5, Math.min(2.5, finite(settings.contrast, 1.2)));
  const edgeBoost = Math.max(0, Math.min(100, finite(settings.edgeBoost, 0))) / 100;
  const glyphs = CHARSETS[charsetIdx];
  const glyphCount = glyphs.length;

  const darkBg = colorMode === 1 || colorMode === 2 || colorMode === 4 || colorMode === 5;
  const bg: RGB =
    colorMode === 0 || colorMode === 3
      ? [247, 244, 236]
      : colorMode === 4
        ? [8, 20, 12]
        : colorMode === 5
          ? [20, 14, 6]
          : [17, 17, 19];

  const fixedFg: RGB | null =
    colorMode === 0
      ? [22, 21, 19]
      : colorMode === 1
        ? [245, 243, 238]
        : colorMode === 4
          ? [82, 255, 134]
          : colorMode === 5
            ? [255, 181, 71]
            : null;

  return ({ data, width, height }) => {
    // 8px at scale 2 renders 8x8 bitmap glyphs 1:1 with zero skipped columns.
    const cellSize = Math.max(4, Math.round(4 + scaleInput * 2));
    const cols = Math.ceil(width / cellSize);
    const rows = Math.ceil(height / cellSize);

    const cellLuma = new Float32Array(cols * rows);
    const cellR = new Float32Array(cols * rows);
    const cellG = new Float32Array(cols * rows);
    const cellB = new Float32Array(cols * rows);
    const cellCount = new Uint32Array(cols * rows);

    for (let cy = 0; cy < rows; cy++) {
      const y0 = cy * cellSize;
      const y1 = Math.min(height, y0 + cellSize);
      for (let cx = 0; cx < cols; cx++) {
        const x0 = cx * cellSize;
        const x1 = Math.min(width, x0 + cellSize);
        let sr = 0,
          sg = 0,
          sb = 0,
          count = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * width + x) * 4;
            if (!data[idx + 3]) continue;
            sr += data[idx];
            sg += data[idx + 1];
            sb += data[idx + 2];
            count++;
          }
        }
        const ci = cy * cols + cx;
        cellCount[ci] = count;
        if (count > 0) {
          const ar = sr / count;
          const ag = sg / count;
          const ab = sb / count;
          cellR[ci] = ar;
          cellG[ci] = ag;
          cellB[ci] = ab;
          const rawLuma = (0.299 * ar + 0.587 * ag + 0.114 * ab) / 255;
          cellLuma[ci] = clamp01((rawLuma - 0.5) * contrast + 0.5);
        }
      }
    }

    for (let cy = 0; cy < rows; cy++) {
      const y0 = cy * cellSize;
      const y1 = Math.min(height, y0 + cellSize);
      for (let cx = 0; cx < cols; cx++) {
        const ci = cy * cols + cx;
        if (!cellCount[ci]) continue;

        let tone = darkBg ? cellLuma[ci] : 1 - cellLuma[ci];
        if (edgeBoost > 0 && cols > 2 && rows > 2) {
          const lL = cellLuma[cy * cols + Math.max(0, cx - 1)];
          const lR = cellLuma[cy * cols + Math.min(cols - 1, cx + 1)];
          const lU = cellLuma[Math.max(0, cy - 1) * cols + cx];
          const lD = cellLuma[Math.min(rows - 1, cy + 1) * cols + cx];
          const edge = Math.min(1, Math.hypot(lR - lL, lD - lU) * 1.6);
          tone = clamp01(tone + edge * edgeBoost * 0.55);
        }

        const glyphIndex = Math.min(glyphCount - 1, Math.floor(tone * glyphCount));
        const glyph = glyphs[glyphIndex];

        let fgR: number, fgG: number, fgB: number;
        if (fixedFg) {
          fgR = fixedFg[0];
          fgG = fixedFg[1];
          fgB = fixedFg[2];
        } else if (colorMode === 2) {
          // Photo Dark: lift slightly so shadows stay legible on dark ground.
          fgR = clampByteRound(cellR[ci] * 0.85 + 38);
          fgG = clampByteRound(cellG[ci] * 0.85 + 38);
          fgB = clampByteRound(cellB[ci] * 0.85 + 38);
        } else {
          // Photo Light: deepen slightly so bright hues read crisply on warm paper.
          fgR = clampByteRound(cellR[ci] * 0.78);
          fgG = clampByteRound(cellG[ci] * 0.78);
          fgB = clampByteRound(cellB[ci] * 0.78);
        }

        const x0 = cx * cellSize;
        const x1 = Math.min(width, x0 + cellSize);
        for (let y = y0; y < y1; y++) {
          const gy = Math.min(7, Math.floor(((y - y0) / cellSize) * 8));
          const rowBits = glyph[gy];
          for (let x = x0; x < x1; x++) {
            const idx = (y * width + x) * 4;
            if (!data[idx + 3]) continue;
            const gx = Math.min(7, Math.floor(((x - x0) / cellSize) * 8));
            const on = (rowBits & (0x80 >> gx)) !== 0;
            data[idx] = on ? fgR : bg[0];
            data[idx + 1] = on ? fgG : bg[1];
            data[idx + 2] = on ? fgB : bg[2];
          }
        }
      }
    }
  };
}

import type { KonvaImageData } from '../types';
import { clamp, clampByte, BAYER_2x2, BAYER_4x4, BAYER_8x8, quantize } from './helpers';

export const createRetroDitheringEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const levels = Math.floor(settings.levels ?? 4); // Retro color depth

    // Floyd-Steinberg dithering
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;

        for (let c = 0; c < 3; c++) {
          const oldVal = data[idx + c];
          const newVal = Math.round((oldVal / 255) * (levels - 1)) * (255 / (levels - 1));
          data[idx + c] = newVal;

          const error = oldVal - newVal;

          // Distribute error to neighbors
          if (x < width - 1) {
            data[idx + 4 + c] += (error * 7) / 16;
          }
          if (y < height - 1) {
            if (x > 0) {
              data[idx + (width - 1) * 4 + c] += (error * 3) / 16;
            }
            data[idx + width * 4 + c] += (error * 5) / 16;
            if (x < width - 1) {
              data[idx + (width + 1) * 4 + c] += (error * 1) / 16;
            }
          }
        }
      }
    }
  };
};

const PALETTES = {
  // Game Boy - 4 shades of green
  gameboy: [
    [15, 56, 15],
    [48, 98, 48],
    [139, 172, 15],
    [155, 188, 15],
  ],
  // CGA Palette (mode 4, high intensity)
  cga: [
    [0, 0, 0],
    [85, 255, 255],
    [255, 85, 255],
    [255, 255, 255],
  ],
  // EGA 16-color palette
  ega: [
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
  // Commodore 64 palette
  c64: [
    [0, 0, 0],
    [255, 255, 255],
    [136, 57, 50],
    [103, 182, 189],
    [139, 63, 150],
    [85, 160, 73],
    [64, 49, 141],
    [191, 206, 114],
    [139, 84, 41],
    [87, 66, 0],
    [184, 105, 98],
    [80, 80, 80],
    [120, 120, 120],
    [148, 224, 137],
    [120, 105, 196],
    [159, 159, 159],
  ],
  // NES palette (simplified)
  nes: [
    [0, 0, 0],
    [252, 252, 252],
    [248, 56, 0],
    [0, 88, 248],
    [68, 40, 188],
    [148, 0, 132],
    [168, 0, 32],
    [0, 120, 0],
    [0, 168, 0],
    [0, 168, 68],
    [0, 136, 136],
    [248, 184, 0],
    [188, 188, 188],
    [124, 124, 124],
    [168, 228, 252],
    [216, 248, 120],
  ],
  // Original Macintosh 1-bit palette
  macintosh: [
    [0, 0, 0],
    [255, 255, 255],
  ],
};

const findNearestColor = (r: number, g: number, b: number, palette: number[][]): number[] => {
  let minDist = Infinity;
  let nearest = palette[0];

  for (const color of palette) {
    const dr = r - color[0];
    const dg = g - color[1];
    const db = b - color[2];
    const dist = dr * dr + dg * dg + db * db;

    if (dist < minDist) {
      minDist = dist;
      nearest = color;
    }
  }

  return nearest;
};

type DiffusionKernel = { taps: ReadonlyArray<readonly [number, number, number]>; divisor: number };

const applyErrorDiffusion = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  colors: number | number[][],
  kernel: DiffusionKernel,
  strength = 1
) => {
  const { taps, divisor } = kernel;
  const stride = width * 3;
  const rows = 1 + Math.max(...taps.map(t => t[1]));
  const buf = new Float32Array(stride * rows);

  for (let y = 0; y < height; y++) {
    const first = y === 0 ? 0 : y + rows - 1;
    for (let row = first; row < Math.min(y + rows, height); row++) {
      let i = row * width * 4;
      let j = (row % rows) * stride;
      for (let x = 0; x < width; x++, i += 4, j += 3) {
        buf[j] = data[i];
        buf[j + 1] = data[i + 1];
        buf[j + 2] = data[i + 2];
      }
    }
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!data[i + 3]) continue;
      const p = (y % rows) * stride + x * 3;
      const r = buf[p],
        g = buf[p + 1],
        b = buf[p + 2];
      let red: number, green: number, blue: number;
      if (typeof colors === 'number') {
        red = quantize(r, colors);
        green = quantize(g, colors);
        blue = quantize(b, colors);
      } else {
        const nearest = findNearestColor(r, g, b, colors);
        red = nearest[0];
        green = nearest[1];
        blue = nearest[2];
      }
      data[i] = clampByte(red);
      data[i + 1] = clampByte(green);
      data[i + 2] = clampByte(blue);
      // A saturated source outside the palette gamut can accumulate unbounded
      // residuals. Cap each contribution at one full channel excursion.
      const er = clamp(r - red, -255, 255) * strength;
      const eg = clamp(g - green, -255, 255) * strength;
      const eb = clamp(b - blue, -255, 255) * strength;
      for (let t = 0; t < taps.length; t++) {
        const nx = x + taps[t][0];
        const ny = y + taps[t][1];
        if (nx < 0 || nx >= width || ny >= height) continue;
        const q = (ny % rows) * stride + nx * 3;
        const w = taps[t][2] / divisor;
        buf[q] += er * w;
        buf[q + 1] += eg * w;
        buf[q + 2] += eb * w;
      }
    }
  }
};

const ATKINSON_KERNEL: DiffusionKernel = {
  // Atkinson distributes only 6/8 of the error (divisor 8, six unit taps).
  taps: [
    [1, 0, 1],
    [2, 0, 1],
    [-1, 1, 1],
    [0, 1, 1],
    [1, 1, 1],
    [0, 2, 1],
  ],
  divisor: 8,
};

const applyAtkinson = (data: Uint8ClampedArray, width: number, height: number, levels: number) =>
  applyErrorDiffusion(data, width, height, levels, ATKINSON_KERNEL);

const applyOrdered = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  levels: number,
  scale: number,
  threshold: number
) => {
  const matrix = scale <= 2 ? BAYER_2x2 : scale <= 4 ? BAYER_4x4 : BAYER_8x8;
  const matrixSize = matrix.length;
  const maxMatrixValue = matrixSize * matrixSize;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const mx = x % matrixSize;
      const my = y % matrixSize;
      // (M + 0.5)/n^2 centres the threshold distribution exactly on 0.5.
      // Plain M/n^2 has mean (n^2-1)/(2 n^2) < 0.5, injecting a constant
      // DC darkening bias into every ordered-dithered image.
      const bayerValue = (matrix[my][mx] + 0.5) / maxMatrixValue;

      for (let c = 0; c < 3; c++) {
        const oldVal = data[idx + c] / 255;
        const thresholdOffset = (bayerValue - 0.5) * threshold;
        const newVal = quantize((oldVal + thresholdOffset) * 255, levels);
        data[idx + c] = newVal;
      }
    }
  }
};

const gradientNoise = (x: number, y: number, scale: number): number => {
  const fx = (x / scale) * 0.06711056;
  const fy = (y / scale) * 0.00583715;
  return (52.9829189 * ((fx + fy) % 1)) % 1;
};

const applyBlueNoise = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  levels: number,
  scale: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const noiseValue = Math.fround(gradientNoise(x, y, scale));

      for (let c = 0; c < 3; c++) {
        const oldVal = data[idx + c] / 255;
        const threshold = (noiseValue - 0.5) * (1 / levels);
        const newVal = quantize((oldVal + threshold) * 255, levels);
        data[idx + c] = newVal;
      }
    }
  }
};

export const createAtkinsonDitheringEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const colorMode = Math.floor(settings.colorMode ?? 0);
    const levels = Math.floor(settings.levels ?? 2);
    const threshold = settings.threshold ?? 0.5;

    // Convert to grayscale first if B&W mode
    if (colorMode === 0 || colorMode === 1) {
      for (let i = 0; i < data.length; i += 4) {
        const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        // Apply threshold adjustment
        const adjusted = Math.max(
          0,
          Math.min(255, ((gray / 255 - 0.5) * (1 + threshold) + 0.5) * 255)
        );
        data[i] = data[i + 1] = data[i + 2] = adjusted;
      }
    }

    const effectiveLevels = colorMode === 0 ? 2 : levels;
    applyAtkinson(data, width, height, effectiveLevels);
  };
};

export const createOrderedDitheringEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const matrixSize = Math.floor(settings.matrixSize ?? 4);
    const colorMode = Math.floor(settings.colorMode ?? 0);
    const levels = Math.floor(settings.levels ?? 2);
    const spread = settings.spread ?? 0.5;

    // Convert to grayscale first if B&W mode
    if (colorMode === 0 || colorMode === 1) {
      for (let i = 0; i < data.length; i += 4) {
        const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        data[i] = data[i + 1] = data[i + 2] = gray;
      }
    }

    const effectiveLevels = colorMode === 0 ? 2 : levels;
    applyOrdered(data, width, height, effectiveLevels, matrixSize, spread);
  };
};

export const createBlueNoiseDitheringEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const colorMode = Math.floor(settings.colorMode ?? 0);
    const levels = Math.floor(settings.levels ?? 2);
    const noiseScale = settings.noiseScale ?? 1;

    // Convert to grayscale first if B&W mode
    if (colorMode === 0 || colorMode === 1) {
      for (let i = 0; i < data.length; i += 4) {
        const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        data[i] = data[i + 1] = data[i + 2] = gray;
      }
    }

    const effectiveLevels = colorMode === 0 ? 2 : levels;
    applyBlueNoise(data, width, height, effectiveLevels, noiseScale);
  };
};

export const createRetroPaletteEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const paletteType = Math.floor(settings.palette ?? 0);
    const ditheringType = Math.floor(settings.dithering ?? 1);
    const ditherStrength = settings.ditherStrength ?? 0.8;

    // Select palette
    const paletteNames: (keyof typeof PALETTES)[] = [
      'gameboy',
      'cga',
      'ega',
      'c64',
      'nes',
      'macintosh',
    ];
    const palette = PALETTES[paletteNames[paletteType]] || PALETTES.gameboy;

    if (ditheringType === 0) {
      // No dithering - simple nearest color
      for (let i = 0; i < data.length; i += 4) {
        const nearest = findNearestColor(data[i], data[i + 1], data[i + 2], palette);
        data[i] = nearest[0];
        data[i + 1] = nearest[1];
        data[i + 2] = nearest[2];
      }
    } else if (ditheringType === 1) {
      applyErrorDiffusion(data, width, height, palette, ATKINSON_KERNEL, ditherStrength);
    } else {
      // Ordered dithering with palette
      const matrix = BAYER_4x4;
      const matrixSize = 4;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const mx = x % matrixSize;
          const my = y % matrixSize;
          const bayerValue = ((matrix[my][mx] + 0.5) / 16 - 0.5) * ditherStrength * 64;

          const r = clampByte(data[idx] + bayerValue);
          const g = clampByte(data[idx + 1] + bayerValue);
          const b = clampByte(data[idx + 2] + bayerValue);

          const nearest = findNearestColor(r, g, b, palette);
          data[idx] = nearest[0];
          data[idx + 1] = nearest[1];
          data[idx + 2] = nearest[2];
        }
      }
    }
  };
};

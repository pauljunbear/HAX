import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import type { KonvaFilterFunction, KonvaImageData } from '../types';
import {
  clamp,
  clampByte,
  getNormalizedLuminance,
  lerp,
  applyOpacityBlend,
  BAYER_4x4,
} from './helpers';

export const createHalftoneEffect = (settings: Record<string, number>): KonvaFilterFunction => {
  const dotSize = Math.max(1, 2 * (settings.dotSize ?? 5));
  const spacing = Math.max(1, Math.floor(4 + (((settings.spacing ?? 8) - 1) * 26) / 14));
  const angle = ((settings.angle ?? 45) * Math.PI) / 180;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const opacity = settings.opacity ?? 1;

  return ({ data, width, height }) => {
    if (opacity === 0) return;
    const pool = getBufferPool();
    const original = pool.acquireFrom(data);
    try {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (!original[i + 3]) continue;
          const u = Math.round((x * cos - y * sin) / spacing) * spacing;
          const v = Math.round((x * sin + y * cos) / spacing) * spacing;
          const cx = u * cos + v * sin;
          const cy = v * cos - u * sin;
          const sx = clamp(Math.round(cx), 0, width - 1);
          const sy = clamp(Math.round(cy), 0, height - 1);
          const j = (sy * width + sx) * 4;
          const light = getNormalizedLuminance(original[j], original[j + 1], original[j + 2]);
          const radius = (1 - light) * dotSize;
          const distance = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
          const ink = radius > 0.8 && original[j + 3] ? clamp(radius + 0.5 - distance, 0, 1) : 0;
          data[i] = lerp(original[i], lerp(250, 10, ink), opacity);
          data[i + 1] = lerp(original[i + 1], lerp(248, 10, ink), opacity);
          data[i + 2] = lerp(original[i + 2], lerp(245, 18, ink), opacity);
        }
      }
    } finally {
      pool.release(original);
    }
  };
};

export const createUnifiedPatternEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const pattern = Math.floor(settings.pattern ?? 0);
    const size = Math.max(2, Math.min(100, settings.size ?? 8));
    const density = (settings.density ?? 50) / 100;
    const angle = ((settings.angle ?? 45) * Math.PI) / 180;
    const colorMode = Math.floor(settings.colorMode ?? 0);
    const opacity = settings.opacity ?? 1;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);

    try {
      original.set(data);

      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      // Clear to white/paper color for B&W mode
      if (colorMode === 0) {
        for (let i = 0; i < data.length; i += 4) {
          data[i] = data[i + 1] = data[i + 2] = 255;
        }
      }

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const r = original[idx];
          const g = original[idx + 1];
          const b = original[idx + 2];
          const alpha = original[idx + 3];

          if (alpha === 0) continue;

          const brightness = (r * 0.299 + g * 0.587 + b * 0.114) / 255;

          // Rotate coordinates for angled patterns
          const rx = x * cos + y * sin;
          const ry = -x * sin + y * cos;

          let shouldDraw = false;

          switch (pattern) {
            case 0: // Dots (Halftone)
              const cellX = Math.floor(rx / size);
              const cellY = Math.floor(ry / size);
              const centerX = (cellX + 0.5) * size;
              const centerY = (cellY + 0.5) * size;
              const dist = Math.sqrt(Math.pow(rx - centerX, 2) + Math.pow(ry - centerY, 2));
              const maxRadius = (size / 2) * (1 - brightness) * density;
              shouldDraw = dist < maxRadius;
              break;

            case 1: // Screen
              const screenX = rx / size - Math.floor(rx / size);
              const screenY = ry / size - Math.floor(ry / size);
              shouldDraw = screenX + screenY < (2 - brightness * 2) * density;
              break;

            case 2: // A power-of-two mask wraps negative rotated coordinates too.
              const ditherX = Math.floor((rx * 4) / size) & 3;
              const ditherY = Math.floor((ry * 4) / size) & 3;
              const bayerValue = (BAYER_4x4[ditherY][ditherX] + 0.5) / 16;
              shouldDraw = (1 - brightness) * density > bayerValue;
              break;

            case 3: // Stipple
              const randomValue = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
              const rand = randomValue - Math.floor(randomValue);
              shouldDraw = rand < (1 - brightness) * density;
              break;
          }

          if (shouldDraw) {
            if (colorMode === 0) {
              // B&W mode - draw black
              data[idx] = data[idx + 1] = data[idx + 2] = 0;
            } else {
              // Color mode - keep original but darken
              data[idx] = r * 0.2;
              data[idx + 1] = g * 0.2;
              data[idx + 2] = b * 0.2;
            }
          } else if (colorMode === 1) {
            // Color mode - lighten non-drawn areas
            data[idx] = Math.min(255, r + (255 - r) * 0.8);
            data[idx + 1] = Math.min(255, g + (255 - g) * 0.8);
            data[idx + 2] = Math.min(255, b + (255 - b) * 0.8);
          }
          data[idx + 3] = alpha;
        }
      }

      // Apply opacity blending with original
      if (opacity < 1) {
        applyOpacityBlend(data, original, opacity);
      }
    } finally {
      pool.release(original);
    }
  };
};

export const createDotScreenEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const scale = settings.scale ?? 5;
    const angle = (settings.angle ?? 25) * (Math.PI / 180);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    const outputData = new Uint8ClampedArray(data.length);
    for (let i = 0; i < outputData.length; i += 4) {
      outputData[i] = outputData[i + 1] = outputData[i + 2] = 255;
      outputData[i + 3] = data[i + 3]; // Preserve alpha
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const r = data[index],
          g = data[index + 1],
          b = data[index + 2];
        const avg = (r + g + b) / 3;

        // Rotate coordinate system
        const rotatedX = x * cosA - y * sinA;
        const rotatedY = x * sinA + y * cosA;

        // Calculate distance to nearest grid center & dot size
        const cellX = Math.round(rotatedX / scale);
        const cellY = Math.round(rotatedY / scale);
        const distToCenter = Math.sqrt(
          Math.pow(rotatedX - cellX * scale, 2) + Math.pow(rotatedY - cellY * scale, 2)
        );
        const dotRadius = (1 - avg / 255) * (scale * 0.6); // Max dot size related to scale

        if (distToCenter <= dotRadius) {
          outputData[index] = outputData[index + 1] = outputData[index + 2] = 0; // Draw dot pixel
        }
      }
    }
    data.set(outputData);
  };
};

export const createUnifiedPrintEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const intensity = (settings.intensity ?? 70) / 100;
    const colorCount = Math.max(2, Math.min(4, Math.floor(settings.colorCount ?? 2)));
    const dotSize = Math.max(2, Math.min(20, settings.dotSize ?? 6));
    const registration = settings.registration ?? 3;
    const paperTexture = (settings.paperTexture ?? 50) / 100;
    const inkBleed = (settings.inkBleed ?? 30) / 100;
    const opacity = settings.opacity ?? 1;
    // Seeded PRNG so the live preview and the export are byte-identical
    // (riso registration offset + paper grain).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const result = pool.acquire(data.length);
    const originalForBlend = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      original.set(data);
      if (originalForBlend) originalForBlend.set(data);
      result.set(data);

      // Risograph spot colors (warm palette)
      const risoColors = [
        { r: 255, g: 72, b: 95 }, // Fluorescent Pink
        { r: 0, g: 120, b: 191 }, // Blue
        { r: 255, g: 195, b: 0 }, // Yellow
        { r: 0, g: 168, b: 142 }, // Teal
      ];

      // Newspaper CMYK simulation
      const cmykColors = [
        { r: 0, g: 174, b: 239 }, // Cyan
        { r: 236, g: 0, b: 140 }, // Magenta
        { r: 255, g: 242, b: 0 }, // Yellow
        { r: 35, g: 31, b: 32 }, // Key (Black)
      ];

      switch (preset) {
        case 0: // Risograph
          applyRisographEffect(
            result,
            original,
            width,
            height,
            risoColors,
            colorCount,
            dotSize,
            registration,
            inkBleed,
            intensity,
            rng
          );
          break;

        case 1: // Newsprint
          applyNewsprintEffect(
            result,
            original,
            width,
            height,
            cmykColors,
            dotSize,
            paperTexture,
            intensity
          );
          break;

        case 2: // Linocut
          applyLinocutEffect(result, original, width, height, intensity, dotSize);
          break;

        case 3: // Screen Print
          applyScreenPrintEffect(
            result,
            original,
            width,
            height,
            risoColors,
            colorCount,
            intensity
          );
          break;

        case 4: // Letterpress
          applyLetterpressEffect(result, original, width, height, intensity);
          break;
      }

      // Apply paper texture for all presets
      if (paperTexture > 0) {
        applyPaperGrain(result, width, height, paperTexture * 0.5, rng);
      }

      // Copy result back to data
      for (let i = 0; i < data.length; i += 4) {
        data[i] = result[i];
        data[i + 1] = result[i + 1];
        data[i + 2] = result[i + 2];
        data[i + 3] = original[i + 3]; // Preserve alpha
      }

      // Apply opacity blend
      if (originalForBlend && opacity < 1) {
        applyOpacityBlend(data, originalForBlend, opacity);
      }
    } finally {
      pool.release(original);
      pool.release(result);
      if (originalForBlend) pool.release(originalForBlend);
    }
  };
};

const applyRisographEffect = (
  result: Uint8ClampedArray,
  original: Uint8ClampedArray,
  width: number,
  height: number,
  colors: Array<{ r: number; g: number; b: number }>,
  colorCount: number,
  dotSize: number,
  registration: number,
  inkBleed: number,
  intensity: number,
  rng: () => number
) => {
  const activeColors = colors.slice(0, colorCount);

  // First pass: quantize to spot colors
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = original[i];
      const g = original[i + 1];
      const b = original[i + 2];

      // Find closest spot color
      let minDist = Infinity;
      let closestColor = activeColors[0];

      for (const color of activeColors) {
        const dist = (r - color.r) ** 2 + (g - color.g) ** 2 + (b - color.b) ** 2;
        if (dist < minDist) {
          minDist = dist;
          closestColor = color;
        }
      }

      // Apply halftone pattern
      const brightness = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      const threshold = ((x % dotSize) / dotSize + (y % dotSize) / dotSize) / 2;

      if (brightness > threshold) {
        result[i] = closestColor.r;
        result[i + 1] = closestColor.g;
        result[i + 2] = closestColor.b;
      } else {
        // Paper white
        result[i] = 245;
        result[i + 1] = 242;
        result[i + 2] = 235;
      }
    }
  }

  // Apply registration error (color misalignment)
  if (registration > 0) {
    const offsetX = Math.floor(registration * (rng() - 0.5) * 2);
    const offsetY = Math.floor(registration * (rng() - 0.5) * 2);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const srcX = clamp(x + offsetX, 0, width - 1);
        const srcY = clamp(y + offsetY, 0, height - 1);
        const srcI = (srcY * width + srcX) * 4;

        // Shift only one color channel for misregistration effect
        result[i] = Math.round(lerp(result[i], result[srcI], intensity * 0.3));
      }
    }
  }

  // Apply ink bleed
  if (inkBleed > 0) {
    const bleedRadius = Math.ceil(inkBleed * 2);
    for (let y = bleedRadius; y < height - bleedRadius; y++) {
      for (let x = bleedRadius; x < width - bleedRadius; x++) {
        const i = (y * width + x) * 4;
        const brightness = result[i] + result[i + 1] + result[i + 2];

        if (brightness < 600) {
          // Dark areas bleed
          const bleedAmount = inkBleed * 0.1;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const ni = ((y + dy) * width + (x + dx)) * 4;
              result[ni] = Math.round(lerp(result[ni], result[i], bleedAmount));
              result[ni + 1] = Math.round(lerp(result[ni + 1], result[i + 1], bleedAmount));
              result[ni + 2] = Math.round(lerp(result[ni + 2], result[i + 2], bleedAmount));
            }
          }
        }
      }
    }
  }
};

const applyNewsprintEffect = (
  result: Uint8ClampedArray,
  original: Uint8ClampedArray,
  width: number,
  height: number,
  colors: Array<{ r: number; g: number; b: number }>,
  dotSize: number,
  paperYellowing: number,
  intensity: number
) => {
  // CMYK screen angles (traditional)
  const angles = [15, 75, 0, 45]; // C, M, Y, K in degrees

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = original[i];
      const g = original[i + 1];
      const b = original[i + 2];

      // Convert to CMYK
      const c = 1 - r / 255;
      const m = 1 - g / 255;
      const yel = 1 - b / 255;
      const k = Math.min(c, m, yel);

      // Apply halftone per channel with different angles
      const cmykValues = [c - k, m - k, yel - k, k];
      let finalR = 255,
        finalG = 255,
        finalB = 255;

      for (let ch = 0; ch < 4; ch++) {
        const angle = (angles[ch] * Math.PI) / 180;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rotX = x * cos + y * sin;
        const rotY = -x * sin + y * cos;

        const threshold =
          (Math.sin((rotX / dotSize) * Math.PI) * 0.5 + 0.5) *
          (Math.sin((rotY / dotSize) * Math.PI) * 0.5 + 0.5);

        if (cmykValues[ch] > threshold) {
          // Apply ink
          const color = colors[ch];
          finalR = Math.round(finalR * (1 - cmykValues[ch] * 0.3) + color.r * cmykValues[ch] * 0.3);
          finalG = Math.round(finalG * (1 - cmykValues[ch] * 0.3) + color.g * cmykValues[ch] * 0.3);
          finalB = Math.round(finalB * (1 - cmykValues[ch] * 0.3) + color.b * cmykValues[ch] * 0.3);
        }
      }

      // Apply paper yellowing
      const paperR = 255 - paperYellowing * 10;
      const paperG = 252 - paperYellowing * 8;
      const paperB = 240 - paperYellowing * 20;

      result[i] = clampByte(lerp(original[i], Math.min(finalR, paperR), intensity));
      result[i + 1] = clampByte(lerp(original[i + 1], Math.min(finalG, paperG), intensity));
      result[i + 2] = clampByte(lerp(original[i + 2], Math.min(finalB, paperB), intensity));
    }
  }
};

const applyLinocutEffect = (
  result: Uint8ClampedArray,
  original: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  lineThickness: number
) => {
  // Edge detection for carving lines
  const edges = new Float32Array(width * height);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      const lum = original[i] * 0.299 + original[i + 1] * 0.587 + original[i + 2] * 0.114;

      // Sobel edge detection
      const tl =
        original[((y - 1) * width + (x - 1)) * 4] * 0.299 +
        original[((y - 1) * width + (x - 1)) * 4 + 1] * 0.587 +
        original[((y - 1) * width + (x - 1)) * 4 + 2] * 0.114;
      const br =
        original[((y + 1) * width + (x + 1)) * 4] * 0.299 +
        original[((y + 1) * width + (x + 1)) * 4 + 1] * 0.587 +
        original[((y + 1) * width + (x + 1)) * 4 + 2] * 0.114;

      edges[y * width + x] = Math.abs(lum - tl) + Math.abs(lum - br);
    }
  }

  // Apply linocut style
  const threshold = 128;
  const lineThresh = lineThickness * 10;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lum = original[i] * 0.299 + original[i + 1] * 0.587 + original[i + 2] * 0.114;
      const edge = edges[y * width + x] || 0;

      // Create carved look: dark areas = ink, light areas = paper
      let inkCoverage = 0;

      if (lum < threshold) {
        inkCoverage = 1;
      } else if (edge > lineThresh) {
        // Carving lines
        inkCoverage = 0.8;
      }

      // Wood grain texture
      const grain = Math.sin((x + y * 0.5) * 0.1) * 0.1 + 0.9;

      const inkR = 25 * grain;
      const inkG = 20 * grain;
      const inkB = 15 * grain;

      const paperR = 245;
      const paperG = 240;
      const paperB = 230;

      result[i] = clampByte(lerp(original[i], lerp(paperR, inkR, inkCoverage), intensity));
      result[i + 1] = clampByte(lerp(original[i + 1], lerp(paperG, inkG, inkCoverage), intensity));
      result[i + 2] = clampByte(lerp(original[i + 2], lerp(paperB, inkB, inkCoverage), intensity));
    }
  }
};

const applyScreenPrintEffect = (
  result: Uint8ClampedArray,
  original: Uint8ClampedArray,
  width: number,
  height: number,
  colors: Array<{ r: number; g: number; b: number }>,
  colorCount: number,
  intensity: number
) => {
  const activeColors = colors.slice(0, colorCount);

  // Add white/paper as base
  const palette = [{ r: 250, g: 248, b: 245 }, ...activeColors];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = original[i];
      const g = original[i + 1];
      const b = original[i + 2];

      // Find closest color in palette
      let minDist = Infinity;
      let closest = palette[0];

      for (const color of palette) {
        const dist = (r - color.r) ** 2 + (g - color.g) ** 2 + (b - color.b) ** 2;
        if (dist < minDist) {
          minDist = dist;
          closest = color;
        }
      }

      result[i] = clampByte(lerp(original[i], closest.r, intensity));
      result[i + 1] = clampByte(lerp(original[i + 1], closest.g, intensity));
      result[i + 2] = clampByte(lerp(original[i + 2], closest.b, intensity));
    }
  }
};

const applyLetterpressEffect = (
  result: Uint8ClampedArray,
  original: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number
) => {
  const pool = getBufferPool();
  const lum = pool.acquire(width * height);

  try {
    // Calculate luminance
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        lum[y * width + x] =
          original[i] * 0.299 + original[i + 1] * 0.587 + original[i + 2] * 0.114;
      }
    }

    // Apply debossed effect with ink impression
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = (y * width + x) * 4;
        const l = lum[y * width + x];

        // Emboss effect for depth
        const topLeft = lum[(y - 1) * width + (x - 1)];
        const bottomRight = lum[(y + 1) * width + (x + 1)];
        const emboss = (bottomRight - topLeft) * 0.5 + 128;

        // Dark ink color
        const inkR = 20;
        const inkG = 18;
        const inkB = 25;

        // Paper color
        const paperR = 252;
        const paperG = 250;
        const paperB = 245;

        // Ink coverage based on original brightness
        const inkCoverage = 1 - l / 255;

        const baseR = lerp(paperR, inkR, inkCoverage);
        const baseG = lerp(paperG, inkG, inkCoverage);
        const baseB = lerp(paperB, inkB, inkCoverage);

        // Apply emboss for debossed look
        const embossFactor = 0.3;
        const finalR = clampByte(baseR + (emboss - 128) * embossFactor);
        const finalG = clampByte(baseG + (emboss - 128) * embossFactor);
        const finalB = clampByte(baseB + (emboss - 128) * embossFactor);

        result[i] = clampByte(lerp(original[i], finalR, intensity));
        result[i + 1] = clampByte(lerp(original[i + 1], finalG, intensity));
        result[i + 2] = clampByte(lerp(original[i + 2], finalB, intensity));
      }
    }
  } finally {
    pool.release(lum);
  }
};

const applyPaperGrain = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  rng: () => number
) => {
  for (let i = 0; i < data.length; i += 4) {
    const noise = (rng() - 0.5) * intensity * 30;
    data[i] = clampByte(data[i] + noise);
    data[i + 1] = clampByte(data[i + 1] + noise);
    data[i + 2] = clampByte(data[i + 2] + noise);
  }
};

function printBounds(width: number, height: number, size: number, cos: number, sin: number) {
  const x = [0, width * cos, height * sin, width * cos + height * sin];
  const y = [0, -width * sin, height * cos, -width * sin + height * cos];
  return {
    left: Math.floor(Math.min(...x) / size) - 2,
    right: Math.ceil(Math.max(...x) / size) + 2,
    top: Math.floor(Math.min(...y) / size) - 2,
    bottom: Math.ceil(Math.max(...y) / size) + 2,
  };
}

export const createHalftonePatternEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const dotSize = Math.floor(settings.dotSize ?? 6);
    const angle = ((settings.angle ?? 45) * Math.PI) / 180;
    const colorMode = Math.floor(settings.colorMode ?? 0);
    const contrast = settings.contrast ?? 1;

    // Create temporary buffer
    const tempData = new Uint8ClampedArray(data.length);

    // Fill with white background
    for (let i = 0; i < tempData.length; i += 4) {
      tempData[i] = tempData[i + 1] = tempData[i + 2] = 255;
      tempData[i + 3] = data[i + 3];
    }

    const cosAngle = Math.cos(angle);
    const sinAngle = Math.sin(angle);

    if (colorMode === 0) {
      // B&W halftone
      const bounds = printBounds(width, height, dotSize, cosAngle, sinAngle);
      for (let cellY = bounds.top; cellY < bounds.bottom; cellY++) {
        for (let cellX = bounds.left; cellX < bounds.right; cellX++) {
          const cx = cellX * dotSize;
          const cy = cellY * dotSize;

          // Rotate grid
          const rcx = cx * cosAngle - cy * sinAngle;
          const rcy = cx * sinAngle + cy * cosAngle;

          // Get average brightness in cell
          let totalBrightness = 0;
          let count = 0;

          for (let dy = 0; dy < dotSize; dy++) {
            for (let dx = 0; dx < dotSize; dx++) {
              const px = Math.floor(rcx + dx);
              const py = Math.floor(rcy + dy);

              if (px >= 0 && px < width && py >= 0 && py < height) {
                const idx = (py * width + px) * 4;
                const brightness =
                  (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) / 255;
                totalBrightness += brightness;
                count++;
              }
            }
          }

          if (count === 0) continue;

          const avgBrightness = totalBrightness / count;
          const adjustedBrightness = Math.pow(avgBrightness, 1 / contrast);
          const radius = (dotSize / 2) * (1 - adjustedBrightness);

          // Draw dot
          for (let dy = -dotSize; dy <= dotSize; dy++) {
            for (let dx = -dotSize; dx <= dotSize; dx++) {
              const px = Math.floor(rcx + dotSize / 2 + dx);
              const py = Math.floor(rcy + dotSize / 2 + dy);

              if (px >= 0 && px < width && py >= 0 && py < height) {
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist <= radius) {
                  const idx = (py * width + px) * 4;
                  tempData[idx] = tempData[idx + 1] = tempData[idx + 2] = 0;
                }
              }
            }
          }
        }
      }
    } else {
      // CMYK halftone
      const channels = [
        { offset: 0, color: [0, 255, 255], angle: 15 }, // Cyan
        { offset: 1, color: [255, 0, 255], angle: 75 }, // Magenta
        { offset: 2, color: [255, 255, 0], angle: 0 }, // Yellow
        { offset: 3, color: [0, 0, 0], angle: 45 }, // Black
      ];

      for (const channel of channels) {
        const chAngle = ((channel.angle + (settings.angle ?? 0)) * Math.PI) / 180;
        const chCos = Math.cos(chAngle);
        const chSin = Math.sin(chAngle);

        const bounds = printBounds(width, height, dotSize, chCos, chSin);
        for (let cellY = bounds.top; cellY < bounds.bottom; cellY++) {
          for (let cellX = bounds.left; cellX < bounds.right; cellX++) {
            const cx = cellX * dotSize;
            const cy = cellY * dotSize;

            const rcx = cx * chCos - cy * chSin;
            const rcy = cx * chSin + cy * chCos;

            let totalValue = 0;
            let count = 0;

            for (let dy = 0; dy < dotSize; dy++) {
              for (let dx = 0; dx < dotSize; dx++) {
                const px = Math.floor(rcx + dx);
                const py = Math.floor(rcy + dy);

                if (px >= 0 && px < width && py >= 0 && py < height) {
                  const idx = (py * width + px) * 4;
                  if (channel.offset < 3) {
                    totalValue += 255 - data[idx + channel.offset];
                  } else {
                    const maxRGB = Math.max(data[idx], data[idx + 1], data[idx + 2]);
                    totalValue += 255 - maxRGB;
                  }
                  count++;
                }
              }
            }

            if (count === 0) continue;

            const avgValue = totalValue / count / 255;
            const radius = (dotSize / 2) * avgValue;

            for (let dy = -dotSize; dy <= dotSize; dy++) {
              for (let dx = -dotSize; dx <= dotSize; dx++) {
                const px = Math.floor(rcx + dotSize / 2 + dx);
                const py = Math.floor(rcy + dotSize / 2 + dy);

                if (px >= 0 && px < width && py >= 0 && py < height) {
                  const dist = Math.sqrt(dx * dx + dy * dy);
                  if (dist <= radius) {
                    const idx = (py * width + px) * 4;
                    tempData[idx] = Math.min(tempData[idx], channel.color[0]);
                    tempData[idx + 1] = Math.min(tempData[idx + 1], channel.color[1]);
                    tempData[idx + 2] = Math.min(tempData[idx + 2], channel.color[2]);
                  }
                }
              }
            }
          }
        }
      }
    }

    data.set(tempData);
  };
};

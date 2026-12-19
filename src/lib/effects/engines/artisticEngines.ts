import { stackBlur } from '../../performance/OptimizedBlur';
import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import type { KonvaImageData } from '../types';
import {
  clamp,
  clampByte,
  getLuminance,
  lerp,
  applyOpacityBlend,
  computeGrayscale,
  sobelMagnitude01,
} from './helpers';

export const createPencilSketchEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;

    const intensity = clamp(settings.intensity ?? 1.0, 0.1, 2.0);
    const lineWeight = clamp(settings.lineWeight ?? 2, 1, 5);
    const contrast = clamp(settings.contrast ?? 1.2, 0.5, 2.0);

    // Map intensity's 0.1–2 range into a stable 0–1 blend.
    const mix = clamp((intensity - 0.1) / 1.9, 0, 1);
    const blurRadius = Math.max(1, Math.round(1 + lineWeight * 2));

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const gray = pool.acquire(data.length);
    const inverted = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);

      // Grayscale (preserve alpha)
      for (let i = 0; i < data.length; i += 4) {
        const a = original[i + 3];
        if (a === 0) {
          gray[i] = 0;
          gray[i + 1] = 0;
          gray[i + 2] = 0;
          gray[i + 3] = 0;
          continue;
        }

        const g = original[i] * 0.299 + original[i + 1] * 0.587 + original[i + 2] * 0.114;
        gray[i] = gray[i + 1] = gray[i + 2] = g;
        gray[i + 3] = a;
      }

      // Invert the grayscale image
      for (let i = 0; i < data.length; i += 4) {
        const a = gray[i + 3];
        if (a === 0) {
          inverted[i] = 0;
          inverted[i + 1] = 0;
          inverted[i + 2] = 0;
          inverted[i + 3] = 0;
          continue;
        }

        inverted[i] = 255 - gray[i];
        inverted[i + 1] = 255 - gray[i + 1];
        inverted[i + 2] = 255 - gray[i + 2];
        inverted[i + 3] = a;
      }

      // Blur the inverted image; lineWeight controls blur radius -> perceived line thickness
      blurred.set(inverted);
      stackBlur(blurred, width, height, blurRadius);

      // Color dodge blend (classic pencil sketch technique)
      for (let i = 0; i < data.length; i += 4) {
        const a = original[i + 3];
        if (a === 0) continue;

        const base = gray[i];
        const blend = blurred[i];
        const denom = Math.max(1, 255 - blend);
        const dodge = clamp((base * 255) / denom, 0, 255);

        let out = lerp(base, dodge, mix);
        out = (out - 128) * contrast + 128;
        out = clamp(out, 0, 255);

        data[i] = out;
        data[i + 1] = out;
        data[i + 2] = out;
        data[i + 3] = a;
      }
    } finally {
      pool.release(original);
      pool.release(gray);
      pool.release(inverted);
      pool.release(blurred);
    }
  };
};

export const createUnifiedSketchEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const style = Math.floor(settings.style ?? 0);
    const lineWeight = settings.lineWeight ?? 2;
    const density = (settings.density ?? 60) / 100;
    const contrast = (settings.contrast ?? 120) / 100;
    const invert = (settings.invert ?? 0) === 1;
    const opacity = settings.opacity ?? 1;
    // Seeded PRNG so the live preview and the export are byte-identical (Ink Wash bleed).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    if (opacity === 0) return;
    const pool = getBufferPool();
    const gray = pool.acquire(width * height, false);
    try {
      // Sobel must read an immutable field. Reading the previous output row
      // feeds strokes back into the next gradient, even on a perfectly flat sky.
      for (let i = 0, j = 0; i < data.length; i += 4, j++) {
        gray[j] = getLuminance(data[i], data[i + 1], data[i + 2]);
      }

      const weight = 2 * lineWeight;
      for (let y = 0; y < height; y++) {
        const top = Math.max(y - 1, 0) * width;
        const mid = y * width;
        const bottom = Math.min(y + 1, height - 1) * width;
        for (let x = 0; x < width; x++) {
          const idx = (mid + x) * 4;
          if (data[idx + 3] === 0) continue;
          let value: number;
          if (style === 3) {
            const ink = gray[mid + x];
            value = (ink * ink * density) / 255 + (rng() - 0.5) * 30 * (1 - density);
          } else {
            const left = Math.max(0, x - 1);
            const right = Math.min(width - 1, x + 1);
            const diagonal = gray[bottom + right] - gray[top + left];
            const cross = gray[top + right] - gray[bottom + left];
            const gx = diagonal + cross + weight * (gray[mid + right] - gray[mid + left]);
            const gy = diagonal - cross + weight * (gray[bottom + x] - gray[top + x]);
            const magnitude = Math.sqrt(gx * gx + gy * gy);
            if (style === 1) {
              const hatch =
                Math.sin((x + y) * density * 0.5) > 0 || Math.sin((x - y) * density * 0.5) > 0;
              value = magnitude > 30 * density && hatch ? 0 : 255;
            } else if (style === 2) {
              const angle = 0.5 + 0.5 * Math.sin(Math.atan2(gy, gx) * 3);
              value = 255 - magnitude * angle * density;
            } else if (style === 4) {
              value = magnitude > 40 * density ? 0 : 255;
            } else {
              value = 255 - magnitude * density;
            }
          }
          value = clampByte((value - 128) * contrast + 128);
          if (invert) value = 255 - value;
          for (let c = idx; c < idx + 3; c++) data[c] = clampByte(lerp(data[c], value, opacity));
        }
      }
    } finally {
      pool.release(gray);
    }
  };
};

export const createCrosshatchEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    // Map 2-10 to actual spacing of 3-25 pixels
    const spacingInput = settings.spacing ?? 5;
    const spacing = Math.floor(3 + ((spacingInput - 2) / 8) * 22); // 3 to 25
    const strength = settings.strength ?? 0.5;
    // Seeded PRNG so the live preview and the export are byte-identical (paper texture).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    // Create output with paper-colored background
    const outputData = new Uint8ClampedArray(data.length);
    const paperR = 252,
      paperG = 250,
      paperB = 245; // Warm paper color

    for (let i = 0; i < outputData.length; i += 4) {
      outputData[i] = paperR;
      outputData[i + 1] = paperG;
      outputData[i + 2] = paperB;
      outputData[i + 3] = data[i + 3];
    }

    // Line thickness based on strength
    const lineThickness = 0.5 + strength * 1.5; // 0.5 to 2.0 pixels

    // Four hatch angles for rich crosshatching
    const angles = [
      45 * (Math.PI / 180), // Main diagonal
      135 * (Math.PI / 180), // Cross diagonal
      90 * (Math.PI / 180), // Vertical (for very dark areas)
      0 * (Math.PI / 180), // Horizontal (for very dark areas)
    ];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const r = data[index],
          g = data[index + 1],
          b = data[index + 2];
        const brightness = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
        const darkness = 1 - brightness;

        // Ink color varies slightly with original color (subtle sepia/blue tones)
        const inkR = Math.floor(20 + (1 - r / 255) * 15);
        const inkG = Math.floor(15 + (1 - g / 255) * 10);
        const inkB = Math.floor(30 + (1 - b / 255) * 20);

        let totalInk = 0;

        // First angle: appears for darkness > 0.15
        if (darkness > 0.15) {
          const lineVal = Math.abs(x * Math.cos(angles[0]) + y * Math.sin(angles[0])) % spacing;
          if (lineVal < lineThickness * (darkness - 0.15) * 2) {
            totalInk += 0.8;
          }
        }

        // Second angle (crosshatch): appears for darkness > 0.35
        if (darkness > 0.35) {
          const lineVal = Math.abs(x * Math.cos(angles[1]) + y * Math.sin(angles[1])) % spacing;
          if (lineVal < lineThickness * (darkness - 0.35) * 2.5) {
            totalInk += 0.7;
          }
        }

        // Third angle: appears for darkness > 0.55
        if (darkness > 0.55) {
          const lineVal =
            Math.abs(x * Math.cos(angles[2]) + y * Math.sin(angles[2])) % (spacing * 0.7);
          if (lineVal < lineThickness * (darkness - 0.55) * 2) {
            totalInk += 0.6;
          }
        }

        // Fourth angle: appears for darkness > 0.75 (very dark areas)
        if (darkness > 0.75) {
          const lineVal =
            Math.abs(x * Math.cos(angles[3]) + y * Math.sin(angles[3])) % (spacing * 0.7);
          if (lineVal < lineThickness * (darkness - 0.75) * 3) {
            totalInk += 0.5;
          }
        }

        // Apply ink with strength modulation
        if (totalInk > 0) {
          const inkAmount = Math.min(1, totalInk * strength * 1.5);
          outputData[index] = Math.floor(paperR * (1 - inkAmount) + inkR * inkAmount);
          outputData[index + 1] = Math.floor(paperG * (1 - inkAmount) + inkG * inkAmount);
          outputData[index + 2] = Math.floor(paperB * (1 - inkAmount) + inkB * inkAmount);
        }

        // Add subtle paper texture
        const noise = (rng() - 0.5) * 6;
        outputData[index] = clampByte(outputData[index] + noise);
        outputData[index + 1] = clampByte(outputData[index + 1] + noise);
        outputData[index + 2] = clampByte(outputData[index + 2] + noise);
      }
    }

    data.set(outputData);
  };
};

export const createEdgeDetectionEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const threshold = settings.threshold ?? 50;
    const shouldInvert = (settings.invert ?? 0) > 0.5;

    // First, convert to grayscale
    for (let i = 0; i < data.length; i += 4) {
      const avg = (data[i] + data[i + 1] + data[i + 2]) / 3;
      data[i] = data[i + 1] = data[i + 2] = avg;
    }

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    const kernelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
    const kernelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let gx = 0;
        let gy = 0;
        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const kernelIndex = (ky + 1) * 3 + (kx + 1);
            const pixelIndex = ((y + ky) * width + (x + kx)) * 4;
            const pixelValue = tempData[pixelIndex]; // Use grayscale value
            gx += pixelValue * kernelX[kernelIndex];
            gy += pixelValue * kernelY[kernelIndex];
          }
        }

        const magnitude = Math.sqrt(gx * gx + gy * gy);
        const edgeValue = magnitude > threshold ? 255 : 0;
        const finalValue = shouldInvert ? 255 - edgeValue : edgeValue;

        const index = (y * width + x) * 4;
        data[index] = data[index + 1] = data[index + 2] = finalValue;
      }
    }
    // Handle borders (optional, set to black/white)
  };
};

export const createInkBleedEffect = (settings: Record<string, number>) => {
  const baseRadius = clamp(settings.amount ?? 6, 1, 12);
  const intensityThreshold = clamp(settings.intensity ?? 0.45, 0.05, 0.95);
  const bleedStrength = clamp(settings.strength ?? 0.65, 0.1, 0.95);
  const softness = clamp(settings.softness ?? 0.35, 0, 1);

  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    if (width === 0 || height === 0) {
      return;
    }

    const source = new Uint8ClampedArray(data);
    const output = new Uint8ClampedArray(data.length);
    output.set(source);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const r = source[index];
        const g = source[index + 1];
        const b = source[index + 2];
        const coverage = source[index + 3] / 255;
        if (!coverage) continue;

        const brightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

        if (brightness < intensityThreshold) {
          const strength = (intensityThreshold - brightness) / intensityThreshold;
          const localRadius = Math.max(1, Math.round(baseRadius * (0.5 + strength)));

          for (let dy = -localRadius; dy <= localRadius; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= height) continue;

            for (let dx = -localRadius; dx <= localRadius; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= width) continue;

              const distance = Math.sqrt(dx * dx + dy * dy);
              if (distance > localRadius) continue;

              const falloff = 1 - distance / (localRadius + 0.0001);
              const weight = bleedStrength * strength * falloff * coverage;
              if (weight <= 0) continue;

              const neighborIndex = (ny * width + nx) * 4;
              output[neighborIndex] = clamp(
                output[neighborIndex] * (1 - weight) + r * weight,
                0,
                255
              );
              output[neighborIndex + 1] = clamp(
                output[neighborIndex + 1] * (1 - weight) + g * weight,
                0,
                255
              );
              output[neighborIndex + 2] = clamp(
                output[neighborIndex + 2] * (1 - weight) + b * weight,
                0,
                255
              );
            }
          }

          const soften = softness * strength;
          output[index] = clamp(output[index] * (1 - soften) + r * (1 + soften * 0.6), 0, 255);
          output[index + 1] = clamp(
            output[index + 1] * (1 - soften) + g * (1 + soften * 0.6),
            0,
            255
          );
          output[index + 2] = clamp(
            output[index + 2] * (1 - soften) + b * (1 + soften * 0.6),
            0,
            255
          );
        }
      }
    }

    data.set(output);
  };
};

export const createEtchedLinesEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const detail = settings.detail ?? 0.6;
    const depth = settings.depth ?? 0.7;

    const temp = new Uint8ClampedArray(data.length);
    temp.set(data);

    const sobelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
    const sobelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let gx = 0;
        let gy = 0;

        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const idx = ((y + ky) * width + (x + kx)) * 4;
            const gray = (temp[idx] + temp[idx + 1] + temp[idx + 2]) / 3;
            const kernelIndex = (ky + 1) * 3 + (kx + 1);
            gx += gray * sobelX[kernelIndex];
            gy += gray * sobelY[kernelIndex];
          }
        }

        const magnitude = Math.sqrt(gx * gx + gy * gy);
        const angle = Math.atan2(gy, gx);
        const etchedIndex = (y * width + x) * 4;
        const line = Math.sin(angle * detail) * depth;

        const base = (temp[etchedIndex] + temp[etchedIndex + 1] + temp[etchedIndex + 2]) / 3;
        const etched = base * (0.5 + line * 0.5) + magnitude * 0.2;

        data[etchedIndex] = data[etchedIndex + 1] = data[etchedIndex + 2] = clampByte(etched);
      }
    }
  };
};

export const createInkWashEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const softness = settings.softness ?? 0.7;
    const bleed = settings.bleed ?? 0.5;
    const density = settings.density ?? 0.6;
    // Seeded PRNG so the live preview and the export are byte-identical (ink bleed).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    for (let i = 0; i < data.length; i += 4) {
      const brightness = (data[i] + data[i + 1] + data[i + 2]) / 3;
      const ink = brightness * density;
      const bleedFactor = (rng() - 0.5) * bleed * 255;

      data[i] = clampByte(ink + bleedFactor);
      data[i + 1] = clampByte(ink + bleedFactor * softness);
      data[i + 2] = clampByte(ink + bleedFactor * (1 - softness));
    }
  };
};

export const createPaperReliefEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const depth = settings.depth ?? 3;
    const texture = settings.texture ?? 0.4;
    // Seeded PRNG so the live preview and the export are byte-identical (paper texture).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const temp = new Uint8ClampedArray(data.length);
    temp.set(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;

        const leftIndex = (y * width + Math.max(0, x - 1)) * 4;
        const topIndex = (Math.max(0, y - 1) * width + x) * 4;

        const dx = temp[index] - temp[leftIndex];
        const dy = temp[index] - temp[topIndex];

        const relief = Math.min(255, Math.max(0, temp[index] + dx * depth + dy * depth));

        const noise = (rng() - 0.5) * texture * 255;

        data[index] =
          data[index + 1] =
          data[index + 2] =
            Math.min(255, Math.max(0, relief + noise));
      }
    }
  };
};

export const createInkOutlinePopEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const lineWeight = Math.max(1, settings.lineWeight ?? 2);
    const blockiness = settings.blockiness ?? 0.5;
    const saturationBoost = settings.saturation ?? 0.4;

    const temp = new Uint8ClampedArray(data.length);
    temp.set(data);

    const blockSize = Math.max(1, Math.floor(3 * blockiness));

    for (let y = 0; y < height; y += blockSize) {
      for (let x = 0; x < width; x += blockSize) {
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;

        for (let cy = 0; cy < blockSize && y + cy < height; cy++) {
          for (let cx = 0; cx < blockSize && x + cx < width; cx++) {
            const index = ((y + cy) * width + (x + cx)) * 4;
            r += temp[index];
            g += temp[index + 1];
            b += temp[index + 2];
            count++;
          }
        }

        if (count === 0) continue;

        r = (r / count) * (1 + saturationBoost * 0.5);
        g = (g / count) * (1 + saturationBoost * 0.5);
        b = (b / count) * (1 + saturationBoost * 0.5);

        for (let cy = 0; cy < blockSize && y + cy < height; cy++) {
          for (let cx = 0; cx < blockSize && x + cx < width; cx++) {
            const index = ((y + cy) * width + (x + cx)) * 4;
            data[index] = Math.min(255, r);
            data[index + 1] = Math.min(255, g);
            data[index + 2] = Math.min(255, b);
          }
        }
      }
    }

    const sobelX = [-1, 0, 1, -lineWeight, 0, lineWeight, -1, 0, 1];
    const sobelY = [-1, -lineWeight, -1, 0, 0, 0, 1, lineWeight, 1];

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let gx = 0;
        let gy = 0;

        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const idx = ((y + ky) * width + (x + kx)) * 4;
            const gray = 0.299 * temp[idx] + 0.587 * temp[idx + 1] + 0.114 * temp[idx + 2];
            const kernelIndex = (ky + 1) * 3 + (kx + 1);
            gx += gray * sobelX[kernelIndex];
            gy += gray * sobelY[kernelIndex];
          }
        }

        const magnitude = Math.sqrt(gx * gx + gy * gy);
        const edgeIndex = (y * width + x) * 4;

        const outline = Math.max(0, 255 - magnitude * 0.5);
        data[edgeIndex] = Math.min(
          255,
          data[edgeIndex] * (1 - saturationBoost) + outline * saturationBoost
        );
        data[edgeIndex + 1] = Math.min(
          255,
          data[edgeIndex + 1] * (1 - saturationBoost) + outline * saturationBoost
        );
        data[edgeIndex + 2] = Math.min(
          255,
          data[edgeIndex + 2] * (1 - saturationBoost) + outline * saturationBoost
        );
      }
    }
  };
};

export const createPosterEdgesEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const levels = Math.max(2, Math.min(32, Math.floor(settings.levels ?? 5)));
    const edgeThreshold = clamp(settings.edgeThreshold ?? 0.2, 0, 1);
    const edgeStrength = clamp(settings.edgeStrength ?? 0.9, 0, 1);
    const step = 255 / (levels - 1);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);

    try {
      original.set(data);
      const gray = computeGrayscale(original, width, height);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const i = p * 4;
          const a = original[i + 3];
          if (a === 0) continue;

          const r = Math.round(Math.round(original[i] / step) * step);
          const g = Math.round(Math.round(original[i + 1] / step) * step);
          const b = Math.round(Math.round(original[i + 2] / step) * step);

          let edge = 0;
          if (x > 0 && y > 0 && x < width - 1 && y < height - 1) {
            edge = sobelMagnitude01(gray, width, x, y);
          }

          const line =
            edge > edgeThreshold
              ? ((edge - edgeThreshold) / (1 - edgeThreshold)) * edgeStrength
              : 0;

          data[i] = clampByte(lerp(r, 0, line));
          data[i + 1] = clampByte(lerp(g, 0, line));
          data[i + 2] = clampByte(lerp(b, 0, line));
          data[i + 3] = a;
        }
      }
    } finally {
      pool.release(original);
    }
  };
};

export const createCutoutEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const levels = Math.max(2, Math.min(32, Math.floor(settings.levels ?? 6)));
    const edgeStrength = clamp(settings.edgeStrength ?? 0.6, 0, 1);
    const soften = clamp(settings.soften ?? 0.2, 0, 1);
    const step = 255 / (levels - 1);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const softened = pool.acquire(data.length);

    try {
      original.set(data);
      softened.set(data);

      const blurRadius = Math.round(soften * 6);
      if (blurRadius > 0) {
        stackBlur(softened, width, height, blurRadius);
      }

      const gray = computeGrayscale(original, width, height);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const i = p * 4;
          const a = original[i + 3];
          if (a === 0) continue;

          let r = Math.round(Math.round(softened[i] / step) * step);
          let g = Math.round(Math.round(softened[i + 1] / step) * step);
          let b = Math.round(Math.round(softened[i + 2] / step) * step);

          if (edgeStrength > 0 && x > 0 && y > 0 && x < width - 1 && y < height - 1) {
            const edge = sobelMagnitude01(gray, width, x, y);
            const darken = 1 - edge * edgeStrength * 0.9;
            r *= darken;
            g *= darken;
            b *= darken;
          }

          data[i] = clampByte(r);
          data[i + 1] = clampByte(g);
          data[i + 2] = clampByte(b);
          data[i + 3] = a;
        }
      }
    } finally {
      pool.release(original);
      pool.release(softened);
    }
  };
};

export const createToonEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const smoothness = Math.max(0, Math.min(20, Math.round(settings.smoothness ?? 8)));
    const levels = Math.max(2, Math.min(64, Math.floor(settings.levels ?? 6)));
    const edgeThreshold = clamp(settings.edgeThreshold ?? 0.25, 0, 1);
    const edgeStrength = clamp(settings.edgeStrength ?? 0.85, 0, 1);
    const opacity = settings.opacity ?? 1;
    const step = 255 / (levels - 1);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);
      blurred.set(data);

      if (smoothness > 0) {
        stackBlur(blurred, width, height, smoothness);
      }

      const gray = computeGrayscale(original, width, height);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const i = p * 4;
          const a = original[i + 3];
          if (a === 0) continue;

          let r = Math.round(Math.round(blurred[i] / step) * step);
          let g = Math.round(Math.round(blurred[i + 1] / step) * step);
          let b = Math.round(Math.round(blurred[i + 2] / step) * step);

          let edge = 0;
          if (x > 0 && y > 0 && x < width - 1 && y < height - 1) {
            edge = sobelMagnitude01(gray, width, x, y);
          }

          const line =
            edge > edgeThreshold
              ? ((edge - edgeThreshold) / (1 - edgeThreshold)) * edgeStrength
              : 0;

          r = lerp(r, 0, line);
          g = lerp(g, 0, line);
          b = lerp(b, 0, line);

          data[i] = clampByte(r);
          data[i + 1] = clampByte(g);
          data[i + 2] = clampByte(b);
          data[i + 3] = a;
        }
      }

      // Apply opacity blending with original
      if (opacity < 1) {
        applyOpacityBlend(data, original, opacity);
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
    }
  };
};

export const createPaperCutArtEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    // Map 3-8 to actual 3-12 layers for more range
    const layersInput = Math.floor(settings.layers ?? 5);
    const layers = Math.floor(3 + ((layersInput - 3) / 5) * 9); // 3 to 12
    // Seeded PRNG so the live preview and the export are byte-identical (fiber texture).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);

    // Define paper layer colors (from light to dark, warm paper tones)
    const paperColors = [
      { r: 255, g: 252, b: 245 }, // Lightest cream
      { r: 245, g: 235, b: 220 },
      { r: 230, g: 215, b: 195 },
      { r: 210, g: 190, b: 165 },
      { r: 185, g: 160, b: 135 },
      { r: 160, g: 130, b: 105 },
      { r: 135, g: 100, b: 75 },
      { r: 110, g: 75, b: 55 },
      { r: 85, g: 55, b: 40 },
      { r: 65, g: 40, b: 30 },
      { r: 45, g: 28, b: 22 },
      { r: 30, g: 18, b: 15 }, // Darkest
    ];

    // First pass: assign layers (only for non-transparent pixels)
    const layerMap = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      // Skip fully transparent pixels
      if (a === 0) {
        layerMap[i / 4] = 255; // Mark as transparent
        continue;
      }

      const brightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const layerIdx = Math.min(layers - 1, Math.floor((1 - brightness) * layers));
      layerMap[i / 4] = layerIdx;
    }

    // Second pass: apply colors and detect edges for shadow effect
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const originalAlpha = data[i + 3];

        // Preserve transparency - skip fully transparent pixels
        if (originalAlpha === 0) {
          tempData[i] = 0;
          tempData[i + 1] = 0;
          tempData[i + 2] = 0;
          tempData[i + 3] = 0;
          continue;
        }

        const currentLayer = layerMap[y * width + x];

        // Get paper color for this layer
        const colorIdx = Math.floor((currentLayer / layers) * (paperColors.length - 1));
        const color = paperColors[colorIdx];

        // Check for layer edge (shadow detection)
        let isShadowEdge = false;
        let shadowIntensity = 0;

        // Look at neighbors to detect if we're at a layer boundary
        for (let dy = -2; dy <= 0; dy++) {
          for (let dx = -2; dx <= 0; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
              const neighborLayer = layerMap[ny * width + nx];
              // Skip transparent neighbors in shadow calculation
              if (neighborLayer !== 255 && neighborLayer < currentLayer) {
                isShadowEdge = true;
                shadowIntensity = Math.max(
                  shadowIntensity,
                  (currentLayer - neighborLayer) / layers
                );
              }
            }
          }
        }

        // Apply color with shadow
        const shadowDarken = isShadowEdge ? 1 - shadowIntensity * 0.4 : 1;
        tempData[i] = Math.floor(color.r * shadowDarken);
        tempData[i + 1] = Math.floor(color.g * shadowDarken);
        tempData[i + 2] = Math.floor(color.b * shadowDarken);
        // Preserve original alpha channel
        tempData[i + 3] = originalAlpha;
      }
    }

    // Add paper fiber texture (only to non-transparent pixels)
    for (let i = 0; i < tempData.length; i += 4) {
      if (tempData[i + 3] > 0) {
        const noise = (rng() - 0.5) * 12;
        tempData[i] = clampByte(tempData[i] + noise);
        tempData[i + 1] = clampByte(tempData[i + 1] + noise);
        tempData[i + 2] = clampByte(tempData[i + 2] + noise);
      }
    }

    data.set(tempData);
  };
};

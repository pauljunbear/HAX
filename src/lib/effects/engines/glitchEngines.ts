import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import type { KonvaFilterFunction, KonvaImageData } from '../types';
import { clamp, clampByte, lerp, applyOpacityBlend } from './helpers';

export const createNoiseEffect = (settings: Record<string, number>): KonvaFilterFunction => {
  const amount = (settings.value ?? 0.2) * 255;
  const opacity = settings.opacity ?? 1;
  return ({ data }) => {
    if (amount === 0 || opacity === 0) return;
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);
    for (let i = 0; i < data.length; i += 4) {
      for (let channel = i; channel < i + 3; channel++) {
        const original = data[channel];
        const noisy = clamp(original + amount * (0.5 - rng()), 0, 255);
        data[channel] = lerp(original, noisy, opacity);
      }
    }
  };
};

export const createScanLinesEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const frequency = Math.max(1, settings.frequency ?? 5);
    const opacity = settings.opacity ?? 0.3;
    const multiplier = 1.0 - opacity; // How much to darken

    for (let y = 0; y < height; y++) {
      if (y % frequency === 0) {
        // Apply darkening every `frequency` pixels
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;
          data[index] *= multiplier;
          data[index + 1] *= multiplier;
          data[index + 2] *= multiplier;
        }
      }
    }
  };
};

export const createPixelSortEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const threshold = (settings.threshold ?? 0.3) * 255;
    const axis = settings.axis ?? 0; // 0 for X, 1 for Y

    const getBrightness = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

    if (axis === 0) {
      // Sort horizontally
      for (let y = 0; y < height; y++) {
        let sortStart = -1;
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;
          const brightness = getBrightness(data[index], data[index + 1], data[index + 2]);
          if (brightness < threshold && sortStart === -1) {
            sortStart = x;
          } else if (brightness >= threshold && sortStart !== -1) {
            // Sort the segment
            const segment = [];
            for (let sx = sortStart; sx < x; sx++) {
              const sIndex = (y * width + sx) * 4;
              segment.push({
                r: data[sIndex],
                g: data[sIndex + 1],
                b: data[sIndex + 2],
                brightness: getBrightness(data[sIndex], data[sIndex + 1], data[sIndex + 2]),
              });
            }
            segment.sort((a, b) => a.brightness - b.brightness);
            // Write back sorted segment
            for (let sx = sortStart; sx < x; sx++) {
              const sIndex = (y * width + sx) * 4;
              const sortedPixel = segment[sx - sortStart];
              data[sIndex] = sortedPixel.r;
              data[sIndex + 1] = sortedPixel.g;
              data[sIndex + 2] = sortedPixel.b;
            }
            sortStart = -1;
          }
        }
        // Handle segment reaching end of row
        if (sortStart !== -1) {
          const segment = [];
          for (let sx = sortStart; sx < width; sx++) {
            const sIndex = (y * width + sx) * 4;
            segment.push({
              r: data[sIndex],
              g: data[sIndex + 1],
              b: data[sIndex + 2],
              brightness: getBrightness(data[sIndex], data[sIndex + 1], data[sIndex + 2]),
            });
          }
          segment.sort((a, b) => a.brightness - b.brightness);
          for (let sx = sortStart; sx < width; sx++) {
            const sIndex = (y * width + sx) * 4;
            const sortedPixel = segment[sx - sortStart];
            data[sIndex] = sortedPixel.r;
            data[sIndex + 1] = sortedPixel.g;
            data[sIndex + 2] = sortedPixel.b;
          }
        }
      }
    } else {
      // Sort vertically
      for (let x = 0; x < width; x++) {
        let sortStart = -1;
        for (let y = 0; y < height; y++) {
          const index = (y * width + x) * 4;
          const brightness = getBrightness(data[index], data[index + 1], data[index + 2]);
          if (brightness < threshold && sortStart === -1) {
            sortStart = y;
          } else if (brightness >= threshold && sortStart !== -1) {
            const segment = [];
            for (let sy = sortStart; sy < y; sy++) {
              const sIndex = (sy * width + x) * 4;
              segment.push({
                r: data[sIndex],
                g: data[sIndex + 1],
                b: data[sIndex + 2],
                brightness: getBrightness(data[sIndex], data[sIndex + 1], data[sIndex + 2]),
              });
            }
            segment.sort((a, b) => a.brightness - b.brightness);
            for (let sy = sortStart; sy < y; sy++) {
              const sIndex = (sy * width + x) * 4;
              const sortedPixel = segment[sy - sortStart];
              data[sIndex] = sortedPixel.r;
              data[sIndex + 1] = sortedPixel.g;
              data[sIndex + 2] = sortedPixel.b;
            }
            sortStart = -1;
          }
        }
        if (sortStart !== -1) {
          const segment = [];
          for (let sy = sortStart; sy < height; sy++) {
            const sIndex = (sy * width + x) * 4;
            segment.push({
              r: data[sIndex],
              g: data[sIndex + 1],
              b: data[sIndex + 2],
              brightness: getBrightness(data[sIndex], data[sIndex + 1], data[sIndex + 2]),
            });
          }
          segment.sort((a, b) => a.brightness - b.brightness);
          for (let sy = sortStart; sy < height; sy++) {
            const sIndex = (sy * width + x) * 4;
            const sortedPixel = segment[sy - sortStart];
            data[sIndex] = sortedPixel.r;
            data[sIndex + 1] = sortedPixel.g;
            data[sIndex + 2] = sortedPixel.b;
          }
        }
      }
    }
  };
};

export const createRgbShiftEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const rOffset = Math.round(settings.rOffset ?? 4);
    const gOffset = Math.round(settings.gOffset ?? 0);
    const bOffset = Math.round(settings.bOffset ?? -4);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;

        // Sample Red from offset
        const rX = Math.min(width - 1, Math.max(0, x + rOffset));
        const rIndex = (y * width + rX) * 4;
        data[index] = tempData[rIndex];

        // Sample Green from offset
        const gX = Math.min(width - 1, Math.max(0, x + gOffset));
        const gIndex = (y * width + gX) * 4;
        data[index + 1] = tempData[gIndex + 1];

        // Sample Blue from offset
        const bX = Math.min(width - 1, Math.max(0, x + bOffset));
        const bIndex = (y * width + bX) * 4;
        data[index + 2] = tempData[bIndex + 2];

        data[index + 3] = tempData[index + 3]; // Alpha
      }
    }
  };
};

export const createGlitchArtEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const blockiness = settings.blockiness ?? 0.05;
    const colorShift = Math.round(settings.colorShift ?? 5);
    // Seeded PRNG so the live preview and the export are byte-identical.
    // Global Math.random() re-rolled on every render pass and on export.
    const rng = mulberry32(Math.floor(settings.seed ?? 1));

    const blockHeight = Math.max(1, Math.floor(height * blockiness * rng()));
    const numBlocks = Math.floor(height / blockHeight);

    for (let block = 0; block < numBlocks; block++) {
      if (rng() < 0.3) {
        // Chance to glitch this block
        const startY = block * blockHeight;
        const endY = Math.min(height, startY + blockHeight);
        const shiftX = Math.floor((rng() - 0.5) * width * 0.1); // Max 10% shift

        // Horizontal shift
        const tempRow = new Uint8ClampedArray(width * blockHeight * 4);
        let tempIdx = 0;
        for (let y = startY; y < endY; y++) {
          for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            tempRow[tempIdx++] = data[idx];
            tempRow[tempIdx++] = data[idx + 1];
            tempRow[tempIdx++] = data[idx + 2];
            tempRow[tempIdx++] = data[idx + 3];
          }
        }
        tempIdx = 0;
        for (let y = startY; y < endY; y++) {
          for (let x = 0; x < width; x++) {
            const targetX = (x - shiftX + width) % width; // Wrap around
            const idx = (y * width + x) * 4;
            const srcIdx = ((y - startY) * width + targetX) * 4;
            data[idx] = tempRow[srcIdx];
            data[idx + 1] = tempRow[srcIdx + 1];
            data[idx + 2] = tempRow[srcIdx + 2];
            data[idx + 3] = tempRow[srcIdx + 3];
          }
        }

        // Color channel shift within the block
        if (colorShift > 0 && rng() < 0.5) {
          const rOffset = Math.floor((rng() - 0.5) * colorShift);
          const gOffset = Math.floor((rng() - 0.5) * colorShift);
          const bOffset = Math.floor((rng() - 0.5) * colorShift);

          for (let y = startY; y < endY; y++) {
            for (let x = 0; x < width; x++) {
              const index = (y * width + x) * 4;
              const rX = Math.min(width - 1, Math.max(0, x + rOffset));
              const gX = Math.min(width - 1, Math.max(0, x + gOffset));
              const bX = Math.min(width - 1, Math.max(0, x + bOffset));

              // tempRow holds ONLY this block's rows, filled relative to
              // startY, so it must be indexed by the relative row (y-startY).
              // Indexing by absolute y read out of bounds (NaN->0 = black)
              // for every block after the first.
              const rIdx = ((y - startY) * width + rX) * 4;
              const gIdx = ((y - startY) * width + gX) * 4;
              const bIdx = ((y - startY) * width + bX) * 4;

              // Only copy shifted channels, keep original alpha
              data[index] = tempRow[rIdx]; // Shifted Red
              data[index + 1] = tempRow[gIdx + 1]; // Shifted Green
              data[index + 2] = tempRow[bIdx + 2]; // Shifted Blue
            }
          }
        }
      }
    }
  };
};

export const createAnaglyphEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const shift = Math.round(settings.shift ?? 5);
    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data); // Read source pixels from tempData

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const destIndex = (y * width + x) * 4;

        // Left eye pixel (for Red channel)
        const leftX = Math.min(width - 1, Math.max(0, x - shift));
        const leftIndex = (y * width + leftX) * 4;
        const leftR = tempData[leftIndex];
        const leftG = tempData[leftIndex + 1];
        const leftB = tempData[leftIndex + 2];
        const redValue = 0.299 * leftR + 0.587 * leftG + 0.114 * leftB; // Luminance

        // Right eye pixel (for Green, Blue channels)
        const rightX = Math.min(width - 1, Math.max(0, x + shift));
        const rightIndex = (y * width + rightX) * 4;
        const rightG = tempData[rightIndex + 1];
        const rightB = tempData[rightIndex + 2];
        const originalAlpha = tempData[destIndex + 3]; // Use original alpha

        // Combine into destination pixel (writing to `data`)
        data[destIndex] = Math.round(redValue);
        data[destIndex + 1] = rightG;
        data[destIndex + 2] = rightB;
        data[destIndex + 3] = originalAlpha;
      }
    }
  };
};

export const createUnifiedGlitchEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const intensity = settings.intensity ?? 0.5;
    const amount = Math.floor((settings.amount ?? 10) * intensity);
    const direction = Math.floor(settings.direction ?? 0); // 0=horizontal, 1=vertical, 2=both
    const blockSize = Math.floor(settings.blockSize ?? 8);
    const randomness = settings.randomness ?? 0.5;
    const opacity = settings.opacity ?? 1;
    // Seeded PRNG so the live preview and the export are byte-identical (VHS jitter,
    // digital-corruption block selection). Threaded into the stochastic sub-helpers.
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    // Store original for opacity blending
    const originalForBlend = opacity < 1 ? new Uint8ClampedArray(data) : null;

    switch (preset) {
      case 0: // RGB Shift
        applyRgbShift(data, tempData, width, height, amount, direction);
        break;
      case 1: // Chromatic Aberration
        applyChromaticAberration(data, tempData, width, height, amount);
        break;
      case 2: // Scanlines
        applyScanlines(data, width, height, intensity, blockSize);
        break;
      case 3: // VHS/Analog
        applyVhsEffect(data, tempData, width, height, intensity, randomness, rng);
        break;
      case 4: // Digital Corruption
        applyDigitalCorruption(
          data,
          tempData,
          width,
          height,
          intensity,
          blockSize,
          randomness,
          rng
        );
        break;
      case 5: // Databend
        applyDatabend(data, width, height, intensity, blockSize);
        break;
      case 6: // Pixel Sort
        applyPixelSort(data, width, height, intensity, direction);
        break;
    }

    // Apply opacity blending with original
    if (originalForBlend) {
      applyOpacityBlend(data, originalForBlend, opacity);
    }
  };
};

const applyRgbShift = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  direction: number
) => {
  const shiftX = direction !== 1 ? amount : 0;
  const shiftY = direction !== 0 ? amount : 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;

      // Red channel - shift one direction
      const rX = Math.min(width - 1, Math.max(0, x + shiftX));
      const rY = Math.min(height - 1, Math.max(0, y + shiftY));
      const rIdx = (rY * width + rX) * 4;

      // Blue channel - shift opposite direction
      const bX = Math.min(width - 1, Math.max(0, x - shiftX));
      const bY = Math.min(height - 1, Math.max(0, y - shiftY));
      const bIdx = (bY * width + bX) * 4;

      data[idx] = tempData[rIdx]; // Red from shifted position
      data[idx + 1] = tempData[idx + 1]; // Green stays
      data[idx + 2] = tempData[bIdx + 2]; // Blue from opposite shift
    }
  }
};

const applyChromaticAberration = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number
) => {
  const centerX = width / 2;
  const centerY = height / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;

      // Calculate radial distance from center
      const dx = x - centerX;
      const dy = y - centerY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const maxDist = Math.sqrt(centerX * centerX + centerY * centerY);
      const factor = (dist / maxDist) * amount;

      // Shift channels radially
      const angle = Math.atan2(dy, dx);
      const rX = Math.round(x + Math.cos(angle) * factor);
      const rY = Math.round(y + Math.sin(angle) * factor);
      const bX = Math.round(x - Math.cos(angle) * factor);
      const bY = Math.round(y - Math.sin(angle) * factor);

      const rIdx =
        (Math.max(0, Math.min(height - 1, rY)) * width + Math.max(0, Math.min(width - 1, rX))) * 4;
      const bIdx =
        (Math.max(0, Math.min(height - 1, bY)) * width + Math.max(0, Math.min(width - 1, bX))) * 4;

      data[idx] = tempData[rIdx];
      data[idx + 2] = tempData[bIdx + 2];
    }
  }
};

const applyScanlines = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  spacing: number
) => {
  const darkness = intensity * 0.8;

  for (let y = 0; y < height; y++) {
    const isScanline = y % spacing < spacing / 2;
    if (isScanline) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        data[idx] *= 1 - darkness;
        data[idx + 1] *= 1 - darkness;
        data[idx + 2] *= 1 - darkness;
      }
    }
  }
};

const applyVhsEffect = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  randomness: number,
  rng: () => number
) => {
  // Horizontal line shifts
  for (let y = 0; y < height; y++) {
    if (rng() < randomness * 0.1) {
      const shift = Math.floor((rng() - 0.5) * width * intensity * 0.1);
      for (let x = 0; x < width; x++) {
        const srcX = (x + shift + width) % width;
        const idx = (y * width + x) * 4;
        const srcIdx = (y * width + srcX) * 4;
        data[idx] = tempData[srcIdx];
        data[idx + 1] = tempData[srcIdx + 1];
        data[idx + 2] = tempData[srcIdx + 2];
      }
    }
  }

  // Color bleeding
  const bleed = Math.floor(intensity * 5);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - bleed; x++) {
      const idx = (y * width + x) * 4;
      const nextIdx = (y * width + x + bleed) * 4;
      data[idx] = Math.round(data[idx] * 0.9 + data[nextIdx] * 0.1);
    }
  }

  // Add noise
  for (let i = 0; i < data.length; i += 4) {
    const noise = (rng() - 0.5) * intensity * 30;
    data[i] = clampByte(data[i] + noise);
    data[i + 1] = clampByte(data[i + 1] + noise);
    data[i + 2] = clampByte(data[i + 2] + noise);
  }
};

const applyDigitalCorruption = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  blockSize: number,
  randomness: number,
  rng: () => number
) => {
  const blockHeight = Math.max(1, blockSize);
  const numBlocks = Math.ceil(height / blockHeight);

  for (let block = 0; block < numBlocks; block++) {
    if (rng() < randomness * intensity) {
      const startY = block * blockHeight;
      const endY = Math.min(height, startY + blockHeight);
      const shiftX = Math.floor((rng() - 0.5) * width * intensity * 0.2);

      for (let y = startY; y < endY; y++) {
        for (let x = 0; x < width; x++) {
          const srcX = (x + shiftX + width) % width;
          const idx = (y * width + x) * 4;
          const srcIdx = (y * width + srcX) * 4;

          // Random channel corruption
          if (rng() < intensity * 0.3) {
            data[idx] = tempData[srcIdx];
            data[idx + 1] = tempData[(y * width + ((x + 2) % width)) * 4 + 1];
            data[idx + 2] = tempData[(y * width + ((x - 2 + width) % width)) * 4 + 2];
          } else {
            data[idx] = tempData[srcIdx];
            data[idx + 1] = tempData[srcIdx + 1];
            data[idx + 2] = tempData[srcIdx + 2];
          }
        }
      }
    }
  }
};

const applyDatabend = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  blockSize: number
) => {
  const bendAmount = Math.floor(intensity * 50);

  for (let y = 0; y < height; y++) {
    // Create wave distortion
    const offset = Math.floor(Math.sin(y / blockSize) * bendAmount * intensity);

    if (offset !== 0) {
      const row = new Uint8ClampedArray(width * 4);
      for (let x = 0; x < width; x++) {
        const srcX = (x + offset + width) % width;
        const idx = x * 4;
        const srcIdx = (y * width + srcX) * 4;
        row[idx] = data[srcIdx];
        row[idx + 1] = data[srcIdx + 1];
        row[idx + 2] = data[srcIdx + 2];
        row[idx + 3] = data[srcIdx + 3];
      }

      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        data[idx] = row[x * 4];
        data[idx + 1] = row[x * 4 + 1];
        data[idx + 2] = row[x * 4 + 2];
        data[idx + 3] = row[x * 4 + 3];
      }
    }
  }
};

const applyPixelSort = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  direction: number
) => {
  const threshold = (1 - intensity) * 255;

  if (direction === 0 || direction === 2) {
    // Horizontal sort
    for (let y = 0; y < height; y++) {
      let sortStart = -1;

      for (let x = 0; x <= width; x++) {
        const idx = (y * width + Math.min(x, width - 1)) * 4;
        const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;

        if (brightness > threshold && sortStart === -1) {
          sortStart = x;
        } else if ((brightness <= threshold || x === width) && sortStart !== -1) {
          // Sort this segment
          const segment: number[][] = [];
          for (let sx = sortStart; sx < x; sx++) {
            const sIdx = (y * width + sx) * 4;
            segment.push([data[sIdx], data[sIdx + 1], data[sIdx + 2], data[sIdx + 3]]);
          }

          segment.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));

          for (let sx = sortStart; sx < x; sx++) {
            const sIdx = (y * width + sx) * 4;
            const pixel = segment[sx - sortStart];
            data[sIdx] = pixel[0];
            data[sIdx + 1] = pixel[1];
            data[sIdx + 2] = pixel[2];
            data[sIdx + 3] = pixel[3];
          }

          sortStart = -1;
        }
      }
    }
  }

  if (direction === 1 || direction === 2) {
    // Vertical sort
    for (let x = 0; x < width; x++) {
      let sortStart = -1;

      for (let y = 0; y <= height; y++) {
        const idx = (Math.min(y, height - 1) * width + x) * 4;
        const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;

        if (brightness > threshold && sortStart === -1) {
          sortStart = y;
        } else if ((brightness <= threshold || y === height) && sortStart !== -1) {
          const segment: number[][] = [];
          for (let sy = sortStart; sy < y; sy++) {
            const sIdx = (sy * width + x) * 4;
            segment.push([data[sIdx], data[sIdx + 1], data[sIdx + 2], data[sIdx + 3]]);
          }

          segment.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));

          for (let sy = sortStart; sy < y; sy++) {
            const sIdx = (sy * width + x) * 4;
            const pixel = segment[sy - sortStart];
            data[sIdx] = pixel[0];
            data[sIdx + 1] = pixel[1];
            data[sIdx + 2] = pixel[2];
            data[sIdx + 3] = pixel[3];
          }

          sortStart = -1;
        }
      }
    }
  }
};

export const createChromaticGlitchEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const amount = Math.max(0, settings.amount ?? 5);
    const frequency = Math.max(1, settings.frequency ?? 5);

    // For preview, ensure we have visible effect
    const effectiveAmount = amount || 8;
    // Seeded PRNG so the live preview and the export are byte-identical (band offsets, noise).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    // Create glitch bands
    const bandHeight = Math.max(1, Math.floor(height / frequency));

    for (let y = 0; y < height; y++) {
      // Determine if this row is in a glitch band
      const bandIndex = Math.floor(y / bandHeight);
      const isGlitchBand = bandIndex % 2 === 0;

      if (isGlitchBand) {
        // Apply different offsets for each color channel
        const rOffset = Math.floor((rng() - 0.5) * effectiveAmount * 2);
        const gOffset = Math.floor((rng() - 0.5) * effectiveAmount);
        const bOffset = Math.floor((rng() - 0.5) * effectiveAmount * 2);

        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;

          // Red channel with horizontal offset
          const rX = Math.min(width - 1, Math.max(0, x + rOffset));
          const rIndex = (y * width + rX) * 4;
          data[index] = tempData[rIndex];

          // Green channel with different offset
          const gX = Math.min(width - 1, Math.max(0, x + gOffset));
          const gIndex = (y * width + gX) * 4;
          data[index + 1] = tempData[gIndex + 1];

          // Blue channel with opposite offset
          const bX = Math.min(width - 1, Math.max(0, x + bOffset));
          const bIndex = (y * width + bX) * 4;
          data[index + 2] = tempData[bIndex + 2];

          // Add random noise to glitch bands
          if (rng() < 0.1) {
            data[index] = rng() * 255;
            data[index + 1] = rng() * 255;
            data[index + 2] = rng() * 255;
          }
        }
      }
    }
  };
};

export const createChromaticGrainEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const grainAmount = settings.grain ?? 0.2;
    const chroma = settings.chroma ?? 0.5;
    // Seeded PRNG so the live preview and the export are byte-identical.
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    for (let i = 0; i < data.length; i += 4) {
      const grain = (rng() - 0.5) * grainAmount * 255;
      const chromaShift = (rng() - 0.5) * chroma * 8;

      data[i] = Math.min(255, Math.max(0, data[i] + grain + chromaShift));
      data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + grain - chromaShift));
      data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + grain + chromaShift * 0.5));
    }
  };
};

export const createDatabendingEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const amount = settings.amount ?? 0.5;
    const distortion = settings.distortion ?? 0.3;
    // Seeded PRNG so the live preview and the export are byte-identical
    // (block selection + corruption type).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    // Simulate data corruption patterns
    const corruptionTypes = ['byteshift', 'channelswap', 'compression', 'interlace'];
    const blockSize = Math.floor(32 + (1 - amount) * 96); // Smaller blocks = more corruption

    for (let y = 0; y < height; y += blockSize) {
      for (let x = 0; x < width; x += blockSize) {
        if (rng() < amount) {
          const corruption = corruptionTypes[Math.floor(rng() * corruptionTypes.length)];

          for (let by = 0; by < blockSize && y + by < height; by++) {
            for (let bx = 0; bx < blockSize && x + bx < width; bx++) {
              const px = x + bx;
              const py = y + by;
              const index = (py * width + px) * 4;

              switch (corruption) {
                case 'byteshift':
                  // Shift bytes creating color artifacts
                  const shift = Math.floor(distortion * 8);
                  data[index] = tempData[index + shift] ?? tempData[index];
                  data[index + 1] = tempData[index + 1 + shift] ?? tempData[index + 1];
                  data[index + 2] = tempData[index + 2 + shift] ?? tempData[index + 2];
                  break;

                case 'channelswap':
                  // Swap color channels
                  data[index] = tempData[index + 2]; // R = B
                  data[index + 1] = tempData[index]; // G = R
                  data[index + 2] = tempData[index + 1]; // B = G
                  break;

                case 'compression':
                  // Simulate JPEG compression artifacts
                  const step = Math.max(1, (1 - distortion) * 32);
                  const quantized = Math.floor(tempData[index] / step) * step;
                  data[index] = quantized;
                  data[index + 1] = quantized;
                  data[index + 2] = quantized;
                  break;

                case 'interlace':
                  // Create interlacing effect
                  if (py % 2 === 0) {
                    const offset = Math.floor(distortion * 10);
                    const srcX = Math.min(width - 1, Math.max(0, px + offset));
                    const srcIndex = (py * width + srcX) * 4;
                    data[index] = tempData[srcIndex];
                    data[index + 1] = tempData[srcIndex + 1];
                    data[index + 2] = tempData[srcIndex + 2];
                  }
                  break;
              }
            }
          }
        }
      }
    }
  };
};

export const createTemporalEchoEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const decay = settings.decay ?? 0.7;
    const count = clamp(Math.round(settings.echoes ?? 5), 1, 10);
    const step =
      settings.offset ??
      (settings.delay === undefined ? 5 : settings.delay * Math.min(width, height) * 0.1);
    const pool = getBufferPool();
    const original = pool.acquireFrom(data);
    try {
      for (let echo = 1; echo <= count; echo++) {
        const dx = Math.round(step * echo);
        const dy = Math.round((step * echo) / 2);
        const opacity = Math.pow(decay, echo);
        for (let y = 0; y < height; y++) {
          const row = clamp(y - dy, 0, height - 1) * width;
          for (let x = 0; x < width; x++) {
            const index = (y * width + x) * 4;
            const sample = (row + clamp(x - dx, 0, width - 1)) * 4;
            for (let c = 0; c < 3; c++)
              data[index + c] = lerp(data[index + c], original[sample + c], opacity);
          }
        }
      }
    } finally {
      pool.release(original);
    }
  };
};

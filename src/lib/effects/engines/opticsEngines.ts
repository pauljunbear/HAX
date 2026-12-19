import { stackBlur, gaussianBlurLinear } from '../../performance/OptimizedBlur';
import { getBufferPool } from '../../performance/BufferPool';
import type { KonvaFilterFunction, KonvaImageData } from '../types';
import {
  clamp,
  clampByte,
  lerp,
  applyOpacityBlend,
  screenBlend,
  overlayBlend,
  softLightBlend,
  hslToRgb,
} from './helpers';

export const createOrtonFallback = (settings: Record<string, number>): KonvaFilterFunction => {
  const blurRadius = clamp(settings.blur ?? 5, 1, 100);
  const brightness = clamp(settings.brightness ?? 0.2, 0, 1);
  const glow = clamp(settings.glow ?? 0.5, 0, 1);
  const blendMode = Math.round(clamp(settings.blendMode ?? 0, 0, 2));

  return imageData => {
    const { data, width, height } = imageData;
    if (width === 0 || height === 0) {
      return;
    }

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);
      blurred.set(data);

      // Orton glow spreads light, so blur in linear light (not gamma).
      gaussianBlurLinear(blurred, width, height, blurRadius);

      const blendChannel = (base: number, overlay: number) => {
        switch (blendMode) {
          case 1:
            return overlayBlend(base, overlay);
          case 2:
            return softLightBlend(base, overlay);
          default:
            return screenBlend(base, overlay);
        }
      };

      const brightnessMultiplier = 1 + brightness * 0.8;

      for (let i = 0; i < data.length; i += 4) {
        const r = original[i];
        const g = original[i + 1];
        const b = original[i + 2];
        const a = original[i + 3];

        const blurredR = blurred[i];
        const blurredG = blurred[i + 1];
        const blurredB = blurred[i + 2];

        const glowR = blendChannel(r, blurredR);
        const glowG = blendChannel(g, blurredG);
        const glowB = blendChannel(b, blurredB);

        const mixedR = clamp(Math.round(r * (1 - glow) + glowR * glow), 0, 255);
        const mixedG = clamp(Math.round(g * (1 - glow) + glowG * glow), 0, 255);
        const mixedB = clamp(Math.round(b * (1 - glow) + glowB * glow), 0, 255);

        data[i] = clamp(Math.round(mixedR * brightnessMultiplier), 0, 255);
        data[i + 1] = clamp(Math.round(mixedG * brightnessMultiplier), 0, 255);
        data[i + 2] = clamp(Math.round(mixedB * brightnessMultiplier), 0, 255);
        data[i + 3] = a;
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
    }
  };
};

export const createSharpenEffect = (settings: Record<string, number>): KonvaFilterFunction => {
  const amount = settings.value ?? 1;
  const opacity = settings.opacity ?? 1;
  return (imageData: KonvaImageData) => {
    const { data, width, height } = imageData;
    if (amount <= 0) return;
    const gain = amount * 0.7;
    const blurred = Uint8ClampedArray.from(data);
    stackBlur(blurred, width, height, 2);
    for (let i = 0; i < data.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const o = data[i + c];
        const sharp = o + gain * (o - blurred[i + c]);
        data[i + c] = clampByte(o * (1 - opacity) + sharp * opacity);
      }
    }
  };
};

export const createBloomEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    // Convert percentage (0-100) to internal range (0-2)
    const strength = ((settings.strength ?? 50) / 100) * 2;
    const radius = Math.round(settings.radius || 15);

    const pool = getBufferPool();
    const originalData = pool.acquire(data.length);
    const blurData = pool.acquire(data.length);

    try {
      originalData.set(data);
      blurData.set(data);

      // Bloom is light spreading from highlights - blur in linear light so
      // bright halos don't darken/muddy (gamma-space averaging loses energy).
      gaussianBlurLinear(blurData, width, height, radius);

      // Apply bloom: add blurred highlights to original
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.min(255, originalData[i] + blurData[i] * strength);
        data[i + 1] = Math.min(255, originalData[i + 1] + blurData[i + 1] * strength);
        data[i + 2] = Math.min(255, originalData[i + 2] + blurData[i + 2] * strength);
        data[i + 3] = originalData[i + 3];
      }
    } finally {
      pool.release(originalData);
      pool.release(blurData);
    }
  };
};

export const createUnifiedGlowEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const intensity = (settings.intensity ?? 50) / 100;
    const radius = Math.max(1, Math.min(150, settings.radius ?? 20)); // Config allows up to 150
    const threshold = (settings.threshold ?? 50) / 100;
    const colorShift = (settings.colorShift ?? 0) / 100;
    const darkenBg = (settings.darkenBg ?? 0) / 100;
    const opacity = settings.opacity ?? 1;

    const pool = getBufferPool();
    const glowLayer = pool.acquire(data.length, false);
    const originalForBlend = opacity < 1 ? pool.acquireFrom(data) : null;

    try {
      // Threshold extraction varies by preset
      const thresholdValue = threshold * 255 * (preset === 1 ? 0.5 : 1);

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const brightness = r * 0.299 + g * 0.587 + b * 0.114;

        let glowR = 0,
          glowG = 0,
          glowB = 0;

        if (brightness > thresholdValue && thresholdValue < 255) {
          const factor = (brightness - thresholdValue) / (255 - thresholdValue);

          switch (preset) {
            case 0: // Bloom
              glowR = r * factor * (1 + 0.25 * colorShift);
              glowG = g * factor;
              glowB = b * factor * (1 - 0.25 * colorShift);
              break;

            case 1: {
              // Dreamy: lift midtones and softly screen the warm glow.
              const soft = Math.sqrt(factor);
              glowR = r * soft * (1.08 + colorShift * 0.3);
              glowG = g * soft;
              glowB = b * soft * (0.9 - colorShift * 0.2);
              break;
            }

            case 2: // Neon - saturated edge colors
              const hue = Math.atan2(g - b, r - (g + b) / 2) / (Math.PI * 2) + 0.5;
              const shiftedHue = (hue + colorShift) % 1;
              const neonColor = hslToRgb(shiftedHue, 1, 0.5);
              glowR = neonColor.r * 255 * factor;
              glowG = neonColor.g * 255 * factor;
              glowB = neonColor.b * 255 * factor;
              break;

            case 3: // Bioluminescence - cyan/blue-green shift
              glowR = (r * 0.3 + 20) * factor;
              glowG = (g * 0.8 + b * 0.3 + 80 * colorShift) * factor;
              glowB = (b * 0.7 + g * 0.4 + 60) * factor;
              break;

            case 4: // Halation - film highlight bloom
              const halationFactor = factor * (1 + colorShift * 0.5);
              glowR = r * halationFactor;
              glowG = g * halationFactor * 0.95;
              glowB = b * halationFactor * 0.9;
              break;

            default:
              glowR = r * factor;
              glowG = g * factor;
              glowB = b * factor;
          }
        }

        glowLayer[i] = glowR;
        glowLayer[i + 1] = glowG;
        glowLayer[i + 2] = glowB;
        glowLayer[i + 3] = 255;
      }

      // Apply blur to glow layer (in linear light - glow is light spreading)
      gaussianBlurLinear(glowLayer, width, height, radius);

      // Composite glow with original
      const bgMultiplier = 1 - darkenBg;
      for (let i = 0; i < data.length; i += 4) {
        for (let c = i; c < i + 3; c++) {
          const base = data[c] * bgMultiplier;
          const glow = glowLayer[c] * intensity * 2;
          data[c] = preset === 1 ? screenBlend(base, Math.min(255, glow)) : base + glow;
        }
      }

      // Apply opacity blending with original
      if (originalForBlend) {
        applyOpacityBlend(data, originalForBlend, opacity);
      }
    } finally {
      pool.release(glowLayer);
      if (originalForBlend) pool.release(originalForBlend);
    }
  };
};

export const createVignetteEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const amount = settings.amount ?? 0.5; // 0 to 1
    const falloff = settings.falloff ?? 0.5; // 0.1 to 1 (controls hardness)
    const centerX = width / 2;
    const centerY = height / 2;
    const maxDistSq = centerX * centerX + centerY * centerY;

    // Pre-calculate for efficiency - use squared distance to avoid sqrt per pixel
    const scaleSq = maxDistSq * falloff * falloff;
    const invScaleSq = 1 / scaleSq;
    const invAmount = 1.0 - amount;

    for (let y = 0; y < height; y++) {
      const dy = y - centerY;
      const dySq = dy * dy;
      const rowOffset = y * width;

      for (let x = 0; x < width; x++) {
        const dx = x - centerX;
        const distSq = dx * dx + dySq;

        // Use squared distance with sqrt only for the factor calculation
        // This is still one sqrt per pixel, but we've optimized the loop structure
        // For fully sqrt-free, use quadratic falloff: factor = 1 - distSq/scaleSq
        const normalizedDist = Math.sqrt(distSq * invScaleSq);
        const factor = Math.max(0, Math.min(1, 1.0 - normalizedDist));
        const multiplier = factor * amount + invAmount;

        const index = (rowOffset + x) * 4;
        data[index] *= multiplier;
        data[index + 1] *= multiplier;
        data[index + 2] *= multiplier;
      }
    }
  };
};

export const createChromaticAberrationEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const amount = settings.amount ?? 5;
    const angleRad = (settings.angle ?? 45) * (Math.PI / 180);

    // Fractional offsets + bilinear sampling so sub-pixel amounts (the lower
    // half of the slider) actually shift the channels. Integer rounding made
    // any amount below ~0.5px a no-op and quantised the fringe to whole pixels.
    const cosAngle = Math.cos(angleRad);
    const sinAngle = Math.sin(angleRad);
    const rOffsetX = amount * cosAngle;
    const rOffsetY = amount * sinAngle;

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    const maxX = width - 1;
    const maxY = height - 1;
    const sampleBilinear = (fx: number, fy: number, channel: number): number => {
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const cx0 = Math.min(maxX, Math.max(0, x0));
      const cx1 = Math.min(maxX, Math.max(0, x0 + 1));
      const cy0 = Math.min(maxY, Math.max(0, y0));
      const cy1 = Math.min(maxY, Math.max(0, y0 + 1));
      const top =
        tempData[(cy0 * width + cx0) * 4 + channel] * (1 - tx) +
        tempData[(cy0 * width + cx1) * 4 + channel] * tx;
      const bot =
        tempData[(cy1 * width + cx0) * 4 + channel] * (1 - tx) +
        tempData[(cy1 * width + cx1) * 4 + channel] * tx;
      return top * (1 - ty) + bot * ty;
    };

    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const index = (rowOffset + x) * 4;
        // Red shifted one way, Blue the other; Green stays at origin.
        data[index] = clampByte(sampleBilinear(x + rOffsetX, y + rOffsetY, 0));
        data[index + 1] = tempData[index + 1];
        data[index + 2] = clampByte(sampleBilinear(x - rOffsetX, y - rOffsetY, 2));
        data[index + 3] = tempData[index + 3];
      }
    }
  };
};

export const createUnifiedBlurEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const radius = Math.floor(settings.radius ?? 10);
    const focusX = (settings.focusX ?? 0.5) * width;
    const focusY = (settings.focusY ?? 0.5) * height;
    const focusSize = (settings.focusSize ?? 0.3) * Math.min(width, height);
    const angle = (settings.angle ?? 0) * (Math.PI / 180);
    const opacity = settings.opacity ?? 1;
    if (opacity <= 0) return;
    if (preset === 0 && opacity >= 1) {
      stackBlur(data, width, height, radius);
      return;
    }

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    switch (preset) {
      case 0: // Gaussian
        stackBlur(data, width, height, radius);
        break;
      case 1: // Bokeh (simulated with multi-pass)
        applyBokehBlur(data, tempData, width, height, radius);
        break;
      case 2: // Tilt-Shift
        applyTiltShiftBlur(data, tempData, width, height, radius, focusY, focusSize);
        break;
      case 3: // Motion
        applyMotionBlur(data, tempData, width, height, radius, angle);
        break;
      case 4: // Radial/Zoom
        applyRadialBlur(data, tempData, width, height, radius, focusX, focusY);
        break;
    }

    // Apply opacity blending with original (tempData contains original)
    if (opacity < 1) {
      applyOpacityBlend(data, tempData, opacity);
    }
  };
};

const applyBokehBlur = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
) => {
  // Keep the original ring order, including repeated center samples. Rounding
  // (x + offset) first matters at half pixels, so cache columns, not rounded offsets.
  const count = (radius + 1) * 6;
  const dx = new Float64Array(count);
  const dy = new Float64Array(count);
  const weights = Float64Array.from({ length: 766 }, (_, sum) => 1 + 2 * (sum / 765));
  for (let i = 0; i < count; i++) {
    const ring = Math.floor(i / 6);
    const angle = (i % 6) * ((Math.PI * 2) / 6);
    dx[i] = ring * Math.cos(angle);
    dy[i] = ring * Math.sin(angle);
  }
  const columns = new Int32Array(count * width);
  for (let x = 0; x < width; x++)
    for (let i = 0; i < count; i++) {
      const col = Math.round(x + dx[i]);
      columns[x * count + i] = col >= 0 && col < width ? col * 4 : -1;
    }
  const rows = new Int32Array(count);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < count; i++) {
      const row = Math.round(y + dy[i]);
      rows[i] = row >= 0 && row < height ? row * width * 4 : -1;
    }
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0,
        total = 0;
      const start = x * count;
      for (let i = 0; i < count; i++) {
        const column = columns[start + i],
          row = rows[i];
        if (column < 0 || row < 0) continue;
        const index = row + column;
        const red = tempData[index],
          green = tempData[index + 1],
          blue = tempData[index + 2];
        const weight = weights[red + green + blue];
        r += red * weight;
        g += green * weight;
        b += blue * weight;
        total += weight;
      }
      const index = (y * width + x) * 4;
      data[index] = Math.round(r / total);
      data[index + 1] = Math.round(g / total);
      data[index + 2] = Math.round(b / total);
    }
  }
};

const applyTiltShiftBlur = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  maxRadius: number,
  focusY: number,
  focusSize: number
) => {
  // Create blurred version
  const blurred = new Uint8ClampedArray(data.length);
  blurred.set(tempData);
  stackBlur(blurred, width, height, maxRadius);

  // Blend based on distance from focus band
  for (let y = 0; y < height; y++) {
    const distFromFocus = Math.abs(y - focusY);
    const blurAmount = Math.max(0, Math.min(1, (distFromFocus - focusSize / 2) / (focusSize / 2)));

    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      data[idx] = Math.round(tempData[idx] * (1 - blurAmount) + blurred[idx] * blurAmount);
      data[idx + 1] = Math.round(
        tempData[idx + 1] * (1 - blurAmount) + blurred[idx + 1] * blurAmount
      );
      data[idx + 2] = Math.round(
        tempData[idx + 2] * (1 - blurAmount) + blurred[idx + 2] * blurAmount
      );
    }
  }
};

const applyMotionBlur = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  angle: number
) => {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0,
        count = 0;

      for (let i = -radius; i <= radius; i++) {
        const sampleX = Math.round(x + i * dx);
        const sampleY = Math.round(y + i * dy);

        if (sampleX >= 0 && sampleX < width && sampleY >= 0 && sampleY < height) {
          const idx = (sampleY * width + sampleX) * 4;
          r += tempData[idx];
          g += tempData[idx + 1];
          b += tempData[idx + 2];
          count++;
        }
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.round(r / count);
      data[idx + 1] = Math.round(g / count);
      data[idx + 2] = Math.round(b / count);
    }
  }
};

const applyRadialBlur = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  cx: number,
  cy: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const angle = Math.atan2(dy, dx);
      const dist = Math.sqrt(dx * dx + dy * dy);
      // Hoist the trig: the radial direction is constant per pixel, so cos/sin
      // were being recomputed 2*(2r+1) times per pixel for no reason.
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      let r = 0,
        g = 0,
        b = 0,
        count = 0;

      // Sample along the radial direction
      for (let i = -radius; i <= radius; i++) {
        const sampleDist = dist + i;
        const sampleX = Math.round(cx + sampleDist * cosA);
        const sampleY = Math.round(cy + sampleDist * sinA);

        if (sampleX >= 0 && sampleX < width && sampleY >= 0 && sampleY < height) {
          const idx = (sampleY * width + sampleX) * 4;
          r += tempData[idx];
          g += tempData[idx + 1];
          b += tempData[idx + 2];
          count++;
        }
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.round(r / count);
      data[idx + 1] = Math.round(g / count);
      data[idx + 2] = Math.round(b / count);
    }
  }
};

export const createHalationGlowEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const radius = Math.max(1, Math.min(150, settings.radius ?? 8)); // Match unifiedGlow limit
    const strength = settings.strength ?? 0.6;
    const bias = settings.bias ?? 0.8;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const highlights = pool.acquire(data.length);

    try {
      original.set(data);

      // Extract highlights above bias threshold
      const biasThreshold = bias * 255;
      for (let i = 0; i < data.length; i += 4) {
        const brightness = (original[i] + original[i + 1] + original[i + 2]) / 3;
        if (brightness > biasThreshold) {
          const factor = (brightness - biasThreshold) / (255 - biasThreshold);
          highlights[i] = original[i] * factor;
          highlights[i + 1] = original[i + 1] * factor;
          highlights[i + 2] = original[i + 2] * factor;
          highlights[i + 3] = 255;
        } else {
          highlights[i] = 0;
          highlights[i + 1] = 0;
          highlights[i + 2] = 0;
          highlights[i + 3] = 255;
        }
      }

      // Blur the highlights in linear light (halation is light spreading)
      gaussianBlurLinear(highlights, width, height, radius);

      // Add blurred highlights back to original
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.min(255, original[i] + highlights[i] * strength);
        data[i + 1] = Math.min(255, original[i + 1] + highlights[i + 1] * strength);
        data[i + 2] = Math.min(255, original[i + 2] + highlights[i + 2] * strength);
      }
    } finally {
      pool.release(original);
      pool.release(highlights);
    }
  };
};

export const createLensFlareEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const flareX = (settings.x ?? 0.2) * width;
    const flareY = (settings.y ?? 0.2) * height;
    const strength = settings.strength ?? 0.8;

    // Create lens flare components
    const numFlares = 5;
    const flareColors = [
      { r: 1.0, g: 0.9, b: 0.7 }, // Main bright flare
      { r: 0.9, g: 0.7, b: 0.9 }, // Purple tint
      { r: 0.7, g: 0.9, b: 0.7 }, // Green tint
      { r: 0.9, g: 0.8, b: 0.5 }, // Orange
      { r: 0.6, g: 0.7, b: 0.9 }, // Blue
    ];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;

        let flareR = 0,
          flareG = 0,
          flareB = 0;

        // Calculate contribution from each flare component
        for (let i = 0; i < numFlares; i++) {
          const flareFactor = 1 - i * 0.15;
          const flareRadius = (50 + i * 20) * strength;

          // Position flares along the line from light source to center
          const centerX = width / 2;
          const centerY = height / 2;
          const t = 0.5 + (i - numFlares / 2) * 0.2;
          const currentFlareX = flareX + (centerX - flareX) * t;
          const currentFlareY = flareY + (centerY - flareY) * t;

          const dx = x - currentFlareX;
          const dy = y - currentFlareY;
          const dist = Math.sqrt(dx * dx + dy * dy);

          if (dist < flareRadius) {
            const intensity = Math.pow(1 - dist / flareRadius, 2) * flareFactor;
            flareR += flareColors[i].r * intensity;
            flareG += flareColors[i].g * intensity;
            flareB += flareColors[i].b * intensity;
          }
        }

        // Add rays from main flare
        const mainDx = x - flareX;
        const mainDy = y - flareY;
        const mainDist = Math.sqrt(mainDx * mainDx + mainDy * mainDy);
        const angle = Math.atan2(mainDy, mainDx);

        // Star pattern rays
        const rayIntensity =
          Math.pow(Math.max(0, Math.cos(angle * 4) * 0.5 + Math.cos(angle * 8) * 0.3 + 0.2), 2) *
          Math.exp(-mainDist / (width * 0.5)) *
          strength;

        flareR += rayIntensity;
        flareG += rayIntensity * 0.9;
        flareB += rayIntensity * 0.7;

        // Blend with original image
        data[index] = Math.min(255, data[index] + flareR * 255 * strength);
        data[index + 1] = Math.min(255, data[index + 1] + flareG * 255 * strength);
        data[index + 2] = Math.min(255, data[index + 2] + flareB * 255 * strength);
      }
    }
  };
};

export const createBokehEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const radius = Math.max(0, Math.min(30, Math.round(settings.radius ?? 10)));
    const threshold = clamp(settings.threshold ?? 0.78, 0.4, 0.98);
    const strength = clamp(settings.strength ?? 0.65, 0, 1);
    const highlights = clamp(settings.highlights ?? 0.9, 0, 2);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);
      blurred.set(data);

      if (radius > 0) {
        stackBlur(blurred, width, height, radius);
      }

      for (let i = 0; i < data.length; i += 4) {
        const a = original[i + 3];
        if (a === 0) continue;

        const r0 = original[i];
        const g0 = original[i + 1];
        const b0 = original[i + 2];

        let r = lerp(r0, blurred[i], strength);
        let g = lerp(g0, blurred[i + 1], strength);
        let b = lerp(b0, blurred[i + 2], strength);

        const l = (0.299 * r0 + 0.587 * g0 + 0.114 * b0) / 255;
        if (l > threshold) {
          const mask = (l - threshold) / (1 - threshold);
          const boost = mask * highlights;
          r += blurred[i] * boost * 0.5;
          g += blurred[i + 1] * boost * 0.5;
          b += blurred[i + 2] * boost * 0.5;
        }

        data[i] = clampByte(r);
        data[i + 1] = clampByte(g);
        data[i + 2] = clampByte(b);
        data[i + 3] = a;
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
    }
  };
};

export const createDepthBlurEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const focusY = clamp(settings.focusY ?? 0.5, 0, 1);
    const range = clamp(settings.range ?? 0.18, 0, 0.5);
    const radius = Math.max(0, Math.min(30, Math.round(settings.radius ?? 14)));

    const denom = Math.max(0.0001, 0.5 - range);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);
      blurred.set(data);

      if (radius > 0) {
        stackBlur(blurred, width, height, radius);
      }

      for (let y = 0; y < height; y++) {
        const t = height > 1 ? y / (height - 1) : 0.5;
        const dy = Math.abs(t - focusY);
        const blurFactor = clamp((dy - range) / denom, 0, 1);

        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const a = original[i + 3];
          if (a === 0) continue;

          data[i] = clampByte(lerp(original[i], blurred[i], blurFactor));
          data[i + 1] = clampByte(lerp(original[i + 1], blurred[i + 1], blurFactor));
          data[i + 2] = clampByte(lerp(original[i + 2], blurred[i + 2], blurFactor));
          data[i + 3] = a;
        }
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
    }
  };
};

export const createTiltShiftMiniatureEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    // Read the SETTINGS THE CONFIG ACTUALLY EXPOSES (the old code read
    // focalLength/aperture, which the config never defines → all 4 sliders dead).
    const focusY = (settings.focusY ?? 0.5) * height; // focus-band center, px
    const halfBand = ((settings.focusHeight ?? 0.3) * height) / 2; // half band height, px
    const blurStrength = Math.max(1, Math.round(settings.blurStrength ?? 10));
    const sat = settings.saturation ?? 1.5;
    const feather = height * 0.25;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);

    try {
      original.set(data);
      blurred.set(data);
      stackBlur(blurred, width, height, blurStrength);

      // Blend original↔blurred by vertical distance from the focus band.
      for (let y = 0; y < height; y++) {
        const distance = Math.abs(y - focusY);
        const blendFactor = Math.max(0, Math.min(1, (distance - halfBand) / feather));
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;
          data[index] = original[index] * (1 - blendFactor) + blurred[index] * blendFactor;
          data[index + 1] =
            original[index + 1] * (1 - blendFactor) + blurred[index + 1] * blendFactor;
          data[index + 2] =
            original[index + 2] * (1 - blendFactor) + blurred[index + 2] * blendFactor;
        }
      }

      // Saturation boost for the toy-like look (now driven by the slider).
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const avg = (r + g + b) / 3;
        data[i] = clampByte(avg + (r - avg) * sat);
        data[i + 1] = clampByte(avg + (g - avg) * sat);
        data[i + 2] = clampByte(avg + (b - avg) * sat);
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
    }
  };
};

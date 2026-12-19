import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import { sampleBilinear } from '../sampling';
import type { KonvaImageData } from '../types';
import {
  clamp,
  clampByte,
  lerp,
  applyOpacityBlend,
  blendScreen,
  blendMultiply,
  blendOverlay,
  hslToRgb,
  buildVoronoiGrid,
  assignVoronoi,
} from './helpers';

export const createY2kChromeEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const chromeIntensity = (settings.intensity ?? 70) / 100;
    const rainbowShift = (settings.rainbow ?? 50) / 100;
    const highlightSharpness = (settings.highlights ?? 60) / 100;
    const reflectionStrength = (settings.reflection ?? 40) / 100;
    const scanlines = (settings.scanlines ?? 0) / 100;
    const opacity = settings.opacity ?? 1;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const originalForBlend = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      original.set(data);
      if (originalForBlend) originalForBlend.set(data);

      // Pre-calculate gradient for chrome reflection
      const gradientLUT = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        // S-curve for metallic reflection response
        const t = i / 255;
        gradientLUT[i] = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
      }

      // Process each pixel
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const r = original[i];
          const g = original[i + 1];
          const b = original[i + 2];

          // Calculate luminance for chrome mapping
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          const lumNorm = lum / 255;

          // Chrome gradient - metallic reflection based on luminance
          const chromeValue = gradientLUT[Math.floor(lum)];

          // Calculate surface "angle" based on local gradient for holographic effect
          // Use neighboring pixels to estimate surface normal
          let dx = 0,
            dy = 0;
          if (x > 0 && x < width - 1) {
            const leftLum =
              original[i - 4] * 0.299 + original[i - 3] * 0.587 + original[i - 2] * 0.114;
            const rightLum =
              original[i + 4] * 0.299 + original[i + 5] * 0.587 + original[i + 6] * 0.114;
            dx = (rightLum - leftLum) / 255;
          }
          if (y > 0 && y < height - 1) {
            const topI = i - width * 4;
            const botI = i + width * 4;
            const topLum =
              original[topI] * 0.299 + original[topI + 1] * 0.587 + original[topI + 2] * 0.114;
            const botLum =
              original[botI] * 0.299 + original[botI + 1] * 0.587 + original[botI + 2] * 0.114;
            dy = (botLum - topLum) / 255;
          }

          // Holographic/rainbow color based on surface angle
          const angle = Math.atan2(dy, dx) / Math.PI; // -1 to 1
          const hue = ((angle + 1) / 2 + (x / width) * 0.3 + (y / height) * 0.2) % 1;

          // Convert hue to RGB for rainbow effect
          const rainbow = hslToRgb(hue, 0.8, 0.5);

          // Chrome base color (silver/white gradient)
          const chromeBase = 128 + chromeValue * 127;

          // Specular highlights - sharp white reflections on bright areas
          const specular = Math.pow(chromeValue, 2 + highlightSharpness * 4) * highlightSharpness;

          // Reflection simulation - environment mapping effect
          const reflectX = (x / width - 0.5) * 2;
          const reflectY = (y / height - 0.5) * 2;
          const reflectAngle = Math.atan2(reflectY, reflectX);
          const reflectDist = Math.sqrt(reflectX * reflectX + reflectY * reflectY);
          const reflectionGradient = (Math.sin(reflectAngle * 2 + reflectDist * 3) + 1) / 2;

          // Combine chrome components
          let finalR = chromeBase;
          let finalG = chromeBase;
          let finalB = chromeBase;

          // Add rainbow holographic shift
          finalR = lerp(finalR, rainbow.r * 255, rainbowShift * 0.6);
          finalG = lerp(finalG, rainbow.g * 255, rainbowShift * 0.6);
          finalB = lerp(finalB, rainbow.b * 255, rainbowShift * 0.6);

          // Add specular highlights
          finalR = Math.min(255, finalR + specular * 200);
          finalG = Math.min(255, finalG + specular * 200);
          finalB = Math.min(255, finalB + specular * 200);

          // Add reflection gradient
          const reflectColor = reflectionGradient * reflectionStrength * 60;
          finalR = clampByte(finalR + reflectColor);
          finalG = clampByte(finalG + reflectColor * 0.9);
          finalB = clampByte(finalB + reflectColor * 1.1);

          // Preserve some original color in midtones for depth
          const midtoneMask = 1 - Math.abs(lumNorm - 0.5) * 2;
          finalR = lerp(finalR, r * 0.7 + finalR * 0.3, midtoneMask * 0.3);
          finalG = lerp(finalG, g * 0.7 + finalG * 0.3, midtoneMask * 0.3);
          finalB = lerp(finalB, b * 0.7 + finalB * 0.3, midtoneMask * 0.3);

          // Apply scanlines for extra Y2K aesthetic
          if (scanlines > 0 && y % 2 === 0) {
            const scanlineAmount = scanlines * 0.3;
            finalR *= 1 - scanlineAmount;
            finalG *= 1 - scanlineAmount;
            finalB *= 1 - scanlineAmount;
          }

          // Blend with original based on intensity
          data[i] = clampByte(lerp(r, finalR, chromeIntensity));
          data[i + 1] = clampByte(lerp(g, finalG, chromeIntensity));
          data[i + 2] = clampByte(lerp(b, finalB, chromeIntensity));
        }
      }

      // Apply opacity blend
      if (originalForBlend && opacity < 1) {
        applyOpacityBlend(data, originalForBlend, opacity);
      }
    } finally {
      pool.release(original);
      if (originalForBlend) pool.release(originalForBlend);
    }
  };
};

export const createFractalNoiseEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const opacity = settings.opacity ?? 0.3;
    const scale = settings.scale ?? 0.1; // feature size as a fraction of the image
    const blendMode = Math.floor(settings.blendMode ?? 0);
    const seed = Math.floor(settings.seed ?? 1);

    // Real fractional-Brownian-motion value noise: a seeded hashed lattice,
    // smoothstep-interpolated, summed over octaves of halving amplitude and cell
    // size. Seeded so the live preview matches the export (the old code used
    // unseeded Math.random per pixel = flat white static, re-rolled every frame).
    const minDim = Math.min(width, height);
    const baseCell = Math.max(2, scale * minDim);
    const octaves = 4;

    const hash = (x: number, y: number, s: number): number => {
      let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) ^ Math.imul(s, 2246822519);
      h = (h ^ (h >>> 13)) >>> 0;
      return h / 4294967296;
    };
    const vnoise = (px: number, py: number, cell: number, s: number): number => {
      const fx = px / cell;
      const fy = py / cell;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const tx = fx - ix;
      const ty = fy - iy;
      const a = hash(ix, iy, s);
      const b = hash(ix + 1, iy, s);
      const c = hash(ix, iy + 1, s);
      const d = hash(ix + 1, iy + 1, s);
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const top = a + (b - a) * sx;
      const bot = c + (d - c) * sx;
      return top + (bot - top) * sy;
    };
    const blend = (base: number, n: number): number => {
      let out: number;
      switch (blendMode) {
        case 1: // multiply
          out = (base * n) / 255;
          break;
        case 2: // screen
          out = 255 - ((255 - base) * (255 - n)) / 255;
          break;
        case 3: // add / linear dodge
          out = base + n;
          break;
        case 4: // normal (replace)
          out = n;
          break;
        case 5: // difference
          out = Math.abs(base - n);
          break;
        default: // overlay
          out = base < 128 ? (2 * base * n) / 255 : 255 - (2 * (255 - base) * (255 - n)) / 255;
      }
      return lerp(base, out, opacity);
    };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let amp = 0.5;
        let cell = baseCell;
        let sum = 0;
        let norm = 0;
        for (let o = 0; o < octaves; o++) {
          sum += amp * vnoise(x, y, cell, seed + o * 131);
          norm += amp;
          amp *= 0.5;
          cell *= 0.5;
        }
        const noiseVal = (sum / norm) * 255;
        const i = (y * width + x) * 4;
        data[i] = clampByte(blend(data[i], noiseVal));
        data[i + 1] = clampByte(blend(data[i + 1], noiseVal));
        data[i + 2] = clampByte(blend(data[i + 2], noiseVal));
      }
    }
  };
};

export const createCircuitBoardEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const threshold = settings.threshold ?? 60;
    const glowAmount = settings.glow ?? 2;

    // Create intermediate buffers
    const grayData = new Uint8ClampedArray(data.length);
    const edgeMap = new Uint8ClampedArray(width * height); // Store edge magnitudes
    const outputData = new Uint8ClampedArray(data.length); // Final output buffer

    // --- Edge Detection (Sobel) ---
    // Grayscale conversion (read from `data`, write to `grayData`)
    for (let i = 0; i < data.length; i += 4) {
      const avg = (data[i] + data[i + 1] + data[i + 2]) / 3;
      grayData[i] = grayData[i + 1] = grayData[i + 2] = avg;
      grayData[i + 3] = data[i + 3];
    }

    // Apply Sobel operator (read from `grayData`, store magnitude in `edgeMap`)
    const kernelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
    const kernelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
    let maxMagnitude = 0; // For potential normalization later if needed
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let gx = 0,
          gy = 0;
        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const kIdx = (ky + 1) * 3 + (kx + 1);
            const pIdx = ((y + ky) * width + (x + kx)) * 4;
            gx += grayData[pIdx] * kernelX[kIdx];
            gy += grayData[pIdx] * kernelY[kIdx];
          }
        }
        const magnitude = Math.sqrt(gx * gx + gy * gy);
        if (magnitude > threshold) {
          edgeMap[y * width + x] = Math.min(255, magnitude); // Store magnitude
          if (magnitude > maxMagnitude) maxMagnitude = magnitude;
        }
      }
    }
    // --- End Edge Detection ---

    // Copy original image data to outputData (preserves background/transparency)
    outputData.set(data);

    // Draw circuit lines with glow onto outputData
    const traceColor = [100, 255, 100];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const edgeMagnitude = edgeMap[y * width + x];
        if (edgeMagnitude > 0) {
          // If it's an edge pixel
          const index = (y * width + x) * 4;
          // Draw the main trace directly
          outputData[index] = traceColor[0];
          outputData[index + 1] = traceColor[1];
          outputData[index + 2] = traceColor[2];
        }
      }
    }

    // Apply glow (reading edgeMap, writing to outputData)
    if (glowAmount > 0) {
      const glowRadius = Math.ceil(glowAmount);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          // If current pixel is NOT an edge, check neighbors for glow
          if (edgeMap[y * width + x] === 0) {
            const glowAccum = [0, 0, 0];
            let totalWeight = 0;
            for (let dy = -glowRadius; dy <= glowRadius; dy++) {
              for (let dx = -glowRadius; dx <= glowRadius; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = x + dx;
                const ny = y + dy;
                if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
                  const neighborEdge = edgeMap[ny * width + nx];
                  if (neighborEdge > 0) {
                    // If neighbor is an edge
                    const distSq = dx * dx + dy * dy;
                    if (distSq <= glowRadius * glowRadius) {
                      const weight = 1.0 - Math.sqrt(distSq) / glowRadius;
                      glowAccum[0] += traceColor[0] * weight;
                      glowAccum[1] += traceColor[1] * weight;
                      glowAccum[2] += traceColor[2] * weight;
                      totalWeight += weight;
                    }
                  }
                }
              }
            }
            if (totalWeight > 0) {
              const index = (y * width + x) * 4;
              const factor = 0.6 / totalWeight; // Adjust glow intensity/spread
              outputData[index] = Math.min(255, outputData[index] + glowAccum[0] * factor);
              outputData[index + 1] = Math.min(255, outputData[index + 1] + glowAccum[1] * factor);
              outputData[index + 2] = Math.min(255, outputData[index + 2] + glowAccum[2] * factor);
            }
          }
        }
      }
    }

    // Copy the final result back to the original data array
    data.set(outputData);
  };
};

export const createLiquidMetalEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const intensity = clamp(settings.intensity ?? 0.5, 0, 1);
    const flicker = settings.flicker ?? 0.03;
    // Seeded PRNG so the live preview and the export are byte-identical (shimmer).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const pool = getBufferPool();
    const src = pool.acquire(data.length);
    try {
      src.set(data);

      const n = width * height;
      const lum = new Float32Array(n);
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        lum[p] = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) / 255;
      }

      const disp = 8 + intensity * 36;
      for (let y = 0; y < height; y++) {
        const ym = y > 0 ? y - 1 : 0;
        const yp = y < height - 1 ? y + 1 : height - 1;
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const idx = p * 4;
          if (src[idx + 3] === 0) continue;
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < width - 1 ? x + 1 : width - 1;
          const gx = lum[y * width + xp] - lum[y * width + xm];
          const gy = lum[yp * width + x] - lum[ym * width + x];

          // Chrome flows ALONG the structure: displace by the luminance gradient.
          sampleBilinear(src, width, height, x + gx * disp, y + gy * disp, data, idx);

          // Chromatic silver sheen; glints tied to the real image's highlights.
          const l = lum[p];
          const sheen = l * l;
          const glint = sheen * intensity * 80;
          const shimmer = (rng() - 0.5) * flicker * 255;
          data[idx] = clampByte(data[idx] * 0.93 + glint + shimmer);
          data[idx + 1] = clampByte(data[idx + 1] * 0.97 + glint + shimmer);
          data[idx + 2] = clampByte(data[idx + 2] * 1.0 + glint * 1.15 + shimmer);
        }
      }
    } finally {
      pool.release(src);
    }
  };
};

export const createIridescentSheenEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const hueShift = settings.hueShift ?? 30;
    const intensity = settings.intensity ?? 0.5;
    const contrast = settings.contrast ?? 0.4;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const luminance = (max + min) / 510;
      const sheen = Math.sin(luminance * Math.PI) * intensity;

      // Screen a hue-dependent reflection into the remaining headroom.
      // Adding a constant white highlight clipped away midtone detail.
      const hue = 0.6 + (Math.sin(luminance * Math.PI * 2) * hueShift) / 180;
      const tint = hslToRgb((hue + 1) % 1, contrast, 0.5);
      data[i] = lerp(r, 255, sheen * tint.r);
      data[i + 1] = lerp(g, 255, sheen * tint.g);
      data[i + 2] = lerp(b, 255, sheen * tint.b);
    }
  };
};

export const createCrystalFacetEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const cellSize = clamp(Math.round(settings.cellSize ?? 22), 6, 64);
    const variation = clamp(settings.variation ?? 0.4, 0, 1);
    const edge = clamp(settings.edge ?? 0.5, 0, 1);
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    try {
      original.set(data);
      const vg = buildVoronoiGrid(width, height, cellSize, rng);
      const { sumR, sumG, sumB, cnt, nearestIdx, edgeGap } = assignVoronoi(
        original,
        width,
        height,
        vg
      );

      const edgeThresh = edge > 0 ? 0.75 + edge * 2.5 : 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const idx = p * 4;
          const a = original[idx + 3];
          if (a === 0) continue;
          const ci = nearestIdx[p];
          const c = cnt[ci] || 1;
          let r = sumR[ci] / c;
          let g = sumG[ci] / c;
          let b = sumB[ci] / c;

          // Deterministic per-facet shimmer from the facet index (not position).
          const hb = ((Math.imul(ci + 1, 2654435761) >>> 9) & 0xffff) / 0xffff;
          const ht = ((Math.imul(ci + 7, 40503) >>> 7) & 0xffff) / 0xffff;
          const bright = 1 + (hb - 0.5) * variation * 0.5;
          const tint = (ht - 0.5) * variation * 28;
          r = r * bright + tint;
          g = g * bright;
          b = b * bright - tint;

          // Thin BRIGHT facet edges where nearest/2nd-nearest are near-equal.
          if (edgeThresh > 0 && edgeGap[p] < edgeThresh) {
            const t = 1 - edgeGap[p] / edgeThresh;
            const glow = t * t * edge * 140;
            r += glow;
            g += glow;
            b += glow;
          }

          data[idx] = clampByte(r);
          data[idx + 1] = clampByte(g);
          data[idx + 2] = clampByte(b);
          data[idx + 3] = a;
        }
      }
    } finally {
      pool.release(original);
    }
  };
};

export const createNeuralDreamEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const style = clamp(settings.style ?? 0.5, 0, 1);
    const noiseAmt = clamp(settings.noise ?? 0.2, 0, 0.5);
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);
    const ox = rng() * 1000;
    const oy = rng() * 1000;

    const pool = getBufferPool();
    const src = pool.acquire(data.length);
    try {
      src.set(data);

      const n = width * height;
      const lum = new Float32Array(n);
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        lum[p] = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) / 255;
      }

      const amp = 6 + style * 22;
      for (let y = 0; y < height; y++) {
        const ym = y > 0 ? y - 1 : 0;
        const yp = y < height - 1 ? y + 1 : height - 1;
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const idx = p * 4;
          if (src[idx + 3] === 0) continue;
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < width - 1 ? x + 1 : width - 1;
          const gx = lum[y * width + xp] - lum[y * width + xm];
          const gy = lum[yp * width + x] - lum[ym * width + x];
          const l = lum[p];

          // Seeded swirling dream field (varies with seed via ox/oy).
          const dn =
            Math.sin((x + ox) * 0.045 + Math.cos((y + oy) * 0.037) * 3.1) *
            Math.cos((y + oy) * 0.041 + (x + ox) * 0.013);

          // Amplitude grows with local luminance; direction follows the contour
          // (perpendicular to the gradient) plus the seeded wobble.
          const aLocal = amp * (0.25 + 0.75 * l);
          const dispX = (-gy * 4 + dn * noiseAmt * 2) * aLocal;
          const dispY = (gx * 4 + dn * noiseAmt * 2) * aLocal;

          sampleBilinear(src, width, height, x + dispX, y + dispY, data, idx);
        }
      }

      // Dreamy chroma lift, scaled by stylisation strength.
      if (style > 0) {
        const s = 1 + style * 0.6;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 0) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const gray = 0.299 * r + 0.587 * g + 0.114 * b;
          data[i] = clampByte(gray + (r - gray) * s);
          data[i + 1] = clampByte(gray + (g - gray) * s);
          data[i + 2] = clampByte(gray + (b - gray) * s);
        }
      }
    } finally {
      pool.release(src);
    }
  };
};

export const createHolographicInterferenceEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const frequency = settings.frequency ?? 5;
    const phaseShift = settings.phaseShift ?? 0.5;

    const pool = getBufferPool();
    const src = pool.acquire(data.length);
    try {
      src.set(data);

      const n = width * height;
      const lum = new Float32Array(n);
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        lum[p] = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) / 255;
      }

      const f = Math.max(1, frequency) * 0.05;
      const ps = phaseShift * Math.PI * 2;
      for (let y = 0; y < height; y++) {
        const ym = y > 0 ? y - 1 : 0;
        const yp = y < height - 1 ? y + 1 : height - 1;
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const idx = p * 4;
          const a = src[idx + 3];
          if (a === 0) continue;
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < width - 1 ? x + 1 : width - 1;
          const gx = lum[y * width + xp] - lum[y * width + xm];
          const gy = lum[yp * width + x] - lum[ym * width + x];
          const gmag = Math.sqrt(gx * gx + gy * gy);
          const gdir = Math.atan2(gy, gx);
          const l = lum[p];

          // Bands run along the contour direction; brightness drives the spectrum.
          const phase = (x * Math.cos(gdir) + y * Math.sin(gdir)) * f + l * 2.5 + ps;
          let t = phase / (Math.PI * 2);
          t -= Math.floor(t);
          const h6 = t * 6;
          const xx = 1 - Math.abs((h6 % 2) - 1);
          let cr = 0;
          let cg = 0;
          let cb = 0;
          if (h6 < 1) {
            cr = 1;
            cg = xx;
          } else if (h6 < 2) {
            cr = xx;
            cg = 1;
          } else if (h6 < 3) {
            cg = 1;
            cb = xx;
          } else if (h6 < 4) {
            cg = xx;
            cb = 1;
          } else if (h6 < 5) {
            cr = xx;
            cb = 1;
          } else {
            cr = 1;
            cb = xx;
          }

          // Foil catches light on contours + highlights.
          const sheen = clamp(0.06 + gmag * 5 + l * 0.4, 0, 1);
          const blend = sheen * 0.55;
          data[idx] = clampByte(src[idx] * (1 - blend) + cr * 255 * blend);
          data[idx + 1] = clampByte(src[idx + 1] * (1 - blend) + cg * 255 * blend);
          data[idx + 2] = clampByte(src[idx + 2] * (1 - blend) + cb * 255 * blend);
          data[idx + 3] = a;
        }
      }
    } finally {
      pool.release(src);
    }
  };
};

export const createMagneticFieldEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const strength = settings.strength ?? 0.5;
    const direction = settings.direction ?? 0.5;

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    // Convert to grayscale first for edge detection
    const edges = new Float32Array(width * height);

    // Sobel edge detection
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        let gx = 0,
          gy = 0;

        // Sobel X kernel
        const kernelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
        const kernelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

        let k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            const gray = (tempData[idx] + tempData[idx + 1] + tempData[idx + 2]) / 3;
            gx += gray * kernelX[k];
            gy += gray * kernelY[k];
            k++;
          }
        }

        edges[y * width + x] = Math.sqrt(gx * gx + gy * gy);
      }
    }

    // Create field lines based on edges
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const edgeStrength = edges[y * width + x] / 255;

        if (edgeStrength > 0.1) {
          // Create flowing field lines
          const angle = Math.atan2(y - height / 2, x - width / 2) + direction * Math.PI;
          const flow = Math.sin(angle * 10 + edgeStrength * 20) * strength;

          // Field line colors (blue to red gradient)
          const fieldIntensity = (flow + 1) * 0.5;

          data[index] = Math.min(255, tempData[index] * 0.3 + fieldIntensity * 255);
          data[index + 1] = Math.min(255, tempData[index + 1] * 0.3 + (1 - fieldIntensity) * 100);
          data[index + 2] = Math.min(255, tempData[index + 2] * 0.3 + (1 - fieldIntensity) * 255);
        } else {
          // Darken non-field areas
          data[index] = tempData[index] * 0.3;
          data[index + 1] = tempData[index + 1] * 0.3;
          data[index + 2] = tempData[index + 2] * 0.3;
        }
      }
    }
  };
};

export const createDoubleExposureEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const offsetX = clamp(settings.offsetX ?? 0.15, -1, 1);
    const offsetY = clamp(settings.offsetY ?? -0.1, -1, 1);
    const opacity = clamp(settings.opacity ?? 0.6, 0, 1);
    const blendMode = Math.floor(settings.blendMode ?? 0);

    const dx = Math.round(offsetX * width * 0.25);
    const dy = Math.round(offsetY * height * 0.25);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);

    try {
      original.set(data);

      const blend = (base: number, overlay: number) => {
        switch (blendMode) {
          case 1:
            return blendMultiply(base, overlay);
          case 2:
            return blendOverlay(base, overlay);
          default:
            return blendScreen(base, overlay);
        }
      };

      for (let y = 0; y < height; y++) {
        const sy = Math.min(height - 1, Math.max(0, y - dy));
        for (let x = 0; x < width; x++) {
          const sx = Math.min(width - 1, Math.max(0, x - dx));
          const i = (y * width + x) * 4;
          const si = (sy * width + sx) * 4;

          const a = original[i + 3];
          if (a === 0) continue;

          const r0 = original[i];
          const g0 = original[i + 1];
          const b0 = original[i + 2];

          const r1 = original[si];
          const g1 = original[si + 1];
          const b1 = original[si + 2];

          const br = blend(r0, r1);
          const bg = blend(g0, g1);
          const bb = blend(b0, b1);

          data[i] = clampByte(lerp(r0, br, opacity));
          data[i + 1] = clampByte(lerp(g0, bg, opacity));
          data[i + 2] = clampByte(lerp(b0, bb, opacity));
          data[i + 3] = a;
        }
      }
    } finally {
      pool.release(original);
    }
  };
};

export const createTopographicContoursEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width } = imageData;
    const contourLevels = Math.floor(settings.contourLevels ?? 10);

    const tempData = new Uint8ClampedArray(data.length);

    // Convert to elevation map based on brightness
    for (let i = 0; i < data.length; i += 4) {
      const brightness = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
      const level = Math.floor(brightness * contourLevels) / contourLevels;

      // Create contour lines
      const nextPixelIdx = i + 4;
      const belowPixelIdx = i + width * 4;

      let isContour = false;

      if (nextPixelIdx < data.length) {
        const nextBrightness =
          (data[nextPixelIdx] * 0.299 +
            data[nextPixelIdx + 1] * 0.587 +
            data[nextPixelIdx + 2] * 0.114) /
          255;
        const nextLevel = Math.floor(nextBrightness * contourLevels) / contourLevels;
        if (Math.abs(level - nextLevel) > 0.01) isContour = true;
      }

      if (belowPixelIdx < data.length) {
        const belowBrightness =
          (data[belowPixelIdx] * 0.299 +
            data[belowPixelIdx + 1] * 0.587 +
            data[belowPixelIdx + 2] * 0.114) /
          255;
        const belowLevel = Math.floor(belowBrightness * contourLevels) / contourLevels;
        if (Math.abs(level - belowLevel) > 0.01) isContour = true;
      }

      if (isContour) {
        // Draw contour lines in dark color
        tempData[i] = 0;
        tempData[i + 1] = 0;
        tempData[i + 2] = 0;
        tempData[i + 3] = data[i + 3]; // Preserve original alpha
      } else {
        // Preserve original image colors with subtle tint based on elevation
        const tintStrength = 0.3;
        const elevationTint = level * 40; // Subtle warm tint based on elevation
        tempData[i] = Math.min(255, data[i] + elevationTint * tintStrength);
        tempData[i + 1] = Math.min(255, data[i + 1] + elevationTint * 0.5 * tintStrength);
        tempData[i + 2] = data[i + 2];
        tempData[i + 3] = data[i + 3]; // Preserve original alpha
      }
    }

    data.set(tempData);
  };
};

export const createWeavePatternEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    // Map 4-16 input to 8-60 pixel weave size
    const sizeInput = settings.weaveSize ?? 8;
    const weaveSize = Math.floor(8 + ((sizeInput - 4) / 12) * 52); // 8 to 60
    // Seeded PRNG so the live preview and the export are byte-identical (fabric grain).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;

        // Position within current weave cell
        const cellX = x % weaveSize;
        const cellY = y % weaveSize;

        // Which thread are we on?
        const xThread = Math.floor(x / weaveSize) % 2;
        const yThread = Math.floor(y / weaveSize) % 2;
        const isWarp = (xThread + yThread) % 2 === 0;

        // Create thread edge darkening (simulate 3D thread overlap)
        const edgeDist = Math.min(cellX, weaveSize - cellX - 1, cellY, weaveSize - cellY - 1);
        const edgeFactor = Math.min(1, edgeDist / (weaveSize * 0.3));

        // Thread highlight/shadow based on weave direction
        let brightness: number;
        if (isWarp) {
          // Warp threads (horizontal) - lit from top-left
          const highlight = (cellX / weaveSize) * 0.3 + 0.85;
          brightness = highlight * edgeFactor + (1 - edgeFactor) * 0.5;
        } else {
          // Weft threads (vertical) - slightly darker, different angle
          const shadow = 1 - (cellY / weaveSize) * 0.25;
          brightness = shadow * 0.85 * edgeFactor + (1 - edgeFactor) * 0.4;
        }

        // Add thread texture lines
        const threadLine = isWarp
          ? Math.sin((cellY / weaveSize) * Math.PI * 4) * 0.1
          : Math.sin((cellX / weaveSize) * Math.PI * 4) * 0.1;

        brightness = brightness + threadLine;

        // Apply color with fabric desaturation
        const r = tempData[idx];
        const g = tempData[idx + 1];
        const b = tempData[idx + 2];

        // Slight desaturation for fabric look
        const gray = r * 0.299 + g * 0.587 + b * 0.114;
        const saturation = 0.7;

        data[idx] = Math.min(
          255,
          Math.max(0, (r * saturation + gray * (1 - saturation)) * brightness)
        );
        data[idx + 1] = Math.min(
          255,
          Math.max(0, (g * saturation + gray * (1 - saturation)) * brightness)
        );
        data[idx + 2] = Math.min(
          255,
          Math.max(0, (b * saturation + gray * (1 - saturation)) * brightness)
        );

        // Subtle fabric grain noise
        const noise = (rng() - 0.5) * 8;
        data[idx] = clampByte(data[idx] + noise);
        data[idx + 1] = clampByte(data[idx + 1] + noise);
        data[idx + 2] = clampByte(data[idx + 2] + noise);
      }
    }
  };
};

import { getBufferPool } from '../../performance/BufferPool';
import { makeExposureLUT, mulberry32 } from '../color-space';
import type { KonvaImageData } from '../types';
import { clampByte, applyOpacityBlend } from './helpers';
import { FILM_STOCKS } from '../filmStocksData';
import { applyFilmStock } from '../film/substrate';
import { createVignetteEffect } from './opticsEngines';

export const createUnifiedVintageEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const intensity = settings.intensity ?? 0.7;
    const vignette = settings.vignette ?? 0.5;
    const grain = settings.grain ?? 0.3;
    const scratches = settings.scratches ?? 0;
    const fade = settings.fade ?? 0;
    const warmth = (settings.warmth ?? 0.5) - 0.5; // -0.5 to 0.5
    const opacity = settings.opacity ?? 1;
    // Seeded PRNG so the live preview and the export are byte-identical (scratches, grain).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const pool = getBufferPool();
    const original = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      if (original) {
        original.set(data);
      }

      // Apply base color transformation based on preset
      switch (preset) {
        case 0: // Sepia
          applySepiaTone(data, intensity);
          break;
        case 1: // Old Photo
          applyOldPhotoTone(data, intensity, fade);
          break;
        case 2: // Faded Film
          applyFadedFilm(data, intensity, fade);
          break;
        case 3: // Cross Process
          applyCrossProcess(data, intensity);
          break;
        case 4: // Scratched Film
          applyScratchedFilm(data, width, height, intensity, scratches, rng);
          break;
        case 5: // Instant/Polaroid
          applyPolaroid(data, intensity, warmth);
          break;
      }

      // Apply common vintage effects
      if (warmth !== 0) {
        applyWarmth(data, warmth);
      }

      if (grain > 0) {
        applyFilmGrain(data, grain, rng);
      }

      if (vignette > 0) {
        applyVintageVignette(data, width, height, vignette);
      }

      // Apply opacity blending with original
      if (original) {
        applyOpacityBlend(data, original, opacity);
      }
    } finally {
      if (original) {
        pool.release(original);
      }
    }
  };
};

const applySepiaTone = (data: Uint8ClampedArray, intensity: number) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const gray = r * 0.299 + g * 0.587 + b * 0.114;

    const sepiaR = gray * 1.2;
    const sepiaG = gray * 0.9;
    const sepiaB = gray * 0.6;

    data[i] = Math.min(255, r * (1 - intensity) + sepiaR * intensity);
    data[i + 1] = Math.min(255, g * (1 - intensity) + sepiaG * intensity);
    data[i + 2] = Math.min(255, b * (1 - intensity) + sepiaB * intensity);
  }
};

const applyOldPhotoTone = (data: Uint8ClampedArray, intensity: number, fade: number) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const gray = r * 0.299 + g * 0.587 + b * 0.114;

    // Warm sepia with slight fade
    let newR = gray * 1.1 + 20;
    let newG = gray * 0.95 + 10;
    let newB = gray * 0.7;

    // Apply fade (lift blacks)
    const fadeAmount = fade * 50;
    newR = Math.min(255, newR + fadeAmount);
    newG = Math.min(255, newG + fadeAmount);
    newB = Math.min(255, newB + fadeAmount);

    data[i] = Math.min(255, r * (1 - intensity) + newR * intensity);
    data[i + 1] = Math.min(255, g * (1 - intensity) + newG * intensity);
    data[i + 2] = Math.min(255, b * (1 - intensity) + newB * intensity);
  }
};

const applyFadedFilm = (data: Uint8ClampedArray, intensity: number, fade: number) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];

    // Reduce contrast and shift colors
    const contrast = 1 - intensity * 0.3;
    const fadeAmount = (fade + intensity * 0.3) * 30;

    let newR = (r - 128) * contrast + 128 + fadeAmount;
    const newG = (g - 128) * contrast + 128 + fadeAmount * 0.9;
    let newB = (b - 128) * contrast + 128 + fadeAmount * 0.8;

    // Slight cyan shadows, yellow highlights
    if (newR < 128) newB += intensity * 10;
    else newR += intensity * 10;

    data[i] = clampByte(newR);
    data[i + 1] = clampByte(newG);
    data[i + 2] = clampByte(newB);
  }
};

const applyCrossProcess = (data: Uint8ClampedArray, intensity: number) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];

    // Cross-process: boost contrast, shift colors
    const newR = r * 1.1 + (r > 128 ? 20 : -10);
    const newG = g * 0.9;
    const newB = b * 1.2 + (b < 128 ? 30 : 0);

    data[i] = clampByte(r * (1 - intensity) + newR * intensity);
    data[i + 1] = clampByte(g * (1 - intensity) + newG * intensity);
    data[i + 2] = clampByte(b * (1 - intensity) + newB * intensity);
  }
};

const applyScratchedFilm = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number,
  scratchAmount: number,
  rng: () => number
) => {
  // Apply base sepia
  applySepiaTone(data, intensity * 0.7);

  // Add scratches
  const numScratches = Math.floor(scratchAmount * 20);
  for (let s = 0; s < numScratches; s++) {
    const scratchX = Math.floor(rng() * width);
    const scratchWidth = rng() < 0.5 ? 1 : 2;

    for (let y = 0; y < height; y++) {
      if (rng() < 0.95) {
        // Make scratches slightly discontinuous
        for (let dx = 0; dx < scratchWidth; dx++) {
          const x = scratchX + dx;
          if (x >= 0 && x < width) {
            const idx = (y * width + x) * 4;
            const brightness = 200 + Math.floor(rng() * 55);
            data[idx] = Math.min(255, data[idx] + (brightness - data[idx]) * 0.5);
            data[idx + 1] = Math.min(255, data[idx + 1] + (brightness - data[idx + 1]) * 0.5);
            data[idx + 2] = Math.min(255, data[idx + 2] + (brightness - data[idx + 2]) * 0.5);
          }
        }
      }
    }
  }
};

const applyPolaroid = (data: Uint8ClampedArray, intensity: number, warmth: number) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];

    // Polaroid look: slightly faded, warm tones, reduced contrast
    const contrast = 0.9;
    let newR = (r - 128) * contrast + 128 + 10;
    const newG = (g - 128) * contrast + 128 + 5;
    let newB = (b - 128) * contrast + 128 - 10;

    // Add warmth
    newR += warmth * 30;
    newB -= warmth * 20;

    data[i] = clampByte(r * (1 - intensity) + newR * intensity);
    data[i + 1] = clampByte(g * (1 - intensity) + newG * intensity);
    data[i + 2] = clampByte(b * (1 - intensity) + newB * intensity);
  }
};

const applyWarmth = (data: Uint8ClampedArray, warmth: number) => {
  const shift = warmth * 30;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clampByte(data[i] + shift);
    data[i + 2] = clampByte(data[i + 2] - shift * 0.5);
  }
};

const applyFilmGrain = (data: Uint8ClampedArray, amount: number, rng: () => number) => {
  const grainStrength = amount * 40;
  for (let i = 0; i < data.length; i += 4) {
    const noise = (rng() - 0.5) * grainStrength;
    data[i] = clampByte(data[i] + noise);
    data[i + 1] = clampByte(data[i + 1] + noise);
    data[i + 2] = clampByte(data[i + 2] + noise);
  }
};

const applyVintageVignette = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number
) => {
  const centerX = width / 2;
  const centerY = height / 2;
  const maxDist = Math.sqrt(centerX * centerX + centerY * centerY);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - centerX;
      const dy = y - centerY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const factor = 1 - (dist / maxDist) * amount;

      const idx = (y * width + x) * 4;
      data[idx] *= factor;
      data[idx + 1] *= factor;
      data[idx + 2] *= factor;
    }
  }
};

export const createUnifiedFilmEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const recipe = FILM_STOCKS[preset] ?? FILM_STOCKS[0];
    const grainScale = (settings.grain ?? 100) / 100; // % of the stock's documented grain
    const halationScale = (settings.halation ?? 100) / 100; // % of the stock's halation
    const strength = (settings.strength ?? 100) / 100; // blend with the original
    const exposure = settings.exposure ?? 0; // -2..+2 stops
    const fade = (settings.fade ?? 0) / 100;
    const seed = Math.floor(settings.seed ?? 1);

    // Snapshot the untouched original for the final strength blend.
    const original = strength < 1 ? Uint8ClampedArray.from(data) : null;

    // Exposure pre-step in LINEAR light (a stop is a radiance multiply, so it
    // must happen on linearized values; multiplying the gamma byte blows
    // mid-gray to white at +1 stop). Precompute a byte->byte LUT.
    if (exposure !== 0) {
      const expLUT = makeExposureLUT(exposure);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = expLUT[data[i]];
        data[i + 1] = expLUT[data[i + 1]];
        data[i + 2] = expLUT[data[i + 2]];
      }
    }

    // Clone the recipe so the grain/halation sliders scale the documented
    // defaults rather than replacing them.
    const scaled = { ...recipe };
    if (recipe.grain) {
      scaled.grain = {
        ...recipe.grain,
        intensity: (recipe.grain.intensity ?? 0) * grainScale,
        seed,
      };
    }
    if (recipe.halation) {
      scaled.halation = {
        ...recipe.halation,
        intensity: (recipe.halation.intensity ?? 0) * halationScale,
      };
    }

    // Apply the full documented look: linear WB/matrix -> per-channel
    // characteristic curve (toe+shoulder) -> saturation -> halation -> seeded grain.
    applyFilmStock(data, width, height, scaled, { strength: 1, grainSeed: seed });

    // Optional aged-film fade on top.
    if (fade > 0) {
      applyFilmFade(data, width, height, fade);
    }

    // Final strength blend with the original input.
    if (original) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = data[i] * strength + original[i] * (1 - strength);
        data[i + 1] = data[i + 1] * strength + original[i + 1] * (1 - strength);
        data[i + 2] = data[i + 2] * strength + original[i + 2] * (1 - strength);
      }
    }
  };
};

const applyFilmFade = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  intensity: number
) => {
  for (let i = 0; i < data.length; i += 4) {
    // Lift blacks
    data[i] = clampByte(data[i] + intensity * 30);
    data[i + 1] = clampByte(data[i + 1] + intensity * 28);
    data[i + 2] = clampByte(data[i + 2] + intensity * 25);

    // Reduce contrast
    data[i] = clampByte(128 + (data[i] - 128) * (1 - intensity * 0.3));
    data[i + 1] = clampByte(128 + (data[i + 1] - 128) * (1 - intensity * 0.3));
    data[i + 2] = clampByte(128 + (data[i + 2] - 128) * (1 - intensity * 0.3));

    // Slight color shift (aged film tends to shift magenta/yellow)
    data[i] = clampByte(data[i] + intensity * 5);
    data[i + 2] = clampByte(data[i + 2] - intensity * 8);
  }
};

export const createOldPhotoEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const sepiaAmount = settings.sepia ?? 0.6;
    const noiseAmount = settings.noise ?? 0.1;
    const vignetteAmount = settings.vignette ?? 0.4;
    // Seeded PRNG so the live preview and the export are byte-identical (film noise).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    // 1. Apply Sepia (Custom implementation)
    if (sepiaAmount > 0) {
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];

        const tr = 0.393 * r + 0.769 * g + 0.189 * b;
        const tg = 0.349 * r + 0.686 * g + 0.168 * b;
        const tb = 0.272 * r + 0.534 * g + 0.131 * b;

        // Lerp between original and sepia based on amount
        data[i] = r * (1 - sepiaAmount) + tr * sepiaAmount;
        data[i + 1] = g * (1 - sepiaAmount) + tg * sepiaAmount;
        data[i + 2] = b * (1 - sepiaAmount) + tb * sepiaAmount;

        // Clamp values
        data[i] = Math.min(255, data[i]);
        data[i + 1] = Math.min(255, data[i + 1]);
        data[i + 2] = Math.min(255, data[i + 2]);
      }
    }

    // 2. Apply Noise (Custom implementation)
    if (noiseAmount > 0) {
      const noiseFactor = noiseAmount * 255 * 0.5; // Scale noise
      for (let i = 0; i < data.length; i += 4) {
        const rand = (rng() - 0.5) * noiseFactor;
        data[i] = Math.min(255, Math.max(0, data[i] + rand));
        data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + rand));
        data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + rand));
      }
    }

    // 3. Apply Vignette (using the existing vignette function logic)
    if (vignetteAmount > 0) {
      const vignetteFunc = createVignetteEffect({ amount: vignetteAmount, falloff: 0.6 });
      vignetteFunc(imageData); // Apply vignette to the already modified data
    }
  };
};

export const createScratchedFilmEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const scratchDensity = settings.scratchDensity ?? 0.02;
    const dustOpacity = settings.dustOpacity ?? 0.1;
    const flicker = settings.flicker ?? 0.03;
    // Seeded PRNG so the live preview and the export are byte-identical
    // (flicker, scratches, dust).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    // Apply flicker (slight random brightness change per frame)
    const flickerAmount = (rng() - 0.5) * flicker * 2;
    const brightnessMultiplier = 1.0 + flickerAmount;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = Math.min(255, data[i] * brightnessMultiplier);
      data[i + 1] = Math.min(255, data[i + 1] * brightnessMultiplier);
      data[i + 2] = Math.min(255, data[i + 2] * brightnessMultiplier);
    }

    // Add scratches
    const numScratches = Math.floor(width * height * scratchDensity * 0.01); // Adjust density scaling
    for (let i = 0; i < numScratches; i++) {
      const startX = rng() * width;
      const scratchLength = height * (0.2 + rng() * 0.8);
      const scratchColor = rng() * 50 + 20; // Darkish gray scratches
      for (let y = 0; y < scratchLength; y++) {
        const currentY = Math.floor(y + rng() * (height - scratchLength));
        if (currentY < 0 || currentY >= height) continue;
        const currentX = Math.floor(startX + (rng() - 0.5) * 2); // Slight horizontal jitter
        if (currentX < 0 || currentX >= width) continue;

        const index = (currentY * width + currentX) * 4;
        data[index] = scratchColor;
        data[index + 1] = scratchColor;
        data[index + 2] = scratchColor;
      }
    }

    // Add dust
    const numDust = Math.floor(width * height * 0.01); // Fixed dust amount for now
    for (let i = 0; i < numDust; i++) {
      const x = Math.floor(rng() * width);
      const y = Math.floor(rng() * height);
      const index = (y * width + x) * 4;
      const dustValue = rng() * 50; // Dark dust
      // Simple blend (could be improved)
      data[index] = data[index] * (1 - dustOpacity) + dustValue * dustOpacity;
      data[index + 1] = data[index + 1] * (1 - dustOpacity) + dustValue * dustOpacity;
      data[index + 2] = data[index + 2] * (1 - dustOpacity) + dustValue * dustOpacity;
    }
  };
};

export const createRetroRasterEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const cellSize = Math.max(1, settings.cellSize ?? 5);
    const angle = (settings.angle ?? 15) * (Math.PI / 180);
    const contrast = settings.contrast ?? 0.8;

    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    const temp = new Uint8ClampedArray(data.length);
    temp.set(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const rotatedX = Math.floor((x * cos + y * sin) / cellSize) * cellSize;
        const rotatedY = Math.floor((-x * sin + y * cos) / cellSize) * cellSize;

        const baseX = Math.min(width - 1, Math.max(0, rotatedX));
        const baseY = Math.min(height - 1, Math.max(0, rotatedY));
        const srcIndex = (baseY * width + baseX) * 4;
        const dstIndex = (y * width + x) * 4;

        const luminance = (temp[srcIndex] + temp[srcIndex + 1] + temp[srcIndex + 2]) / 3;
        const tinted = luminance * contrast + temp[srcIndex] * (1 - contrast);

        data[dstIndex] = data[dstIndex + 1] = data[dstIndex + 2] = clampByte(tinted);
      }
    }
  };
};

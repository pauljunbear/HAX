import { gaussianBlurLinear } from '../../performance/OptimizedBlur';
import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import type { KonvaImageData } from '../types';
import { clamp, clampByte, lerp, applyOpacityBlend, hslToRgb } from './helpers';

export const createBrokenGlassEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const crackDensity = Math.max(3, Math.min(25, Math.floor(settings.density ?? 12)));
    const displacement = Math.max(0, Math.min(30, settings.displacement ?? 8));
    const glassThickness = (settings.thickness ?? 50) / 100;
    const impactX = (settings.impactX ?? 50) / 100;
    const impactY = (settings.impactY ?? 50) / 100;
    const chromaticAmount = (settings.chromatic ?? 30) / 100;
    const opacity = settings.opacity ?? 1;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const originalForBlend = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      original.set(data);
      if (originalForBlend) originalForBlend.set(data);

      // Generate Voronoi cell centers for glass shards
      const impactCenterX = width * impactX;
      const impactCenterY = height * impactY;

      // Create shard centers radiating from impact point
      const shardCenters: Array<{ x: number; y: number; id: number }> = [];
      const numShards = crackDensity * crackDensity;

      // Seed random for consistent results
      const seededRandom = (seed: number) => {
        const x = Math.sin(seed * 12.9898 + seed * 78.233) * 43758.5453;
        return x - Math.floor(x);
      };

      for (let i = 0; i < numShards; i++) {
        // Distribute shards with more density near impact
        const angle = seededRandom(i * 2) * Math.PI * 2;
        const distFactor = seededRandom(i * 3);
        const maxDist = Math.sqrt(width * width + height * height) / 2;
        const dist = distFactor * distFactor * maxDist; // More shards near center

        const x = impactCenterX + Math.cos(angle) * dist + (seededRandom(i * 5) - 0.5) * 100;
        const y = impactCenterY + Math.sin(angle) * dist + (seededRandom(i * 7) - 0.5) * 100;

        if (x >= 0 && x < width && y >= 0 && y < height) {
          shardCenters.push({ x, y, id: i });
        }
      }

      // Add edge shards
      for (let i = 0; i < crackDensity * 2; i++) {
        shardCenters.push({ x: seededRandom(i + 100) * width, y: 0, id: numShards + i });
        shardCenters.push({
          x: seededRandom(i + 200) * width,
          y: height - 1,
          id: numShards + i + crackDensity * 2,
        });
        shardCenters.push({
          x: 0,
          y: seededRandom(i + 300) * height,
          id: numShards + i + crackDensity * 4,
        });
        shardCenters.push({
          x: width - 1,
          y: seededRandom(i + 400) * height,
          id: numShards + i + crackDensity * 6,
        });
      }

      // Pre-compute shard assignments and crack detection
      const shardMap = new Int32Array(width * height);
      const crackMap = new Float32Array(width * height);

      // Assign each pixel to nearest shard (Voronoi)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let minDist = Infinity;
          let secondMinDist = Infinity;
          let nearestShard = 0;

          for (let s = 0; s < shardCenters.length; s++) {
            const dx = x - shardCenters[s].x;
            const dy = y - shardCenters[s].y;
            const dist = dx * dx + dy * dy;

            if (dist < minDist) {
              secondMinDist = minDist;
              minDist = dist;
              nearestShard = shardCenters[s].id;
            } else if (dist < secondMinDist) {
              secondMinDist = dist;
            }
          }

          const idx = y * width + x;
          shardMap[idx] = nearestShard;

          // Crack intensity based on distance to cell edge
          const edgeDist = Math.sqrt(secondMinDist) - Math.sqrt(minDist);
          crackMap[idx] = Math.max(0, 1 - edgeDist / 3);
        }
      }

      // Apply effect
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const idx = y * width + x;
          const crack = crackMap[idx];
          const shardId = shardMap[idx];

          // Calculate displacement based on shard
          const shardAngle = seededRandom(shardId * 17) * Math.PI * 2;
          const shardDisp = seededRandom(shardId * 23) * displacement;

          // Distance from impact affects displacement
          const distFromImpact = Math.sqrt((x - impactCenterX) ** 2 + (y - impactCenterY) ** 2);
          const maxDist = Math.sqrt(width * width + height * height) / 2;
          const dispFactor = Math.min(1, distFromImpact / maxDist);

          const dispX = Math.cos(shardAngle) * shardDisp * dispFactor;
          const dispY = Math.sin(shardAngle) * shardDisp * dispFactor;

          // Sample with displacement
          const srcX = clamp(Math.round(x + dispX), 0, width - 1);
          const srcY = clamp(Math.round(y + dispY), 0, height - 1);
          const srcI = (srcY * width + srcX) * 4;

          // Chromatic aberration on edges
          let finalR, finalG, finalB;

          if (chromaticAmount > 0 && crack > 0.3) {
            const caOffset = Math.round(chromaticAmount * crack * 5);
            const srcIR = (srcY * width + clamp(srcX + caOffset, 0, width - 1)) * 4;
            const srcIB = (srcY * width + clamp(srcX - caOffset, 0, width - 1)) * 4;

            finalR = original[srcIR];
            finalG = original[srcI + 1];
            finalB = original[srcIB + 2];
          } else {
            finalR = original[srcI];
            finalG = original[srcI + 1];
            finalB = original[srcI + 2];
          }

          // Glass highlights on cracks
          if (crack > 0.5) {
            const highlight = (crack - 0.5) * 2 * glassThickness;

            // Bright highlight on one side
            const highlightAngle = seededRandom(shardId * 31);
            if (highlightAngle > 0.5) {
              finalR = clampByte(finalR + highlight * 200);
              finalG = clampByte(finalG + highlight * 200);
              finalB = clampByte(finalB + highlight * 200);
            } else {
              // Dark edge on other side
              finalR = clampByte(finalR * (1 - highlight * 0.5));
              finalG = clampByte(finalG * (1 - highlight * 0.5));
              finalB = clampByte(finalB * (1 - highlight * 0.5));
            }
          }

          // Draw crack lines
          if (crack > 0.7) {
            const crackIntensity = (crack - 0.7) / 0.3;
            // Dark crack line
            finalR = clampByte(lerp(finalR, 20, crackIntensity * 0.8));
            finalG = clampByte(lerp(finalG, 20, crackIntensity * 0.8));
            finalB = clampByte(lerp(finalB, 25, crackIntensity * 0.8));
          }

          // Subtle refraction tint per shard
          const shardTint = seededRandom(shardId * 41) * 0.1;
          finalR = clampByte(finalR * (1 + shardTint - 0.05));
          finalG = clampByte(finalG * (1 + shardTint * 0.5 - 0.025));
          finalB = clampByte(finalB * (1 - shardTint + 0.05));

          data[i] = finalR;
          data[i + 1] = finalG;
          data[i + 2] = finalB;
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

export const createFrostedGlassEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const frostAmount = (settings.frost ?? 50) / 100;
    const textureScale = Math.max(1, Math.min(50, settings.scale ?? 10));
    const clarity = (settings.clarity ?? 0) / 100; // Center clarity
    const claritySize = (settings.claritySize ?? 30) / 100;
    const tint = (settings.tint ?? 0) / 100; // Blue-ish tint for glass
    const opacity = settings.opacity ?? 1;

    if (frostAmount === 0) return;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const blurred = pool.acquire(data.length);
    const originalForBlend = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      original.set(data);
      if (originalForBlend) originalForBlend.set(data);

      // Generate Perlin-like noise for displacement
      const seededRandom = (x: number, y: number) => {
        const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        return n - Math.floor(n);
      };

      // Smooth noise function (interpolated)
      const smoothNoise = (x: number, y: number) => {
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const fx = x - x0;
        const fy = y - y0;

        // Smooth interpolation
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);

        const n00 = seededRandom(x0, y0);
        const n10 = seededRandom(x0 + 1, y0);
        const n01 = seededRandom(x0, y0 + 1);
        const n11 = seededRandom(x0 + 1, y0 + 1);

        const nx0 = n00 * (1 - sx) + n10 * sx;
        const nx1 = n01 * (1 - sx) + n11 * sx;

        return nx0 * (1 - sy) + nx1 * sy;
      };

      // Fractal Brownian Motion for more natural texture
      const fbm = (x: number, y: number, octaves: number) => {
        let value = 0;
        let amplitude = 0.5;
        let frequency = 1;
        let maxValue = 0;

        for (let i = 0; i < octaves; i++) {
          value += smoothNoise(x * frequency, y * frequency) * amplitude;
          maxValue += amplitude;
          amplitude *= 0.5;
          frequency *= 2;
        }

        return value / maxValue;
      };

      // First pass: Apply displacement based on noise
      const maxDisplacement = frostAmount * 15; // Max pixel displacement
      const displaced = pool.acquire(data.length);

      const centerX = width / 2;
      const centerY = height / 2;
      const maxRadius = Math.sqrt(centerX * centerX + centerY * centerY);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;

          // Calculate distance from center for clarity gradient
          const dx = x - centerX;
          const dy = y - centerY;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const normalizedDist = dist / maxRadius;

          // Clarity falloff - center is clearer
          let localFrost = frostAmount;
          if (clarity > 0) {
            const clarityFalloff = Math.max(0, 1 - normalizedDist / claritySize);
            localFrost = frostAmount * (1 - clarity * clarityFalloff * clarityFalloff);
          }

          // Get noise-based displacement
          const noiseX = fbm(x / textureScale, y / textureScale, 3);
          const noiseY = fbm(x / textureScale + 100, y / textureScale + 100, 3);

          const dispX = (noiseX - 0.5) * 2 * maxDisplacement * localFrost;
          const dispY = (noiseY - 0.5) * 2 * maxDisplacement * localFrost;

          // Sample from displaced position
          const srcX = Math.max(0, Math.min(width - 1, Math.round(x + dispX)));
          const srcY = Math.max(0, Math.min(height - 1, Math.round(y + dispY)));
          const srcI = (srcY * width + srcX) * 4;

          displaced[i] = original[srcI];
          displaced[i + 1] = original[srcI + 1];
          displaced[i + 2] = original[srcI + 2];
          displaced[i + 3] = original[srcI + 3];
        }
      }

      // Second pass: Apply blur based on frost amount
      const blurRadius = Math.floor(frostAmount * 8);
      if (blurRadius > 0) {
        // Box blur (separable for performance)
        const temp = pool.acquire(data.length);

        // Horizontal pass
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            let r = 0,
              g = 0,
              b = 0,
              a = 0,
              count = 0;

            // Calculate local blur based on clarity
            const dx = x - centerX;
            const dy = y - centerY;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const normalizedDist = dist / maxRadius;

            let localBlur = blurRadius;
            if (clarity > 0) {
              const clarityFalloff = Math.max(0, 1 - normalizedDist / claritySize);
              localBlur = Math.floor(blurRadius * (1 - clarity * clarityFalloff * clarityFalloff));
            }

            for (let kx = -localBlur; kx <= localBlur; kx++) {
              const sx = Math.max(0, Math.min(width - 1, x + kx));
              const si = (y * width + sx) * 4;
              r += displaced[si];
              g += displaced[si + 1];
              b += displaced[si + 2];
              a += displaced[si + 3];
              count++;
            }

            temp[i] = r / count;
            temp[i + 1] = g / count;
            temp[i + 2] = b / count;
            temp[i + 3] = a / count;
          }
        }

        // Vertical pass
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            let r = 0,
              g = 0,
              b = 0,
              a = 0,
              count = 0;

            // Calculate local blur based on clarity
            const dx = x - centerX;
            const dy = y - centerY;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const normalizedDist = dist / maxRadius;

            let localBlur = blurRadius;
            if (clarity > 0) {
              const clarityFalloff = Math.max(0, 1 - normalizedDist / claritySize);
              localBlur = Math.floor(blurRadius * (1 - clarity * clarityFalloff * clarityFalloff));
            }

            for (let ky = -localBlur; ky <= localBlur; ky++) {
              const sy = Math.max(0, Math.min(height - 1, y + ky));
              const si = (sy * width + x) * 4;
              r += temp[si];
              g += temp[si + 1];
              b += temp[si + 2];
              a += temp[si + 3];
              count++;
            }

            blurred[i] = r / count;
            blurred[i + 1] = g / count;
            blurred[i + 2] = b / count;
            blurred[i + 3] = a / count;
          }
        }

        pool.release(temp);
      } else {
        blurred.set(displaced);
      }

      pool.release(displaced);

      // Apply result with optional glass tint
      for (let i = 0; i < data.length; i += 4) {
        let r = blurred[i];
        let g = blurred[i + 1];
        let b = blurred[i + 2];

        // Subtle blue-ish glass tint
        if (tint > 0) {
          r = r * (1 - tint * 0.1);
          g = g * (1 - tint * 0.05);
          b = b * (1 + tint * 0.05);
        }

        // Add subtle specular highlight based on noise
        const px = (i / 4) % width;
        const py = Math.floor(i / 4 / width);
        const highlight = smoothNoise((px / textureScale) * 2, (py / textureScale) * 2);
        if (highlight > 0.7) {
          const highlightStrength = ((highlight - 0.7) / 0.3) * frostAmount * 30;
          r = Math.min(255, r + highlightStrength);
          g = Math.min(255, g + highlightStrength);
          b = Math.min(255, b + highlightStrength);
        }

        data[i] = clampByte(r);
        data[i + 1] = clampByte(g);
        data[i + 2] = clampByte(b);
      }

      // Apply opacity blend
      if (originalForBlend && opacity < 1) {
        applyOpacityBlend(data, originalForBlend, opacity);
      }
    } finally {
      pool.release(original);
      pool.release(blurred);
      if (originalForBlend) pool.release(originalForBlend);
    }
  };
};

export const createBioluminescenceEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const glowIntensity = settings.glowIntensity ?? 0.5;
    const glowSpread = settings.glowSpread ?? 0.5;
    // Seeded PRNG so the live preview and the export are byte-identical (sparkle particles).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const glowLayer = pool.acquire(data.length);

    try {
      original.set(data);

      // Brightness threshold scales with intensity
      const brightnessThreshold = 0.3 + (1 - glowIntensity) * 0.4;

      // Extract glow sources - bright/saturated areas with bioluminescent color shift
      for (let i = 0; i < data.length; i += 4) {
        const r = original[i];
        const g = original[i + 1];
        const b = original[i + 2];
        const brightness = (r * 0.299 + g * 0.587 + b * 0.114) / 255;

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const saturation = maxC > 0 ? (maxC - minC) / maxC : 0;

        const glowFactor =
          brightness > brightnessThreshold
            ? (brightness - brightnessThreshold) / (1 - brightnessThreshold)
            : 0;
        const satGlow = saturation > 0.3 ? saturation * 0.5 : 0;
        const combinedGlow = Math.min(1, glowFactor + satGlow);

        if (combinedGlow > 0.1) {
          // Bioluminescent color shift - push towards cyan/blue-green
          glowLayer[i] = (r * 0.3 + 20) * combinedGlow;
          glowLayer[i + 1] = (g * 0.8 + b * 0.3 + 100) * combinedGlow;
          glowLayer[i + 2] = (b * 0.7 + g * 0.4 + 80) * combinedGlow;
          glowLayer[i + 3] = 255;
        } else {
          glowLayer[i] = 0;
          glowLayer[i + 1] = 0;
          glowLayer[i + 2] = 0;
          glowLayer[i + 3] = 255;
        }
      }

      // Blur the glow layer in linear light (bioluminescent glow spreads light)
      const glowRadius = Math.ceil(5 + glowSpread * 55);
      gaussianBlurLinear(glowLayer, width, height, Math.min(glowRadius, 60));

      // Darkness factor for background
      const darknessFactor = 0.05 + (1 - glowSpread) * 0.15;

      // Composite: dark background + blurred glow
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.min(255, original[i] * darknessFactor + glowLayer[i] * glowIntensity * 2);
        data[i + 1] = Math.min(
          255,
          original[i + 1] * darknessFactor + glowLayer[i + 1] * glowIntensity * 2
        );
        data[i + 2] = Math.min(
          255,
          original[i + 2] * (darknessFactor + 0.03) + glowLayer[i + 2] * glowIntensity * 2
        );
      }

      // Add sparkle particles at high intensity
      if (glowIntensity > 0.6) {
        const particleCount = Math.floor((glowIntensity - 0.6) * 300);
        for (let i = 0; i < particleCount; i++) {
          const px = Math.floor(rng() * width);
          const py = Math.floor(rng() * height);
          const idx = (py * width + px) * 4;

          // Only sparkle where there's glow
          if (glowLayer[idx] > 20 || glowLayer[idx + 1] > 20) {
            const sparkle = 50 + rng() * 100;
            data[idx] = Math.min(255, data[idx] + sparkle * 0.3);
            data[idx + 1] = Math.min(255, data[idx + 1] + sparkle);
            data[idx + 2] = Math.min(255, data[idx + 2] + sparkle * 0.8);
          }
        }
      }
    } finally {
      pool.release(original);
      pool.release(glowLayer);
    }
  };
};

export const createNeonGlowEdgesEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    // Map 1-10 to actual glow radius of 5-50 pixels
    const glowInput = settings.glowWidth ?? 5;
    const glowRadius = Math.floor(5 + (glowInput - 1) * 5); // 5 to 50
    const glowIntensity = settings.glowIntensity ?? 0.5;

    const pool = getBufferPool();
    const original = pool.acquire(data.length);
    const glowLayer = pool.acquire(data.length);

    try {
      original.set(data);

      // Edge detection with Sobel
      const kernelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
      const kernelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

      // Create colored edge glow layer
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          let gx = 0,
            gy = 0;
          let avgR = 0,
            avgG = 0,
            avgB = 0;

          for (let ky = -1; ky <= 1; ky++) {
            for (let kx = -1; kx <= 1; kx++) {
              const idx = ((y + ky) * width + (x + kx)) * 4;
              const val =
                original[idx] * 0.299 + original[idx + 1] * 0.587 + original[idx + 2] * 0.114;
              const kernelIdx = (ky + 1) * 3 + (kx + 1);
              gx += val * kernelX[kernelIdx];
              gy += val * kernelY[kernelIdx];
              avgR += original[idx];
              avgG += original[idx + 1];
              avgB += original[idx + 2];
            }
          }

          const edgeVal = Math.min(255, Math.sqrt(gx * gx + gy * gy));
          const idx = (y * width + x) * 4;

          if (edgeVal > 20) {
            // Calculate hue from original colors for neon tinting
            avgR /= 9;
            avgG /= 9;
            avgB /= 9;
            const max = Math.max(avgR, avgG, avgB);
            const min = Math.min(avgR, avgG, avgB);
            let h = 0;
            if (max !== min) {
              const d = max - min;
              if (max === avgR) h = ((avgG - avgB) / d + (avgG < avgB ? 6 : 0)) / 6;
              else if (max === avgG) h = ((avgB - avgR) / d + 2) / 6;
              else h = ((avgR - avgG) / d + 4) / 6;
            }

            // Neon color based on hue with variation
            const hue = (h + (x * 0.001 + y * 0.001)) % 1;
            const { r, g, b } = hslToRgb(hue, 1, 0.55);
            const normalizedEdge = edgeVal / 255;

            glowLayer[idx] = r * normalizedEdge * 255;
            glowLayer[idx + 1] = g * normalizedEdge * 255;
            glowLayer[idx + 2] = b * normalizedEdge * 255;
            glowLayer[idx + 3] = 255;
          } else {
            glowLayer[idx] = 0;
            glowLayer[idx + 1] = 0;
            glowLayer[idx + 2] = 0;
            glowLayer[idx + 3] = 255;
          }
        }
      }

      // Blur the glow layer in linear light (neon glow is light spreading)
      gaussianBlurLinear(glowLayer, width, height, glowRadius);

      // Composite: dark background + blurred neon glow
      const bgFactor = 0.08;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.min(255, original[i] * bgFactor + glowLayer[i] * glowIntensity * 2.5);
        data[i + 1] = Math.min(
          255,
          original[i + 1] * bgFactor + glowLayer[i + 1] * glowIntensity * 2.5
        );
        data[i + 2] = Math.min(
          255,
          original[i + 2] * bgFactor + glowLayer[i + 2] * glowIntensity * 2.5
        );
      }
    } finally {
      pool.release(original);
      pool.release(glowLayer);
    }
  };
};

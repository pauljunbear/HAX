import { getBufferPool } from '../../performance/BufferPool';
import { mulberry32 } from '../color-space';
import { sampleBilinear } from '../sampling';
import type { KonvaImageData } from '../types';
import { applyOpacityBlend, reflectedPoint } from './helpers';

export const createSwirlEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    // Convert percentage-based values to actual pixel values
    const radiusPercent = (settings.radius ?? 50) / 100;
    const radius = radiusPercent * Math.min(width, height);
    const strength = settings.strength ?? 5;
    const centerX = ((settings.centerX ?? 50) / 100) * width;
    const centerY = ((settings.centerY ?? 50) / 100) * height;

    const pool = getBufferPool();
    const tempData = pool.acquire(data.length);

    try {
      tempData.set(data);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const dx = x - centerX;
          const dy = y - centerY;
          const distance = Math.sqrt(dx * dx + dy * dy);
          const index = (y * width + x) * 4;

          if (distance < radius) {
            const percent = distance / radius;
            // Angle adjustment based on distance and strength
            const angleOffset = strength * (1.0 - percent); // More twist closer to center
            const originalAngle = Math.atan2(dy, dx);
            const newAngle = originalAngle + angleOffset;

            // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
            const srcX = centerX + Math.cos(newAngle) * distance;
            const srcY = centerY + Math.sin(newAngle) * distance;

            if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
              sampleBilinear(tempData, width, height, srcX, srcY, data, index);
            } else {
              data[index + 3] = 0; // Make out-of-bounds pixels transparent
            }
          }
          // Pixels outside radius are untouched
        }
      }
    } finally {
      pool.release(tempData);
    }
  };
};

export const createMosaicEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const tileSize = Math.max(1, Math.floor(settings.tileSize ?? 10));
    const outputData = new Uint8ClampedArray(data.length); // Write to output, read from original data

    for (let y = 0; y < height; y += tileSize) {
      for (let x = 0; x < width; x += tileSize) {
        let sumR = 0,
          sumG = 0,
          sumB = 0,
          sumA = 0;
        let count = 0;

        // Calculate average color within the tile (reading from original `data`)
        const endY = Math.min(y + tileSize, height);
        const endX = Math.min(x + tileSize, width);
        for (let ty = y; ty < endY; ty++) {
          for (let tx = x; tx < endX; tx++) {
            const index = (ty * width + tx) * 4;
            sumR += data[index];
            sumG += data[index + 1];
            sumB += data[index + 2];
            sumA += data[index + 3];
            count++;
          }
        }

        if (count > 0) {
          const avgR = sumR / count;
          const avgG = sumG / count;
          const avgB = sumB / count;
          const avgA = sumA / count;

          // Fill the tile in the outputData with the average color
          for (let ty = y; ty < endY; ty++) {
            for (let tx = x; tx < endX; tx++) {
              const index = (ty * width + tx) * 4;
              outputData[index] = avgR;
              outputData[index + 1] = avgG;
              outputData[index + 2] = avgB;
              outputData[index + 3] = avgA;
            }
          }
        }
      }
    }
    // Copy the result back to the original data array
    data.set(outputData);
  };
};

export const createKaleidoscopeEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const segments = Math.max(2, Math.floor(settings.segments ?? 6));
    // Convert percentage-based center values
    const centerX = ((settings.centerX ?? 50) / 100) * width;
    const centerY = ((settings.centerY ?? 50) / 100) * height;
    const anglePerSegment = (Math.PI * 2) / segments;

    const pool = getBufferPool();
    const tempData = pool.acquireFrom(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - centerX;
        const dy = y - centerY;
        const angle = Math.atan2(dy, dx);
        const distance = Math.sqrt(dx * dx + dy * dy);

        // Map angle to the first segment, reflecting if needed
        let segmentAngle = ((angle % anglePerSegment) + anglePerSegment) % anglePerSegment;
        if (segmentAngle > anglePerSegment / 2) {
          segmentAngle = anglePerSegment - segmentAngle;
        }

        // Calculate source coordinates (float + bilinear sampling, was nearest-neighbor)
        const srcX = centerX + Math.cos(segmentAngle) * distance;
        const srcY = centerY + Math.sin(segmentAngle) * distance;
        const destIndex = (y * width + x) * 4;

        sampleBilinear(
          tempData,
          width,
          height,
          reflectedPoint(srcX, width),
          reflectedPoint(srcY, height),
          data,
          destIndex
        );
        data[destIndex + 3] = tempData[destIndex + 3];
      }
    }
    pool.release(tempData);
  };
};

export const createUnifiedWarpEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const amount = settings.amount ?? 0.65;
    const centerX = (settings.centerX ?? 0.5) * width;
    const centerY = (settings.centerY ?? 0.5) * height;
    const segments = Math.floor(settings.segments ?? 6);
    const radius = (settings.radius ?? 0.5) * Math.min(width, height);
    const opacity = settings.opacity ?? 1;
    // Seeded PRNG so the live preview and the export are byte-identical (shatter shards).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    switch (preset) {
      case 0: // Pixelate
        applyPixelateWarp(data, tempData, width, height, Math.floor(amount * 50) + 2);
        break;
      case 1: // Swirl
        applySwirlWarp(data, tempData, width, height, amount * 10, centerX, centerY, radius);
        break;
      case 2: // Kaleidoscope
        applyKaleidoscopeWarp(data, tempData, width, height, segments, centerX, centerY);
        break;
      case 3: // Fisheye
        applyFisheyeWarp(data, tempData, width, height, amount * 2, centerX, centerY);
        break;
      case 4: // Spherize
        applySpherizeWarp(data, tempData, width, height, amount, centerX, centerY, radius);
        break;
      case 5: // Pinch/Bulge
        applyPinchBulgeWarp(
          data,
          tempData,
          width,
          height,
          (amount - 0.5) * 2,
          centerX,
          centerY,
          radius
        );
        break;
      case 6: // Wave/Ripple
        applyWaveWarp(data, tempData, width, height, amount * 30, settings.frequency ?? 10);
        break;
      case 7: // Shatter
        applyShatterWarp(data, tempData, width, height, amount, rng);
        break;
    }

    // Apply opacity blending with original (tempData contains original)
    if (opacity < 1) {
      applyOpacityBlend(data, tempData, opacity);
    }
  };
};

const applyPixelateWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  blockSize: number
) => {
  for (let by = 0; by < height; by += blockSize) {
    for (let bx = 0; bx < width; bx += blockSize) {
      let r = 0,
        g = 0,
        b = 0,
        count = 0;

      // Calculate average color of block
      for (let y = by; y < Math.min(by + blockSize, height); y++) {
        for (let x = bx; x < Math.min(bx + blockSize, width); x++) {
          const idx = (y * width + x) * 4;
          r += tempData[idx];
          g += tempData[idx + 1];
          b += tempData[idx + 2];
          count++;
        }
      }

      r = Math.round(r / count);
      g = Math.round(g / count);
      b = Math.round(b / count);

      // Apply average to all pixels in block
      for (let y = by; y < Math.min(by + blockSize, height); y++) {
        for (let x = bx; x < Math.min(bx + blockSize, width); x++) {
          const idx = (y * width + x) * 4;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        }
      }
    }
  }
};

const applySwirlWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  cx: number,
  cy: number,
  radius: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist < radius) {
        const factor = 1 - dist / radius;
        const angle = factor * factor * amount;

        // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
        const srcX = cx + dx * Math.cos(angle) - dy * Math.sin(angle);
        const srcY = cy + dx * Math.sin(angle) + dy * Math.cos(angle);

        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const idx = (y * width + x) * 4;
          const a = data[idx + 3];
          sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
          data[idx + 3] = a;
        }
      }
    }
  }
};

const applyKaleidoscopeWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  segments: number,
  cx: number,
  cy: number
) => {
  const segmentAngle = (2 * Math.PI) / segments;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      let angle = Math.atan2(dy, dx);

      if (angle < 0) angle += 2 * Math.PI;

      // Map to first segment, reflecting if needed
      const segmentIndex = Math.floor(angle / segmentAngle);
      let localAngle = angle - segmentIndex * segmentAngle;

      if (segmentIndex % 2 === 1) {
        localAngle = segmentAngle - localAngle;
      }

      // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
      const srcX = cx + dist * Math.cos(localAngle);
      const srcY = cy + dist * Math.sin(localAngle);

      const idx = (y * width + x) * 4;
      sampleBilinear(
        tempData,
        width,
        height,
        reflectedPoint(srcX, width),
        reflectedPoint(srcY, height),
        data,
        idx
      );
      data[idx + 3] = tempData[idx + 3];
    }
  }
};

const applyFisheyeWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  cx: number,
  cy: number
) => {
  const maxRadius = Math.min(width, height) / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / maxRadius;
      const dy = (y - cy) / maxRadius;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist < 1) {
        const factor = 1 / (1 + amount * (1 - dist * dist));
        // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
        const srcX = cx + dx * factor * maxRadius;
        const srcY = cy + dy * factor * maxRadius;

        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const idx = (y * width + x) * 4;
          const a = data[idx + 3];
          sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
          data[idx + 3] = a;
        }
      }
    }
  }
};

const applySpherizeWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  cx: number,
  cy: number,
  radius: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist < radius) {
        const factor = dist / radius;
        const sphereFactor = Math.sqrt(1 - factor * factor) * amount + (1 - amount);

        // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
        const srcX = cx + dx * sphereFactor;
        const srcY = cy + dy * sphereFactor;

        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const idx = (y * width + x) * 4;
          const a = data[idx + 3];
          sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
          data[idx + 3] = a;
        }
      }
    }
  }
};

const applyPinchBulgeWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number, // negative = pinch, positive = bulge
  cx: number,
  cy: number,
  radius: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist > 0 && dist < radius) {
        const factor = dist / radius;
        const warpFactor = Math.pow(factor, 1 - amount);

        // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
        const srcX = cx + (dx * warpFactor) / factor;
        const srcY = cy + (dy * warpFactor) / factor;

        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const idx = (y * width + x) * 4;
          const a = data[idx + 3];
          sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
          data[idx + 3] = a;
        }
      }
    }
  }
};

const applyWaveWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amplitude: number,
  frequency: number
) => {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offsetX = Math.sin(y / frequency) * amplitude;
      const offsetY = Math.cos(x / frequency) * amplitude;

      // Float source coords + bilinear sampling (was Math.round nearest-neighbor).
      const srcX = x + offsetX;
      const srcY = y + offsetY;

      if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
        const idx = (y * width + x) * 4;
        const a = data[idx + 3];
        sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
        data[idx + 3] = a;
      }
    }
  }
};

const applyShatterWarp = (
  data: Uint8ClampedArray,
  tempData: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  rng: () => number
) => {
  const numShards = Math.floor(5 + amount * 20);
  const shardCenters: { x: number; y: number; offsetX: number; offsetY: number }[] = [];

  // Generate random shard centers with offsets (seeded: preview == export)
  for (let i = 0; i < numShards; i++) {
    shardCenters.push({
      x: rng() * width,
      y: rng() * height,
      offsetX: (rng() - 0.5) * amount * 50,
      offsetY: (rng() - 0.5) * amount * 50,
    });
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Find nearest shard center
      let nearestDist = Infinity;
      let nearestShard = shardCenters[0];

      for (const shard of shardCenters) {
        const dist = Math.sqrt(Math.pow(x - shard.x, 2) + Math.pow(y - shard.y, 2));
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestShard = shard;
        }
      }

      // Apply offset from that shard (float coords + bilinear sampling).
      const srcX = x + nearestShard.offsetX;
      const srcY = y + nearestShard.offsetY;

      if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
        const idx = (y * width + x) * 4;
        const a = data[idx + 3];
        sampleBilinear(tempData, width, height, srcX, srcY, data, idx);
        data[idx + 3] = a;
      }
    }
  }
};

export const createPixelExplosionEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const strength = settings.strength ?? 30;
    const numPoints = Math.max(1, Math.floor(settings.numPoints ?? 5));
    const seed = settings.seed ?? 0; // Use seed for consistent previews

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);
    const outputData = new Uint8ClampedArray(data.length);
    outputData.set(tempData); // Initialize output with original image

    // Simple pseudo-random number generator with seed
    let rng = seed || 12345;
    const random = () => {
      rng = (rng * 1664525 + 1013904223) % 4294967296;
      return rng / 4294967296;
    };

    // Generate explosion centers with seeded random
    const centers: { x: number; y: number }[] = [];
    for (let i = 0; i < numPoints; i++) {
      centers.push({ x: random() * width, y: random() * height });
    }

    // For preview, use a small strength value if strength is 0
    const effectiveStrength = strength || 15;

    // The original forward map pushed each source pixel radially outward from its
    // nearest center by displacement = (dist/maxDim) * strength, which is exactly a
    // uniform dilation about that center: target = center + (src - center) * k, with
    // k = 1 + strength/maxDim. Forward mapping left holes (some targets never written).
    // Backward-map instead: for every destination pixel, invert that dilation and
    // bilinearly sample the source, so the output is hole-free and de-jaggied.
    const k = 1 + effectiveStrength / Math.max(width, height);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const destIndex = (y * width + x) * 4;

        // Find nearest center to this destination pixel
        let nearestDistSq = Infinity;
        let nearestCenter = centers[0];
        for (const center of centers) {
          const dx = x - center.x;
          const dy = y - center.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < nearestDistSq) {
            nearestDistSq = distSq;
            nearestCenter = center;
          }
        }

        // Invert the per-cell dilation to find the source coordinate.
        const srcX = nearestCenter.x + (x - nearestCenter.x) / k;
        const srcY = nearestCenter.y + (y - nearestCenter.y) / k;

        // Bilinear sample (edges clamp) into the output buffer.
        sampleBilinear(tempData, width, height, srcX, srcY, outputData, destIndex);
      }
    }
    // Copy the result back to the original data array
    data.set(outputData);
  };
};

export const createFisheyeWarpEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const strength = settings.strength ?? 0.3; // -1 to 1
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(centerX, centerY);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - centerX;
        const dy = y - centerY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const index = (y * width + x) * 4;

        let srcX = x;
        let srcY = y;

        if (dist < radius && strength !== 0) {
          // Check strength to avoid division by zero implicitly
          const normalizedDist = dist / radius;
          const factor = 1.0 + strength;
          const adjustedFactor =
            Math.abs(factor) < 0.0001 ? (factor > 0 ? 0.0001 : -0.0001) : factor; // Avoid zero
          const newDist =
            (Math.atan(normalizedDist * adjustedFactor * 2) / (adjustedFactor * 2)) * radius;

          const angle = Math.atan2(dy, dx);

          srcX = centerX + Math.cos(angle) * newDist;
          srcY = centerY + Math.sin(angle) * newDist;
        }

        // Bilinear sample at the float source coordinate (was Math.round
        // nearest-neighbor). sampleBilinear clamps out-of-bounds to the edge.
        sampleBilinear(tempData, width, height, srcX, srcY, data, index);
      }
    }
  };
};

export const createKaleidoscopeFractureEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const segments = Math.max(2, Math.floor(settings.segments ?? 6));
    const centerX = (settings.centerX ?? 0.5) * width;
    const centerY = (settings.centerY ?? 0.5) * height;

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    const angleStep = (Math.PI * 2) / segments;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - centerX;
        const dy = y - centerY;
        let angle = Math.atan2(dy, dx);
        const distance = Math.sqrt(dx * dx + dy * dy);

        // Create fracture effect by quantizing angles
        angle = Math.floor(angle / angleStep) * angleStep;

        // Add fractal-like distortion
        const fractalOffset = Math.sin(distance * 0.05) * 10;
        angle += fractalOffset * 0.01;

        // Mirror and rotate for kaleidoscope effect
        if (Math.floor((angle + Math.PI) / angleStep) % 2 === 1) {
          angle = -angle;
        }

        // Calculate source position (float + bilinear sampling, was nearest-neighbor)
        const srcX = centerX + Math.cos(angle) * distance;
        const srcY = centerY + Math.sin(angle) * distance;

        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const dstIndex = (y * width + x) * 4;
          sampleBilinear(tempData, width, height, srcX, srcY, data, dstIndex);
        }
      }
    }
  };
};

export const createDispersionShatterEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const amount = settings.dispersionAmount ?? 0.3;
    const intensity = settings.shatterIntensity ?? 0.5;
    // Seeded PRNG so the live preview and the export are byte-identical (shatter points).
    const rng = mulberry32(Math.floor(settings.seed ?? 1) >>> 0);

    const tempData = new Uint8ClampedArray(data.length);
    tempData.set(data);

    // Create shatter points
    const numPoints = Math.floor(20 * intensity);
    const reach = Math.min(width, height) * 0.22;
    const reachSquared = reach * reach;
    const shatterPoints: { x: number; y: number; force: number }[] = [];

    for (let i = 0; i < numPoints; i++) {
      shatterPoints.push({
        x: rng() * width,
        y: rng() * height,
        force: (0.4 + rng()) * amount * reach * 0.5,
      });
    }

    // Apply dispersion
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let totalForceX = 0;
        let totalForceY = 0;

        for (const point of shatterPoints) {
          const dx = x - point.x;
          const dy = y - point.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= reachSquared || d2 === 0) continue;
          const d = Math.sqrt(d2);
          const force = (point.force * (1 - d / reach) ** 2) / d;
          totalForceX += dx * force;
          totalForceY += dy * force;
        }

        // Float source coords + bilinear sampling (was Math.floor nearest-neighbor).
        // sampleBilinear clamps out-of-bounds coords to the edge.
        const sourceX = x - totalForceX;
        const sourceY = y - totalForceY;

        const targetIdx = (y * width + x) * 4;
        sampleBilinear(tempData, width, height, sourceX, sourceY, data, targetIdx);
      }
    }
  };
};

// Web Worker for heavy pixel manipulations
// This runs off the main thread to keep UI responsive

export interface WorkerMessage {
  id: string;
  type: 'APPLY_EFFECT' | 'PROCESS_IMAGE' | 'GENERATE_FRAME' | 'OFFSCREEN_RENDER' | 'TERMINATE';
  payload: EffectParams | FrameGenerationParams | OffscreenRenderParams | null;
}

export interface WorkerResponse {
  id: string;
  type: 'SUCCESS' | 'ERROR' | 'PROGRESS';
  payload: WorkerResponsePayload;
  error?: string;
}

export type WorkerResponsePayload =
  | { progress: number }
  | { imageData: ImageData; frameIndex?: number }
  | null;

export interface EffectParams {
  effectId: string;
  settings: Record<string, number>;
  imageData: ImageData;
  width: number;
  height: number;
}

export interface FrameGenerationParams {
  imageData: ImageData;
  effectId: string;
  settings: Record<string, number>;
  frameIndex: number;
  totalFrames: number;
  width: number;
  height: number;
}

export interface OffscreenRenderParams {
  imageData: ImageData;
  operations: Array<{ effectId: string; settings: Record<string, number> }>;
  canvas?: OffscreenCanvas;
  width: number;
  height: number;
}

// Custom filter functions that can run in worker context
const workerFilters = {
  // Blur effect - CPU intensive
  blur: (imageData: ImageData, radius: number): ImageData => {
    const { data, width, height } = imageData;
    const output = new ImageData(width, height);
    const outputData = output.data;

    // Copy alpha channel
    for (let i = 3; i < data.length; i += 4) {
      outputData[i] = data[i];
    }

    // Apply box blur
    const boxSize = Math.floor(radius) * 2 + 1;
    const half = Math.floor(boxSize / 2);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = 0,
          g = 0,
          b = 0,
          count = 0;

        for (let dy = -half; dy <= half; dy++) {
          for (let dx = -half; dx <= half; dx++) {
            const ny = y + dy;
            const nx = x + dx;

            if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
              const idx = (ny * width + nx) * 4;
              r += data[idx];
              g += data[idx + 1];
              b += data[idx + 2];
              count++;
            }
          }
        }

        const idx = (y * width + x) * 4;
        outputData[idx] = r / count;
        outputData[idx + 1] = g / count;
        outputData[idx + 2] = b / count;
      }
    }

    return output;
  },

  // Noise effect - computationally heavy
  noise: (imageData: ImageData, intensity: number): ImageData => {
    const { data, width, height } = imageData;
    const output = new ImageData(new Uint8ClampedArray(data), width, height);
    const outputData = output.data;

    for (let i = 0; i < outputData.length; i += 4) {
      const noise = (Math.random() - 0.5) * intensity * 255;
      outputData[i] = Math.max(0, Math.min(255, outputData[i] + noise)); // R
      outputData[i + 1] = Math.max(0, Math.min(255, outputData[i + 1] + noise)); // G
      outputData[i + 2] = Math.max(0, Math.min(255, outputData[i + 2] + noise)); // B
    }

    return output;
  },

  // Emboss effect - edge detection heavy
  emboss: (imageData: ImageData, strength: number): ImageData => {
    const { data, width, height } = imageData;
    const output = new ImageData(width, height);
    const outputData = output.data;

    // Emboss kernel
    const kernel = [-2, -1, 0, -1, 1, 1, 0, 1, 2];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = 0,
          g = 0,
          b = 0;

        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const sx = Math.max(0, Math.min(width - 1, x + kx));
            const sy = Math.max(0, Math.min(height - 1, y + ky));
            const idx = (sy * width + sx) * 4;
            const weight = kernel[(ky + 1) * 3 + (kx + 1)];

            r += data[idx] * weight;
            g += data[idx + 1] * weight;
            b += data[idx + 2] * weight;
          }
        }

        const idx = (y * width + x) * 4;
        outputData[idx] = Math.max(0, Math.min(255, r * strength + 128));
        outputData[idx + 1] = Math.max(0, Math.min(255, g * strength + 128));
        outputData[idx + 2] = Math.max(0, Math.min(255, b * strength + 128));
        outputData[idx + 3] = data[idx + 3]; // Alpha
      }
    }

    return output;
  },

  // Oil painting effect - very CPU intensive
  oilPainting: (imageData: ImageData, radius: number, intensity: number): ImageData => {
    const { data, width, height } = imageData;
    const output = new ImageData(width, height);
    const outputData = output.data;

    const intensityCount = Math.max(1, Math.floor(intensity));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const intensityBins = new Array(intensityCount)
          .fill(0)
          .map(() => ({ r: 0, g: 0, b: 0, count: 0 }));

        // Sample neighborhood
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const ny = Math.max(0, Math.min(height - 1, y + dy));
            const nx = Math.max(0, Math.min(width - 1, x + dx));
            const idx = (ny * width + nx) * 4;

            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];

            // Calculate intensity bin
            const intensity = Math.floor(((r + g + b) / 3 / 255) * (intensityCount - 1));
            const bin = intensityBins[intensity];

            bin.r += r;
            bin.g += g;
            bin.b += b;
            bin.count++;
          }
        }

        // Find most frequent intensity
        let maxBin = intensityBins[0];
        for (const bin of intensityBins) {
          if (bin.count > maxBin.count) {
            maxBin = bin;
          }
        }

        const idx = (y * width + x) * 4;
        if (maxBin.count > 0) {
          outputData[idx] = maxBin.r / maxBin.count;
          outputData[idx + 1] = maxBin.g / maxBin.count;
          outputData[idx + 2] = maxBin.b / maxBin.count;
        } else {
          outputData[idx] = data[idx];
          outputData[idx + 1] = data[idx + 1];
          outputData[idx + 2] = data[idx + 2];
        }
        outputData[idx + 3] = data[idx + 3]; // Alpha
      }
    }

    return output;
  },

  // Edge detection - computationally intensive
  edgeDetection: (imageData: ImageData, threshold: number): ImageData => {
    const { data, width, height } = imageData;
    const output = new ImageData(width, height);
    const outputData = output.data;

    // Sobel operators
    const sobelX = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
    const sobelY = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let gradX = 0,
          gradY = 0;

        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            const sx = Math.max(0, Math.min(width - 1, x + kx));
            const sy = Math.max(0, Math.min(height - 1, y + ky));
            const idx = (sy * width + sx) * 4;
            const gray = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
            const kernelIdx = (ky + 1) * 3 + (kx + 1);

            gradX += gray * sobelX[kernelIdx];
            gradY += gray * sobelY[kernelIdx];
          }
        }

        const magnitude = Math.sqrt(gradX * gradX + gradY * gradY);
        const edge = magnitude > threshold ? 255 : 0;

        const idx = (y * width + x) * 4;
        outputData[idx] = edge;
        outputData[idx + 1] = edge;
        outputData[idx + 2] = edge;
        outputData[idx + 3] = data[idx + 3];
      }
    }

    return output;
  },
};

type Operation = OffscreenRenderParams['operations'][number];

// CSS filter percentages and fractions are the classic worker's wire format.
function canvasFilter({ effectId, settings: { intensity } }: Operation) {
  switch (effectId) {
    case 'blur':
      return `blur(${intensity ?? 5}px)`;
    case 'brightness':
      return `brightness(${100 + (intensity ?? 0)}%)`;
    case 'contrast':
      return `contrast(${100 + (intensity ?? 0)}%)`;
    case 'saturation':
      return `saturate(${100 + (intensity ?? 0)}%)`;
    case 'sepia':
      return `sepia(${intensity ?? 0.5})`;
    case 'invert':
      return `invert(${intensity ?? 1})`;
    default:
      return null;
  }
}

// CSS Filter Effects color matrices, applied to unpremultiplied sRGB.
function colorFallback(image: ImageData, effect: string, intensity?: number) {
  const result = new ImageData(image.data.slice(), image.width, image.height);
  const pixels = result.data;
  const gain = Math.max(0, 1 + (intensity ?? 0) / 100);
  const blend = Math.max(0, Math.min(1, intensity ?? (effect === 'sepia' ? 0.5 : 1)));
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2];
    if (effect === 'sepia') {
      pixels[i] = r + blend * (0.393 * r + 0.769 * g + 0.189 * b - r);
      pixels[i + 1] = g + blend * (0.349 * r + 0.686 * g + 0.168 * b - g);
      pixels[i + 2] = b + blend * (0.272 * r + 0.534 * g + 0.131 * b - b);
      continue;
    }
    const center =
      effect === 'contrast'
        ? 127.5
        : effect === 'saturation'
          ? 0.213 * r + 0.715 * g + 0.072 * b
          : 0;
    for (let c = i; c < i + 3; c++) {
      pixels[c] =
        effect === 'invert'
          ? pixels[c] + blend * (255 - 2 * pixels[c])
          : center + (pixels[c] - center) * gain;
    }
  }
  return result;
}

function runOperations(source: ImageData, operations: Operation[]) {
  const { width, height } = source;
  let image = source;
  let context: OffscreenCanvasRenderingContext2D | null = null;
  let available = typeof OffscreenCanvas !== 'undefined';
  for (let index = 0; index < operations.length; index++) {
    const op = operations[index];
    const filter = canvasFilter(op);
    if (filter && op.settings.intensity === 0) continue;
    if (filter && available) {
      try {
        if (!context) context = new OffscreenCanvas(width, height).getContext('2d');
        if (!context || !('filter' in context))
          throw new Error('OffscreenCanvas filters unavailable');
        context.putImageData(image, 0, 0);
        context.globalCompositeOperation = 'copy';
        // Group adjacent colors into one upload and readback. End at each blur
        // so the next operation always sees the restored alpha plane.
        let end = index;
        let current: string | null = filter;
        while (current) {
          if (operations[end].settings.intensity !== 0) {
            context.filter = current;
            context.drawImage(context.canvas, 0, 0);
            context.filter = 'none';
          }
          if (operations[end].effectId === 'blur' || end + 1 === operations.length) break;
          current = canvasFilter(operations[end + 1]);
          if (current) end++;
        }
        const next = context.getImageData(0, 0, width, height);
        // Blur also affects alpha in CSS. Keep the same coverage as the CPU path.
        if (operations[end].effectId === 'blur') {
          for (let i = 3; i < next.data.length; i += 4) next.data[i] = image.data[i];
        }
        image = next;
        index = end;
        continue;
      } catch (error) {
        available = false;
        console.warn('OffscreenCanvas failed, falling back to CPU:', error);
      }
    }
    image = applyCPUEffect(image, op.effectId, op.settings);
  }
  return image;
}

// CPU-based effect application
const applyCPUEffect = (
  imageData: ImageData,
  effectId: string,
  settings: Record<string, number>
): ImageData => {
  switch (effectId) {
    case 'blur':
      return workerFilters.blur(imageData, settings.intensity ?? 5);
    case 'brightness':
    case 'contrast':
    case 'saturation':
    case 'sepia':
    case 'invert':
      return colorFallback(imageData, effectId, settings.intensity);
    case 'noise':
      return workerFilters.noise(imageData, settings.intensity ?? 0.1);
    case 'emboss':
      return workerFilters.emboss(imageData, settings.strength ?? 1);
    case 'oilPainting':
      return workerFilters.oilPainting(imageData, settings.radius ?? 3, settings.intensity ?? 20);
    case 'edgeDetection':
      return workerFilters.edgeDetection(imageData, settings.threshold ?? 100);
    default:
      throw new Error(`Unknown effect: ${effectId}`);
  }
};

// Main worker message handler
self.addEventListener('message', async (event: MessageEvent<WorkerMessage>) => {
  const { id, type, payload } = event.data;

  try {
    switch (type) {
      case 'APPLY_EFFECT': {
        const { effectId, settings, imageData } = payload as EffectParams;

        // Send progress update
        self.postMessage({
          id,
          type: 'PROGRESS',
          payload: { progress: 0 },
        } as WorkerResponse);

        const result = runOperations(imageData, [{ effectId, settings }]);

        // Send progress update
        self.postMessage({
          id,
          type: 'PROGRESS',
          payload: { progress: 0.8 },
        } as WorkerResponse);

        // Send final result
        self.postMessage({
          id,
          type: 'SUCCESS',
          payload: { imageData: result },
        } as WorkerResponse);

        break;
      }

      case 'GENERATE_FRAME': {
        const { imageData, effectId, settings, frameIndex, totalFrames } =
          payload as FrameGenerationParams;

        // Calculate animated parameters based on frame
        const progress = totalFrames > 1 ? frameIndex / (totalFrames - 1) : 0;
        const animatedSettings = { ...settings };

        // Apply frame-based animations
        if (totalFrames > 1 && effectId === 'blur') {
          animatedSettings.intensity =
            (settings.intensity ?? 5) * (0.5 + Math.sin(progress * Math.PI * 2) * 0.5);
        } else if (totalFrames > 1 && effectId === 'noise') {
          animatedSettings.intensity = (settings.intensity ?? 0.1) * (0.3 + progress * 0.7);
        }

        const result = runOperations(imageData, [{ effectId, settings: animatedSettings }]);

        self.postMessage({
          id,
          type: 'SUCCESS',
          payload: { imageData: result, frameIndex },
        } as WorkerResponse);

        break;
      }

      case 'OFFSCREEN_RENDER': {
        const { imageData, operations } = payload as OffscreenRenderParams;

        const result = runOperations(imageData, operations);

        self.postMessage({
          id,
          type: 'SUCCESS',
          payload: { imageData: result },
        } as WorkerResponse);

        break;
      }

      case 'TERMINATE':
        self.close();
        break;

      default:
        throw new Error(`Unknown message type: ${type}`);
    }
  } catch (error) {
    self.postMessage({
      id,
      type: 'ERROR',
      payload: null,
      error: error instanceof Error ? error.message : 'Unknown error',
    } as WorkerResponse);
  }
});

// Export types for main thread
export {};

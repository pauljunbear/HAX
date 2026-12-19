import type { BrushMask } from '@/lib/mask';
import { mixLayerStrength } from '@/lib/performance/blendMath';
import type { PrefixRenderCache } from '@/lib/performance/LayerPipeline';
import { mixPixels, type Recipe } from '@/lib/recipe';
import type { GpuLayerSpec } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuEffectIds';
import type { RenderWorkerClient } from '@/lib/effects/workerClient';

export type ExportPhotoFormat = 'jpeg' | 'png' | 'webp';

export function maskNeedsBeforePixels(mask: BrushMask): boolean {
  return Boolean(mask.color || mask.luma || mask.strokes.some(s => Boolean(s.edge)));
}

export function isPhoto(file: File) {
  return /^image\/(jpeg|png|webp|gif|avif|bmp)$/i.test(file.type);
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  return new Promise((resolve, reject) => {
    img.onload = () => {
      const pixels = img.naturalWidth * img.naturalHeight;
      if (!pixels) reject(new Error('The photo is empty.'));
      else if (pixels > 48000000) reject(new Error('Use an image under 48 megapixels.'));
      else resolve(img);
    };
    img.onerror = () => reject(new Error('Could not read the photo. Open a JPEG, PNG or WebP.'));
    img.src = url;
  });
}

export function raster(image: HTMLImageElement, edge: number) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable.');
  try {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    canvas.width = 0;
  }
}

export function draw(canvas: HTMLCanvasElement, frame: ImageData) {
  if (canvas.width !== frame.width) canvas.width = frame.width;
  if (canvas.height !== frame.height) canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw this photo.');
  ctx.putImageData(frame, 0, 0);
}

export function blend(source: ImageData, pixels: Uint8ClampedArray, mix: number, strength = 1) {
  if (!mix || !strength || pixels === source.data) return source;
  const frame = new ImageData(source.width, source.height);
  if (strength === 1) frame.data.set(pixels);
  else mixLayerStrength(source.data, pixels, strength, frame.data);
  mixPixels(source.data, frame.data, mix);
  return frame;
}

function accelerationEnabled(source: ImageData) {
  if (source.width * source.height < 720 * 480) return false;
  try {
    return window.localStorage.getItem('hax:gpu') !== '0';
  } catch {
    return true;
  }
}

let cpuStackPromise: Promise<{
  renderStackInto: typeof import('@/lib/effects/renderStack').renderStackInto;
  PrefixRenderCache: typeof import('@/lib/performance/LayerPipeline').PrefixRenderCache;
}> | null = null;
let cpuStackResolved: {
  renderStackInto: typeof import('@/lib/effects/renderStack').renderStackInto;
  PrefixRenderCache: typeof import('@/lib/performance/LayerPipeline').PrefixRenderCache;
} | null = null;

function loadCpuStack() {
  if (!cpuStackPromise) {
    cpuStackPromise = Promise.all([
      import('@/lib/effects/renderStack'),
      import('@/lib/performance/LayerPipeline'),
    ]).then(([stack, pipeline]) => {
      cpuStackResolved = {
        renderStackInto: stack.renderStackInto,
        PrefixRenderCache: pipeline.PrefixRenderCache,
      };
      return cpuStackResolved;
    });
  }
  return cpuStackPromise;
}

// Each session owns one immutable raster. A replacement image never sees its cache.
export class Session {
  private client?: RenderWorkerClient;
  private fallback?: PrefixRenderCache;
  private closed = false;
  private readonly accelerate: boolean;
  constructor(readonly source: ImageData) {
    this.accelerate = accelerationEnabled(source);
  }
  async render(layers: Recipe['layers']) {
    const active = layers.filter(l => l.visible && l.opacity > 0);
    if (!active.length) return { data: this.source.data, recomputed: 0, path: 'Source' };
    if (!this.fallback && typeof Worker !== 'undefined') {
      try {
        const { workerEnabled, RenderWorkerClient } = await import('@/lib/effects/workerClient');
        if (!this.closed && workerEnabled()) {
          const worker = (this.client ??= new RenderWorkerClient());
          await worker.setSource('source', this.source);
          const result = await worker.render(active, this.accelerate);
          return { ...result, path: result.engine ? 'Worker / ' + result.engine : 'Worker' };
        }
      } catch (e) {
        if (this.closed) throw e;
        this.client?.terminate();
        console.warn('Preview using local fallback', e);
      }
    }
    if (this.closed) throw new Error('Session closed');
    const data = this.source.data.slice();
    const frame = { width: this.source.width, height: this.source.height, data };
    const { renderStackInto, PrefixRenderCache } = cpuStackResolved ?? (await loadCpuStack());
    if (this.closed) throw new Error('Session closed');
    const cache = (this.fallback ??= new PrefixRenderCache(
      Math.max(1, Math.min(8, Math.floor(48000000 / data.length)))
    ));
    const recomputed = await renderStackInto(frame, active, cache);
    return { data, recomputed, path: 'CPU' };
  }
  close() {
    this.closed = true;
    this.client?.terminate();
    this.fallback?.clear();
  }
}

// The picker, boundary detector and motion track must all see the same input.
// Only a last visible effect can be mixed locally without rerunning later layers.
export async function prepareLayer(session: Session, recipe: Recipe, index: number) {
  const prefix = recipe.layers.slice(0, index);
  const before = (await session.render(prefix)).data;
  const top = !recipe.layers.slice(index + 1).some(l => l.visible && l.opacity > 0);
  const after = top
    ? (await session.render([...prefix, { ...recipe.layers[index], mask: undefined }])).data
    : undefined;
  return { source: session.source, before, after };
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function exportFrame(
  image: HTMLImageElement,
  recipe: Recipe,
  format: ExportPhotoFormat,
  name: string
) {
  const blob = await encodePhoto(image, recipe, format);
  download(blob, name + '.' + (format === 'jpeg' ? 'jpg' : format));
}

export async function encodePhoto(
  image: HTMLImageElement,
  recipe: Recipe,
  format: ExportPhotoFormat,
  signal?: AbortSignal,
  options?: { colorSpace?: 'srgb' | 'display-p3' }
) {
  const source = await renderPhoto(image, recipe, signal, options);
  const { detectDisplayP3Support, injectPngDpiBlob } = await import('@/lib/export/imageMetadata');
  const useDisplayP3 = options?.colorSpace === 'display-p3' && detectDisplayP3Support();
  const canvas = document.createElement('canvas');
  try {
    if (useDisplayP3) {
      canvas.width = source.width;
      canvas.height = source.height;
      const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' }) ?? canvas.getContext('2d');
      if (!ctx) throw new Error('Could not draw this photo.');
      ctx.putImageData(source, 0, 0);
    } else {
      draw(canvas, source);
    }
    const mime = 'image/' + format;
    const quality = format === 'webp' ? 0.92 : 0.95;
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality));
    signal?.throwIfAborted();
    if (!blob?.size || blob.type !== mime) throw new Error('Export failed. Try a smaller source.');
    if (format === 'png') {
      const tagged = await injectPngDpiBlob(blob, 300);
      signal?.throwIfAborted();
      return tagged;
    }
    return blob;
  } finally {
    canvas.width = 0;
  }
}

export async function renderPhoto(
  image: HTMLImageElement,
  recipe: Recipe,
  signal?: AbortSignal,
  options?: { colorSpace?: 'srgb' | 'display-p3' }
) {
  signal?.throwIfAborted();
  let source = raster(image, Infinity);
  const active = recipe.layers.filter(l => l.visible && l.opacity > 0);
  const hasBlockedMask = active.some((l, idx) =>
    Boolean(l.mask && idx > 0 && maskNeedsBeforePixels(l.mask))
  );
  const canGpuExport =
    typeof document !== 'undefined' &&
    active.length > 0 &&
    recipe.mix > 0 &&
    source.width * source.height <= 24_000_000 &&
    accelerationEnabled(source) &&
    !hasBlockedMask &&
    active.every(l => isGpuShaderEffect(l.effectId, l.settings));

  if (canGpuExport) {
    const hasAnyMask = active.some(l => Boolean(l.mask));
    const [metaModule, maskModule] = await Promise.all([
      options?.colorSpace === 'display-p3'
        ? import('@/lib/export/imageMetadata')
        : Promise.resolve(null),
      hasAnyMask ? import('@/lib/effects/maskRaster') : Promise.resolve(null),
    ]);
    signal?.throwIfAborted();
    const colorSpace =
      options?.colorSpace === 'display-p3' && metaModule?.detectDisplayP3Support()
        ? 'display-p3'
        : 'srgb';
    const gpuLayers: GpuLayerSpec[] = active.map((l, idx) => {
      let maskBytes: Uint8ClampedArray | undefined;
      if (l.mask && maskModule) {
        const needsBefore = maskNeedsBeforePixels(l.mask);
        maskBytes = maskModule.rasterMask(
          l.mask,
          source.width,
          source.height,
          needsBefore ? source.data : undefined
        );
      }
      return {
        sig: `exp${idx}`,
        effectId: l.effectId,
        settings: l.settings,
        text: l.text,
        visible: l.visible,
        opacity: l.opacity,
        blend: l.blend,
        tone: l.tone,
        ...(maskBytes
          ? {
              mask: maskBytes,
              maskWidth: source.width,
              maskHeight: source.height,
              maskKey: idx + 1,
            }
          : {}),
      };
    });

    if (typeof OffscreenCanvas !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        const { renderPhotoOnGpuWorker } = await import('@/lib/webgl/gpuExportClient');
        const workerRendered = await renderPhotoOnGpuWorker(source, gpuLayers, {
          mix: recipe.mix,
          colorSpace,
          signal,
        });
        signal?.throwIfAborted();
        if (workerRendered) return workerRendered;
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
      }
    }

    const gpuCanvas = document.createElement('canvas');
    let stage: import('@/lib/webgl/GpuStage').GpuStage | undefined;
    try {
      const { GpuStage } = await import('@/lib/webgl/GpuStage');
      signal?.throwIfAborted();
      stage = new GpuStage(gpuCanvas, { colorSpace });
      if (stage.isSupported()) {
        const tiled = await stage.renderTiledExport(source, gpuLayers, { mix: recipe.mix });
        signal?.throwIfAborted();
        if (tiled) return tiled;
      }
    } catch {
      signal?.throwIfAborted();
      // Fall through cleanly to deterministic Worker/CPU export
    } finally {
      stage?.dispose();
      gpuCanvas.width = 0;
    }
  }

  let worker: RenderWorkerClient | undefined;
  try {
    const api = await import('@/lib/effects/workerClient');
    if (api.workerEnabled()) worker = new api.RenderWorkerClient();
  } catch {
    // A browser may block worker chunks. The shared single-pass renderer also runs locally.
  }
  signal?.throwIfAborted();
  if (worker) {
    const abort = () => worker.terminate();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      source = await worker.exportFrame(source, recipe, accelerationEnabled(source));
    } catch (error) {
      signal?.throwIfAborted();
      if (!worker.isBroken() && source.data.byteLength === 0) throw error;
      source = raster(image, Infinity);
      const { renderFullFrame } = await import('@/lib/export/fullFrame');
      await renderFullFrame(source, recipe);
    } finally {
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    }
  } else {
    const { renderFullFrame } = await import('@/lib/export/fullFrame');
    await renderFullFrame(source, recipe);
  }
  signal?.throwIfAborted();
  return source;
}

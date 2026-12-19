import { renderFullFrame } from '@/lib/export/fullFrame';
import { renderStackInto } from '@/lib/effects/renderStack';
import { PrefixRenderCache, mixLayerStrength } from '@/lib/performance/LayerPipeline';
import { mixPixels, type Recipe } from '@/lib/recipe';
import { GpuStage, type GpuLayerSpec } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuShaderLibrary';
import type { RenderWorkerClient } from '@/lib/effects/workerClient';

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
    if (!this.fallback) {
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
  format: 'jpeg' | 'png',
  name: string
) {
  const blob = await encodePhoto(image, recipe, format);
  download(blob, name + '.' + (format === 'jpeg' ? 'jpg' : format));
}

export async function exportSvgFrame(image: HTMLImageElement, recipe: Recipe, name: string) {
  // Rasterize at a crisp vector-sampling edge (up to 1600px) so SVG paths stay
  // responsive and lightweight for Figma, Illustrator, and AxiDraw plotters.
  const source = raster(image, 1600);
  // Render all layers strictly BEFORE the active vector layer so tones/grades feed the plotter!
  const activeIdx = [...recipe.layers]
    .reverse()
    .findIndex(
      l =>
        l.visible !== false &&
        (l.opacity ?? 1) > 0 &&
        ['plotterFlow', 'stippleField', 'kineticType', 'threadLoom'].includes(l.effectId)
    );
  const idx = activeIdx === -1 ? -1 : recipe.layers.length - 1 - activeIdx;
  if (idx > 0) {
    const preLayers = recipe.layers.slice(0, idx);
    await renderFullFrame(source, { ...recipe, layers: preLayers, mix: 1 });
  }
  const { exportRecipeToSvg } = await import('@/lib/export/svgExport');
  const svg = exportRecipeToSvg(source, recipe.layers, {
    optimizePlotter: true,
    mix: recipe.mix,
  });
  if (!svg)
    throw new Error('Add Plotter Flow, Stipple Field, Kinetic Type, or Thread Loom to export SVG.');
  download(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), name + '.svg');
}

export async function exportPlatesFrame(image: HTMLImageElement, recipe: Recipe, name: string) {
  const source = raster(image, 4096);
  const activeIdx = [...recipe.layers]
    .reverse()
    .findIndex(
      l =>
        l.visible !== false &&
        (l.opacity ?? 1) > 0 &&
        ['risoPrint', 'overprint', 'altDarkroom', 'turingPrint'].includes(l.effectId)
    );
  const idx = activeIdx === -1 ? -1 : recipe.layers.length - 1 - activeIdx;
  if (idx > 0) {
    const preLayers = recipe.layers.slice(0, idx);
    await renderFullFrame(source, { ...recipe, layers: preLayers, mix: 1 });
  }
  const encodePng = async (plate: { width: number; height: number; data: Uint8ClampedArray }) => {
    const canvas = document.createElement('canvas');
    try {
      const frame = new ImageData(new Uint8ClampedArray(plate.data), plate.width, plate.height);
      draw(canvas, frame);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not encode ink plate PNG.');
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      canvas.width = 0;
    }
  };
  const { buildInkPlatesZip } = await import('@/lib/export/plateExport');
  const zipBytes = await buildInkPlatesZip(source, recipe.layers, encodePng);
  if (!zipBytes) {
    throw new Error(
      'Add Risograph, Overprint, Alt Darkroom, or Turing Print to export ink plates.'
    );
  }
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  download(new Blob([copy.buffer], { type: 'application/zip' }), name + '-ink-plates.zip');
}

export async function encodePhoto(
  image: HTMLImageElement,
  recipe: Recipe,
  format: 'jpeg' | 'png',
  signal?: AbortSignal
) {
  const source = await renderPhoto(image, recipe, signal);
  const canvas = document.createElement('canvas');
  try {
    draw(canvas, source);
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/' + format, 0.95)
    );
    signal?.throwIfAborted();
    if (!blob?.size || blob.type !== 'image/' + format)
      throw new Error('Export failed. Try a smaller source.');
    return blob;
  } finally {
    canvas.width = 0;
  }
}

export async function renderPhoto(image: HTMLImageElement, recipe: Recipe, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let source = raster(image, Infinity);
  const active = recipe.layers.filter(l => l.visible && l.opacity > 0);
  const canGpuExport =
    typeof document !== 'undefined' &&
    active.length > 0 &&
    recipe.mix > 0 &&
    source.width * source.height <= 24_000_000 &&
    accelerationEnabled(source) &&
    !active.some(l => Boolean(l.mask)) &&
    active.every(l => isGpuShaderEffect(l.effectId, l.settings));

  if (canGpuExport) {
    const gpuCanvas = document.createElement('canvas');
    const stage = new GpuStage(gpuCanvas);
    try {
      if (stage.isSupported()) {
        const gpuLayers: GpuLayerSpec[] = active.map((l, idx) => ({
          sig: `exp${idx}`,
          effectId: l.effectId,
          settings: l.settings,
          text: l.text,
          visible: l.visible,
          opacity: l.opacity,
          blend: l.blend,
          tone: l.tone,
        }));
        const tiled = await stage.renderTiledExport(source, gpuLayers, { mix: recipe.mix });
        signal?.throwIfAborted();
        if (tiled) return tiled;
      }
    } catch {
      // Fall through cleanly to deterministic Worker/CPU export
    } finally {
      stage.dispose();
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
      await renderFullFrame(source, recipe);
    } finally {
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    }
  } else await renderFullFrame(source, recipe);
  signal?.throwIfAborted();
  return source;
}

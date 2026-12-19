'use client';

import type { GpuLayerSpec } from './GpuStage';
import type { GpuColorSpace } from './fboPool';
import type { GpuExportReply, GpuExportRequest } from '../../worker/gpuExportWorker';

let nextRequestId = 1;

export function gpuExportWorkerSupported(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined'
  ) {
    return false;
  }
  try {
    if (window.localStorage?.getItem('hax:worker') === '0') return false;
    if (window.localStorage?.getItem('hax:gpu') === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export interface GpuWorkerExportOptions {
  mix: number;
  colorSpace?: GpuColorSpace;
  signal?: AbortSignal;
}

export async function renderPhotoOnGpuWorker(
  source: ImageData,
  layers: GpuLayerSpec[],
  options: GpuWorkerExportOptions
): Promise<ImageData | null> {
  options.signal?.throwIfAborted();
  if (!gpuExportWorkerSupported()) return null;

  let worker: Worker;
  try {
    worker = new Worker(new URL('../../worker/gpuExportWorker.ts', import.meta.url));
  } catch {
    return null;
  }

  const id = nextRequestId++;
  const sourceCopy = source.data.slice();
  const transferables: Transferable[] = [sourceCopy.buffer];
  const clonedLayers: GpuLayerSpec[] = layers.map(layer => {
    if (!layer.mask) return layer;
    const maskCopy = layer.mask.slice();
    transferables.push(maskCopy.buffer);
    return { ...layer, mask: maskCopy };
  });

  return new Promise<ImageData | null>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    const finish = (result: ImageData | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(options.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = ({ data }: MessageEvent<GpuExportReply>) => {
      if (!data || data.id !== id) return;
      if (data.type !== 'exported') {
        finish(null);
        return;
      }
      try {
        finish(new ImageData(new Uint8ClampedArray(data.buffer), data.width, data.height));
      } catch {
        finish(null);
      }
    };

    worker.onerror = (event?: Event) => {
      event?.preventDefault?.();
      finish(null);
    };
    worker.onmessageerror = () => finish(null);

    try {
      const request: GpuExportRequest = {
        type: 'export',
        id,
        width: source.width,
        height: source.height,
        buffer: sourceCopy.buffer,
        layers: clonedLayers,
        mix: options.mix,
        colorSpace: options.colorSpace,
      };
      worker.postMessage(request, transferables);
    } catch {
      finish(null);
    }
  });
}

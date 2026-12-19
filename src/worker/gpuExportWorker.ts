/// <reference lib="webworker" />

import { GpuStage, type GpuLayerSpec } from '../lib/webgl/GpuStage';
import type { GpuColorSpace } from '../lib/webgl/fboPool';

export type GpuExportRequest = {
  type: 'export';
  id: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  layers: GpuLayerSpec[];
  mix: number;
  colorSpace?: GpuColorSpace;
};

export type GpuExportReply =
  | {
      type: 'exported';
      id: number;
      width: number;
      height: number;
      buffer: ArrayBuffer;
    }
  | {
      type: 'error';
      id: number;
      error: string;
    };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<GpuExportRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'export') return;

  if (typeof OffscreenCanvas === 'undefined') {
    ctx.postMessage({
      type: 'error',
      id: msg.id,
      error: 'OffscreenCanvas is unavailable in this worker.',
    } satisfies GpuExportReply);
    return;
  }

  let stage: GpuStage | null = null;
  try {
    const canvas = new OffscreenCanvas(Math.max(1, msg.width), Math.max(1, msg.height));
    stage = new GpuStage(canvas, { colorSpace: msg.colorSpace });
    if (!stage.isSupported()) {
      ctx.postMessage({
        type: 'error',
        id: msg.id,
        error: 'WebGL2 is unavailable on OffscreenCanvas.',
      } satisfies GpuExportReply);
      return;
    }

    const source = {
      width: msg.width,
      height: msg.height,
      data: new Uint8ClampedArray(msg.buffer),
    };
    const rendered = await stage.renderTiledExport(source, msg.layers, { mix: msg.mix });
    if (!rendered) {
      ctx.postMessage({
        type: 'error',
        id: msg.id,
        error: 'GPU tiled export returned no pixels.',
      } satisfies GpuExportReply);
      return;
    }

    const outBuffer = rendered.data.buffer as ArrayBuffer;
    ctx.postMessage(
      {
        type: 'exported',
        id: msg.id,
        width: rendered.width,
        height: rendered.height,
        buffer: outBuffer,
      } satisfies GpuExportReply,
      [outBuffer]
    );
  } catch (error) {
    ctx.postMessage({
      type: 'error',
      id: msg.id,
      error: error instanceof Error ? error.message : String(error),
    } satisfies GpuExportReply);
  } finally {
    stage?.dispose();
  }
};

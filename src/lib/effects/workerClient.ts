'use client';

import type { SerializableLayer } from './renderStack';
import type { RenderEngine } from '../webgl/studioRenderer';

/** A blocked or unavailable worker falls back to the same main-thread stack. */
export function workerEnabled(): boolean {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return false;
  try {
    return window.localStorage?.getItem('hax:worker') !== '0';
  } catch {
    return true;
  }
}

export interface RenderResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  recomputed: number;
  engine?: RenderEngine;
}

import type { PipelineImage } from '../performance/LayerPipeline';
import type { Recipe } from '../recipe';
type Request =
  | { type: 'trace'; frame: ImageData; recipe: Recipe }
  | { type: 'export'; frame: ImageData; recipe: Recipe; accelerate: boolean }
  | { type: 'setSource'; width: number; height: number; buffer: ArrayBuffer }
  | { type: 'render'; layers: SerializableLayer[]; accelerate: boolean };

type Reply =
  | { type: 'traced'; id: number; frames: PipelineImage[] }
  | { type: 'exported'; id: number; frame: ImageData; engine?: RenderEngine }
  | { type: 'sourceSet'; id: number }
  | {
      type: 'rendered';
      id: number;
      width: number;
      height: number;
      buffer: ArrayBuffer;
      recomputed: number;
      engine?: RenderEngine;
    }
  | { type: 'error'; id: number; error: string };

export class RenderWorkerClient {
  private worker: Worker | null = null;
  private broken = false;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (reply: Reply) => void; reject: (e: Error) => void }
  >();
  private sourceKey = '';
  private sourceReady: Promise<void> | null = null;

  private ensure(): Worker {
    if (this.broken) throw new Error('Worker unavailable');
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('../../worker/renderWorker.ts', import.meta.url));
      w.onmessage = ({ data }: MessageEvent<Reply>) => {
        const request = this.pending.get(data?.id);
        if (!request) return;
        this.pending.delete(data.id);
        if (data.type === 'error') request.reject(new Error(data.error || 'Render failed'));
        else request.resolve(data);
      };
      w.onerror = w.onmessageerror = (event?: Event) => {
        event?.preventDefault?.();
        if (this.worker !== w) return;
        this.broken = true;
        this.terminate();
      };
      this.worker = w;
      return w;
    } catch (error) {
      this.broken = true;
      throw error;
    }
  }

  private request(message: Request): Promise<Reply> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const worker = this.ensure();
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage(
          { ...message, id },
          message.type === 'setSource'
            ? [message.buffer]
            : message.type === 'export' || message.type === 'trace'
              ? [message.frame.data.buffer]
              : []
        );
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** Ownership of the raster passes to the worker and back. Never pass the live preview. */
  async exportFrame(frame: ImageData, recipe: Recipe, accelerate = false) {
    const reply = await this.request({ type: 'export', frame, recipe, accelerate });
    if (reply.type !== 'exported') throw new Error('Missing exported frame');
    return reply.frame;
  }

  async trace(frame: ImageData, recipe: Recipe) {
    const reply = await this.request({ type: 'trace', frame, recipe });
    if (reply.type !== 'traced') throw new Error('Missing layer previews.');
    return reply.frames;
  }

  isBroken(): boolean {
    return this.broken;
  }

  /** Use a fresh key for a new raster, even if its dimensions match. */
  setSource(key: string, source: ImageData): Promise<void> {
    if (key === this.sourceKey && this.sourceReady) return this.sourceReady;
    if (!source.data.byteLength) return Promise.reject(new Error('Empty or detached source'));
    const ready = this.request({
      type: 'setSource',
      width: source.width,
      height: source.height,
      buffer: source.data.slice().buffer,
    }).then(reply => {
      if (reply.type !== 'sourceSet') throw new Error('Missing source acknowledgement');
    });
    this.sourceKey = key;
    this.sourceReady = ready;
    // A failed transfer is retryable. A late failure must not drop a newer upload.
    ready.catch(() => {
      if (this.sourceReady === ready) {
        this.sourceReady = null;
        this.sourceKey = '';
      }
    });
    return ready;
  }

  async render(layers: SerializableLayer[], accelerate = false): Promise<RenderResult> {
    const ready = this.sourceReady;
    if (!ready) throw new Error('Set a source before rendering');
    await ready;
    if (ready !== this.sourceReady) throw new DOMException('Source changed', 'AbortError');
    const reply = await this.request({ type: 'render', layers, accelerate });
    if (ready !== this.sourceReady) throw new DOMException('Source changed', 'AbortError');
    if (reply.type !== 'rendered') throw new Error('Missing rendered pixels');
    return {
      data: new Uint8ClampedArray(reply.buffer),
      width: reply.width,
      height: reply.height,
      recomputed: reply.recomputed,
      engine: reply.engine,
    };
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    const error = new Error(this.broken ? 'Worker crashed' : 'Worker terminated');
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.sourceReady = null;
    this.sourceKey = '';
  }
}

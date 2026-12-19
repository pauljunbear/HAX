import React, { useEffect, useRef, useState } from 'react';
import type { Recipe } from '@/lib/recipe';
import type { GpuLayerSpec, GpuStage } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuEffectIds';
import type { Choice } from './catalogChoices';
import { blend, draw, raster, Session } from './surface';

export class Thumbnails {
  private queue = Promise.resolve();
  private cache = new Map<string, ImageData>();
  private session: Session;
  private gpu?: GpuStage;
  private gpuCanvas?: HTMLCanvasElement;
  private onGpuContextLost?: (e: Event) => void;
  private gpuInitAttempted = false;
  private paintReady?: Promise<void>;
  private paintTimer?: ReturnType<typeof setTimeout>;
  private paintRafA?: number;
  private paintRafB?: number;
  private bases = new WeakMap<Recipe, number>();
  private snapshot = 0;
  private stopped = false;

  constructor(image: HTMLImageElement | ImageData) {
    this.session = new Session(image instanceof ImageData ? image : raster(image, 216));
  }

  private waitForHeroPaint(): Promise<void> {
    if (this.paintReady) return this.paintReady;
    if (typeof window === 'undefined' || typeof WebGL2RenderingContext === 'undefined') {
      this.paintReady = Promise.resolve();
      return this.paintReady;
    }
    this.paintReady = new Promise<void>(resolve => {
      this.paintRafA = requestAnimationFrame(() => {
        this.paintRafA = undefined;
        if (this.stopped) return resolve();
        this.paintRafB = requestAnimationFrame(() => {
          this.paintRafB = undefined;
          if (this.stopped) return resolve();
          this.paintTimer = setTimeout(() => {
            this.paintTimer = undefined;
            resolve();
          }, 60);
        });
      });
    });
    return this.paintReady;
  }

  private async ensureGpu(): Promise<GpuStage | null> {
    if (this.stopped) return null;
    if (this.gpu) return this.gpu;
    if (this.gpuInitAttempted) return null;
    this.gpuInitAttempted = true;
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof WebGL2RenderingContext === 'undefined'
    ) {
      return null;
    }
    try {
      if (window.localStorage.getItem('hax:gpu') === '0') return null;
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
    const { GpuStage: GpuStageCtor } = await import('@/lib/webgl/GpuStage');
    if (this.stopped) return null;
    const canvas = document.createElement('canvas');
    const stage = new GpuStageCtor(canvas);
    if (stage.isSupported() && stage.setSource(this.session.source)) {
      const onLost = (e: Event) => {
        e.preventDefault();
        if (this.gpu !== stage) return;
        canvas.removeEventListener('webglcontextlost', onLost, false);
        stage.dispose();
        this.gpu = undefined;
        this.onGpuContextLost = undefined;
        canvas.width = 0;
        if (this.gpuCanvas === canvas) this.gpuCanvas = undefined;
      };
      canvas.addEventListener('webglcontextlost', onLost, false);
      this.onGpuContextLost = onLost;
      this.gpuCanvas = canvas;
      this.gpu = stage;
      return stage;
    }
    stage.dispose();
    canvas.width = 0;
    return null;
  }

  show(
    choice: Pick<Choice, 'mix' | 'id' | 'layers'>,
    canvas: HTMLCanvasElement,
    base?: Recipe,
    replaceAt?: number
  ) {
    let cancelled = false;
    this.queue = this.queue
      .then(async () => {
        if (cancelled || this.stopped) return;
        await this.waitForHeroPaint();
        if (cancelled || this.stopped) return;
        if (base && !this.bases.has(base)) this.bases.set(base, ++this.snapshot);
        const key = base
          ? JSON.stringify([this.bases.get(base), replaceAt, choice.id])
          : choice.mix !== undefined
            ? JSON.stringify([choice.id, choice.mix, choice.layers])
            : choice.id;
        let frame = this.cache.get(key);
        if (!frame) {
          let layers = choice.layers;
          if (base) {
            if (replaceAt === undefined) layers = [...base.layers, ...choice.layers];
            else {
              layers = base.layers.slice();
              const { effectId, settings } = choice.layers[0];
              layers[replaceAt] = { ...layers[replaceAt], effectId, settings };
            }
          }
          const active = layers.filter(l => l.visible && l.opacity > 0);
          let renderedData: Uint8ClampedArray | undefined;
          if (
            active.length > 0 &&
            !active.some(l => Boolean(l.mask)) &&
            active.every(l => isGpuShaderEffect(l.effectId, l.settings))
          ) {
            const gpu = await this.ensureGpu();
            if (gpu) {
              const gpuLayers: GpuLayerSpec[] = active.map((l, idx) => ({
                sig: `t${idx}`,
                effectId: l.effectId,
                settings: (l.settings || {}) as Record<string, number>,
                text: l.text,
                visible: l.visible,
                opacity: l.opacity,
                blend: l.blend,
                tone: l.tone,
              }));
              const res = await gpu.renderStack(gpuLayers, { mix: 1 });
              if (this.stopped) return;
              if (res) {
                const raw = gpu.readPixels();
                if (raw) renderedData = raw.data;
              }
            }
          }
          if (!renderedData) {
            const result = await this.session.render(layers);
            if (this.stopped) return;
            renderedData = result.data;
          }
          frame = blend(this.session.source, renderedData, base?.mix ?? choice.mix ?? 1);
          if (this.cache.size >= 96) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(key, frame);
        }
        if (!cancelled) draw(canvas, frame);
      })
      .catch(() => {
        if (!cancelled && !this.stopped) canvas.setAttribute('aria-label', 'Preview unavailable');
      });
    return () => {
      cancelled = true;
    };
  }

  close() {
    this.stopped = true;
    if (this.paintRafA !== undefined) {
      cancelAnimationFrame(this.paintRafA);
      this.paintRafA = undefined;
    }
    if (this.paintRafB !== undefined) {
      cancelAnimationFrame(this.paintRafB);
      this.paintRafB = undefined;
    }
    if (this.paintTimer !== undefined) {
      clearTimeout(this.paintTimer);
      this.paintTimer = undefined;
    }
    this.cache.clear();
    if (this.gpuCanvas && this.onGpuContextLost) {
      this.gpuCanvas.removeEventListener('webglcontextlost', this.onGpuContextLost, false);
      this.onGpuContextLost = undefined;
    }
    this.gpu?.dispose();
    this.gpu = undefined;
    if (this.gpuCanvas) {
      this.gpuCanvas.width = 0;
      this.gpuCanvas = undefined;
    }
    this.session.close();
  }
}

export function Tile({
  choice,
  thumbs,
  base,
  replaceAt,
  apply,
  selected,
  caption,
  title,
}: {
  title?: string;
  caption?: string;
  choice: Choice;
  thumbs: Thumbnails | null;
  base?: Recipe;
  replaceAt?: number;
  apply: () => void;
  selected: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !thumbs) return;
    let cancel: (() => void) | undefined;
    let timer: number | undefined;
    const schedule = () => {
      const render = () => {
        cancel = thumbs.show(choice, el, base, replaceAt);
      };
      if (base) timer = window.setTimeout(render, 130);
      else render();
    };
    const stop = () => {
      window.clearTimeout(timer);
      cancel?.();
    };
    if (!window.IntersectionObserver) {
      schedule();
      return stop;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          schedule();
          observer.disconnect();
        }
      },
      { rootMargin: '140px' }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [thumbs, choice, base, replaceAt]);
  return (
    <button
      className="hx-tile"
      title={title ?? choice.hint}
      aria-label={choice.title}
      aria-pressed={selected}
      onClick={apply}
    >
      <canvas ref={ref} aria-hidden="true" />
      <span>{choice.title}</span>
      {caption && <small>{caption}</small>}
    </button>
  );
}

export function useThumbnails(image: HTMLImageElement | null) {
  const [pool, setPool] = useState<{ image: HTMLImageElement; library: Thumbnails }>();
  useEffect(() => {
    if (!image) return;
    let library: Thumbnails | undefined;
    const handle = requestAnimationFrame(() => {
      library = new Thumbnails(image);
      setPool({ image, library });
    });
    return () => {
      cancelAnimationFrame(handle);
      library?.close();
    };
  }, [image]);
  return pool?.image === image ? pool.library : null;
}

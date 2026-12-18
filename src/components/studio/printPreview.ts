import { useEffect, useRef, useState, useMemo } from 'react';
import type { Recipe } from '@/lib/recipe';
import { Session, blend, raster } from './surface';

export class PrintPreview {
  private next?: {
    recipe: Recipe;
    show: (frame: ImageData) => void;
    fail: (reason: string) => void;
  };
  private active = false;
  private closed = false;
  private cache = new Map<string, ImageData>();
  constructor(private session: Session) {}
  request(recipe: Recipe, show: (frame: ImageData) => void, fail: (reason: string) => void) {
    this.next = { recipe, show, fail };
    if (!this.active) void this.render();
  }
  private async render() {
    this.active = true;
    while (this.next && !this.closed) {
      const { recipe, show, fail } = this.next;
      this.next = undefined;
      try {
        const key = JSON.stringify(recipe);
        let frame = this.cache.get(key);
        if (!frame) {
          const rendered = await this.session.render(recipe.layers);
          if (this.closed) break;
          frame = blend(this.session.source, rendered.data, recipe.mix);
          // Keep at most four full previews, short of 32 MiB with a 1,440 px ceiling.
          if (this.cache.size === 4) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(key, frame);
        }
        if (!this.next) show(frame);
      } catch (e) {
        if (!this.next && !this.closed)
          fail(e instanceof Error ? e.message : 'Could not preview this print.');
      }
    }
    this.active = false;
  }
  close() {
    this.closed = true;
    this.next = undefined;
    this.session.close();
    this.cache.clear();
  }
}

export function usePrintPreview(image: HTMLImageElement, recipe?: Recipe) {
  const queue = useRef<PrintPreview | null>(null);
  const original = useMemo(() => {
    try {
      return raster(image, 1440);
    } catch {
      return undefined;
    }
  }, [image]);
  const [shown, show] = useState<{
    original: ImageData;
    recipe: Recipe;
    frame?: ImageData;
    error?: string;
  }>();
  useEffect(() => {
    if (!original) return;
    const preview = (queue.current = new PrintPreview(new Session(original)));
    return () => {
      preview.close();
      queue.current = null;
    };
  }, [original]);
  useEffect(() => {
    if (!original || !recipe || !queue.current) return;
    let current = true;
    queue.current.request(
      recipe,
      frame => {
        if (current) show({ original, recipe, frame });
      },
      error => {
        if (current) show({ original, recipe, error });
      }
    );
    return () => {
      current = false;
    };
  }, [recipe, original]);
  const visible = shown?.original === original ? shown : undefined;
  const error = !original
    ? 'Cannot read this image. Open a smaller photo.'
    : visible?.recipe === recipe
      ? visible?.error
      : undefined;
  return {
    original,
    frame: visible?.frame,
    ready: !!visible?.frame && visible.recipe === recipe,
    error,
  };
}

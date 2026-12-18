import { useEffect, useRef, useState, useCallback } from 'react';
import type { Pair } from '@/lib/blindPairs';
import type { FilmStock } from '@/lib/personalStocks';
import type { Recipe } from '@/lib/recipe';
import { raster } from './surface';
import { RenderWorkerClient, workerEnabled } from '@/lib/effects/workerClient';
import { renderFullFrame } from '@/lib/export/fullFrame';
import { withPhoto } from './sheetExport';

type Photo = File | HTMLImageElement;
type Shot = { photo: number };
type ProofSpec<T> = { recipes: readonly Recipe[]; context: T };
type Printed<T> = ProofSpec<T> & { frames: ImageData[] };
type Develop<P, T> = (pair: P, image: ImageData) => ProofSpec<T>;

function prepare<P extends Shot, T>(
  pair: P,
  photos: Photo[],
  edge: number,
  develop: Develop<P, T>,
  worker?: RenderWorkerClient
) {
  const photo = photos[pair.photo];

  let stopped = false;
  async function render(image: HTMLImageElement): Promise<Printed<T> | null> {
    if (stopped) return null;
    const input = raster(image, edge);
    const spec = develop(pair, input);
    async function print(recipe: Recipe) {
      const copy = () => new ImageData(input.data.slice(), input.width, input.height);
      if (worker && !worker.isBroken()) {
        try {
          return await worker.exportFrame(copy(), recipe);
        } catch (error) {
          if (stopped || !worker.isBroken()) throw error;
        }
      }
      const pixels = copy();
      await renderFullFrame(pixels, recipe);
      return pixels;
    }
    const frames: ImageData[] = [];
    for (const recipe of spec.recipes) {
      if (stopped) return null;
      frames.push(await print(recipe));
    }
    return { ...spec, frames };
  }
  const result = (photo instanceof File ? withPhoto(photo, render) : render(photo)).catch(
    () => null
  );
  return {
    pair,
    result,
    close() {
      stopped = true;
    },
  };
}

// A prompt identifies a fixed set of recipes. Never prefetch across the fitting boundary.
export function usePrintProof<P extends Shot, T>(
  photos: Photo[],
  edge: number,
  develop: Develop<P, T>,
  pair?: P,
  next?: P
) {
  const worker = useRef<RenderWorkerClient | undefined>(undefined);
  const pending = useRef<ReturnType<typeof prepare<P, T>> | undefined>(undefined);
  const [shown, show] = useState<{ pair: P; proof: Printed<T> | null }>();
  useEffect(() => {
    return () => {
      worker.current?.terminate();
      worker.current = undefined;
      pending.current?.close();
      pending.current = undefined;
    };
  }, []);
  useEffect(() => {
    const warm = pending.current;
    pending.current = undefined;
    if (warm?.pair !== pair) warm?.close();
    if (!pair) return;
    if (!worker.current && workerEnabled()) worker.current = new RenderWorkerClient();
    const job = warm?.pair === pair ? warm : prepare(pair, photos, edge, develop, worker.current);
    let live = true;
    void job.result.then(proof => {
      if (!live) return;
      show({ pair, proof });
      if (next && proof) pending.current = prepare(next, photos, edge, develop, worker.current);
    });
    return () => {
      live = false;
      job.close();
    };
  }, [pair, next, edge, develop, photos]);
  return shown?.pair === pair ? shown?.proof : undefined;
}

export function usePairFrames(stocks: FilmStock[], photos: Photo[], pair?: Pair, next?: Pair) {
  const develop = useCallback(
    ({ a, b }: Pair) => ({ recipes: [stocks[a].recipe, stocks[b].recipe] as const, context: null }),
    [stocks]
  );
  const proof = usePrintProof(photos, 1440, develop, pair, next);
  return proof === null ? null : proof?.frames;
}

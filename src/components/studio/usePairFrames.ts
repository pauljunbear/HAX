import { useEffect, useRef, useState } from 'react';
import type { Pair } from '@/lib/blindPairs';
import type { FilmStock } from '@/lib/personalStocks';
import { blend, raster, Session } from './surface';
import { withPhoto } from './sheetExport';

type Photo = File | HTMLImageElement;
export type PairFrames = { pair: Pair; frames: ImageData[] | null };

function prepare(pair: Pair, stocks: FilmStock[], photos: Photo[]) {
  const photo = photos[pair.photo];
  let session: Session | undefined;
  let stopped = false;
  async function render(image: HTMLImageElement) {
    if (stopped) return null;
    const input = raster(image, 1440);
    session = new Session(input);
    const frames: ImageData[] = [];
    for (const i of [pair.a, pair.b]) {
      const { layers, mix } = stocks[i].recipe;
      const pixels = await session.render(layers);
      if (stopped) return null;
      frames.push(blend(input, pixels.data, mix));
    }
    return frames;
  }
  const result = (photo instanceof File ? withPhoto(photo, render) : render(photo))
    .catch(() => null)
    .finally(() => {
      session?.close();
      session = undefined;
    });
  return {
    pair,
    result,
    close() {
      stopped = true;
      session?.close();
    },
  };
}

export function usePairFrames(stocks: FilmStock[], photos: Photo[], pair?: Pair, next?: Pair) {
  const pending = useRef<ReturnType<typeof prepare> | undefined>(undefined);
  const [shown, show] = useState<PairFrames>();
  useEffect(() => () => pending.current?.close(), []);
  useEffect(() => {
    const warm = pending.current;
    pending.current = undefined;
    if (warm?.pair !== pair) warm?.close();
    if (!pair) return;
    const job = warm?.pair === pair ? warm : prepare(pair, stocks, photos);
    let live = true;
    void job.result.then(frames => {
      if (!live) return;
      show({ pair, frames });
      if (next && frames) pending.current = prepare(next, stocks, photos);
    });
    return () => {
      live = false;
      job.close();
    };
  }, [pair, next, stocks, photos]);
  return shown?.pair === pair ? shown?.frames : undefined;
}

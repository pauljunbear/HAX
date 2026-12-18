import { useEffect, useRef, useState } from 'react';
import { RenderWorkerClient, workerEnabled } from '@/lib/effects/workerClient';
import { renderFullFrame } from '@/lib/export/fullFrame';
import type { Recipe } from '@/lib/recipe';
import { withPhoto } from './sheetExport';
import { raster } from './surface';
import { frameLayers, type FrameMasks, type Preview, type Sheet } from './sheet';

type Result = { shared: Recipe['layers']; overrides?: FrameMasks; value: Preview | string };
export function useSheetPreviews({ files, masks }: Sheet, shared: Recipe['layers']) {
  const cache = useRef(new WeakMap<File, Result>());
  const [results, setResults] = useState(new Map<File, Result>());
  useEffect(() => {
    let live = true;
    let worker = workerEnabled() ? new RenderWorkerClient() : null;
    async function render(source: ImageData, key: string, layers: Recipe['layers']) {
      if (!layers.length) return source.data;
      if (worker) {
        try {
          await worker.setSource(key, source);
          return (await worker.render(layers)).data;
        } catch (e) {
          if (!live) throw e;
          worker.terminate();
          worker = null;
        }
      }
      const frame = new ImageData(source.data.slice(), source.width, source.height);
      await renderFullFrame(frame, { version: 1, mix: 1, layers });
      return frame.data;
    }
    async function run() {
      const next = new Map<File, Result>();
      for (const [i, file] of files.entries()) {
        if (!live) return;
        const prior = cache.current.get(file);
        const overrides = masks.get(file);
        if (
          prior &&
          typeof prior.value !== 'string' &&
          prior.shared === shared &&
          prior.overrides === overrides
        ) {
          next.set(file, prior);
          continue;
        }
        let value: Result['value'];
        try {
          const source =
            prior && typeof prior.value !== 'string'
              ? prior.value.source
              : await withPhoto(file, async image => raster(image, 480));
          if (!live) return;
          value = {
            source,
            pixels: await render(source, String(i), frameLayers(shared, overrides)),
          };
        } catch (e) {
          value = e instanceof Error ? e.message : 'Could not preview image.';
        }
        if (!live) return;
        const result = { shared, overrides, value };
        cache.current.set(file, result);
        next.set(file, result);
        setResults(previous => new Map(previous).set(file, result));
      }
      if (live) setResults(next);
    }
    void run().finally(() => worker?.terminate());
    return () => {
      live = false;
      worker?.terminate();
    };
  }, [files, shared, masks]);
  const first = files
    .map(file => results.get(file)?.value)
    .find(value => typeof value === 'object');
  const preview = (file: File) => {
    const item = results.get(file);
    return item?.shared === shared && item.overrides === masks.get(file) ? item.value : undefined;
  };
  return { preview, source: first?.source };
}

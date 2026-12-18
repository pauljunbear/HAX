'use client';

import { useState, useEffect } from 'react';

export type DecodedImage = HTMLImageElement | ImageBitmap;
type Status = { status: string; error?: string };

/**
 * Decode an image source OFF the main thread via createImageBitmap, so a large
 * photo's full-res decode doesn't hitch the UI on first paint. Falls back to an
 * <img> + decode() when createImageBitmap is unavailable or fails.
 *
 * Fidelity guards (from the image-perf research): imageOrientation:'from-image'
 * (honor EXIF so phone photos aren't sideways), premultiplyAlpha:'none' +
 * default colorSpaceConversion (byte-identical color/alpha — do NOT set
 * colorSpaceConversion:'none', which shifts tagged/wide-gamut sources). Never
 * resize the master here — that would cap export detail.
 *
 * Konva, drawImage, and createImageBitmap all accept ImageBitmap, so the rest of
 * the pipeline is unchanged.
 */
async function decode(src: string, signal: AbortSignal): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const response = await fetch(src, { signal });
      const blob = await response.blob();
      signal.throwIfAborted();
      return await createImageBitmap(blob, {
        imageOrientation: 'from-image',
        premultiplyAlpha: 'none',
      });
    } catch {
      signal.throwIfAborted();
    }
  }

  const image = new Image();
  if (typeof image.decode === 'function') {
    image.src = src;
    await image.decode();
  } else {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('image load failed'));
      image.src = src;
    });
  }
  return image;
}

type Result = { src: string; image: DecodedImage | null; status: Status };

export default function useImage(src: string): [DecodedImage | null, Status] {
  const [result, setResult] = useState<Result | null>(null);
  // Returning to the same URL after a change must never reuse a retired bitmap.
  if (result && result.src !== src) setResult(null);

  useEffect(() => {
    if (!src) return;
    const controller = new AbortController();
    const { signal } = controller;
    let bitmap: ImageBitmap | undefined;
    decode(src, signal).then(
      image => {
        if (signal.aborted) {
          if ('close' in image) image.close();
          return;
        }
        if ('close' in image) bitmap = image;
        setResult({ src, image, status: { status: 'loaded' } });
      },
      error => {
        if (signal.aborted) return;
        setResult({
          src,
          image: null,
          status: {
            status: 'error',
            error: error instanceof Error ? error.message : 'decode failed',
          },
        });
      }
    );
    return () => {
      controller.abort();
      // Konva may have queued a draw with this bitmap before the photo changed.
      if (bitmap) window.setTimeout(bitmap.close.bind(bitmap), 2000);
    };
  }, [src]);

  if (!src) return [null, { status: 'idle' }];
  if (!result || result.src !== src) return [null, { status: 'loading' }];
  return [result.image, result.status];
}

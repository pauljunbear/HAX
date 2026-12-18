import { gifSampleIntervalFromQuality } from '@/lib/export/exportHelpers';
import { blend } from './surface';

// Origami Progress and Transition semantics, evaluated once per frame.
export function progress(value: number, start: number, end: number) {
  return start === end ? 0 : (value - start) / (end - start);
}
export function loopPhase(elapsed: number, duration: number) {
  if (duration <= 0) return 0;
  const t = progress(elapsed % duration, 0, duration);
  return (1 - Math.cos(t * 2 * Math.PI)) * 0.5;
}

export async function encodeLoop(
  a: ImageData,
  b: ImageData,
  seconds: number,
  update: (v: number) => void,
  signal: AbortSignal
) {
  return encodeFrames(t => blend(a, b.data, t), seconds, update, signal);
}

// GIF has no partial opacity. Match the black matte in the Origami transition
// instead of letting the encoder treat hidden RGB as a visible color.
export function gifPixels(frame: ImageData) {
  const { data, width, height } = frame;
  let opaque: ImageData | undefined;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 255) continue;
    if (!opaque) {
      opaque = new ImageData(width, height);
      opaque.data.set(data);
    }
    for (let c = i - 3; c < i; c++) opaque.data[c] = (data[c] * data[i]) / 255;
    opaque.data[i] = 255;
  }
  return opaque ?? frame;
}

export async function encodeFrames(
  at: (progress: number) => ImageData,
  seconds: number,
  update: (v: number) => void,
  signal: AbortSignal
) {
  const { default: GIF } = await import('gif.js');
  signal.throwIfAborted();
  const first = at(0);
  const encoder = new GIF({
    workers: 2,
    workerScript: '/gif.worker.js',
    width: first.width,
    height: first.height,
    quality: gifSampleIntervalFromQuality(7),
    repeat: 0,
  });
  const frames = seconds * 12;
  for (let i = 0; i < frames; i++) {
    // GIF delays are centiseconds. Rounding the boundaries keeps total duration exact.
    const delay = 10 * (Math.round((100 * (i + 1)) / 12) - Math.round((100 * i) / 12));
    encoder.addFrame(gifPixels(i === 0 ? first : at(loopPhase(i, frames))), { delay });
  }
  return new Promise<Blob>((resolve, reject) => {
    const timer = setTimeout(
      () => fail(new Error('Encoder timed out. Try a shorter loop.')),
      60000
    );
    // gif.js leaves workers alive for subsequent renders. Each export here owns one encoder.
    function release() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      const pool = encoder as typeof encoder & { activeWorkers: Worker[]; freeWorkers: Worker[] };
      for (const w of [...pool.activeWorkers, ...pool.freeWorkers]) w.terminate();
    }
    function fail(error: unknown) {
      release();
      reject(error);
    }
    function abort() {
      fail(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    encoder.on('progress', update);
    encoder.on('error', fail);
    encoder.on('finished', blob => {
      release();
      resolve(blob);
    });
    try {
      encoder.render();
    } catch (error) {
      fail(error);
    }
  });
}

async function png(frame: ImageData) {
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Cannot create a transition image.');
  ctx.putImageData(frame, 0, 0);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Cannot encode this transition.');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function packageLoop(
  frames: [ImageData, ImageData],
  start: import('@/lib/recipe').Recipe,
  end: import('@/lib/recipe').Recipe,
  seconds: number
) {
  const { origamiKit } = await import('@/lib/export/origami');
  const [first, last] = await Promise.all(frames.map(png));
  const bytes = origamiKit({ png: first, recipe: start }, { png: last, recipe: end }, seconds);
  return new Blob([new Uint8Array(bytes)], { type: 'application/zip' });
}

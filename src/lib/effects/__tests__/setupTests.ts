import { ImageData } from 'canvas';

// jsdom lacks the pixel buffer constructor used by both filters and workers.
if (typeof globalThis.ImageData === 'undefined') {
  Object.defineProperty(globalThis, 'ImageData', {
    value: ImageData,
    configurable: true,
    writable: true,
  });
}

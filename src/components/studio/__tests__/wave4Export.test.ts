import { createCanvas, Image, type Canvas } from 'canvas';
import { readPngDpi } from '@/lib/export/imageMetadata';
import { mixLayerStrength as blendMathMix } from '@/lib/performance/blendMath';
import { mixLayerStrength as pipelineMix } from '@/lib/performance/LayerPipeline';
import { parseLayer, type Recipe } from '@/lib/recipe';
import type { GpuLayerSpec } from '@/lib/webgl/GpuStage';
import { isGpuShaderEffect } from '@/lib/webgl/gpuEffectIds';
import { gpuExportWorkerSupported, renderPhotoOnGpuWorker } from '@/lib/webgl/gpuExportClient';
import { exportPlatesFrame, exportSvgFrame } from '../exportPro';
import { encodePhoto, exportFrame, maskNeedsBeforePixels, renderPhoto } from '../surface';

const mockRenderTiledExport = jest.fn();
const mockDispose = jest.fn();
const mockIsSupported = jest.fn(() => true);

jest.mock('@/lib/webgl/GpuStage', () => ({
  __esModule: true,
  GpuStage: jest.fn().mockImplementation(() => ({
    isSupported: mockIsSupported,
    renderTiledExport: mockRenderTiledExport,
    dispose: mockDispose,
  })),
}));

const surfaces = new WeakMap<HTMLCanvasElement, Canvas>();
function getCanvas(el: HTMLCanvasElement) {
  let c = surfaces.get(el);
  if (!c || c.width !== el.width || c.height !== el.height) {
    c = createCanvas(Math.max(1, el.width), Math.max(1, el.height));
    surfaces.set(el, c);
  }
  return c;
}

async function makeImage(width: number, height: number): Promise<HTMLImageElement> {
  const c = createCanvas(width, height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, width, height);
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
    img.src = c.toDataURL('image/png');
  });
  return img as unknown as HTMLImageElement;
}

describe('Wave 4B export pipeline and mask routing', () => {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToBlob = HTMLCanvasElement.prototype.toBlob;
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  const origCreateObjectURL = window.URL.createObjectURL;
  const origRevokeObjectURL = window.URL.revokeObjectURL;
  const origBlob = window.Blob;
  const origImageData = globalThis.ImageData;
  const origOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
  const origWorker = (globalThis as { Worker?: unknown }).Worker;

  const toBlobCalls: Array<{ type?: string; quality?: unknown }> = [];
  const downloadedNames: string[] = [];

  beforeAll(() => {
    Object.defineProperty(window, 'Blob', {
      configurable: true,
      value: require('node:buffer').Blob,
    });
    if (typeof globalThis.ImageData === 'undefined') {
      Object.defineProperty(globalThis, 'ImageData', {
        configurable: true,
        value: createCanvas(1, 1).getContext('2d').createImageData(1, 1).constructor,
      });
    }
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: function (this: HTMLCanvasElement, type: string) {
        if (type === '2d') return getCanvas(this).getContext('2d');
        return null;
      },
    });
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      toBlobCalls.push({ type, quality });
      if (type === 'image/png') {
        const pngBuf = getCanvas(this).toBuffer('image/png');
        callback(new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }));
        return;
      }
      if (type === 'image/webp') {
        const fakeWebp = new Uint8Array([
          0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
        ]);
        callback(new Blob([fakeWebp], { type: 'image/webp' }));
        return;
      }
      const jpgBuf = getCanvas(this).toBuffer('image/jpeg');
      callback(new Blob([new Uint8Array(jpgBuf)], { type: type || 'image/jpeg' }));
    };
    HTMLAnchorElement.prototype.click = function () {
      downloadedNames.push(this.download);
    };
    window.URL.createObjectURL = jest.fn(() => 'blob:wave4-test');
    window.URL.revokeObjectURL = jest.fn();
  });

  afterAll(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: origGetContext,
    });
    HTMLCanvasElement.prototype.toBlob = origToBlob;
    HTMLAnchorElement.prototype.click = origAnchorClick;
    window.URL.createObjectURL = origCreateObjectURL;
    window.URL.revokeObjectURL = origRevokeObjectURL;
    Object.defineProperty(window, 'Blob', { configurable: true, value: origBlob });
    Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: origImageData });
  });

  beforeEach(() => {
    toBlobCalls.length = 0;
    downloadedNames.length = 0;
    mockRenderTiledExport.mockReset();
    mockDispose.mockReset();
    mockIsSupported.mockReturnValue(true);
    delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    delete (globalThis as { Worker?: unknown }).Worker;
  });

  afterEach(() => {
    if (origOffscreen === undefined) {
      delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    } else {
      (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = origOffscreen;
    }
    if (origWorker === undefined) {
      delete (globalThis as { Worker?: unknown }).Worker;
    } else {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
    }
  });

  test('blendMath.mixLayerStrength is re-exported identically from LayerPipeline', () => {
    expect(pipelineMix).toBe(blendMathMix);
    const before = new Uint8ClampedArray([100, 200, 50, 255]);
    const filtered = new Uint8ClampedArray([200, 100, 150, 255]);
    const out = new Uint8ClampedArray(4);
    blendMathMix(before, filtered, 0.5, out);
    expect(Array.from(out)).toEqual([150, 150, 100, 255]);
  });

  test('maskNeedsBeforePixels flags color, luma, and edge-aware masks only', () => {
    expect(
      maskNeedsBeforePixels({
        inverted: false,
        strokes: [{ mode: 'paint', radius: 0.1, softness: 0.2, opacity: 1, points: [[0.5, 0.5]] }],
      })
    ).toBe(false);
    expect(
      maskNeedsBeforePixels({
        inverted: false,
        strokes: [],
        gradient: { kind: 'linear', x: 0.5, y: 0.5, radius: 0.4, angle: 0, feather: 0.2 },
      })
    ).toBe(false);
    expect(
      maskNeedsBeforePixels({
        inverted: false,
        strokes: [],
        luma: { low: 0.2, high: 0.8, feather: 0.1 },
      })
    ).toBe(true);
    expect(
      maskNeedsBeforePixels({
        inverted: false,
        strokes: [],
        color: { samples: [[255, 0, 0]], tolerance: 0.2, softness: 0.1 },
      })
    ).toBe(true);
    expect(
      maskNeedsBeforePixels({
        inverted: false,
        strokes: [
          {
            mode: 'paint',
            radius: 0.1,
            softness: 0.2,
            opacity: 1,
            edge: 0.6,
            points: [[0.5, 0.5]],
          },
        ],
      })
    ).toBe(true);
  });

  test('routes GPU-eligible masked stacks to renderTiledExport with rasterized mask fields', async () => {
    const img = await makeImage(720, 480);
    const sentinel = new ImageData(new Uint8ClampedArray(720 * 480 * 4).fill(77), 720, 480);
    mockRenderTiledExport.mockResolvedValue(sentinel);

    const recipe: Recipe = {
      version: 1,
      mix: 0.85,
      layers: [
        parseLayer({
          effectId: 'invert',
          mask: {
            inverted: false,
            strokes: [
              { mode: 'paint', radius: 0.2, softness: 0.1, opacity: 1, points: [[0.5, 0.5]] },
            ],
          },
        }),
        parseLayer({
          effectId: 'sepia',
          mask: {
            inverted: false,
            strokes: [],
            gradient: { kind: 'linear', x: 0.5, y: 0.5, radius: 0.4, angle: 0, feather: 0.2 },
          },
        }),
      ],
    };

    const result = await renderPhoto(img, recipe);
    expect(result).toBe(sentinel);
    expect(mockRenderTiledExport).toHaveBeenCalledTimes(1);
    const [, gpuLayers, opts] = mockRenderTiledExport.mock.calls[0] as [
      ImageData,
      GpuLayerSpec[],
      { mix: number },
    ];
    expect(opts.mix).toBe(0.85);
    expect(gpuLayers).toHaveLength(2);
    expect(gpuLayers[0].mask).toBeInstanceOf(Uint8ClampedArray);
    expect(gpuLayers[0].mask?.length).toBe(720 * 480);
    expect(gpuLayers[0].maskWidth).toBe(720);
    expect(gpuLayers[0].maskHeight).toBe(480);
    expect(gpuLayers[0].maskKey).toBe(1);
    expect(gpuLayers[1].mask).toBeInstanceOf(Uint8ClampedArray);
    expect(gpuLayers[1].maskWidth).toBe(720);
    expect(gpuLayers[1].maskHeight).toBe(480);
    expect(gpuLayers[1].maskKey).toBe(2);
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });

  test('allows layer-0 luma mask on GPU but forces CPU fallback for layer>0 color/luma masks', async () => {
    const img = await makeImage(720, 480);
    const sentinel = new ImageData(new Uint8ClampedArray(720 * 480 * 4).fill(55), 720, 480);
    mockRenderTiledExport.mockResolvedValue(sentinel);

    const layer0Luma: Recipe = {
      version: 1,
      mix: 1,
      layers: [
        parseLayer({
          effectId: 'invert',
          mask: {
            inverted: false,
            strokes: [],
            luma: { low: 0.1, high: 0.9, feather: 0.1 },
          },
        }),
      ],
    };
    const gpuOut = await renderPhoto(img, layer0Luma);
    expect(gpuOut).toBe(sentinel);
    expect(mockRenderTiledExport).toHaveBeenCalledTimes(1);

    mockRenderTiledExport.mockClear();
    const layer1Color: Recipe = {
      version: 1,
      mix: 1,
      layers: [
        parseLayer({ effectId: 'invert' }),
        parseLayer({
          effectId: 'sepia',
          mask: {
            inverted: false,
            strokes: [],
            color: { samples: [[51, 102, 153]], tolerance: 0.25, softness: 0.1 },
          },
        }),
      ],
    };
    const cpuOut = await renderPhoto(img, layer1Color);
    expect(mockRenderTiledExport).not.toHaveBeenCalled();
    expect(cpuOut.width).toBe(720);
    expect(cpuOut.height).toBe(480);
  });

  test('encodePhoto injects a valid 300-DPI pHYs chunk into real PNG exports', async () => {
    const img = await makeImage(24, 16);
    const recipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' })],
    };

    const blob = await encodePhoto(img, recipe, 'png');
    expect(blob.type).toBe('image/png');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(readPngDpi(bytes)).toBe(300);
  });

  test('exportFrame encodes WebP at 0.92 quality and downloads a .webp filename', async () => {
    const img = await makeImage(24, 16);
    const recipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' })],
    };

    await exportFrame(img, recipe, 'webp', 'editorial-print');
    expect(toBlobCalls).toContainEqual({ type: 'image/webp', quality: 0.92 });
    expect(downloadedNames).toEqual(['editorial-print.webp']);
  });

  test('encodePhoto defaults to sRGB on P3 displays and only uses display-p3 when explicitly opted in', async () => {
    const img = await makeImage(16, 12);
    const recipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' })],
    };
    const origMatchMedia = window.matchMedia;
    const contextOptions: Array<unknown> = [];
    const origCtx = HTMLCanvasElement.prototype.getContext;
    window.matchMedia = jest.fn(() => ({ matches: true }) as unknown as MediaQueryList);
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: function (this: HTMLCanvasElement, type: string, opts?: unknown) {
        contextOptions.push(opts);
        return origCtx.call(this, type as '2d');
      },
    });
    try {
      await encodePhoto(img, recipe, 'png');
      expect(
        contextOptions.some(
          o => (o as { colorSpace?: string } | undefined)?.colorSpace === 'display-p3'
        )
      ).toBe(false);

      contextOptions.length = 0;
      await encodePhoto(img, recipe, 'png', undefined, { colorSpace: 'display-p3' });
      expect(
        contextOptions.some(
          o => (o as { colorSpace?: string } | undefined)?.colorSpace === 'display-p3'
        )
      ).toBe(true);
    } finally {
      window.matchMedia = origMatchMedia;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        value: origCtx,
      });
    }
  });

  test('gpuExportClient returns null safely when OffscreenCanvas is absent', async () => {
    expect(gpuExportWorkerSupported()).toBe(false);
    const source = new ImageData(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
    const result = await renderPhotoOnGpuWorker(
      source,
      [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
      { mix: 1 }
    );
    expect(result).toBeNull();
  });

  test('gpuExportClient transfers pixels back from a Web Worker and falls back on worker error', async () => {
    const terminated: number[] = [];
    let workerMode: 'ok' | 'error' = 'ok';

    class MockOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
    }

    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: Event) => void) | null = null;

      postMessage(msg: { id: number; width: number; height: number }) {
        queueMicrotask(() => {
          if (workerMode === 'error') {
            this.onmessage?.({
              data: { type: 'error', id: msg.id, error: 'WebGL2 unavailable' },
            } as MessageEvent);
            return;
          }
          const out = new Uint8ClampedArray(msg.width * msg.height * 4).fill(123);
          this.onmessage?.({
            data: {
              type: 'exported',
              id: msg.id,
              width: msg.width,
              height: msg.height,
              buffer: out.buffer,
            },
          } as MessageEvent);
        });
      }

      terminate() {
        terminated.push(1);
      }
    }

    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = MockOffscreenCanvas;
    (globalThis as { Worker?: unknown }).Worker = MockWorker;
    expect(gpuExportWorkerSupported()).toBe(true);

    const source = new ImageData(new Uint8ClampedArray(8 * 8 * 4).fill(10), 8, 8);
    const okOut = await renderPhotoOnGpuWorker(
      source,
      [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
      { mix: 1 }
    );
    expect(okOut).not.toBeNull();
    expect(okOut?.width).toBe(8);
    expect(okOut?.height).toBe(8);
    expect(okOut?.data[0]).toBe(123);
    // Caller source buffer stays intact (not detached).
    expect(source.data.byteLength).toBe(8 * 8 * 4);
    expect(terminated).toHaveLength(1);

    workerMode = 'error';
    const errOut = await renderPhotoOnGpuWorker(
      source,
      [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
      { mix: 1 }
    );
    expect(errOut).toBeNull();
    expect(terminated).toHaveLength(2);

    // Mask cloning keeps caller's mask buffer intact.
    workerMode = 'ok';
    const mask = new Uint8ClampedArray(8 * 8).fill(200);
    const maskedOut = await renderPhotoOnGpuWorker(
      source,
      [
        {
          sig: 'exp0',
          effectId: 'invert',
          settings: {},
          visible: true,
          opacity: 1,
          mask,
          maskWidth: 8,
          maskHeight: 8,
          maskKey: 1,
        },
      ],
      { mix: 1 }
    );
    expect(maskedOut).not.toBeNull();
    expect(mask.byteLength).toBe(64);

    // LocalStorage opt-outs disable the GPU export worker cleanly.
    window.localStorage.setItem('hax:worker', '0');
    expect(gpuExportWorkerSupported()).toBe(false);
    window.localStorage.removeItem('hax:worker');
    window.localStorage.setItem('hax:gpu', '0');
    expect(gpuExportWorkerSupported()).toBe(false);
    window.localStorage.removeItem('hax:gpu');

    // Aborting mid-flight rejects with AbortError and terminates the worker.
    const controller = new AbortController();
    class SlowWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: Event) => void) | null = null;
      postMessage() {
        queueMicrotask(() => controller.abort());
      }
      terminate() {
        terminated.push(2);
      }
    }
    (globalThis as { Worker?: unknown }).Worker = SlowWorker;
    await expect(
      renderPhotoOnGpuWorker(
        source,
        [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
        { mix: 1, signal: controller.signal }
      )
    ).rejects.toThrow();

    // Worker onerror falls back cleanly to null.
    class CrashingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: Event) => void) | null = null;
      postMessage() {
        queueMicrotask(() => this.onerror?.(new Event('error')));
      }
      terminate() {
        terminated.push(3);
      }
    }
    (globalThis as { Worker?: unknown }).Worker = CrashingWorker;
    expect(
      await renderPhotoOnGpuWorker(
        source,
        [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
        { mix: 1 }
      )
    ).toBeNull();

    // Constructor failure falls back cleanly to null.
    (globalThis as { Worker?: unknown }).Worker = function BrokenWorker() {
      throw new Error('Blocked');
    };
    expect(
      await renderPhotoOnGpuWorker(
        source,
        [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
        { mix: 1 }
      )
    ).toBeNull();
  });

  test('gpuExportWorker handles OffscreenCanvas WebGL2 exports and error fallbacks', async () => {
    const posted: Array<{ msg: Record<string, unknown>; transfer?: unknown[] }> = [];
    const origPost = (globalThis as { postMessage?: unknown }).postMessage;
    (globalThis as { postMessage?: unknown }).postMessage = (
      msg: Record<string, unknown>,
      transfer?: unknown[]
    ) => {
      posted.push({ msg, transfer });
    };

    try {
      jest.isolateModules(() => {
        require('../../../worker/gpuExportWorker');
      });
      const handler = (globalThis as unknown as { onmessage?: (e: MessageEvent) => Promise<void> })
        .onmessage;
      expect(typeof handler).toBe('function');

      const baseReq = {
        type: 'export',
        id: 1,
        width: 4,
        height: 4,
        buffer: new Uint8ClampedArray(4 * 4 * 4).buffer,
        layers: [{ sig: 'exp0', effectId: 'invert', settings: {}, visible: true, opacity: 1 }],
        mix: 1,
      };

      // Without OffscreenCanvas -> error reply.
      await handler!({ data: baseReq } as MessageEvent);
      expect(posted.at(-1)?.msg).toMatchObject({ type: 'error', id: 1 });

      // With OffscreenCanvas + unsupported WebGL2 -> error reply + dispose.
      class StubOffscreen {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
      }
      (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = StubOffscreen;
      mockIsSupported.mockReturnValue(false);
      await handler!({
        data: { ...baseReq, id: 2, buffer: new Uint8ClampedArray(64).buffer },
      } as MessageEvent);
      expect(posted.at(-1)?.msg).toMatchObject({ type: 'error', id: 2 });

      // Null render result -> error reply.
      mockIsSupported.mockReturnValue(true);
      mockRenderTiledExport.mockResolvedValueOnce(null);
      await handler!({
        data: { ...baseReq, id: 3, buffer: new Uint8ClampedArray(64).buffer },
      } as MessageEvent);
      expect(posted.at(-1)?.msg).toMatchObject({ type: 'error', id: 3 });

      // Thrown error -> error reply.
      mockRenderTiledExport.mockRejectedValueOnce(new Error('GPU OOM'));
      await handler!({
        data: { ...baseReq, id: 4, buffer: new Uint8ClampedArray(64).buffer },
      } as MessageEvent);
      expect(posted.at(-1)?.msg).toMatchObject({ type: 'error', id: 4, error: 'GPU OOM' });

      // Successful render -> exported reply with transferred buffer.
      const out = new ImageData(new Uint8ClampedArray(64).fill(88), 4, 4);
      mockRenderTiledExport.mockResolvedValueOnce(out);
      await handler!({
        data: { ...baseReq, id: 5, buffer: new Uint8ClampedArray(64).buffer },
      } as MessageEvent);
      expect(posted.at(-1)?.msg).toMatchObject({
        type: 'exported',
        id: 5,
        width: 4,
        height: 4,
      });
      expect(posted.at(-1)?.transfer).toHaveLength(1);
    } finally {
      (globalThis as { postMessage?: unknown }).postMessage = origPost;
    }
  });

  test('gpuEffectIds classifies gated print, glitch, and creative shaders accurately', () => {
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 2, palette: 0 })).toBe(true);
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 1, palette: 0 })).toBe(false);
    expect(isGpuShaderEffect('advancedDithering', { algorithm: 2, palette: 6 })).toBe(false);
    expect(isGpuShaderEffect('unifiedGlitch', { preset: 0 })).toBe(true);
    expect(isGpuShaderEffect('unifiedGlitch', { preset: 6 })).toBe(false);
    expect(isGpuShaderEffect('threadLoom', { mode: 2 })).toBe(true);
    expect(isGpuShaderEffect('threadLoom', { mode: 0 })).toBe(false);
    expect(isGpuShaderEffect('nonexistentEffect')).toBe(false);
  });

  test('exportPro exports SVG vector and ink-plates ZIP and rejects incompatible recipes', async () => {
    const img = await makeImage(24, 16);
    const plainRecipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' })],
    };
    await expect(exportSvgFrame(img, plainRecipe, 'bad')).rejects.toThrow(/export SVG/i);
    await expect(exportPlatesFrame(img, plainRecipe, 'bad')).rejects.toThrow(/ink plates/i);

    const svgRecipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' }), parseLayer({ effectId: 'plotterFlow' })],
    };
    await exportSvgFrame(img, svgRecipe, 'poster');
    expect(downloadedNames).toContain('poster.svg');

    const plateRecipe: Recipe = {
      version: 1,
      mix: 1,
      layers: [parseLayer({ effectId: 'invert' }), parseLayer({ effectId: 'risoPrint' })],
    };
    await exportPlatesFrame(img, plateRecipe, 'zine');
    expect(downloadedNames).toContain('zine-ink-plates.zip');
  });
});

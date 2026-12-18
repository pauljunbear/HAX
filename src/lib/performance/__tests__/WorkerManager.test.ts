import { WorkerManager } from '../WorkerManager';

import type { WorkerMessage } from '../../../worker/effectsWorker';

// Emulate the SUCCESS / ERROR payloads sent by public/effectsWorker.js.
// This verifies scheduling and cleanup only. Pixel parity runs in Chromium.
class MockWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  postMessage({ type, id, payload }: WorkerMessage) {
    if (!payload || type === 'TERMINATE') return;
    if ('effectId' in payload && payload.effectId === 'uncloneable')
      throw new Error('Cannot clone');
    queueMicrotask(() => {
      if (this.terminated) return;
      if ('effectId' in payload && payload.effectId === 'crash') {
        this.onerror?.(new ErrorEvent('error', { message: 'Worker crashed' }));
        return;
      }
      const imageData = new ImageData(payload.width, payload.height);
      if ('settings' in payload) imageData.data[0] = payload.settings.radius ?? 0;
      this.onmessage?.(
        new MessageEvent('message', {
          data: {
            id,
            type: 'SUCCESS',
            payload: {
              imageData,
              frameIndex: 'frameIndex' in payload ? payload.frameIndex : undefined,
            },
          },
        })
      );
    });
  }
  terminate() {
    this.terminated = true;
  }
}

const previousWorker = global.Worker;
beforeEach(() => {
  Object.defineProperty(global, 'Worker', {
    value: MockWorker,
    writable: true,
    configurable: true,
  });
});
afterEach(() => {
  global.Worker = previousWorker;
});

describe('WorkerManager', () => {
  let workerManager: WorkerManager;

  beforeEach(() => {
    workerManager = new WorkerManager(2);
  });

  afterEach(async () => {
    await workerManager.cleanup();
  });

  describe('Basic Functionality', () => {
    test('should initialize with correct number of workers', () => {
      const status = workerManager.getStatus();
      // Workers are created lazily, so initially there are 0
      // They get created when tasks are submitted or initialize() is called
      expect(status.totalWorkers).toBe(0);
      expect(status.busyWorkers).toBe(0);
      expect(status.queueSize).toBe(0);
      expect(status.maxWorkers).toBeGreaterThan(0);
    });

    test('warmup runs a real job per idle worker, leaving the queue free', async () => {
      const calls = jest.spyOn(MockWorker.prototype, 'postMessage');
      try {
        await workerManager.initialize();
        await workerManager.warmupWorkers();
        expect(calls.mock.calls.map(([message]) => message.type)).toEqual([
          'APPLY_EFFECT',
          'APPLY_EFFECT',
        ]);
        expect(workerManager.getStatus()).toMatchObject({
          totalWorkers: 2,
          activeTasks: 0,
          queueSize: 0,
        });
      } finally {
        calls.mockRestore();
      }
    });

    test('should apply effect using worker', async () => {
      const mockImageData = new ImageData(100, 100);
      const result = await workerManager.applyEffect('blur', { radius: 5 }, mockImageData);

      expect(result).toBeInstanceOf(ImageData);
      expect(result.width).toBe(100);
      expect(result.height).toBe(100);
    });

    test('should handle multiple concurrent effects', async () => {
      const mockImageData = new ImageData(100, 100);
      const effects = ['blur', 'noise', 'sharpen'];
      const results = await Promise.all(
        effects.map(effect => workerManager.applyEffect(effect, { radius: 5 }, mockImageData))
      );

      results.forEach(result => {
        expect(result).toBeInstanceOf(ImageData);
        expect(result.width).toBe(100);
        expect(result.height).toBe(100);
      });
    });
  });

  describe('Frame Generation', () => {
    test('should generate multiple frames in parallel', async () => {
      const mockImageData = new ImageData(100, 100);
      const frameCount = 5;
      const frames = await workerManager.generateFrames(
        mockImageData,
        'blur',
        { radius: 5 },
        frameCount
      );

      expect(frames).toHaveLength(frameCount);
      frames.forEach(frame => {
        expect(frame).toBeInstanceOf(ImageData);
        expect(frame.width).toBe(100);
        expect(frame.height).toBe(100);
      });
    });
  });

  test('settles every concurrent call even when the effect name is repeated', async () => {
    const source = new ImageData(100, 100);
    const calls = Array.from({ length: 10 }, (_, i) =>
      workerManager.applyEffect('blur', { radius: i + 1 }, source)
    );
    expect(workerManager.getStatus()).toMatchObject({
      busyWorkers: 2,
      activeTasks: 2,
      queueSize: 8,
    });
    const results = await Promise.all(calls);
    expect(results.map(r => r.data[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(workerManager.getStatus()).toMatchObject({
      busyWorkers: 0,
      activeTasks: 0,
      queueSize: 0,
    });
  });

  test('a worker failure rejects its job only and pending work continues', async () => {
    const source = new ImageData(2, 2);
    const calls = ['crash', 'blur', 'sharpen', 'noise'].map(id =>
      workerManager.applyEffect(id, {}, source)
    );
    const results = await Promise.allSettled(calls);
    expect(results.map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(workerManager.getStatus()).toMatchObject({
      busyWorkers: 0,
      activeTasks: 0,
      queueSize: 0,
    });
  });

  test('a posting failure cannot tie up a worker', async () => {
    await expect(workerManager.applyEffect('uncloneable', {}, new ImageData(2, 2))).rejects.toThrow(
      'Cannot clone'
    );
    expect(workerManager.getStatus()).toMatchObject({
      busyWorkers: 0,
      activeTasks: 0,
      queueSize: 0,
    });
  });

  test('cleanup rejects queued and in-flight work without retaining any worker', async () => {
    const source = new ImageData(2, 2);
    const jobs = Array.from({ length: 5 }, () => workerManager.applyEffect('blur', {}, source));
    const results = Promise.allSettled(jobs);
    await workerManager.cleanup();
    expect((await results).map(r => r.status)).toEqual(Array(5).fill('rejected'));
    expect(workerManager.getStatus()).toMatchObject({
      totalWorkers: 0,
      activeTasks: 0,
      queueSize: 0,
    });
  });
});

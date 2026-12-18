import { cleanupWorkerManager, getWorkerManager, WorkerManager } from '../WorkerManager';
import type { WorkerMessage, WorkerResponse } from '../../../worker/effectsWorker';

// Hold only the transport. Each test controls delivery order, malformed replies
// and browser lifecycle events while the manager schedules its actual promises.
class Channel {
  onmessage?: (event: MessageEvent<WorkerResponse>) => void;
  onerror?: (event: ErrorEvent) => void;
  onmessageerror?: (event: MessageEvent) => void;
  terminate = jest.fn();
  requests: WorkerMessage[] = [];
  postMessage(request: WorkerMessage) {
    this.requests.push(request);
  }
  get latest() {
    const request = this.requests[this.requests.length - 1];
    if (!request?.payload) throw new Error('No active render on this channel');
    return request;
  }
  deliver(
    type: WorkerResponse['type'],
    payload: WorkerResponse['payload'],
    id = this.latest.id,
    error?: string
  ) {
    this.onmessage?.(new MessageEvent('message', { data: { id, type, payload, error } }));
  }
  finish(imageData = this.latest.payload!.imageData) {
    this.deliver('SUCCESS', { imageData });
  }
}

const previous = Object.getOwnPropertyDescriptor(window, 'Worker');
const channels: Channel[] = [];
const create = jest.fn(() => {
  const channel = new Channel();
  channels.push(channel);
  return channel;
});
let pool: WorkerManager;
const source = new ImageData(3, 4);

beforeEach(() => {
  channels.length = 0;
  create.mockClear();
  Object.defineProperty(window, 'Worker', { value: create, configurable: true });
  pool = new WorkerManager(1);
});

afterEach(async () => {
  await pool.cleanup();
  await cleanupWorkerManager();
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (previous) Object.defineProperty(window, 'Worker', previous);
  else Reflect.deleteProperty(window, 'Worker');
});

test('progress belongs to the active job, never its replacement or another worker', async () => {
  const firstProgress = jest.fn();
  const nextProgress = jest.fn();
  const first = pool.applyEffect('blur', { intensity: 0 }, source, firstProgress);
  const next = pool.processWithOffscreenCanvas(source, [], nextProgress);
  const channel = channels[0];
  const firstId = channel.latest.id;
  channel.deliver('PROGRESS', null);
  channel.deliver('PROGRESS', { imageData: source });
  channel.deliver('PROGRESS', { progress: 0.4 });
  expect(firstProgress.mock.calls).toEqual([[0.4]]);
  expect(pool.getStatus()).toMatchObject({ busyWorkers: 1, queueSize: 1, activeTasks: 1 });
  channel.finish();
  await expect(first).resolves.toBe(source);
  expect(channel.latest.type).toBe('OFFSCREEN_RENDER');
  channel.deliver('PROGRESS', { progress: 0.9 }, firstId);
  channel.deliver('ERROR', null, firstId, 'late error');
  channel.deliver('PROGRESS', { progress: 0.15 });
  expect(nextProgress.mock.calls).toEqual([[0.15]]);
  expect(pool.getStatus()).toMatchObject({ busyWorkers: 1, queueSize: 0, activeTasks: 1 });
  channel.finish();
  await expect(next).resolves.toBe(source);
  expect(pool.getStatus().activeTasks).toBe(0);
});

test.each<[WorkerResponse['type'], string | undefined, string]>([
  ['SUCCESS', undefined, 'Worker returned success without payload'],
  ['ERROR', 'image too big', 'image too big'],
  ['ERROR', undefined, 'Worker error'],
])('%s reply with %s settles one request and releases its slot', async (type, detail, expected) => {
  const failed = pool.applyEffect('blur', {}, source);
  const retry = pool.applyEffect('blur', { intensity: 0 }, source);
  channels[0].deliver(type, null, undefined, detail);
  await expect(failed).rejects.toThrow(expected);
  expect(channels).toHaveLength(1);
  expect(channels[0].requests).toHaveLength(2);
  channels[0].finish();
  await expect(retry).resolves.toBe(source);
});

test('a decode failure replaces the broken channel and ignores late events from it', async () => {
  const broken = pool.applyEffect('blur', {}, source);
  const retry = pool.applyEffect('blur', { intensity: 0 }, source);
  const original = channels[0];
  original.onmessageerror?.(new MessageEvent('messageerror'));
  await expect(broken).rejects.toThrow('could not be decoded');
  expect(original.terminate).toHaveBeenCalledTimes(1);
  const replacement = channels[1];
  original.deliver('ERROR', null, replacement.latest.id, 'unrelated');
  original.onerror?.(new ErrorEvent('error'));
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 1, busyWorkers: 1, activeTasks: 1 });
  replacement.finish();
  await expect(retry).resolves.toBe(source);
  replacement.onerror?.(new ErrorEvent('error'));
  expect(replacement.terminate).toHaveBeenCalledTimes(1);
  expect(pool.getStatus().totalWorkers).toBe(0);
});

test('an unavailable worker constructor rejects its own job without consuming a slot', async () => {
  create.mockImplementationOnce(() => {
    throw new DOMException('Browser policy', 'SecurityError');
  });
  await expect(pool.applyEffect('noise', {}, source)).rejects.toThrow('Browser policy');
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 0, activeTasks: 0, queueSize: 0 });
  const retry = pool.applyEffect('blur', { intensity: 0 }, source);
  channels[0].finish();
  await expect(retry).resolves.toBe(source);
});

test('out-of-order frames use the original index when the worker omits it', async () => {
  pool = new WorkerManager(2);
  const progress = jest.fn();
  const frames = pool.generateFrames(source, 'blur', {}, 3, progress);
  const [a, b] = channels;
  const replies = [source, new ImageData(3, 4), new ImageData(3, 4)];
  b.finish(replies[1]);
  expect(b.latest.payload).toMatchObject({ frameIndex: 2, totalFrames: 3 });
  b.deliver('SUCCESS', { imageData: replies[2], frameIndex: 2 });
  a.finish(replies[0]);
  const results = await frames;
  replies.forEach((img, index) => expect(results[index]).toBe(img));
  expect(progress.mock.calls).toEqual([[1 / 3], [2 / 3], [1]]);
});

test('idle collection spares busy workers and releases excess capacity after a burst', async () => {
  jest.useFakeTimers();
  pool = new WorkerManager(4);
  await pool.initialize();
  await pool.initialize();
  expect(jest.getTimerCount()).toBe(1);
  const pending = Array.from({ length: 4 }, () =>
    pool.applyEffect('blur', { intensity: 0 }, source)
  );
  await pool.warmupWorkers();
  expect(channels.map(c => c.requests.length)).toEqual([1, 1, 1, 1]);
  jest.advanceTimersByTime(90000);
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 4, busyWorkers: 4 });
  channels[1].finish();
  channels[2].finish();
  jest.advanceTimersByTime(60000);
  expect(pool.getStatus().totalWorkers).toBe(4);
  jest.advanceTimersByTime(30000);
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 2, busyWorkers: 2 });
  expect(channels.map(c => c.terminate.mock.calls.length)).toEqual([0, 1, 1, 0]);
  channels[0].finish();
  channels[3].finish();
  await Promise.all(pending);
  await pool.cleanup();
  expect(jest.getTimerCount()).toBe(0);
  expect(channels.every(c => c.terminate.mock.calls.length === 1)).toBe(true);
});

test.each<[number | undefined, number]>([
  [0, 1],
  [128, 8],
  [undefined, 4],
])('pool sizing respects a hardware concurrency of %s', async (concurrency, limit) => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency');
  Object.defineProperty(navigator, 'hardwareConcurrency', {
    configurable: true,
    value: concurrency,
  });
  try {
    const first = await getWorkerManager();
    expect(await getWorkerManager()).toBe(first);
    expect(first.getStatus()).toMatchObject({
      maxWorkers: limit,
      totalWorkers: Math.min(2, limit),
      isWarmedUp: true,
    });
    await cleanupWorkerManager();
    await cleanupWorkerManager();
    expect(first.getStatus().totalWorkers).toBe(0);
    expect(await getWorkerManager()).not.toBe(first);
  } finally {
    if (original) Object.defineProperty(navigator, 'hardwareConcurrency', original);
    else Reflect.deleteProperty(navigator, 'hardwareConcurrency');
  }
});

test('an initialization failure can be retried without returning a half-created shared pool', async () => {
  create.mockImplementationOnce(() => {
    throw new Error('First worker unavailable');
  });
  await expect(getWorkerManager()).rejects.toThrow('First worker unavailable');
  const recovered = await getWorkerManager();
  expect(recovered.getStatus().isWarmedUp).toBe(true);
});

test('a failed second allocation rolls back and allows a clean pool restart', async () => {
  pool = new WorkerManager(2);
  create.mockImplementationOnce(create.getMockImplementation()!).mockImplementationOnce(() => {
    throw new Error('Worker limit');
  });
  await expect(pool.initialize()).rejects.toThrow('Worker limit');
  expect(channels[0].terminate).toHaveBeenCalledTimes(1);
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 0, isWarmedUp: false });
  await pool.initialize();
  expect(pool.getStatus()).toMatchObject({ totalWorkers: 2, isWarmedUp: true });
});

test('concurrent callers see the same startup failure and can share the retry', async () => {
  create.mockImplementationOnce(() => {
    throw new Error('Workers blocked');
  });
  const pair = await Promise.allSettled([getWorkerManager(), getWorkerManager()]);
  expect(pair.map(item => item.status)).toEqual(['rejected', 'rejected']);
  const [first, second] = await Promise.all([getWorkerManager(), getWorkerManager()]);
  expect(first).toBe(second);
  expect(first.getStatus().isWarmedUp).toBe(true);
});

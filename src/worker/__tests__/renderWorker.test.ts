import { types } from 'node:util';
import { join } from 'node:path';
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { createCanvas, loadImage } from 'canvas';
import { RenderWorkerClient, workerEnabled } from '../../lib/effects/workerClient';
import { parseRecipe, MAX_LAYERS } from '../../lib/recipe';
import { renderFullFrame } from '../../lib/export/fullFrame';

const recipe = parseRecipe({
  version: 1,
  mix: 0.42,
  layers: [
    { effectId: 'unifiedFilm', settings: { preset: 16, seed: 87 } },
    { effectId: 'invert', visible: false },
    { effectId: 'sepia', opacity: 0 },
    { effectId: 'contrast', settings: { value: 26 }, opacity: 0.73 },
  ],
});
let photo: Awaited<ReturnType<typeof loadImage>>;
beforeAll(async () => {
  photo = await loadImage(join(__dirname, '../../../public/studio-sample.jpg'));
});
function frame(width = 37, height = 25): ImageData {
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.drawImage(photo, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  // The native canvas wrapper has non-enumerable fields. Send its real byte plane.
  return { width, height, data, colorSpace: 'srgb' };
}

// jsdom has no Web Worker. Relay the actual client's messages to the actual
// worker handler, using Node's structured clone and transferable ArrayBuffers.
function transfer(message: unknown, buffers: ArrayBuffer[] = []) {
  const { port1, port2 } = new MessageChannel();
  try {
    port1.postMessage(message, buffers);
    return receiveMessageOnPort(port2)!.message;
  } finally {
    port1.close();
    port2.close();
  }
}

let transport: LocalTransport;
class LocalTransport {
  onmessage?: (event: MessageEvent) => void;
  onerror?: (event?: Event) => void;
  terminated = false;
  sent: string[] = [];
  postMessage(request: { type: string }, buffers: ArrayBuffer[]) {
    this.sent.push(request.type);
    const data = transfer(request, buffers);
    queueMicrotask(() => {
      if (!this.terminated) window.onmessage?.(new MessageEvent('message', { data }));
    });
  }
  terminate() {
    this.terminated = true;
  }
}

const originalWorker = Object.getOwnPropertyDescriptor(window, 'Worker');
const originalHandler = window.onmessage;
let client: RenderWorkerClient;

beforeEach(async () => {
  Object.defineProperty(window, 'Worker', {
    value: jest.fn(() => {
      transport = new LocalTransport();
      return transport;
    }),
    configurable: true,
  });
  jest.spyOn(window, 'postMessage').mockImplementation((message, options) => {
    const data = transfer(message, Array.isArray(options) ? options : []);
    transport.onmessage?.(new MessageEvent('message', { data }));
  });
  await jest.isolateModulesAsync(async () => {
    await import('../renderWorker');
  });
  client = new RenderWorkerClient();
});

afterEach(() => {
  client.terminate();
  window.onmessage = originalHandler;
  jest.restoreAllMocks();
  localStorage.removeItem('hax:worker');
  if (originalWorker) Object.defineProperty(window, 'Worker', originalWorker);
  else Reflect.deleteProperty(window, 'Worker');
});

test('preference, storage denial and missing Worker support select the fallback independently', () => {
  expect(workerEnabled()).toBe(true);
  localStorage.setItem('hax:worker', '0');
  expect(workerEnabled()).toBe(false);
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('storage blocked', 'SecurityError');
  });
  expect(workerEnabled()).toBe(true);
  Reflect.deleteProperty(window, 'Worker');
  expect(workerEnabled()).toBe(false);
});

test('previews re-use an uploaded photo and only recompute changed layers', async () => {
  await expect(client.render([])).rejects.toThrow('Set a source before rendering');
  const input = frame();
  const first = client.setSource('a', input);
  expect(client.setSource('a', input)).toBe(first);
  await first;
  expect(transport.sent).toEqual(['setSource']);
  expect(input.data).toEqual(frame().data);
  const original = await client.render(recipe.layers);
  const expected = frame();
  await renderFullFrame(expected, { ...recipe, mix: 1 });
  expect(original.recomputed).toBe(2);
  expect(original.data).toEqual(expected.data);
  // Modifying the returned copy cannot mutate the worker’s source or cache.
  original.data.fill(0);
  const repeat = await client.render(recipe.layers);
  expect(repeat.recomputed).toBe(0);
  expect(repeat.data).toEqual(expected.data);
  const changed = recipe.layers.map(layer =>
    layer.effectId === 'contrast' ? { ...layer, opacity: 0.1 } : layer
  );
  const edit = await client.render(changed);
  expect(edit.recomputed).toBe(1);
  expect(edit.data).not.toEqual(expected.data);
  expect((await client.render([])).data).toEqual(input.data);
});

test('concurrent trace and export transfer ownership and match the direct mixed frame', async () => {
  const input = frame();
  const copy = frame();
  const expected = frame();
  await renderFullFrame(expected, recipe);
  const [trace, exported] = await Promise.all([
    client.trace(input, recipe),
    client.exportFrame(copy, recipe),
  ]);
  expect(input.data.byteLength).toBe(0);
  expect(copy.data.byteLength).toBe(0);
  expect(trace).toHaveLength(recipe.layers.length + 2);
  expect(trace[1]).toBe(trace[2]);
  expect(trace[1]).toBe(trace[3]);
  expect(trace[0].data).toEqual(frame().data);
  expect(trace.at(-1)?.data).toEqual(expected.data);
  expect(exported.data).toEqual(expected.data);
});

test('a same-size replacement supersedes both queued and running renders', async () => {
  const input = frame();
  const queued = client.setSource('a', input);
  const stale = client.render(recipe.layers);
  const second = client.setSource('b', input);
  await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
  await Promise.all([queued, second]);
  const running = client.render(recipe.layers);
  await Promise.resolve();
  expect(transport.sent.at(-1)).toBe('render');
  const next = frame();
  next.data.reverse();
  await client.setSource('c', next);
  await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  const expected = { ...next, data: next.data.slice() };
  await renderFullFrame(expected, { ...recipe, mix: 1 });
  const result = await client.render(recipe.layers);
  expect(result.recomputed).toBe(2);
  expect(result.data).toEqual(expected.data);
});

test('a trace over budget and an invalid final mix reject only the failing request', async () => {
  const long = parseRecipe({
    version: 1,
    layers: Array.from({ length: MAX_LAYERS }, () => ({ effectId: 'invert' })),
  });
  await expect(client.trace(frame(480, 480), long)).rejects.toThrow('Reduce the inspection size');
  await expect(client.exportFrame(frame(), { ...recipe, mix: 1.2 })).rejects.toThrow(
    'Mix must be between'
  );
  expect(client.isBroken()).toBe(false);
  await client.setSource('fresh', frame());
  expect((await client.render([])).data).toEqual(frame().data);
});

test('termination rejects uploads, allows reopening and ignores late replies', async () => {
  const upload = client.setSource('first', frame());
  const first = transport;
  client.terminate();
  await expect(upload).rejects.toThrow('Worker terminated');
  expect(first.terminated).toBe(true);
  const replacement = client.setSource('first', frame());
  first.onerror?.();
  await replacement;
  expect(client.isBroken()).toBe(false);
  expect((await client.render([])).data).toEqual(frame().data);
});

test('a worker crash rejects pending requests and stops future uploads', async () => {
  const first = client.setSource('a', frame());
  const second = client.exportFrame(frame(), recipe);
  transport.onerror?.();
  await expect(first).rejects.toThrow('Worker crashed');
  await expect(second).rejects.toThrow('Worker crashed');
  expect(client.isBroken()).toBe(true);
  await expect(client.setSource('b', frame())).rejects.toThrow('Worker unavailable');
});

test('an upload that could not be posted can retry the same source key', async () => {
  const post = jest.spyOn(LocalTransport.prototype, 'postMessage').mockImplementationOnce(() => {
    throw new DOMException('transfer rejected', 'DataCloneError');
  });
  await expect(client.setSource('same', frame())).rejects.toThrow('transfer rejected');
  await expect(client.setSource('same', frame())).resolves.toBeUndefined();
  expect(post).toHaveBeenCalledTimes(2);
  expect((await client.render([])).data).toEqual(frame().data);
});

test('a delayed upload error cannot clear a newer successful source', async () => {
  jest.spyOn(LocalTransport.prototype, 'postMessage').mockImplementationOnce(() => {
    throw new Error('transfer rejected');
  });
  const stale = client.setSource('first', frame());
  const fresh = client.setSource('second', frame());
  await expect(stale).rejects.toThrow('transfer rejected');
  await fresh;
  expect(client.setSource('second', frame())).toBe(fresh);
  expect((await client.render([])).data).toEqual(frame().data);
});

test('worker creation failure marks this client unavailable without swallowing the cause', async () => {
  Object.defineProperty(window, 'Worker', {
    value: jest.fn(() => {
      throw new DOMException('Worker blocked', 'SecurityError');
    }),
    configurable: true,
  });
  await expect(client.setSource('original', frame())).rejects.toThrow('Worker blocked');
  expect(client.isBroken()).toBe(true);
  await expect(client.exportFrame(frame(), recipe)).rejects.toThrow('Worker unavailable');
});

test('a detached upload cannot relabel the previous photo as the next source', async () => {
  await client.setSource('previous', frame());
  const detached = frame();
  const buffer = detached.data.buffer;
  if (!types.isArrayBuffer(buffer)) throw new Error('Fixture needs a transferable buffer');
  transfer(detached, [buffer]);
  await expect(client.setSource('next', detached)).rejects.toThrow('detached source');
  const replacement = frame(19, 11);
  await client.setSource('next', replacement);
  expect((await client.render([])).data).toEqual(replacement.data);
});

test('only opted-in exports accelerate eligible layers and return the identical final mix', async () => {
  const expected = frame();
  await renderFullFrame(expected, recipe);
  for (const accelerate of [true, false]) {
    const input = frame();
    const result = await client.exportFrame(input, recipe, accelerate);
    expect(input.data.byteLength).toBe(0);
    expect(result.data).toEqual(expected.data);
    expect(window.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'exported',
        engine: accelerate ? 'LUT' : undefined,
      }),
      expect.any(Array)
    );
  }
});

test('worker onerror prevents uncaught ErrorEvent propagation while triggering clean fallback', async () => {
  jest.spyOn(LocalTransport.prototype, 'postMessage').mockImplementationOnce(() => {});
  const pending = client.setSource('aborted', frame());
  const preventDefault = jest.fn();
  transport.onerror?.({ preventDefault } as unknown as Event);
  await expect(pending).rejects.toThrow('Worker crashed');
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(client.isBroken()).toBe(true);
});

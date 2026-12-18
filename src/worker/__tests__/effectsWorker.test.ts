import type { WorkerMessage, WorkerResponse, OffscreenRenderParams } from '../effectsWorker';

// Run the actual worker listeners. The served classic script and its typed
// counterpart must both work on browsers without OffscreenCanvas.
function send(type: WorkerMessage['type'], payload: WorkerMessage['payload']) {
  const replies: WorkerResponse[] = [];
  const post = jest.spyOn(window, 'postMessage').mockImplementation((reply: WorkerResponse) => {
    replies.push(reply);
  });
  try {
    window.dispatchEvent(new MessageEvent('message', { data: { id: 'job-37', type, payload } }));
  } finally {
    post.mockRestore();
  }
  expect(replies.every(r => r.id === 'job-37')).toBe(true);
  expect(replies.filter(r => r.type !== 'PROGRESS')).toHaveLength(1);
  return replies[replies.length - 1];
}

function result(reply: WorkerResponse) {
  if (reply.type !== 'SUCCESS' || !reply.payload || !('imageData' in reply.payload))
    throw new Error(reply.error ?? 'Missing worker image');
  return reply.payload;
}

// A three-channel edge and an opacity ramp make channel swaps, border holes
// and accidental in-place changes observable.
function edge() {
  const width = 7,
    height = 5;
  const imageData = new ImageData(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const c = x < 3 ? 24 : 236;
      imageData.data.set([c, c - 12, 36 + y * 43, 80 + x * 17], 4 * (y * width + x));
    }
  return { imageData, width, height };
}

describe.each(['typed', 'served'])('%s classic effects worker', copy => {
  let listener: EventListenerOrEventListenerObject;
  beforeAll(async () => {
    const register = jest.spyOn(window, 'addEventListener');
    try {
      if (copy === 'typed') await import('../effectsWorker');
      else jest.requireActual('../../../public/effectsWorker.js');
      const requestListener = register.mock.calls.find(([event]) => event === 'message');
      if (!requestListener) throw new Error('No worker listener registered');
      listener = requestListener[1];
    } finally {
      register.mockRestore();
    }
  });
  afterAll(() => {
    window.removeEventListener('message', listener);
  });

  test('blur averages real corner neighbors and preserves the input alpha plane', () => {
    const original = edge();
    const actual = result(
      send('APPLY_EFFECT', { ...original, effectId: 'blur', settings: { intensity: 1 } })
    ).imageData;
    expect(original.imageData.data).toEqual(edge().imageData.data);
    expect(Array.from(actual.data.slice(0, 4))).toEqual([24, 12, 58, 80]);
    expect(actual.data[(2 * original.width + 2) * 4]).toBe(95);
    expect(actual.data.every((v, i) => i % 4 !== 3 || v === original.imageData.data[i])).toBe(true);
  });

  test('batch operations equal sequential CPU processing and preserve order', () => {
    const source = edge();
    const operations: OffscreenRenderParams['operations'] = [
      { effectId: 'oilPainting', settings: { intensity: 7, radius: 2 } },
      { effectId: 'blur', settings: { intensity: 1 } },
    ];
    const run = (imageData: ImageData, op: (typeof operations)[number]) =>
      result(send('APPLY_EFFECT', { ...source, imageData, ...op })).imageData;
    const expected = operations.reduce(run, source.imageData);
    const reversed = [...operations].reverse().reduce(run, source.imageData);
    expect(expected.data).not.toEqual(reversed.data);
    expect(result(send('OFFSCREEN_RENDER', { ...source, operations })).imageData.data).toEqual(
      expected.data
    );
  });

  test('animation carries the requested frame index and reaches the intended blur at a quarter turn', () => {
    const payload = { ...edge(), effectId: 'blur', settings: { intensity: 2 } };
    const frame = result(send('GENERATE_FRAME', { ...payload, frameIndex: 1, totalFrames: 5 }));
    expect(frame.frameIndex).toBe(1);
    expect(frame.imageData.data).toEqual(result(send('APPLY_EFFECT', payload)).imageData.data);
  });

  test('a one-frame animation uses the chosen blur without an invalid phase', () => {
    const request = { ...edge(), effectId: 'blur', settings: { intensity: 2 } };
    const frame = result(send('GENERATE_FRAME', { ...request, frameIndex: 0, totalFrames: 1 }));
    expect(frame.imageData.data).toEqual(result(send('APPLY_EFFECT', request)).imageData.data);
    expect(frame.imageData.data).not.toEqual(request.imageData.data);
  });

  test.each<[string, number, number[]]>([
    ['brightness', 50, [36, 18, 54]],
    ['contrast', -100, [128, 128, 128]],
    ['saturation', -100, [16, 16, 16]],
    ['invert', 1, [231, 243, 219]],
    ['sepia', 1, [25, 23, 18]],
  ])('%s has a CPU color fallback without changing coverage', (effectId, intensity, rgb) => {
    const source = edge();
    const op = { effectId, settings: { intensity } };
    const image = result(send('APPLY_EFFECT', { ...source, ...op })).imageData;
    expect(Array.from(image.data.slice(0, 4))).toEqual([...rgb, 80]);
    expect(image.data.every((v, i) => i % 4 !== 3 || v === source.imageData.data[i])).toBe(true);
    expect(
      result(send('OFFSCREEN_RENDER', { ...source, operations: [op] })).imageData.data
    ).toEqual(image.data);
  });

  test('a missing offscreen context leaves no missing steps in a mixed batch', () => {
    const source = edge();
    const operations = [
      { effectId: 'brightness', settings: { intensity: 50 } },
      { effectId: 'blur', settings: { intensity: 1 } },
    ];
    const expected = result(send('OFFSCREEN_RENDER', { ...source, operations })).imageData;
    const previous = Object.getOwnPropertyDescriptor(window, 'OffscreenCanvas');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(window, 'OffscreenCanvas', {
      configurable: true,
      value: class {
        getContext() {
          return null;
        }
      },
    });
    try {
      const received = result(send('OFFSCREEN_RENDER', { ...source, operations })).imageData;
      expect(received.data).toEqual(expected.data);
      expect(received.data).not.toEqual(source.imageData.data);
    } finally {
      warn.mockRestore();
      if (previous) Object.defineProperty(window, 'OffscreenCanvas', previous);
      else Reflect.deleteProperty(window, 'OffscreenCanvas');
    }
  });

  test('a blocked offscreen canvas still renders the same CPU blur', () => {
    const request = { ...edge(), effectId: 'blur', settings: { intensity: 2 } };
    const expected = result(send('APPLY_EFFECT', request));
    const previous = Object.getOwnPropertyDescriptor(window, 'OffscreenCanvas');
    const failure = new Error('Canvas access blocked');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(window, 'OffscreenCanvas', {
      configurable: true,
      value: class {
        constructor() {
          throw failure;
        }
      },
    });
    try {
      expect(result(send('APPLY_EFFECT', request)).imageData.data).toEqual(expected.imageData.data);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('CPU'), failure);
    } finally {
      warn.mockRestore();
      if (previous) Object.defineProperty(window, 'OffscreenCanvas', previous);
      else Reflect.deleteProperty(window, 'OffscreenCanvas');
    }
  });

  test.each<[string, Record<string, number>]>([
    ['brightness', { intensity: 0 }],
    ['contrast', { intensity: 0 }],
    ['saturation', { intensity: 0 }],
    ['sepia', { intensity: 0.5 }],
    ['invert', { intensity: 1 }],
    ['oilPainting', { radius: 3, intensity: 20 }],
    ['blur', { intensity: 5 }],
  ])('%s defaults agree with the explicit effect in an older recipe', (effectId, settings) => {
    const input = edge();
    const actual = result(send('APPLY_EFFECT', { ...input, effectId, settings: {} }));
    const expected = result(send('APPLY_EFFECT', { ...input, effectId, settings }));
    expect(actual.imageData.data).toEqual(expected.imageData.data);
    expect(input.imageData.data).toEqual(edge().imageData.data);
  });

  test('noise grows across animation frames, shares the grain across RGB and leaves alpha unchanged', () => {
    const source = edge();
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.75);
    try {
      const request = { ...source, effectId: 'noise', settings: {} };
      const sequence = [0, 1, 2].map(
        frameIndex =>
          result(send('GENERATE_FRAME', { ...request, frameIndex, totalFrames: 3 })).imageData
      );
      expect(sequence.map(({ data }) => Array.from(data.slice(0, 4)))).toEqual([
        [26, 14, 38, 80],
        [28, 16, 40, 80],
        [30, 18, 42, 80],
      ]);
      expect(sequence[2].data).toEqual(result(send('APPLY_EFFECT', request)).imageData.data);
      const disabled = { ...request, settings: { intensity: 0 } };
      expect(result(send('APPLY_EFFECT', disabled)).imageData.data).toEqual(source.imageData.data);
      expect(
        result(send('GENERATE_FRAME', { ...disabled, frameIndex: 1, totalFrames: 3 })).imageData
          .data
      ).toEqual(source.imageData.data);
    } finally {
      random.mockRestore();
    }
  });

  test('the default animation peak agrees with the static blur', () => {
    const request = { ...edge(), effectId: 'blur', settings: {} };
    const frame = result(send('GENERATE_FRAME', { ...request, frameIndex: 1, totalFrames: 5 }));
    expect(frame.imageData.data).toEqual(result(send('APPLY_EFFECT', request)).imageData.data);
  });

  test('a readback error replays the entire unfinished group on CPU exactly once', () => {
    const source = edge();
    const operations: OffscreenRenderParams['operations'] = [
      { effectId: 'emboss', settings: { strength: 0.4 } },
      { effectId: 'contrast', settings: { intensity: 14 } },
      { effectId: 'brightness', settings: { intensity: 0 } },
      { effectId: 'sepia', settings: {} },
      { effectId: 'blur', settings: { intensity: 1 } },
      { effectId: 'invert', settings: {} },
    ];
    const expected = operations.reduce(
      (imageData, op) => result(send('APPLY_EFFECT', { ...source, imageData, ...op })).imageData,
      source.imageData
    );
    const previous = Object.getOwnPropertyDescriptor(window, 'OffscreenCanvas');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = new DOMException('Readback blocked', 'SecurityError');
    const commands: string[] = [];
    // Command recorder only. Losing the canvas before it returns pixels must
    // retry from the last completed image, including the initial CPU emboss.
    const context = {
      filter: 'none',
      putImageData: jest.fn(),
      drawImage() {
        commands.push(this.filter);
      },
      getImageData() {
        throw failure;
      },
    };
    Object.defineProperty(window, 'OffscreenCanvas', {
      configurable: true,
      value: class {
        getContext() {
          return context;
        }
      },
    });
    try {
      const actual = result(send('OFFSCREEN_RENDER', { ...source, operations })).imageData;
      expect(commands).toEqual(['contrast(114%)', 'sepia(0.5)', 'blur(1px)']);
      expect(context.putImageData).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining('CPU'), failure);
      expect(actual.data).toEqual(expected.data);
      expect(actual.data).not.toEqual(source.imageData.data);
    } finally {
      warning.mockRestore();
      if (previous) Object.defineProperty(window, 'OffscreenCanvas', previous);
      else Reflect.deleteProperty(window, 'OffscreenCanvas');
    }
  });

  test('termination closes the worker without replying with a phantom render', () => {
    const close = jest.spyOn(window, 'close').mockImplementation(() => {});
    const post = jest.spyOn(window, 'postMessage').mockImplementation(() => {});
    try {
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'TERMINATE', payload: null, id: 'shutdown' } })
      );
      expect(close).toHaveBeenCalledTimes(1);
      expect(post).not.toHaveBeenCalled();
    } finally {
      close.mockRestore();
      post.mockRestore();
    }
  });

  test('errors are tied to their request and do not block the next effect', () => {
    expect(
      send('APPLY_EFFECT', { ...edge(), effectId: 'unrecognized', settings: {} })
    ).toMatchObject({ type: 'ERROR', error: 'Unknown effect: unrecognized' });
    expect(send('PROCESS_IMAGE', null)).toMatchObject({ type: 'ERROR' });
    expect(
      send('APPLY_EFFECT', { ...edge(), effectId: 'blur', settings: { intensity: 1 } }).type
    ).toBe('SUCCESS');
  });

  test.each(['emboss', 'edgeDetection'])('%s preserves border alpha', effectId => {
    const source = edge();
    const image = result(send('APPLY_EFFECT', { ...source, effectId, settings: {} })).imageData;
    const lost = image.data.reduce(
      (n, v, i) => n + Number(i % 4 === 3 && v !== source.imageData.data[i]),
      0
    );
    expect(lost).toBe(0);
  });

  test('a zero blur at the minimum animation phase restores the original', () => {
    const source = edge();
    const frame = result(
      send('GENERATE_FRAME', {
        ...source,
        effectId: 'blur',
        settings: { intensity: 2 },
        frameIndex: 3,
        totalFrames: 5,
      })
    );
    expect(frame.imageData.data).toEqual(source.imageData.data);
  });
});

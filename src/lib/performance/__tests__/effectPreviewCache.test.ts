import { EffectPreviewCache } from '../EffectPreviewCache';

const source = 'data:image/png;base64,private-photo';

function prepareCanvas() {
  const context = {
    drawImage: jest.fn(),
    getImageData: () => new ImageData(1, 1),
    putImageData: jest.fn(),
  };
  const getContext = jest.mocked(HTMLCanvasElement.prototype.getContext);
  getContext.mockReturnValue(context as unknown as CanvasRenderingContext2D);
  return context;
}

describe('Classic preview privacy', () => {
  afterEach(() => {
    jest.mocked(HTMLCanvasElement.prototype.getContext).mockReset();
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it('discards both retired photo caches while preserving unrelated preferences', () => {
    localStorage.setItem('effectPreviewCache', source);
    localStorage.setItem('effectPreviewCacheMetadata', JSON.stringify([{ key: source }]));
    localStorage.setItem('imhax-effect-favorites', '["invert"]');
    new EffectPreviewCache();
    expect(localStorage.getItem('effectPreviewCache')).toBeNull();
    expect(localStorage.getItem('effectPreviewCacheMetadata')).toBeNull();
    expect(localStorage.getItem('imhax-effect-favorites')).toBe('["invert"]');
  });

  it('keeps thumbnails in memory and only reuses them for the same photo', async () => {
    const image = jest.spyOn(window, 'Image').mockImplementation(() => {
      const img = document.createElement('img');
      img.width = img.height = 1;
      queueMicrotask(() => img.dispatchEvent(new Event('load')));
      return img;
    });
    const context = prepareCanvas();
    const cache = new EffectPreviewCache();
    const persist = jest.spyOn(Storage.prototype, 'setItem');
    const first = await cache.generatePreview(source, 'invert');
    expect(first).toMatch(/^data:image\/png/);
    expect(await cache.generatePreview(source, 'invert')).toBe(first);
    expect(image).toHaveBeenCalledTimes(1);
    await cache.generatePreview(source + '2', 'invert');
    expect(image).toHaveBeenCalledTimes(2);
    expect(context.putImageData).toHaveBeenCalledTimes(2);
    expect(persist).not.toHaveBeenCalled();
  });

  it('drops work that finishes after the editor clears a photo', async () => {
    prepareCanvas();
    const pending: HTMLImageElement[] = [];
    jest.spyOn(window, 'Image').mockImplementation(() => {
      const img = document.createElement('img');
      img.width = img.height = 1;
      pending.push(img);
      return img;
    });
    jest
      .mocked(HTMLCanvasElement.prototype.toDataURL)
      .mockReturnValueOnce('current preview')
      .mockReturnValueOnce('retired preview');
    const cache = new EffectPreviewCache();
    const retired = cache.generatePreview(source, 'invert');
    cache.clearCache();
    const current = cache.generatePreview(source, 'invert');
    pending[1].dispatchEvent(new Event('load'));
    expect(await current).toBe('current preview');
    pending[0].dispatchEvent(new Event('load'));
    expect(await retired).toBe('retired preview');
    expect(await cache.generatePreview(source, 'invert')).toBe('current preview');
  });

  it('can still open and clear previews if the browser blocks storage', () => {
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Storage blocked', 'SecurityError');
    });
    expect(() => new EffectPreviewCache().clearCache()).not.toThrow();
  });
});

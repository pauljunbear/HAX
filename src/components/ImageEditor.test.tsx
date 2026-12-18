import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Konva from 'konva';
import ImageEditor, { type ImageEditorHandle } from './ImageEditor';
import EditorApp from './EditorApp';
import { useAppStore } from '@/lib/store';
import { useEffectFavorites } from '@/hooks/useEffectFavorites';

// Keep a reference to the latest mocked Konva image node so the stage can locate it
let latestImageNode: any = null;

// Mock useImage hook so tests don't rely on actual image loading
jest.mock('@/hooks/useImage', () => {
  const image = { width: 100, height: 100 };
  return {
    __esModule: true,
    default: (src: string) =>
      src === 'loading.png' ? [null, { status: 'loading' }] : [image, { status: 'loaded' }],
  };
});

// Mock Konva components with ref-aware stubs
jest.mock('react-konva', () => {
  const React = require('react');

  const Stage = React.forwardRef(({ children, width, height, style }: any, ref: React.Ref<any>) => {
    let scale = 1;
    let position = { x: 0, y: 0 };

    const stageApi = {
      findOne: jest.fn(() => latestImageNode),
      toDataURL: () => 'data:image/png;base64,YWJj',
      scale: jest.fn(({ x }: { x: number; y: number }) => {
        scale = x;
      }),
      scaleX: jest.fn(() => scale),
      position: jest.fn(({ x, y }: { x: number; y: number }) => {
        position = { x, y };
      }),
      x: jest.fn(() => position.x),
      y: jest.fn(() => position.y),
      getPointerPosition: jest.fn(() => ({ x: 0, y: 0 })),
      batchDraw: jest.fn(),
    };

    React.useImperativeHandle(ref, () => stageApi);

    return (
      <div data-testid="stage" style={{ width, height, ...style }}>
        {children}
      </div>
    );
  });

  const Layer = ({ children }: any) => <div data-testid="layer">{children}</div>;

  const Image = React.forwardRef((props: any, ref: React.Ref<any>) => {
    let filters: any[] = [];

    const node = {
      image: () => props.image,
      width: () => props.width,
      height: () => props.height,
      getClientRect: () => ({ x: 20, y: 10, width: 100, height: 100 }),
      toDataURL: () => 'data:image/png;base64,edited',
      cache: jest.fn(),
      clearCache: jest.fn(),
      filters: jest.fn((value?: any[]) => {
        if (Array.isArray(value)) {
          filters = value;
        }
        return filters;
      }),
      getLayer: jest.fn(() => ({ batchDraw: jest.fn(), draw: jest.fn() })),
      drawScene: jest.fn(),
      brightness: jest.fn(),
      contrast: jest.fn(),
      saturation: jest.fn(),
      hue: jest.fn(),
      blurRadius: jest.fn(),
      noise: jest.fn(),
      enhance: jest.fn(),
    };

    React.useEffect(() => {
      latestImageNode = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        (ref as any).current = node;
      }
    });

    return <div data-testid={props['data-testid']} />;
  });

  return {
    Stage,
    Layer,
    Image,
    Transformer: ({ ...props }: any) => <div data-testid="transformer" {...props} />,
  };
});

// Mock file upload
const mockFile = new File(['test'], 'test.png', { type: 'image/png' });
const mockImageUrl = 'data:image/png;base64,test';

describe('Classic photo and layer changes', () => {
  it('does not expose a previous photo while the next photo decodes', async () => {
    const { default: useImage } =
      jest.requireActual<typeof import('@/hooks/useImage')>('@/hooks/useImage');
    const decode = jest.spyOn(window, 'Image').mockImplementation(() => {
      const image = document.createElement('img');
      image.decode = async () => {};
      return image;
    });
    try {
      const { result, rerender } = renderHook((src: string) => useImage(src), {
        initialProps: 'first.jpg',
      });
      await waitFor(() => expect(result.current[1].status).toBe('loaded'));
      expect(result.current[0]).toHaveAttribute('src', 'first.jpg');
      rerender('second.jpg');
      expect(result.current).toEqual([null, { status: 'loading' }]);
      await waitFor(() => expect(result.current[1].status).toBe('loaded'));
      expect(result.current[0]).toHaveAttribute('src', 'second.jpg');
      rerender('');
      expect(result.current).toEqual([null, { status: 'idle' }]);
    } finally {
      decode.mockRestore();
    }
  });

  it('keeps favorites and recent effects in sync across the desktop and mobile panels', () => {
    const { useEffectFavorites } = jest.requireActual<typeof import('@/hooks/useEffectFavorites')>(
      '@/hooks/useEffectFavorites'
    );
    const desktop = renderHook(() => useEffectFavorites());
    const mobile = renderHook(() => useEffectFavorites());
    act(() => {
      mobile.result.current.toggleFavorite('invert');
      mobile.result.current.addToRecent('invert');
    });
    expect(desktop.result.current.isFavorite('invert')).toBe(true);
    expect(desktop.result.current.recentlyUsed).toEqual(['invert']);
    expect(JSON.parse(localStorage.getItem('imhax-effect-favorites')!)).toEqual(['invert']);
    act(() => {
      desktop.result.current.clearFavorites();
      desktop.result.current.clearRecent();
    });
    expect(mobile.result.current.favorites.size).toBe(0);
    expect(mobile.result.current.recentlyUsed).toEqual([]);
  });

  it('preserves a hidden lock and its settings when restoring a stack', () => {
    const { default: useEffectLayers } =
      jest.requireActual<typeof import('@/hooks/useEffectLayers')>('@/hooks/useEffectLayers');
    const { result } = renderHook(useEffectLayers);
    act(() => result.current.addLayer('unifiedFilm'));
    const layer = result.current.layers[0];
    expect(layer.settings.strength).toEqual(expect.any(Number));
    const hidden = { ...layer, visible: false, locked: true, opacity: 0.42 };
    act(() => result.current.setStack([hidden]));
    expect(result.current.activeLayer).toMatchObject({
      settings: hidden.settings,
      visible: false,
      locked: true,
      opacity: 0.42,
    });
    expect(result.current.getCombinedEffect()).toBeNull();
  });
});

// jsdom has no Konva backing canvas. Run the real filters on a fresh native-size
// frame and record the pixels the editor actually hands the PNG/JPEG encoder.
function captureExports(source: ImageData) {
  const frame = document.createElement('canvas');
  frame.width = source.width;
  frame.height = source.height;
  const pixels = new ImageData(source.width, source.height);
  let filters: Array<(image: ImageData) => void> = [];
  frame.getContext = jest.fn(() => ({
    getImageData: () => pixels,
  })) as unknown as typeof frame.getContext;
  jest.spyOn(Konva, 'Stage').mockImplementation(
    () =>
      ({
        add: jest.fn(),
        toCanvas: () => frame,
        destroy: jest.fn(),
      }) as unknown as Konva.Stage
  );
  jest.spyOn(Konva, 'Layer').mockImplementation(
    () =>
      ({
        add: jest.fn(),
        draw() {
          pixels.data.set(source.data);
          for (const filter of filters) filter(pixels);
        },
      }) as unknown as Konva.Layer
  );
  jest.spyOn(Konva, 'Image').mockImplementation(
    config =>
      ({
        image: () => config?.image,
        filters(next: typeof filters) {
          filters = next;
        },
        cache: jest.fn(),
        clearCache: jest.fn(),
        getLayer: () => null,
      }) as unknown as Konva.Image
  );
  const downloads: Array<{
    width: number;
    height: number;
    mime?: string;
    quality?: number;
    data: Uint8ClampedArray;
  }> = [];
  jest.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
    mime,
    quality
  ) {
    downloads.push({
      width: this.width,
      height: this.height,
      mime,
      quality,
      data: pixels.data.slice(),
    });
    callback(new Blob());
  });
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return downloads;
}

describe('Classic looks through export', () => {
  const button = (name: string) => screen.getByRole('button', { name });
  beforeEach(() => {
    useAppStore.setState({ selectedImage: mockImageUrl });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    act(() => {
      useAppStore.setState({ selectedImage: null });
      useEffectFavorites.getState().clearRecent();
    });
  });

  it('leaves text undo to Search but allows the same shortcut on an effect slider', async () => {
    const user = userEvent.setup();
    render(<EditorApp />);
    await user.click(button('Apply the Shadow ink look'));
    const search = screen.getByRole('searchbox');
    await user.type(search, 'gradient');
    const textUndo = fireEvent.keyDown(search, { key: 'z', metaKey: true });
    expect(textUndo).toBe(true);
    expect(button('Hide Gradient Map')).toBeInTheDocument();
    const slider = screen.getByRole('slider', { name: 'Wildness' });
    slider.focus();
    fireEvent.keyDown(slider, { key: 'z', ctrlKey: true });
    expect(screen.getByText('No effects yet')).toBeInTheDocument();
  });

  it('rerolls around a locked layer, keeps the seed during a wildness edit and allows a fresh start', async () => {
    const user = userEvent.setup();
    render(<EditorApp />);
    const wildness = screen.getByRole('slider', { name: 'Wildness' });
    await user.click(button('Neon Night mood'));
    fireEvent.change(wildness, { target: { value: '12' } });
    expect(screen.getByText('No effects yet')).toBeInTheDocument();
    await user.click(button('Brightness'));
    await user.click(button('Lock Brightness'));
    fireEvent.change(wildness, { target: { value: '32' } });
    expect(screen.getByText('1 effect on this image')).toBeInTheDocument();
    await user.click(button('Faded Film mood'));
    const recipeSeed = () => screen.getByTitle(/^Recipe seed/).textContent;
    const seed = recipeSeed();
    expect(seed).toMatch(/^#[A-Z0-9]{6}$/);
    expect(button('Unlock Brightness')).toBeInTheDocument();
    fireEvent.change(wildness, { target: { value: '88' } });
    expect(recipeSeed()).toBe(seed);
    expect(button('Unlock Brightness')).toBeInTheDocument();
    await user.click(button('Compose a fresh look'));
    expect(screen.queryByRole('button', { name: 'Unlock Brightness' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(button('Unlock Brightness')).toBeInTheDocument();
  });

  it('applies layer opacity, removes only the selected effect and keeps compare shortcuts reversible', async () => {
    const user = userEvent.setup();
    render(<EditorApp />);
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'Backspace' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(screen.getByText('No effects yet')).toBeInTheDocument();
    await user.click(button('Invert'));
    const opacity = screen.getByRole('slider', { value: { min: 0, max: 1 } });
    fireEvent.keyDown(opacity, { key: 'ArrowLeft' });
    expect(screen.getByText('0.99')).toBeInTheDocument();
    await user.click(button('Brightness'));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(button('Hide Invert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hide Brightness' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(screen.getByTestId('after-image')).toHaveAttribute(
      'src',
      'data:image/png;base64,edited'
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('after-image')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(screen.getByText('No effects yet')).toBeInTheDocument();
  });

  it('keeps edits intact while typing and exports JPEG at the selected quality', async () => {
    const source = new ImageData(100, 100);
    source.data.set([10, 50, 210, 255]);
    const downloads = captureExports(source);
    const user = userEvent.setup();
    render(<EditorApp />);
    const search = screen.getByRole('searchbox');
    await user.type(search, 'invert');
    await user.click(button('Invert'));
    await user.click(search);
    await user.keyboard(' {Backspace}');
    expect(search).toHaveValue('invert');
    expect(screen.getByText('1 effect on this image')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Export' }));
    const saveJPEG = await screen.findByRole('button', { name: 'Export JPEG' });
    const quality = screen.getByRole('slider', { value: { min: 10, max: 100 } });
    fireEvent.keyDown(quality, { key: 'ArrowLeft' });
    await user.click(saveJPEG);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatchObject({ mime: 'image/jpeg', quality: 0.9 });
    expect(Array.from(downloads[0].data.slice(0, 4))).toEqual([245, 205, 45, 255]);
    await user.click(button('Invert (applied)'));
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].mime).toBe('image/png');
    expect(downloads[1].data.slice(0, 4)).toEqual(source.data.slice(0, 4));
  });

  it('changes the exported pixels when the user drags Brightness below Invert', async () => {
    const source = new ImageData(100, 100);
    source.data.set([128, 128, 128, 255]);
    const downloads = captureExports(source);
    const user = userEvent.setup();
    const { container } = render(<EditorApp />);
    await user.click(button('Brightness'));
    const amount = screen.getByRole('slider', { value: { min: -100, max: 100 } });
    fireEvent.keyDown(amount, { key: 'End' });
    await user.click(button('Invert'));
    await user.click(screen.getByTestId('export-button'));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].data[0]).toBeLessThan(127);
    await user.click(screen.getByRole('tab', { name: 'Order' }));
    await screen.findByText('Drag to reorder the render stack');
    const [brightness, invert] = container.querySelectorAll('[draggable="true"]');
    expect(brightness).toHaveTextContent('Brightness');
    expect(invert).toHaveTextContent('Invert');
    const dataTransfer = { setData: jest.fn() };
    fireEvent.dragStart(brightness, { dataTransfer });
    fireEvent.dragOver(invert, { dataTransfer });
    fireEvent.drop(invert, { dataTransfer });
    fireEvent.dragEnd(brightness, { dataTransfer });
    await user.click(screen.getByTestId('export-button'));
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].data[0]).toBeGreaterThan(127);
    await user.click(screen.getByRole('tab', { name: 'Effects' }));
    await user.click(await screen.findByRole('button', { name: 'Clear all' }));
    await user.click(screen.getByTestId('export-button'));
    expect(downloads[2].data[0]).toBe(128);
  });

  it('exports pure black as a real gradient color and restores the preset on reset', async () => {
    const source = new ImageData(100, 100);
    source.data.set([0, 0, 0, 255]);
    const downloads = captureExports(source);
    const user = userEvent.setup();
    render(<EditorApp />);
    await user.click(button('Gradient Map'));
    const save = screen.getByTestId('export-button');
    await user.click(save);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].data[2]).toBeGreaterThan(0);
    const [shadow] = screen.getAllByPlaceholderText('#000000');
    await user.clear(shadow);
    await user.type(shadow, '#000000');
    await user.click(save);
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(Array.from(downloads[1].data.slice(0, 4))).toEqual([0, 0, 0, 255]);
    await user.click(button('Reset values'));
    await user.click(save);
    await waitFor(() => expect(downloads).toHaveLength(3));
    expect(downloads[2].data.slice(0, 4)).toEqual(downloads[0].data.slice(0, 4));
  });

  it('starts a new image without carrying the previous comparison or undo stack', async () => {
    const user = userEvent.setup();
    render(<EditorApp />);
    await user.click(button('Apply the Shadow ink look'));
    await user.click(button('Apply the Sun print look'));
    await user.click(button('Toggle before/after comparison'));
    expect(screen.getByRole('slider', { name: 'Comparison divider' })).toBeInTheDocument();
    const picker = jest.spyOn(HTMLInputElement.prototype, 'click');
    await user.click(button('New image'));
    const fileInput = picker.mock.contexts[0];
    picker.mockRestore();
    jest.spyOn(window, 'Image').mockImplementation(() => {
      const image = document.createElement('img');
      queueMicrotask(() => image.dispatchEvent(new Event('load')));
      return image;
    });
    await user.upload(fileInput, mockFile);
    await screen.findByTestId('export-button');
    expect(screen.queryByRole('slider', { name: 'Comparison divider' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(screen.getByText('No effects yet')).toBeInTheDocument();
  });

  it('keeps a locked shadow screen blend through reroll, bypass and undo', async () => {
    const source = new ImageData(100, 100);
    source.data.set([16, 16, 16, 255, 240, 240, 240, 255]);
    const downloads = captureExports(source);
    const user = userEvent.setup();
    render(<EditorApp />);
    await user.click(button('Apply the Shadow ink look'));
    await user.click(button('Remove Film'));
    await user.click(button('Remove Pattern'));
    await user.click(button('Lock Gradient Map'));
    const save = async () => {
      const count = downloads.length;
      await user.click(screen.getByTestId('export-button'));
      await waitFor(() => expect(downloads).toHaveLength(count + 1));
      return downloads[count].data;
    };
    const first = await save();
    // Screen cannot darken the shadow. The tone selection excludes highlights.
    expect(first[0]).toBeGreaterThanOrEqual(16);
    expect(first[2]).toBeGreaterThan(100);
    expect(first.slice(4, 8)).toEqual(source.data.slice(4, 8));
    await user.click(button('Hide Gradient Map'));
    expect((await save()).slice(0, 8)).toEqual(source.data.slice(0, 8));
    await user.click(button('Reroll unlocked layers'));
    expect(button('Unlock Gradient Map')).toBeInTheDocument();
    expect(button('Show Gradient Map')).toBeInTheDocument();
    for (const bypass of screen.getAllByRole('button', { name: /^Hide / })) {
      await user.click(bypass);
    }
    await user.click(button('Show Gradient Map'));
    expect((await save()).slice(0, 8)).toEqual(first.slice(0, 8));
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(screen.getByText('1 effect on this image')).toBeInTheDocument();
    expect(button('Show Gradient Map')).toBeInTheDocument();
    await user.click(button('Show Gradient Map'));
    expect((await save()).slice(0, 8)).toEqual(first.slice(0, 8));
  });
});

describe('ImageEditor', () => {
  beforeEach(() => {
    // Reset mocks
    jest.clearAllMocks();

    // Mock URL.createObjectURL
    URL.createObjectURL = jest.fn(() => mockImageUrl);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('exports the full photo even when it contains a solid border', async () => {
    const pixels = new ImageData(100, 100);
    pixels.data.fill(255);
    pixels.data[4 * (50 * 100 + 50)] = 0;
    const downloads = captureExports(pixels);
    render(<ImageEditor selectedImage={mockImageUrl} />);
    await userEvent.click(screen.getByTestId('export-button'));
    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toMatchObject({ width: 100, height: 100, mime: 'image/png' });
  });

  it('does not offer stale pixels to the encoder while the source is still loading', async () => {
    const ref = React.createRef<ImageEditorHandle>();
    render(<ImageEditor ref={ref} selectedImage="loading.png" />);
    expect(screen.queryByTestId('image')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('export-button'));
    ref.current!.exportImage('png');
    expect(await ref.current!.estimateFileSize('png')).toBe(0);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('rejects a file over the upload limit and lets the user recover with a valid photo', async () => {
    const large = new File(['fixture'], 'large.png', { type: 'image/png' });
    Object.defineProperty(large, 'size', { value: 10 * 1024 * 1024 + 1 });
    const user = userEvent.setup();
    const { unmount } = render(<ImageEditor />);
    const input = screen.getByTestId('file-input');
    await user.upload(input, large);
    expect(screen.getByRole('alert')).toHaveTextContent('Max size is 10MB');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Dismiss error' }));
    jest.mocked(URL.createObjectURL).mockReturnValue('blob:classic-photo');
    await user.upload(input, mockFile);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(URL.createObjectURL).toHaveBeenCalledWith(mockFile);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:classic-photo');
  });

  it('encodes a .jpg request at default quality, clamps out-of-range quality and rejects a failed encode', async () => {
    const ref = React.createRef<ImageEditorHandle>();
    const downloads = captureExports(new ImageData(100, 100));
    render(<ImageEditor ref={ref} selectedImage={mockImageUrl} />);
    await act(async () => ref.current!.exportImage('jpg'));
    expect(downloads[0]).toMatchObject({ mime: 'image/jpeg', quality: 0.95 });
    await act(async () => ref.current!.exportImage({ format: 'jpeg', quality: 500 }));
    expect(downloads[1]).toMatchObject({ mime: 'image/jpeg', quality: 1 });
    await act(async () => ref.current!.exportImage({}));
    expect(downloads[2].mime).toBe('image/png');
    jest.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(done => done(null));
    await act(async () => ref.current!.exportImage());
    expect(screen.getByRole('alert')).toHaveTextContent('Export failed');
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);
  });

  it('shows the latest tone mask when worker previews arrive out of order', async () => {
    const previousWorker = Object.getOwnPropertyDescriptor(window, 'Worker');
    const previousHandler = window.onmessage;
    const pending: Array<() => void> = [];
    // Only the delivery order is simulated. Use the actual client and filter worker.
    const transport = {
      onmessage: jest.fn(),
      postMessage(data: unknown) {
        window.onmessage?.(new MessageEvent('message', { data }));
      },
      terminate: jest.fn(),
    };
    Object.defineProperty(window, 'Worker', {
      configurable: true,
      value: jest.fn(() => transport),
    });
    const context = {
      clearRect: jest.fn(),
      drawImage: jest.fn(),
      getImageData: () => new ImageData(new Uint8ClampedArray([16, 16, 16, 255]), 1, 1),
      putImageData: jest.fn(),
    };
    const getContext = jest.mocked(HTMLCanvasElement.prototype.getContext);
    getContext.mockReturnValue(context as unknown as CanvasRenderingContext2D);
    jest.spyOn(window, 'postMessage').mockImplementation(data => {
      const deliver = () => transport.onmessage(new MessageEvent('message', { data }));
      if (data.type === 'rendered') pending.push(deliver);
      else deliver();
    });
    const preview = (tone: 'shadows' | 'highlights') => (
      <ImageEditor
        selectedImage={mockImageUrl}
        effectLayers={[
          {
            id: 'one',
            effectId: 'invert',
            settings: {},
            locked: false,
            visible: true,
            opacity: 1,
            blend: 'difference',
            tone,
          },
        ]}
      />
    );
    try {
      await jest.isolateModulesAsync(async () => {
        await import('@/worker/renderWorker');
      });
      const { rerender, unmount } = render(preview('shadows'));
      await waitFor(() => expect(pending).toHaveLength(1));
      rerender(preview('highlights'));
      await waitFor(() => expect(pending).toHaveLength(2));
      await act(async () => pending[1]());
      expect(Array.from(context.putImageData.mock.calls[0][0].data)).toEqual([16, 16, 16, 255]);
      await act(async () => pending[0]());
      expect(context.putImageData).toHaveBeenCalledTimes(1);
      rerender(preview('shadows'));
      await waitFor(() => expect(pending).toHaveLength(3));
      await act(async () => pending[2]());
      expect(Array.from(context.putImageData.mock.calls[1][0].data)).toEqual([223, 223, 223, 255]);
      unmount();
      expect(transport.terminate).toHaveBeenCalledTimes(1);
    } finally {
      window.onmessage = previousHandler;
      if (previousWorker) Object.defineProperty(window, 'Worker', previousWorker);
      else Reflect.deleteProperty(window, 'Worker');
      getContext.mockReset();
    }
  });

  it('renders without crashing', async () => {
    render(<ImageEditor />);
    const input = screen.getByTestId('file-input') as HTMLInputElement;
    const file = new File(['hello'], 'hello.png', { type: 'image/png' });
    await userEvent.upload(input, file);
    await waitFor(() => expect(screen.getByTestId('image')).toBeInTheDocument());
  });

  it('handles image upload correctly', async () => {
    render(<ImageEditor />);

    const fileInput = screen.getByTestId('file-input');
    await userEvent.upload(fileInput, mockFile);

    expect(URL.createObjectURL).toHaveBeenCalledWith(mockFile);
    await waitFor(() => expect(screen.getByTestId('image')).toBeInTheDocument());
  });

  it('handles layer management correctly', async () => {
    render(<ImageEditor />);

    const fileInput = screen.getByTestId('file-input');
    await userEvent.upload(fileInput, mockFile);

    const layers = screen.getAllByTestId('layer');
    expect(layers).toHaveLength(1);
  });
});

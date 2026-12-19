import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { strFromU8, unzipSync } from 'fflate';
import { BatchShootDialog } from '@/components/studio/BatchShootDialog';
import type { Recipe } from '@/lib/recipe';
import type { GpuStage } from '@/lib/webgl/GpuStage';
import {
  GpuBatchRunner,
  buildBatchZip,
  composeBatchSheet,
  createDemoVariationItems,
  formatBatchDuration,
  type BatchSheetLayout,
  type BatchSourceItem,
} from '../gpuBatchEngine';

function makeSolidItem(
  id: string,
  name: string,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number
): BatchSourceItem {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { id, name, width: w, height: h, data };
}

function makeInvertRecipe(mix = 1): Recipe {
  return {
    version: 1,
    mix,
    layers: [
      {
        effectId: 'invert',
        settings: {},
        opacity: 1,
        visible: true,
        locked: false,
      },
    ],
  };
}

function makeMaskedInvertRecipe(): Recipe {
  return {
    version: 1,
    mix: 1,
    layers: [
      {
        effectId: 'invert',
        settings: {},
        opacity: 1,
        visible: true,
        locked: false,
        mask: {
          inverted: false,
          strokes: [
            {
              mode: 'paint',
              radius: 0.25,
              softness: 0.2,
              opacity: 1,
              points: [[0.5, 0.5]],
            },
          ],
        },
      },
    ],
  };
}

function samplePixel(
  img: { width: number; height: number; data: Uint8ClampedArray },
  x: number,
  y: number
): [number, number, number, number] {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]];
}

describe('GpuBatchRunner', () => {
  test('handles empty batch cleanly without crashing', async () => {
    const runner = new GpuBatchRunner({ stage: null });
    const onProgress = jest.fn();
    const summary = await runner.processBatch([], makeInvertRecipe(), { onProgress });
    expect(summary.results).toEqual([]);
    expect(summary.gpuCount).toBe(0);
    expect(summary.cpuCount).toBe(0);
    expect(onProgress).not.toHaveBeenCalled();
    runner.dispose();
  });

  test('processes multiple frames on CPU fallback with progress callbacks and mixById overrides', async () => {
    const runner = new GpuBatchRunner({ stage: null });
    const items = [
      makeSolidItem('a', 'frame-a.png', 12, 10, 40, 80, 120),
      makeSolidItem('b', 'frame-b.png', 12, 10, 40, 80, 120),
      makeSolidItem('c', 'frame-c.png', 12, 10, 40, 80, 120),
    ];
    const progressCalls: Array<{ done: number; total: number; id: string }> = [];

    const summary = await runner.processBatch(items, makeInvertRecipe(1), {
      mixById: { a: 1, b: 0, c: 0.5 },
      onProgress: (done, total, result) => {
        progressCalls.push({ done, total, id: result.id });
      },
    });

    expect(summary.results).toHaveLength(3);
    expect(summary.cpuCount).toBe(3);
    expect(summary.gpuCount).toBe(0);
    expect(progressCalls).toEqual([
      { done: 1, total: 3, id: 'a' },
      { done: 2, total: 3, id: 'b' },
      { done: 3, total: 3, id: 'c' },
    ]);

    // a: mix=1 -> fully inverted (215, 175, 135)
    expect(samplePixel(summary.results[0].image, 5, 5)).toEqual([215, 175, 135, 255]);
    // b: mix=0 -> untouched original (40, 80, 120)
    expect(samplePixel(summary.results[1].image, 5, 5)).toEqual([40, 80, 120, 255]);
    // c: mix=0.5 -> halfway between original and inverted (128, 128, 128)
    const mid = samplePixel(summary.results[2].image, 5, 5);
    expect(Math.abs(mid[0] - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(mid[1] - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(mid[2] - 128)).toBeLessThanOrEqual(1);

    // Determinism check on repeat run
    const repeat = await runner.processBatch([items[0]], makeInvertRecipe(1));
    expect(Array.from(repeat.results[0].image.data)).toEqual(
      Array.from(summary.results[0].image.data)
    );

    runner.dispose();
  });

  test('routes masked recipes through CPU fallback even when GPU stage is available', async () => {
    const mockStage = {
      isSupported: jest.fn(() => true),
      renderTiledExport: jest.fn(),
      dispose: jest.fn(),
    } as unknown as GpuStage;

    const runner = new GpuBatchRunner({ stage: mockStage });
    const item = makeSolidItem('m', 'masked.png', 16, 16, 30, 60, 90);
    const summary = await runner.processBatch([item], makeMaskedInvertRecipe());

    expect(summary.cpuCount).toBe(1);
    expect(summary.gpuCount).toBe(0);
    expect(mockStage.renderTiledExport).not.toHaveBeenCalled();

    // Center inside brush stroke is inverted, corner outside remains original
    expect(samplePixel(summary.results[0].image, 8, 8)[0]).toBeGreaterThan(180);
    expect(samplePixel(summary.results[0].image, 0, 0)[0]).toBe(30);

    runner.dispose();
    expect(mockStage.dispose).toHaveBeenCalledTimes(1);
  });

  test('reuses a single persistent GpuStage across all frames and disposes cleanly once', async () => {
    const renderTiledExport = jest.fn(
      async (src: { width: number; height: number; data: Uint8ClampedArray }) => {
        const out = new Uint8ClampedArray(src.data.length);
        for (let i = 0; i < src.data.length; i += 4) {
          out[i] = 255 - src.data[i];
          out[i + 1] = 255 - src.data[i + 1];
          out[i + 2] = 255 - src.data[i + 2];
          out[i + 3] = 255;
        }
        return new ImageData(out, src.width, src.height);
      }
    );
    const dispose = jest.fn();
    const mockStage = {
      isSupported: jest.fn(() => true),
      renderTiledExport,
      dispose,
    } as unknown as GpuStage;

    const runner = new GpuBatchRunner({ stage: mockStage });
    const items = [
      makeSolidItem('1', 'one.png', 8, 8, 10, 20, 30),
      makeSolidItem('2', 'two.png', 8, 8, 50, 60, 70),
      makeSolidItem('3', 'three.png', 8, 8, 90, 100, 110),
    ];

    const summary = await runner.processBatch(items, makeInvertRecipe(1));
    expect(summary.gpuCount).toBe(3);
    expect(summary.cpuCount).toBe(0);
    expect(renderTiledExport).toHaveBeenCalledTimes(3);
    expect(samplePixel(summary.results[0].image, 2, 2)).toEqual([245, 235, 225, 255]);

    runner.dispose();
    runner.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  test('respects AbortSignal before and during batch execution', async () => {
    const runner = new GpuBatchRunner({ stage: null });
    const items = [
      makeSolidItem('1', 'one.png', 8, 8, 20, 20, 20),
      makeSolidItem('2', 'two.png', 8, 8, 40, 40, 40),
      makeSolidItem('3', 'three.png', 8, 8, 60, 60, 60),
    ];

    const preAborted = new AbortController();
    preAborted.abort();
    const empty = await runner.processBatch(items, makeInvertRecipe(), {
      signal: preAborted.signal,
    });
    expect(empty.results).toHaveLength(0);

    const midController = new AbortController();
    const partial = await runner.processBatch(items, makeInvertRecipe(), {
      signal: midController.signal,
      onProgress: done => {
        if (done === 1) midController.abort();
      },
    });
    expect(partial.results).toHaveLength(1);
    runner.dispose();
  });

  test('formats duration strings and creates 4 demo variation items', () => {
    expect(formatBatchDuration(280)).toBe('0.28s');
    expect(formatBatchDuration(1240)).toBe('1.24s');
    const src = makeSolidItem('s', 'portrait.jpg', 24, 18, 120, 110, 100);
    const variations = createDemoVariationItems(src);
    expect(variations).toHaveLength(4);
    expect(variations.every(v => v.width === 24 && v.height === 18)).toBe(true);
    expect(variations[0].data).not.toEqual(variations[2].data);
  });
});

describe('composeBatchSheet', () => {
  const frames = [
    { name: '01-harbor.jpg', image: makeSolidItem('1', '1', 80, 60, 220, 40, 40) },
    { name: '02-market.jpg', image: makeSolidItem('2', '2', 80, 60, 40, 180, 70) },
    { name: '03-studio.jpg', image: makeSolidItem('3', '3', 80, 60, 40, 90, 220) },
    { name: '04-alley.jpg', image: makeSolidItem('4', '4', 80, 60, 230, 190, 40) },
  ].map(f => ({
    name: f.name,
    image: { width: f.image.width, height: f.image.height, data: f.image.data },
  }));

  const layouts: BatchSheetLayout[] = ['grid-3x3', 'pair-2up', 'zine-spread'];

  test('renders non-empty deterministic pixels for all 3 layouts and both papers', () => {
    const rendered = new Map<string, ReturnType<typeof composeBatchSheet>>();

    for (const layout of layouts) {
      const cotton = composeBatchSheet(frames, {
        layout,
        paper: 'cotton',
        title: 'Winter Roll',
        recipeName: 'Riso CMY',
        subtitle: 'Dec 2026',
        outputWidth: 600,
      });
      const charcoal = composeBatchSheet(frames, {
        layout,
        paper: 'charcoal',
        title: 'Winter Roll',
        recipeName: 'Riso CMY',
        outputWidth: 600,
      });

      expect(cotton.width).toBe(600);
      expect(cotton.height).toBeGreaterThan(250);
      expect(cotton.data.length).toBe(cotton.width * cotton.height * 4);
      expect(charcoal.width).toBe(600);
      expect(charcoal.height).toBe(cotton.height);

      // Background corner luminance: cotton bright vs charcoal dark
      const cottonCorner = samplePixel(cotton, 4, 4);
      const charcoalCorner = samplePixel(charcoal, 4, 4);
      expect(cottonCorner[0]).toBeGreaterThan(230);
      expect(cottonCorner[3]).toBe(255);
      expect(charcoalCorner[0]).toBeLessThan(35);
      expect(charcoalCorner[3]).toBe(255);

      rendered.set(layout, cotton);
    }

    // Distinct dimensions / pixel placement across all 3 layouts
    const grid = rendered.get('grid-3x3')!;
    const pair = rendered.get('pair-2up')!;
    const zine = rendered.get('zine-spread')!;
    expect(grid.height).not.toBe(pair.height);
    expect(pair.height).not.toBe(zine.height);
    expect(zine.height).not.toBe(grid.height);

    // Determinism check
    const zineAgain = composeBatchSheet(frames, {
      layout: 'zine-spread',
      paper: 'cotton',
      title: 'Winter Roll',
      recipeName: 'Riso CMY',
      subtitle: 'Dec 2026',
      outputWidth: 600,
    });
    expect(Array.from(zineAgain.data.subarray(0, 4096))).toEqual(
      Array.from(zine.data.subarray(0, 4096))
    );

    // Zine spread includes a visible center crease shadow right down width/2
    const creasePixel = samplePixel(zine, Math.floor(zine.width / 2), 10);
    const pagePixel = samplePixel(zine, Math.floor(zine.width / 2) + 80, 10);
    expect(creasePixel[0]).toBeLessThan(pagePixel[0] - 12);
  });

  test('handles 0 frames and zero-dim frames gracefully', () => {
    const empty = composeBatchSheet([], {
      layout: 'grid-3x3',
      paper: 'cotton',
      title: 'Empty Sheet',
      recipeName: 'Clean',
      outputWidth: 480,
    });
    expect(empty.width).toBe(480);
    expect(empty.height).toBeGreaterThan(100);
    expect(empty.data.length).toBe(empty.width * empty.height * 4);

    const badFrame = composeBatchSheet(
      [{ name: 'bad.png', image: { width: 0, height: 0, data: new Uint8ClampedArray(0) } }],
      {
        layout: 'grid-3x3',
        paper: 'cotton',
        title: 'Bad Frame',
        recipeName: 'Clean',
        outputWidth: 480,
      }
    );
    expect(badFrame.width).toBe(480);
    expect(badFrame.height).toBeGreaterThan(100);
    expect(badFrame.data.length).toBe(badFrame.width * badFrame.height * 4);
  });
});

describe('buildBatchZip', () => {
  test('packages image entries and batch-manifest.json into a valid PK ZIP', async () => {
    const fileA = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const fileB = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 2]);
    const zipBytes = await buildBatchZip(
      [
        { filename: '01-alpha.png', bytes: fileA },
        { filename: '02-beta.png', bytes: fileB },
      ],
      {
        recipeName: 'Cyanotype 02',
        gpuCount: 2,
        cpuCount: 0,
      }
    );

    // PK local file header signature
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);

    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped).sort()).toEqual([
      '01-alpha.png',
      '02-beta.png',
      'batch-manifest.json',
    ]);
    expect(Array.from(unzipped['01-alpha.png'])).toEqual(Array.from(fileA));
    expect(Array.from(unzipped['02-beta.png'])).toEqual(Array.from(fileB));

    const manifest = JSON.parse(strFromU8(unzipped['batch-manifest.json'])) as Record<
      string,
      unknown
    >;
    expect(manifest.recipeName).toBe('Cyanotype 02');
    expect(manifest.fileCount).toBe(2);
    expect(manifest.gpuCount).toBe(2);
    expect(typeof manifest.exportedAt).toBe('string');
  });
});

describe('BatchShootDialog', () => {
  test('hides completely when open is false', () => {
    render(
      createElement(BatchShootDialog, {
        open: false,
        recipe: makeInvertRecipe(),
        recipeName: 'Invert Test',
        currentImage: null,
        currentFilename: 'photo.jpg',
        onClose: jest.fn(),
      })
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('renders when open, switches layouts/paper, blocks non-input keydowns, and closes on Escape with focus restore', async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    const windowKeySpy = jest.fn();
    window.addEventListener('keydown', windowKeySpy);

    const trigger = document.createElement('button');
    trigger.textContent = 'Open Batch';
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      const { rerender } = render(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(),
          recipeName: 'Editorial Mono',
          currentImage: null,
          currentFilename: 'sample.jpg',
          onClose,
        })
      );

      const dialog = screen.getByRole('dialog', { name: 'GPU Batch Shoot' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(screen.getByRole('button', { name: 'Close GPU Batch Shoot' })).toHaveFocus();

      // Switch layout
      const zineBtn = screen.getByRole('button', { name: 'Zine Spread' });
      await user.click(zineBtn);
      expect(zineBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: '3×3 Sheet' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );

      // Switch paper
      const charcoalBtn = screen.getByRole('button', { name: 'Charcoal' });
      await user.click(charcoalBtn);
      expect(charcoalBtn).toHaveAttribute('aria-pressed', 'true');

      // Edit shoot title
      const titleInput = screen.getByRole('textbox', { name: 'Shoot title' });
      await user.clear(titleInput);
      await user.type(titleInput, 'Tokyo Night');
      expect(titleInput).toHaveValue('Tokyo Night');

      // Non-input keydown stops propagation before reaching window bubble listener
      windowKeySpy.mockClear();
      fireEvent.keyDown(zineBtn, { key: 'z', bubbles: true });
      expect(windowKeySpy).not.toHaveBeenCalled();

      // Escape closes modal
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);

      // Focus restores to trigger when closed
      rerender(
        createElement(BatchShootDialog, {
          open: false,
          recipe: makeInvertRecipe(),
          recipeName: 'Editorial Mono',
          currentImage: null,
          currentFilename: 'sample.jpg',
          onClose,
        })
      );
      await waitFor(() => {
        expect(trigger).toHaveFocus();
      });
    } finally {
      window.removeEventListener('keydown', windowKeySpy);
      trigger.remove();
    }
  });

  test('exercises full interactive batch flow: demo variations, frame toggles, strength pills, remove, export PNG & ZIP, focus trap, and backdrop close', async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();

    const sampleW = 16;
    const sampleH = 12;
    const samplePixels = new Uint8ClampedArray(sampleW * sampleH * 4);
    for (let i = 0; i < samplePixels.length; i += 4) {
      samplePixels[i] = 100;
      samplePixels[i + 1] = 140;
      samplePixels[i + 2] = 180;
      samplePixels[i + 3] = 255;
    }

    const mockCtx = {
      imageSmoothingQuality: 'high',
      drawImage: jest.fn(),
      putImageData: jest.fn(),
      getImageData: jest.fn((_x: number, _y: number, w: number, h: number) => {
        if (w === sampleW && h === sampleH) {
          return new ImageData(new Uint8ClampedArray(samplePixels), w, h);
        }
        return new ImageData(new Uint8ClampedArray(w * h * 4), w, h);
      }),
    };

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => mockCtx as unknown as CanvasRenderingContext2D);
    const toBlobSpy = jest.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => {
      const blob = new Blob([pngBytes], { type: 'image/png' });
      if (typeof blob.arrayBuffer !== 'function') {
        Object.defineProperty(blob, 'arrayBuffer', {
          value: async () => pngBytes.buffer.slice(0),
        });
      }
      cb(blob);
    });
    const anchorClickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    let urlSeq = 0;
    const createObjectURLSpy = jest.fn(() => `blob:mock-batch-url-${++urlSeq}`);
    const revokeObjectURLSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURLSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURLSpy,
      configurable: true,
      writable: true,
    });

    const mockImage = {
      naturalWidth: sampleW,
      naturalHeight: sampleH,
    } as unknown as HTMLImageElement;

    try {
      const { container, unmount } = render(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(),
          recipeName: 'Gallery Mono',
          currentImage: mockImage,
          currentFilename: 'harbor.jpg',
          onClose,
        })
      );

      // Focus trap: Shift+Tab from first focusable (Close button) wraps to last focusable
      const closeBtn = screen.getByRole('button', { name: 'Close GPU Batch Shoot' });
      expect(closeBtn).toHaveFocus();
      fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
      const demoBtn = screen.getByRole('button', { name: 'Add Current Photo (4 Variations)' });
      expect(document.activeElement).not.toBe(closeBtn);

      // Tab from last focusable wraps back to Close button
      fireEvent.keyDown(window, { key: 'Tab', shiftKey: false });
      expect(closeBtn).toHaveFocus();

      // Drag-over / drop non-image shows inline alert notice
      const dropLabel = container.querySelector('.hx-batch-drop') as HTMLElement;
      fireEvent.dragOver(dropLabel);
      expect(dropLabel).toHaveAttribute('data-drag', 'true');
      fireEvent.dragLeave(dropLabel);
      expect(dropLabel).toHaveAttribute('data-drag', 'false');
      fireEvent.drop(dropLabel, {
        dataTransfer: {
          files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })],
        },
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Choose JPEG, PNG, WebP, or GIF image files.'
      );

      // Click Add Current Photo (4 Variations) and wait for batch completion
      await user.click(demoBtn);
      await waitFor(() => {
        expect(screen.getByText(/4 photos · .* \(CPU\)/)).toBeInTheDocument();
      });

      // Verify 4 frame cards rendered
      expect(container.querySelectorAll('.hx-batch-card')).toHaveLength(4);

      // Toggle include checkbox on first frame off and back on
      const checkboxes = screen.getAllByRole('checkbox');
      await user.click(checkboxes[0]);
      expect(screen.getByText(/of 4 frames included/)).toHaveTextContent('3 of 4 frames included');
      await user.click(checkboxes[0]);
      expect(screen.getByText(/of 4 frames included/)).toHaveTextContent('4 of 4 frames included');

      // Leave frame 1 at 50%, frame 2 at Original (0%), frame 3 at 100% before export
      const firstCard = container.querySelector('.hx-batch-card') as HTMLElement;
      const strengthButtons =
        firstCard.querySelectorAll<HTMLButtonElement>('.hx-batch-strength-btn');
      await user.click(strengthButtons[1]); // 75%
      expect(strengthButtons[1]).toHaveAttribute('aria-pressed', 'true');
      await user.click(strengthButtons[2]); // 50%
      expect(strengthButtons[2]).toHaveAttribute('aria-pressed', 'true');
      await user.click(strengthButtons[3]); // Original
      expect(strengthButtons[3]).toHaveAttribute('aria-pressed', 'true');
      await user.click(strengthButtons[0]); // 100%
      expect(strengthButtons[0]).toHaveAttribute('aria-pressed', 'true');
      await user.click(strengthButtons[2]); // 50% for export blend path

      const secondCard = container.querySelectorAll('.hx-batch-card')[1] as HTMLElement;
      await user.click(secondCard.querySelectorAll<HTMLButtonElement>('.hx-batch-strength-btn')[3]); // Original (0%) for export skip path

      // Clear title input so fallback title branch runs on preview & export
      const titleInput = screen.getByRole('textbox', { name: 'Shoot title' });
      await user.clear(titleInput);

      // Remove 4th frame -> 3 frames remain
      const removeBtns = container.querySelectorAll<HTMLButtonElement>('.hx-batch-remove');
      await user.click(removeBtns[3]);
      expect(container.querySelectorAll('.hx-batch-card')).toHaveLength(3);

      // Switch layouts & papers and wait for debounced sheet preview draw
      await user.click(screen.getByRole('button', { name: '2-Up Diptych' }));
      await user.click(screen.getByRole('button', { name: 'Charcoal' }));
      await user.click(screen.getByRole('button', { name: 'Zine Spread' }));
      await user.click(screen.getByRole('button', { name: 'Cotton' }));

      // Wait for debounced preview draw onto .hx-batch-sheet-canvas
      await waitFor(
        () => {
          expect(mockCtx.putImageData.mock.calls.length).toBeGreaterThanOrEqual(4);
        },
        { timeout: 1000 }
      );

      // Export Contact Sheet (.png)
      const exportPngBtn = screen.getByRole('button', { name: 'Export Contact Sheet (.png)' });
      await user.click(exportPngBtn);
      await waitFor(() => {
        expect(screen.getByText(/Saved .*zine-spread\.png/)).toBeInTheDocument();
      });

      // Export All Photos (.zip)
      const exportZipBtn = screen.getByRole('button', { name: 'Export All Photos (.zip)' });
      await user.click(exportZipBtn);
      await waitFor(() => {
        expect(
          screen.getByText(/Saved .*-batch\.zip \(3 photos \+ manifest\)/)
        ).toBeInTheDocument();
      });

      expect(createObjectURLSpy).toHaveBeenCalledTimes(2);
      expect(anchorClickSpy).toHaveBeenCalledTimes(2);

      // Re-run with a single empty-named file & unreadable image error path
      const origImage = globalThis.Image;
      class RejectImage {
        naturalWidth = 0;
        naturalHeight = 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onerror?.());
        }
      }
      Object.defineProperty(globalThis, 'Image', {
        value: RejectImage,
        configurable: true,
        writable: true,
      });
      try {
        const fileInput = screen.getByLabelText('Add photos') as HTMLInputElement;
        fireEvent.change(fileInput, {
          target: {
            files: [new File([new Uint8Array([9])], 'broken.png', { type: 'image/png' })],
          },
        });
        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent(
            'Skipped unreadable image: broken.png'
          );
        });
      } finally {
        Object.defineProperty(globalThis, 'Image', {
          value: origImage,
          configurable: true,
          writable: true,
        });
      }

      // Clicking inside dialog (non-backdrop) does not close
      fireEvent.click(screen.getByRole('dialog', { name: 'GPU Batch Shoot' }));
      expect(onClose).not.toHaveBeenCalled();

      // Backdrop click closes modal
      const backdrop = container.querySelector('.hx-batch-backdrop') as HTMLElement;
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Unmount revokes pending object URLs cleanly (2 exports + 1 rejected upload)
      unmount();
      expect(revokeObjectURLSpy).toHaveBeenCalledTimes(3);
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
      anchorClickSpy.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectURL,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectURL,
        configurable: true,
        writable: true,
      });
    }
  });

  test('handles export error paths cleanly and caps batch via file input', async () => {
    const user = userEvent.setup();
    const sampleW = 8;
    const sampleH = 8;
    const mockCtx = {
      imageSmoothingQuality: 'high',
      drawImage: jest.fn(),
      putImageData: jest.fn(),
      getImageData: jest.fn(
        (_x: number, _y: number, w: number, h: number) =>
          new ImageData(new Uint8ClampedArray(w * h * 4), w, h)
      ),
    };

    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => mockCtx as unknown as CanvasRenderingContext2D);
    // Force toBlob to return null to cover export failure branches cleanly
    const toBlobSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation(cb => cb(null));

    const mockImage = {
      naturalWidth: sampleW,
      naturalHeight: sampleH,
    } as unknown as HTMLImageElement;

    try {
      render(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(),
          recipeName: 'Failure Check',
          currentImage: mockImage,
          currentFilename: 'shot.jpg',
          onClose: jest.fn(),
        })
      );

      // Invalid file via <input type="file">
      const fileInput = screen.getByLabelText('Add photos') as HTMLInputElement;
      await user.upload(fileInput, new File(['x'], 'doc.pdf', { type: 'application/pdf' }));
      // Note: userEvent.upload filters by accept="image/*", so trigger change directly
      fireEvent.change(fileInput, {
        target: { files: [new File(['x'], 'doc.pdf', { type: 'application/pdf' })] },
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Choose JPEG, PNG, WebP, or GIF image files.'
      );

      // Add demo variations then test failed PNG & ZIP export messages
      await user.click(screen.getByRole('button', { name: 'Add Current Photo (4 Variations)' }));
      await waitFor(() => {
        expect(screen.getByText(/4 photos · .* \(CPU\)/)).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: 'Export Contact Sheet (.png)' }));
      await waitFor(() => {
        expect(screen.getByText('Could not export contact sheet PNG.')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: 'Export All Photos (.zip)' }));
      await waitFor(() => {
        expect(screen.getByText('Could not export batch ZIP.')).toBeInTheDocument();
      });
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });

  test('downsamples large photos (>320px) and decodes uploaded image files cleanly', async () => {
    const bigW = 360;
    const bigH = 240;
    const mockCtx = {
      imageSmoothingQuality: 'high',
      drawImage: jest.fn(),
      putImageData: jest.fn(),
      getImageData: jest.fn(
        (_x: number, _y: number, w: number, h: number) =>
          new ImageData(new Uint8ClampedArray(w * h * 4).fill(180), w, h)
      ),
    };

    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => mockCtx as unknown as CanvasRenderingContext2D);
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origImage = globalThis.Image;
    Object.defineProperty(URL, 'createObjectURL', {
      value: jest.fn(() => 'blob:mock-upload'),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: jest.fn(),
      configurable: true,
      writable: true,
    });

    class MockImage {
      naturalWidth = bigW;
      naturalHeight = bigH;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    Object.defineProperty(globalThis, 'Image', {
      value: MockImage,
      configurable: true,
      writable: true,
    });

    try {
      render(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(),
          recipeName: 'Scale Check',
          currentImage: null,
          currentFilename: 'big.jpg',
          onClose: jest.fn(),
        })
      );

      const fileInput = screen.getByLabelText('Add photos') as HTMLInputElement;
      fireEvent.change(fileInput, {
        target: {
          files: [
            new File([new Uint8Array([1, 2, 3])], 'roll-01.png', { type: 'image/png' }),
            new File([new Uint8Array([4, 5, 6])], 'roll-02.jpg', { type: 'image/jpeg' }),
          ],
        },
      });

      await waitFor(() => {
        expect(screen.getByText(/2 photos · .* \(CPU\)/)).toBeInTheDocument();
      });

      // Verify thumbnail canvases were downscaled to <= 320px long edge
      const renderedThumbWidths = mockCtx.putImageData.mock.calls.map(call => call[0].width);
      expect(renderedThumbWidths.some(w => w <= 320 && w > 0)).toBe(true);

      // Upload 49 more files to trigger the 50-photo cap notice
      const manyFiles = Array.from(
        { length: 49 },
        (_, i) => new File([new Uint8Array([1])], `extra-${i}.png`, { type: 'image/png' })
      );
      fireEvent.change(fileInput, { target: { files: manyFiles } });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('capped at 50 total');
      });

      // Adding one more when already at 50 shows batch limit reached notice
      fireEvent.change(fileInput, {
        target: {
          files: [new File([new Uint8Array([1])], 'overflow.png', { type: 'image/png' })],
        },
      });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Batch limit reached (50 photos)');
      });
    } finally {
      getContextSpy.mockRestore();
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectURL,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectURL,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'Image', {
        value: origImage,
        configurable: true,
        writable: true,
      });
    }
  });

  test('displays GPU and GPU+CPU status labels and handles empty recipeName/filename fallbacks', async () => {
    const user = userEvent.setup();
    const { GpuBatchRunner: BatchRunnerClass } = await import('../gpuBatchEngine');
    const processSpy = jest
      .spyOn(BatchRunnerClass.prototype, 'processBatch')
      .mockImplementationOnce(async (items, _recipe, opts) => {
        const results = items.map(item => ({
          id: item.id,
          name: item.name,
          image: new ImageData(new Uint8ClampedArray(item.data), item.width, item.height),
          ms: 10,
          engine: 'gpu' as const,
        }));
        results.forEach((r, idx) => opts?.onProgress?.(idx + 1, results.length, r));
        return { results, totalMs: 40, gpuCount: results.length, cpuCount: 0 };
      })
      .mockImplementationOnce(async (items, _recipe, opts) => {
        const results = items.map((item, idx) => ({
          id: item.id,
          name: item.name,
          image: new ImageData(new Uint8ClampedArray(item.data), item.width, item.height),
          ms: 10,
          engine: idx === 0 ? ('gpu' as const) : ('cpu' as const),
        }));
        results.forEach((r, idx) => opts?.onProgress?.(idx + 1, results.length, r));
        return { results, totalMs: 55, gpuCount: 1, cpuCount: results.length - 1 };
      });

    const mockCtx = {
      imageSmoothingQuality: 'high',
      drawImage: jest.fn(),
      putImageData: jest.fn(),
      getImageData: jest.fn(
        (_x: number, _y: number, w: number, h: number) =>
          new ImageData(new Uint8ClampedArray(w * h * 4), w, h)
      ),
    };
    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(() => mockCtx as unknown as CanvasRenderingContext2D);
    const mockImage = { naturalWidth: 10, naturalHeight: 10 } as unknown as HTMLImageElement;

    try {
      const { rerender } = render(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(),
          recipeName: '',
          currentImage: mockImage,
          currentFilename: '',
          onClose: jest.fn(),
        })
      );

      await user.click(screen.getByRole('button', { name: 'Add Current Photo (4 Variations)' }));
      await waitFor(() => {
        expect(screen.getByText('4 photos · 0.04s (GPU)')).toBeInTheDocument();
      });

      // Rerender with new recipe triggers mixed GPU+CPU summary
      rerender(
        createElement(BatchShootDialog, {
          open: true,
          recipe: makeInvertRecipe(0.8),
          recipeName: '',
          currentImage: mockImage,
          currentFilename: '',
          onClose: jest.fn(),
        })
      );
      await waitFor(() => {
        expect(screen.getByText('4 photos · 0.06s (GPU+CPU)')).toBeInTheDocument();
      });
    } finally {
      processSpy.mockRestore();
      getContextSpy.mockRestore();
    }
  });
});

import { createElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { parseRecipe } from '@/lib/recipe';
import { GpuStage } from '@/lib/webgl/GpuStage';
import {
  analyzeReferenceImage,
  generateMatchedRecipes,
  generateStarterReference,
  STARTER_REFERENCES,
  type ReferenceFingerprint,
} from '../matchReference';
import { ReferenceMatchDialog } from '@/components/studio/ReferenceMatchDialog';

function makeSyntheticImage(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number]
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = fill(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, data };
}

function assertValidSwatches(fp: ReferenceFingerprint) {
  expect(fp.palette).toHaveLength(5);
  let sum = 0;
  for (let i = 0; i < fp.palette.length; i++) {
    const s = fp.palette[i];
    expect(s.hex).toMatch(/^#[0-9a-f]{6}$/);
    expect(s.weight).toBeGreaterThanOrEqual(0);
    expect(s.weight).toBeLessThanOrEqual(1);
    expect(s.luma).toBeGreaterThanOrEqual(0);
    expect(s.luma).toBeLessThanOrEqual(1);
    if (i > 0) expect(fp.palette[i - 1].weight).toBeGreaterThanOrEqual(s.weight);
    sum += s.weight;
  }
  expect(sum).toBeCloseTo(1, 5);
  expect(fp.paperHex).toMatch(/^#[0-9a-f]{6}$/);
  expect(fp.inkHex).toMatch(/^#[0-9a-f]{6}$/);
  expect(fp.accentHex).toMatch(/^#[0-9a-f]{6}$/);
  expect(fp.traits.length).toBeGreaterThanOrEqual(3);
  expect(fp.traits.length).toBeLessThanOrEqual(4);
}

describe('analyzeReferenceImage', () => {
  test('extracts warm high-chroma Risograph fingerprint', () => {
    const img = makeSyntheticImage(120, 90, (x, y) => {
      if (x < 40) return [255, 86, 152, 255]; // fluorescent pink
      if (x < 75 && y > 35) return [255, 192, 34, 255]; // sunflower gold
      return [249, 240, 218, 255]; // warm cream paper
    });
    const fp = analyzeReferenceImage(img);
    assertValidSwatches(fp);
    expect(fp.isMonochrome).toBe(false);
    expect(fp.warmth).toBeGreaterThan(0.15);
    expect(fp.saturation).toBeGreaterThan(0.25);
    expect(fp.flatness).toBeGreaterThan(0.8);
  });

  test('extracts dark B&W silver-gelatin fingerprint', () => {
    const img = makeSyntheticImage(120, 90, (x, y) => {
      const band = ((x * 3 + y * 5) % 17) - 8;
      const base = x > 86 && y < 38 ? 228 : 26 + Math.floor((y / 90) * 65);
      const v = Math.max(0, Math.min(255, base + band));
      return [v, v, v, 255];
    });
    const fp = analyzeReferenceImage(img);
    assertValidSwatches(fp);
    expect(fp.isMonochrome).toBe(true);
    expect(fp.saturation).toBeLessThan(0.05);
    expect(fp.meanLuma).toBeLessThan(0.5);
    expect(fp.contrast).toBeGreaterThan(0.5);
  });

  test('extracts cool flat Bauhaus graphic fingerprint', () => {
    const img = makeSyntheticImage(120, 90, (x, y) => {
      if (x < 68) return [20, 86, 178, 255]; // deep cobalt
      if (y > 52) return [18, 28, 42, 255]; // cool charcoal
      return [226, 236, 248, 255]; // cool ice paper
    });
    const fp = analyzeReferenceImage(img);
    assertValidSwatches(fp);
    expect(fp.isMonochrome).toBe(false);
    expect(fp.warmth).toBeLessThan(-0.2);
    expect(fp.flatness).toBeGreaterThan(0.85);
  });

  test('handles 0x0, truncated, and fully transparent inputs safely', () => {
    const zero = analyzeReferenceImage({ width: 0, height: 0, data: new Uint8ClampedArray(0) });
    assertValidSwatches(zero);
    expect(zero.isMonochrome).toBe(true);

    const short = analyzeReferenceImage({ width: 10, height: 10, data: new Uint8ClampedArray(8) });
    assertValidSwatches(short);

    const clear = analyzeReferenceImage({
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4),
    });
    assertValidSwatches(clear);
  });

  test('is deterministic and produces distinct fingerprints for all 3 starters', () => {
    const risoFrame = generateStarterReference('tokyo-riso');
    const silverFrame = generateStarterReference('silver-darkroom');
    const bauhausFrame = generateStarterReference('bauhaus-brutal');

    expect(risoFrame.width).toBe(160);
    expect(risoFrame.height).toBe(110);

    const risoA = analyzeReferenceImage(risoFrame);
    const risoB = analyzeReferenceImage(risoFrame);
    expect(risoA).toEqual(risoB);

    const silver = analyzeReferenceImage(silverFrame);
    const bauhaus = analyzeReferenceImage(bauhausFrame);

    assertValidSwatches(risoA);
    assertValidSwatches(silver);
    assertValidSwatches(bauhaus);

    expect(silver.isMonochrome).toBe(true);
    expect(risoA.isMonochrome).toBe(false);
    expect(bauhaus.isMonochrome).toBe(false);
    expect(risoA.warmth).toBeGreaterThan(bauhaus.warmth);
  });

  test('downsamples large images smoothly and analyzes quickly', () => {
    const large = makeSyntheticImage(640, 480, (x, y) => [
      (x * 255) / 640,
      (y * 255) / 480,
      140,
      255,
    ]);
    const fp = analyzeReferenceImage(large);
    assertValidSwatches(fp);
    expect(fp.isMonochrome).toBe(false);
  });
});

describe('generateMatchedRecipes', () => {
  test('returns 3 strictly distinct parseRecipe-validated options for every starter', () => {
    for (const starter of STARTER_REFERENCES) {
      const fp = analyzeReferenceImage(generateStarterReference(starter.id));
      const options = generateMatchedRecipes(fp);
      expect(options).toHaveLength(3);
      expect(options.map(o => o.id)).toEqual(['color-match', 'print-match', 'editorial-remix']);

      const primaryEffects = new Set<string>();
      for (const opt of options) {
        expect(() => parseRecipe(opt.recipe)).not.toThrow();
        const serialized = JSON.stringify(parseRecipe(opt.recipe));
        expect(serialized.length).toBeGreaterThan(10);
        primaryEffects.add(opt.recipe.layers[0].effectId);
      }
      expect(primaryEffects.size).toBe(3);
    }
  });

  test('generates materially different recipes for warm Riso vs B&W darkroom', () => {
    const risoOpts = generateMatchedRecipes(
      analyzeReferenceImage(generateStarterReference('tokyo-riso'))
    );
    const silverOpts = generateMatchedRecipes(
      analyzeReferenceImage(generateStarterReference('silver-darkroom'))
    );

    expect(JSON.stringify(risoOpts[0].recipe)).not.toBe(JSON.stringify(silverOpts[0].recipe));
    expect(risoOpts[0].recipe.layers[0].effectId).toBe('colorTemperature');
    expect(silverOpts[0].recipe.layers[0].effectId).toBe('unifiedMono');
    expect(risoOpts[1].recipe.layers[0].effectId).toBe('risoPrint');
    expect(['altDarkroom', 'engraving']).toContain(silverOpts[1].recipe.layers[0].effectId);
  });

  test('covers all fingerprint archetypes and recipe engine branches cleanly', () => {
    const basePalette = [
      { hex: '#e8e4dc', rgb: [232, 228, 220] as [number, number, number], weight: 0.3, luma: 0.9 },
      { hex: '#b4afa5', rgb: [180, 175, 165] as [number, number, number], weight: 0.25, luma: 0.7 },
      { hex: '#7a756c', rgb: [122, 117, 108] as [number, number, number], weight: 0.2, luma: 0.46 },
      { hex: '#44403a', rgb: [68, 64, 58] as [number, number, number], weight: 0.15, luma: 0.26 },
      { hex: '#1c1a18', rgb: [28, 26, 24] as [number, number, number], weight: 0.1, luma: 0.1 },
    ];
    const makeFp = (overrides: Partial<ReferenceFingerprint>): ReferenceFingerprint => ({
      palette: basePalette,
      paperHex: '#e8e4dc',
      inkHex: '#1c1a18',
      accentHex: '#c85a32',
      meanLuma: 0.5,
      contrast: 0.5,
      warmth: 0,
      saturation: 0.3,
      edgeDensity: 0.2,
      grainEnergy: 0.1,
      flatness: 0.3,
      isMonochrome: false,
      traits: ['Balanced Tone'],
      ...overrides,
    });

    const cases: Array<{
      name: string;
      fp: ReferenceFingerprint;
      expectPrint: string;
      expectRemix: string;
    }> = [
      {
        name: 'high-edge warm monochrome',
        fp: makeFp({
          isMonochrome: true,
          edgeDensity: 0.42,
          warmth: 0.25,
          flatness: 0.6,
          grainEnergy: 0.22,
        }),
        expectPrint: 'engraving',
        expectRemix: 'plotterFlow',
      },
      {
        name: 'high-edge cool monochrome dark',
        fp: makeFp({
          isMonochrome: true,
          edgeDensity: 0.38,
          warmth: -0.25,
          flatness: 0.3,
          meanLuma: 0.25,
        }),
        expectPrint: 'engraving',
        expectRemix: 'plotterFlow',
      },
      {
        name: 'warm sepia soft monochrome',
        fp: makeFp({
          isMonochrome: true,
          warmth: 0.3,
          contrast: 0.55,
          edgeDensity: 0.14,
          grainEnergy: 0.24,
        }),
        expectPrint: 'altDarkroom',
        expectRemix: 'blindDeboss',
      },
      {
        name: 'cool cyanotype soft monochrome',
        fp: makeFp({ isMonochrome: true, warmth: -0.3, contrast: 0.45, edgeDensity: 0.12 }),
        expectPrint: 'altDarkroom',
        expectRemix: 'blindDeboss',
      },
      {
        name: 'neutral platinum monochrome',
        fp: makeFp({ isMonochrome: true, warmth: 0, contrast: 0.4, edgeDensity: 0.1 }),
        expectPrint: 'altDarkroom',
        expectRemix: 'blindDeboss',
      },
      {
        name: 'cool brutalist geometric low-sat',
        fp: makeFp({
          warmth: -0.4,
          flatness: 0.62,
          edgeDensity: 0.3,
          saturation: 0.18,
          contrast: 0.6,
        }),
        expectPrint: 'dctSculptor',
        expectRemix: 'blindDeboss',
      },
      {
        name: 'warm poster low-sat graphic',
        fp: makeFp({
          warmth: 0.28,
          flatness: 0.6,
          edgeDensity: 0.28,
          saturation: 0.18,
          contrast: 0.5,
        }),
        expectPrint: 'advancedDithering',
        expectRemix: 'proMist',
      },
      {
        name: 'neutral low-sat graphic dither',
        fp: makeFp({
          warmth: 0.02,
          flatness: 0.6,
          edgeDensity: 0.28,
          saturation: 0.18,
          contrast: 0.42,
        }),
        expectPrint: 'advancedDithering',
        expectRemix: 'proMist',
      },
      {
        name: 'warm textured high-contrast color',
        fp: makeFp({
          warmth: 0.25,
          flatness: 0.18,
          contrast: 0.6,
          grainEnergy: 0.28,
          edgeDensity: 0.34,
          saturation: 0.52,
        }),
        expectPrint: 'turingPrint',
        expectRemix: 'thinFilm',
      },
      {
        name: 'cool vibrant flat riso',
        fp: makeFp({
          warmth: -0.25,
          flatness: 0.55,
          saturation: 0.6,
          grainEnergy: 0.3,
          paperHex: '#eef3f8',
          inkHex: '#15284a',
          accentHex: '#2596be',
        }),
        expectPrint: 'risoPrint',
        expectRemix: 'refractiveGlass',
      },
      {
        name: 'soft muted pastel fallback',
        fp: makeFp({
          warmth: 0.05,
          flatness: 0.2,
          saturation: 0.22,
          contrast: 0.25,
          grainEnergy: 0.08,
          meanLuma: 0.82,
          paperHex: '#f6f2eb',
          inkHex: '#4f5d4e',
          accentHex: '#6c9c7a',
        }),
        expectPrint: 'overprint',
        expectRemix: 'proMist',
      },
      {
        name: 'high-contrast low-sat color deboss',
        fp: makeFp({
          warmth: 0.22,
          flatness: 0.2,
          saturation: 0.24,
          contrast: 0.64,
          grainEnergy: 0.08,
          edgeDensity: 0.18,
        }),
        expectPrint: 'overprint',
        expectRemix: 'blindDeboss',
      },
    ];

    for (const c of cases) {
      const opts = generateMatchedRecipes(c.fp);
      expect(opts).toHaveLength(3);
      for (const opt of opts) {
        expect(() => parseRecipe(opt.recipe)).not.toThrow();
      }
      expect(opts[1].recipe.layers[0].effectId).toBe(c.expectPrint);
      expect(opts[2].recipe.layers[0].effectId).toBe(c.expectRemix);
    }
  });

  test('analyzes noisy low-key, pastel high-key, uniform, line-art, and partially transparent synthetic images', () => {
    // Dark low-key high-grain noisy image
    const noisyDark = makeSyntheticImage(80, 60, (x, y) => {
      const noise = ((x * 37 + y * 91) % 31) - 15;
      const v = Math.max(4, Math.min(90, 28 + noise + (x > 40 ? 22 : 0)));
      return [v + 6, v, Math.max(0, v - 4), 255];
    });
    const fpDark = analyzeReferenceImage(noisyDark);
    assertValidSwatches(fpDark);
    expect(fpDark.meanLuma).toBeLessThan(0.35);
    expect(fpDark.grainEnergy).toBeGreaterThan(0.15);

    // Bright high-key pastel image (with green-dominant accent to exercise hue branch)
    const pastel = makeSyntheticImage(80, 60, (x, y) => {
      if (x < 25) return [196, 232, 206, 255];
      if (y < 20) return [242, 224, 210, 255];
      return [246, 244, 238, 255];
    });
    const fpPastel = analyzeReferenceImage(pastel);
    assertValidSwatches(fpPastel);
    expect(fpPastel.meanLuma).toBeGreaterThan(0.75);
    expect(generateMatchedRecipes(fpPastel)).toHaveLength(3);

    // Uniform single-color image (exercises zero-spread k-means++ path)
    const uniform = makeSyntheticImage(32, 32, () => [120, 120, 120, 255]);
    const fpUniform = analyzeReferenceImage(uniform);
    assertValidSwatches(fpUniform);
    expect(fpUniform.isMonochrome).toBe(true);

    // High-edge-density monochrome line art
    const lineArt = makeSyntheticImage(96, 72, (x, y) => {
      const stripe = x % 4 === 0 || y % 6 === 0 ? 18 : 242;
      return [stripe, stripe, stripe, 255];
    });
    const fpLines = analyzeReferenceImage(lineArt);
    assertValidSwatches(fpLines);
    expect(fpLines.isMonochrome).toBe(true);
    expect(fpLines.edgeDensity).toBeGreaterThan(0.28);
    expect(generateMatchedRecipes(fpLines)[1].recipe.layers[0].effectId).toBe('engraving');

    // Large image with transparent band to exercise alpha-weighted downsampling
    const semiTransparent = makeSyntheticImage(220, 180, (x, y) =>
      y < 20 ? [0, 0, 0, 0] : [20 + (x % 40), 100, 190, 255]
    );
    const fpAlpha = analyzeReferenceImage(semiTransparent);
    assertValidSwatches(fpAlpha);
    expect(fpAlpha.warmth).toBeLessThan(0);
  });
});

describe('ReferenceMatchDialog', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('renders dialog, switches starter references, renders 3 cards, applies recipe, and closes on Escape', async () => {
    const onApply = jest.fn();
    const onClose = jest.fn();
    const batchSpy = jest.spyOn(GpuStage.prototype, 'renderThumbBatch').mockResolvedValue(null);
    const disposeSpy = jest.spyOn(GpuStage.prototype, 'dispose').mockImplementation(() => {});

    const trigger = document.createElement('button');
    trigger.textContent = 'Open Match Reference';
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender, unmount } = render(
      createElement(ReferenceMatchDialog, { open: true, image: null, onApply, onClose })
    );

    const dialog = screen.getByRole('dialog', { name: 'Match Reference' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Initial starter (Tokyo Risograph) is preloaded and renders 3 recipe cards.
    expect(screen.getByRole('button', { name: /Tokyo Risograph/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getAllByRole('button', { name: 'Apply Recipe' })).toHaveLength(3);
    expect(screen.getByText('Color & Tone Match')).toBeInTheDocument();
    expect(screen.getByText('Print & Ink Translation')).toBeInTheDocument();
    expect(screen.getByText('Editorial Remix')).toBeInTheDocument();

    // Switch starter to Silver Gelatin and verify monochrome recipe update.
    fireEvent.click(screen.getByRole('button', { name: /Silver Gelatin/i }));
    expect(screen.getByRole('button', { name: /Silver Gelatin/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByText('Monochrome')).toBeInTheDocument();

    // Escape closes cleanly and blocks behind-dialog listeners.
    const parentKey = jest.fn();
    window.addEventListener('keydown', parentKey);
    fireEvent.keyDown(dialog, { key: 'z', metaKey: true });
    expect(parentKey).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', parentKey);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Clicking Apply Recipe emits a valid recipe once and closes.
    const applyButtons = screen.getAllByRole('button', { name: 'Apply Recipe' });
    fireEvent.click(applyButtons[1]);
    expect(onApply).toHaveBeenCalledTimes(1);
    const [appliedRecipe, appliedTitle] = onApply.mock.calls[0];
    expect(() => parseRecipe(appliedRecipe)).not.toThrow();
    expect(appliedTitle).toBe('Print & Ink Translation');
    expect(onClose).toHaveBeenCalledTimes(2);

    // Provide an image stub to confirm GpuStage.renderThumbBatch + dispose are invoked.
    const fakeImg = new Image();
    Object.defineProperty(fakeImg, 'naturalWidth', { value: 120 });
    Object.defineProperty(fakeImg, 'naturalHeight', { value: 90 });

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === '2d') {
        return {
          imageSmoothingQuality: 'high',
          drawImage: jest.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4).fill(180),
          }),
          putImageData: jest.fn(),
        } as unknown as CanvasRenderingContext2D;
      }
      return origGetContext.call(this, type);
    } as typeof HTMLCanvasElement.prototype.getContext);

    rerender(createElement(ReferenceMatchDialog, { open: true, image: fakeImg, onApply, onClose }));
    await waitFor(() => {
      expect(batchSpy).toHaveBeenCalled();
      expect(disposeSpy).toHaveBeenCalled();
    });

    // Closing restores focus to the trigger element.
    rerender(
      createElement(ReferenceMatchDialog, { open: false, image: fakeImg, onApply, onClose })
    );
    expect(document.activeElement).toBe(trigger);

    unmount();
    trigger.remove();
  });

  test('renders 2 GPU + 1 CPU fallback preview, cycles all 3 starters, handles Tab trap, backdrop close, drop/paste errors & card click', async () => {
    const onApply = jest.fn();
    const onClose = jest.fn();

    const makeFrame = (w: number, h: number, fill: number) =>
      ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4).fill(fill),
        colorSpace: 'srgb',
      }) as ImageData;

    const putImageData = jest.fn();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === '2d') {
        return {
          imageSmoothingQuality: 'high',
          drawImage: jest.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => makeFrame(w, h, 160),
          putImageData,
        } as unknown as CanvasRenderingContext2D;
      }
      return origGetContext.call(this, type);
    } as typeof HTMLCanvasElement.prototype.getContext);

    const batchSpy = jest.spyOn(GpuStage.prototype, 'renderThumbBatch').mockResolvedValue([
      { id: 'color-match', image: makeFrame(32, 24, 120) },
      { id: 'print-match', image: makeFrame(32, 24, 200) },
      null, // forces CPU renderStackInto fallback for the 3rd card
    ]);
    const disposeSpy = jest.spyOn(GpuStage.prototype, 'dispose').mockImplementation(() => {});

    const fakeImg = new Image();
    Object.defineProperty(fakeImg, 'naturalWidth', { value: 32 });
    Object.defineProperty(fakeImg, 'naturalHeight', { value: 24 });

    const { rerender, unmount } = render(
      createElement(ReferenceMatchDialog, { open: true, image: fakeImg, onApply, onClose })
    );

    await waitFor(() => {
      expect(batchSpy).toHaveBeenCalled();
      expect(disposeSpy).toHaveBeenCalled();
      expect(screen.getByText(/Previewed in/i)).toBeInTheDocument();
    });
    expect(putImageData).toHaveBeenCalled();

    // Cycle across all 3 starter references.
    fireEvent.click(screen.getByRole('button', { name: /Silver Gelatin/i }));
    expect(screen.getByRole('button', { name: /Silver Gelatin/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: /Bauhaus Brutal/i }));
    expect(screen.getByRole('button', { name: /Bauhaus Brutal/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: /Tokyo Risograph/i }));
    expect(screen.getByRole('button', { name: /Tokyo Risograph/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Tab / Shift+Tab focus trap wraps within dialog.
    const dialog = screen.getByRole('dialog', { name: 'Match Reference' });
    const closeBtn = screen.getByRole('button', { name: 'Close Match Reference' });
    const applyBtns = screen.getAllByRole('button', { name: 'Apply Recipe' });
    const lastBtn = applyBtns[applyBtns.length - 1];
    closeBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastBtn);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Drag-over, drag-leave, and non-image drop error alert.
    const dropzone = screen.getByRole('button', { name: 'Drop or choose reference image' });
    fireEvent.dragOver(dropzone);
    expect(dropzone).toHaveAttribute('data-dragging', 'true');
    fireEvent.dragLeave(dropzone, { relatedTarget: dialog });
    expect(dropzone).toHaveAttribute('data-dragging', 'false');

    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [badFile] } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/JPEG, PNG, or WebP/i);

    // Valid image drop + clipboard paste ingest flow (mocking object URL + Image onload).
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createUrlMock = jest.fn(() => 'blob:mock-ref');
    const revokeUrlMock = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createUrlMock, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeUrlMock, configurable: true });

    const origSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      set(val: string) {
        if (val === 'blob:mock-ref') {
          Object.defineProperty(this, 'naturalWidth', { value: 24, configurable: true });
          Object.defineProperty(this, 'naturalHeight', { value: 18, configurable: true });
          queueMicrotask(() => this.onload?.(new Event('load')));
        }
      },
      get() {
        return '';
      },
    });

    try {
      const pngFile = new File([new Uint8Array([1, 2, 3])], 'poster.png', { type: 'image/png' });
      fireEvent.drop(dropzone, { dataTransfer: { files: [pngFile] } });
      await waitFor(() => {
        expect(screen.getByText('poster.png')).toBeInTheDocument();
        expect(revokeUrlMock).toHaveBeenCalledWith('blob:mock-ref');
      });

      // File input onChange path + click & keyboard Enter/Space on dropzone.
      const fileInput = screen.getByLabelText('Upload reference image') as HTMLInputElement;
      const inputClickSpy = jest.spyOn(fileInput, 'click');
      fireEvent.click(dropzone);
      expect(inputClickSpy).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(dropzone, { key: 'Enter' });
      fireEvent.keyDown(dropzone, { key: ' ' });
      expect(inputClickSpy).toHaveBeenCalledTimes(3);
      const secondPng = new File([new Uint8Array([4, 5, 6])], 'scan.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [secondPng] } });
      await waitFor(() => {
        expect(screen.getByText('scan.png')).toBeInTheDocument();
      });

      // Paste image from clipboard.
      const pasteFile = new File([new Uint8Array([7, 8, 9])], 'clipboard.png', {
        type: 'image/png',
      });
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: {
          items: [{ type: 'image/png', getAsFile: () => pasteFile }],
        },
      });
      fireEvent(window, pasteEvent);
      await waitFor(() => {
        expect(screen.getByText('clipboard.png')).toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectURL,
        configurable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectURL,
        configurable: true,
      });
      if (origSrcDesc) Object.defineProperty(HTMLImageElement.prototype, 'src', origSrcDesc);
    }

    // Clicking inside the dialog does NOT close; clicking backdrop DOES close.
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    const backdrop = dialog.parentElement as HTMLElement;
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Clicking a card article applies its recipe once and closes.
    const card = screen.getByText('Color & Tone Match').closest('article') as HTMLElement;
    fireEvent.click(card);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][1]).toBe('Color & Tone Match');
    expect(onClose).toHaveBeenCalledTimes(2);

    // If renderThumbBatch rejects, component falls back cleanly without crashing.
    batchSpy.mockRejectedValueOnce(new Error('WebGL lost'));
    rerender(
      createElement(ReferenceMatchDialog, { open: false, image: fakeImg, onApply, onClose })
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(createElement(ReferenceMatchDialog, { open: true, image: fakeImg, onApply, onClose }));
    await waitFor(() => {
      expect(screen.getByText(/Previewed in/i)).toBeInTheDocument();
    });

    unmount();
  });
});

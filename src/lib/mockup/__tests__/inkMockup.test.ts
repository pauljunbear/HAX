import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { parseRecipe } from '@/lib/recipe';
import {
  applyInkKitToPixels,
  buildInkKitRecipe,
  deleteCustomInkKit,
  INK_KIT_STORAGE_KEY,
  isValidHex,
  loadInkKits,
  MAX_CUSTOM_INK_KITS,
  relativeLuminance,
  saveCustomInkKit,
  STARTER_INK_KITS,
  type InkPaperKit,
} from '@/lib/mockup/inkKit';
import {
  EXPORT_MOCKUP_HEIGHT,
  EXPORT_MOCKUP_WIDTH,
  renderMockupScene,
  type MockupBackdrop,
  type MockupScene,
} from '@/lib/mockup/mockupRenderer';
import { MockupStageModal } from '@/components/studio/MockupStageModal';

function makeMockGradient() {
  return {
    addColorStop: jest.fn(),
  } as unknown as CanvasGradient;
}

function makeMockContext(width = 1100, height = 780) {
  const canvas = { width, height } as HTMLCanvasElement;
  const ctx = {
    canvas,
    save: jest.fn(),
    restore: jest.fn(),
    fillRect: jest.fn(),
    strokeRect: jest.fn(),
    beginPath: jest.fn(),
    closePath: jest.fn(),
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    arc: jest.fn(),
    arcTo: jest.fn(),
    quadraticCurveTo: jest.fn(),
    fill: jest.fn(),
    stroke: jest.fn(),
    clip: jest.fn(),
    rect: jest.fn(),
    translate: jest.fn(),
    rotate: jest.fn(),
    drawImage: jest.fn(),
    fillText: jest.fn(),
    measureText: jest.fn((text: string) => ({ width: text.length * 7 })),
    createLinearGradient: jest.fn(() => makeMockGradient()),
    createRadialGradient: jest.fn(() => makeMockGradient()),
    createPattern: jest.fn(() => null),
    createImageData: jest.fn((w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    })),
    getImageData: jest.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        data[i * 4] = (i * 13) % 256;
        data[i * 4 + 1] = (i * 29) % 256;
        data[i * 4 + 2] = (i * 47) % 256;
        data[i * 4 + 3] = 255;
      }
      return { width: w, height: h, data };
    }),
    putImageData: jest.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left' as CanvasTextAlign,
    textBaseline: 'top' as CanvasTextBaseline,
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high' as ImageSmoothingQuality,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function makeTestGradientPixels(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      const v = Math.round((x / Math.max(1, width - 1)) * 255);
      data[off] = v;
      data[off + 1] = v;
      data[off + 2] = v;
      data[off + 3] = (x + y) % 5 === 0 ? 180 : 255;
    }
  }
  return { width, height, data };
}

describe('inkKit domain & storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('exports 6 curated starter kits with valid hex codes and both light & dark papers', () => {
    expect(STARTER_INK_KITS).toHaveLength(6);
    const names = STARTER_INK_KITS.map(k => k.name);
    expect(names).toEqual([
      'Tokyo Risograph',
      'Klein & Bone',
      'Noir Newsprint',
      'Obsidian Gold',
      'Botanical Matcha',
      'Silver Gelatin',
    ]);
    const ids = new Set(STARTER_INK_KITS.map(k => k.id));
    expect(ids.size).toBe(6);
    for (const kit of STARTER_INK_KITS) {
      expect(isValidHex(kit.inkHex)).toBe(true);
      expect(isValidHex(kit.accentHex)).toBe(true);
      expect(isValidHex(kit.paperHex)).toBe(true);
      expect(kit.builtIn).toBe(true);
    }
    const obsidian = STARTER_INK_KITS.find(k => k.name === 'Obsidian Gold')!;
    expect(relativeLuminance(obsidian.paperHex)).toBeLessThan(0.25);
    const tokyo = STARTER_INK_KITS.find(k => k.name === 'Tokyo Risograph')!;
    expect(relativeLuminance(tokyo.paperHex)).toBeGreaterThan(0.25);
  });

  it('saves, loads, updates, and deletes custom ink kits safely', () => {
    const custom: InkPaperKit = {
      id: 'kyoto-test',
      name: 'Kyoto Vermilion',
      inkHex: '#10244a',
      accentHex: '#e6482e',
      paperHex: '#f4eee1',
      paperGrain: 48,
      strength: 92,
    };
    const afterSave = saveCustomInkKit(custom);
    expect(afterSave).toHaveLength(7);
    expect(afterSave.some(k => k.id === 'kyoto-test' && !k.builtIn)).toBe(true);

    const loaded = loadInkKits();
    expect(loaded).toHaveLength(7);
    expect(loaded.find(k => k.id === 'kyoto-test')?.inkHex).toBe('#10244a');

    // Update existing custom kit in place
    saveCustomInkKit({ ...custom, inkHex: '#1d3557' });
    expect(loadInkKits()).toHaveLength(7);
    expect(loadInkKits().find(k => k.id === 'kyoto-test')?.inkHex).toBe('#1d3557');

    // Built-in kits cannot be deleted
    const afterBuiltInAttempt = deleteCustomInkKit(STARTER_INK_KITS[0].id);
    expect(afterBuiltInAttempt).toHaveLength(7);

    // Custom kit deletion succeeds
    const afterDelete = deleteCustomInkKit('kyoto-test');
    expect(afterDelete).toHaveLength(6);
    expect(afterDelete.some(k => k.id === 'kyoto-test')).toBe(false);
  });

  it('rejects invalid hex values on save and survives corrupted localStorage', () => {
    expect(() =>
      saveCustomInkKit({
        id: 'bad-hex',
        name: 'Bad Hex',
        inkHex: 'blue',
        accentHex: '#e6482e',
        paperHex: '#f4eee1',
        paperGrain: 20,
        strength: 80,
      })
    ).toThrow(/hex/i);

    window.localStorage.setItem(INK_KIT_STORAGE_KEY, '{corrupted json');
    expect(loadInkKits()).toHaveLength(6);

    window.localStorage.setItem(
      INK_KIT_STORAGE_KEY,
      JSON.stringify([
        { id: 'invalid', name: 'Bad', inkHex: '#zzz', accentHex: '#111111', paperHex: '#ffffff' },
        {
          id: 'tokyo-risograph',
          name: 'Spoofed BuiltIn',
          inkHex: '#000000',
          accentHex: '#111111',
          paperHex: '#ffffff',
        },
        {
          id: 'valid-one',
          name: 'Valid One',
          inkHex: '#112233',
          accentHex: '#cc4422',
          paperHex: '#f5f0e6',
          paperGrain: 40,
          strength: 75,
        },
      ])
    );
    const recovered = loadInkKits();
    expect(recovered).toHaveLength(7);
    expect(recovered.find(k => k.id === 'valid-one')?.name).toBe('Valid One');
    expect(recovered.find(k => k.id === 'tokyo-risograph')?.inkHex).toBe('#0b2c68');
  });

  it('caps saved custom kits at MAX_CUSTOM_INK_KITS and ignores QuotaExceededError', () => {
    for (let i = 0; i < MAX_CUSTOM_INK_KITS + 5; i++) {
      saveCustomInkKit({
        id: `cap-${i}`,
        name: `Kit ${i}`,
        inkHex: '#142850',
        accentHex: '#e6482e',
        paperHex: '#f4eee1',
        paperGrain: 30,
        strength: 80,
      });
    }
    expect(loadInkKits()).toHaveLength(STARTER_INK_KITS.length + MAX_CUSTOM_INK_KITS);

    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });
    expect(() =>
      saveCustomInkKit({
        id: 'quota-test',
        name: 'Quota Safe',
        inkHex: '#142850',
        accentHex: '#e6482e',
        paperHex: '#f4eee1',
        paperGrain: 30,
        strength: 80,
      })
    ).not.toThrow();
    spy.mockRestore();
  });

  it('applies Kubelka-Munk ink simulation distinctly on light & dark papers with alpha preserved', () => {
    const src = makeTestGradientPixels(16, 12);
    const tokyo = STARTER_INK_KITS.find(k => k.name === 'Tokyo Risograph')!;
    const obsidian = STARTER_INK_KITS.find(k => k.name === 'Obsidian Gold')!;

    const lightOut = applyInkKitToPixels(src, tokyo);
    const darkOut = applyInkKitToPixels(src, obsidian);

    expect(lightOut.width).toBe(16);
    expect(lightOut.height).toBe(12);
    expect(darkOut.width).toBe(16);
    expect(darkOut.height).toBe(12);

    let lightDarkDiff = 0;
    for (let i = 0; i < src.data.length; i += 4) {
      // Exact alpha preservation
      expect(lightOut.data[i + 3]).toBe(src.data[i + 3]);
      expect(darkOut.data[i + 3]).toBe(src.data[i + 3]);
      // Bounded RGBA bytes
      for (let c = 0; c < 3; c++) {
        expect(lightOut.data[i + c]).toBeGreaterThanOrEqual(0);
        expect(lightOut.data[i + c]).toBeLessThanOrEqual(255);
        expect(darkOut.data[i + c]).toBeGreaterThanOrEqual(0);
        expect(darkOut.data[i + c]).toBeLessThanOrEqual(255);
      }
      lightDarkDiff +=
        Math.abs(lightOut.data[i] - darkOut.data[i]) +
        Math.abs(lightOut.data[i + 1] - darkOut.data[i + 1]) +
        Math.abs(lightOut.data[i + 2] - darkOut.data[i + 2]);
    }
    expect(lightDarkDiff).toBeGreaterThan(1000);

    // Light paper shadow (x=0) should be darker than highlight (x=15)
    const shadowL = lightOut.data[0] + lightOut.data[1] + lightOut.data[2];
    const highL = lightOut.data[15 * 4] + lightOut.data[15 * 4 + 1] + lightOut.data[15 * 4 + 2];
    expect(highL).toBeGreaterThan(shadowL);

    // Dark paper (Obsidian Gold) should keep shadow dark and illuminate highlight warmly
    const dShadowL = darkOut.data[0] + darkOut.data[1] + darkOut.data[2];
    const dHighL = darkOut.data[15 * 4] + darkOut.data[15 * 4 + 1] + darkOut.data[15 * 4 + 2];
    expect(dHighL).toBeGreaterThan(dShadowL);
  });

  it('fast-skips RGB pigment work for fully transparent (alpha === 0) pixels', () => {
    const src = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([220, 40, 20, 0, 180, 180, 180, 255]),
    };
    const out = applyInkKitToPixels(src, STARTER_INK_KITS[0]);
    expect(Array.from(out.data.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(out.data[7]).toBe(255);
  });

  it('handles 0x0 images safely without throwing', () => {
    const empty = { width: 0, height: 0, data: new Uint8ClampedArray(0) };
    const result = applyInkKitToPixels(empty, STARTER_INK_KITS[0]);
    expect(result.width).toBe(0);
    expect(result.height).toBe(0);
    expect(result.data.length).toBe(0);
  });

  it('builds parseRecipe()-valid Studio recipes for every starter kit', () => {
    for (const kit of STARTER_INK_KITS) {
      const recipe = buildInkKitRecipe(kit);
      const reparsed = parseRecipe(recipe);
      expect(reparsed.version).toBe(1);
      expect(reparsed.layers.length).toBeGreaterThanOrEqual(2);
      expect(reparsed.layers[0].effectId).toBe('gradientMap');
      expect(reparsed.layers[1].effectId).toBe('splitTone');
    }
  });
});

describe('renderMockupScene', () => {
  const scenes: MockupScene[] = ['framed-print', 'riso-wall', 'zine-spread', 'vinyl-sleeve'];
  const backdrops: MockupBackdrop[] = ['plaster', 'oak', 'charcoal', 'concrete'];

  it('renders all 4 scenes across all 4 backdrops cleanly with zero exceptions', () => {
    const artCanvas = document.createElement('canvas');
    artCanvas.width = 400;
    artCanvas.height = 300;

    for (const scene of scenes) {
      for (const backdrop of backdrops) {
        const ctx = makeMockContext(1100, 780);
        expect(() =>
          renderMockupScene(ctx, artCanvas, {
            scene,
            backdrop,
            title: 'Evening Study No. 4',
            subtitle: 'Edition Test',
            kit: STARTER_INK_KITS[0],
            applyKitToArt: false,
            width: 1100,
            height: 780,
          })
        ).not.toThrow();
        expect(ctx.fillRect).toHaveBeenCalled();
        expect(ctx.drawImage).toHaveBeenCalled();
      }
    }
  });

  it('handles null kit and 2400px export dimensions cleanly', () => {
    const artCanvas = document.createElement('canvas');
    artCanvas.width = 800;
    artCanvas.height = 600;
    const ctx = makeMockContext(EXPORT_MOCKUP_WIDTH, EXPORT_MOCKUP_HEIGHT);

    expect(() =>
      renderMockupScene(ctx, artCanvas, {
        scene: 'vinyl-sleeve',
        backdrop: 'charcoal',
        title: 'Midnight Press',
        subtitle: '',
        kit: null,
        applyKitToArt: true,
        width: EXPORT_MOCKUP_WIDTH,
        height: EXPORT_MOCKUP_HEIGHT,
      })
    ).not.toThrow();
    expect(ctx.canvas.width).toBe(EXPORT_MOCKUP_WIDTH);
    expect(ctx.canvas.height).toBe(EXPORT_MOCKUP_HEIGHT);
  });

  it('exercises applyKitToArt on light & dark kits, portrait vs landscape ratios, and fiber tile cache', () => {
    const getCtxSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement) {
        const mock = makeMockContext(this.width || 160, this.height || 160);
        (mock.createPattern as jest.Mock).mockReturnValue({} as CanvasPattern);
        return mock;
      });

    try {
      const portraitArt = document.createElement('canvas');
      portraitArt.width = 240;
      portraitArt.height = 480;
      const landscapeArt = document.createElement('canvas');
      landscapeArt.width = 480;
      landscapeArt.height = 240;

      const tokyo = STARTER_INK_KITS.find(k => k.name === 'Tokyo Risograph')!;
      const obsidian = STARTER_INK_KITS.find(k => k.name === 'Obsidian Gold')!;

      // Light & dark paper kits across all 4 scenes with applyKitToArt: true
      for (const kit of [tokyo, obsidian]) {
        for (const scene of scenes) {
          const ctx = makeMockContext(1100, 780);
          (ctx.createPattern as jest.Mock).mockReturnValue({} as CanvasPattern);
          renderMockupScene(ctx, scene === 'riso-wall' ? portraitArt : landscapeArt, {
            scene,
            backdrop: kit === obsidian ? 'charcoal' : 'plaster',
            title: kit === obsidian ? 'Obsidian Study' : 'Risograph Edition',
            subtitle: '',
            kit,
            applyKitToArt: true,
            width: 1100,
            height: 780,
          });
          expect(ctx.drawImage).toHaveBeenCalled();
        }
      }

      // Sweep fiber grains to hit cache hits & LRU eviction beyond 8 entries
      for (let g = 0; g <= 100; g += 10) {
        const ctx = makeMockContext(600, 420);
        (ctx.createPattern as jest.Mock).mockReturnValue({} as CanvasPattern);
        renderMockupScene(ctx, portraitArt, {
          scene: 'riso-wall',
          backdrop: g % 20 === 0 ? 'oak' : 'concrete',
          title: 'Very Long Archival Exhibition Monograph Title For Wrapping Check',
          subtitle: 'Sub',
          kit: { ...tokyo, paperGrain: g },
          applyKitToArt: false,
          width: 600,
          height: 420,
        });
      }

      // Very long zine title exercises fallback multi-line word truncation branch
      const zineCtx = makeMockContext(1100, 780);
      (zineCtx.measureText as jest.Mock).mockImplementation((text: string) => ({
        width: text.length * 28,
      }));
      renderMockupScene(zineCtx, portraitArt, {
        scene: 'zine-spread',
        backdrop: 'oak',
        title: 'Supercalifragilistic Exhibition Monograph Number Forty Two',
        subtitle: '',
        kit: obsidian,
        applyKitToArt: false,
        width: 1100,
        height: 780,
      });
      expect(zineCtx.fillText).toHaveBeenCalled();
    } finally {
      getCtxSpy.mockRestore();
    }
  });

  it('wraps multi-word zine titles cleanly without ellipsis truncation', () => {
    const artCanvas = document.createElement('canvas');
    artCanvas.width = 600;
    artCanvas.height = 800;
    const ctx = makeMockContext(1100, 780);
    // Simulate realistic glyph width slightly wider than colW at max font size
    (ctx.measureText as jest.Mock).mockImplementation((text: string) => ({
      width: text.length * 16,
    }));

    renderMockupScene(ctx, artCanvas, {
      scene: 'zine-spread',
      backdrop: 'oak',
      title: 'IMHAX ISSUE 03',
      subtitle: 'Autumn Edition',
      kit: STARTER_INK_KITS[0],
      applyKitToArt: false,
      width: 1100,
      height: 780,
    });

    const drawnTexts = (ctx.fillText as jest.Mock).mock.calls.map(call => String(call[0]));
    expect(drawnTexts.some(t => t.includes('…'))).toBe(false);
    expect(drawnTexts.join(' ')).toContain('IMHAX');
    expect(drawnTexts.join(' ')).toContain('ISSUE');
    expect(drawnTexts.join(' ')).toContain('03');
  });
});

describe('MockupStageModal', () => {
  let getContextSpy: jest.SpyInstance;

  beforeEach(() => {
    window.localStorage.clear();
    getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement) {
        return makeMockContext(this.width || 1100, this.height || 780);
      });
  });

  afterEach(() => {
    getContextSpy.mockRestore();
  });

  it('opens with accessible dialog attributes, switches scenes, saves custom kit, applies recipe, and closes on Escape', async () => {
    const artCanvas = document.createElement('canvas');
    artCanvas.width = 640;
    artCanvas.height = 480;
    const onApplyRecipe = jest.fn();
    const onClose = jest.fn();

    render(
      React.createElement(MockupStageModal, {
        open: true,
        artCanvas,
        recipeName: 'Blue Hour',
        onApplyRecipe,
        onClose,
      })
    );

    const dialog = screen.getByRole('dialog', { name: 'Ink Kit and Mockup Stage' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('Print Title')).toHaveValue('Blue Hour');

    // Switch scene tab
    const vinylTab = screen.getByRole('tab', { name: 'Vinyl Sleeve' });
    fireEvent.click(vinylTab);
    expect(vinylTab).toHaveAttribute('aria-selected', 'true');

    // Switch backdrop pill
    const charcoalPill = screen.getByRole('button', { name: 'Charcoal' });
    fireEvent.click(charcoalPill);
    expect(charcoalPill).toHaveAttribute('aria-pressed', 'true');

    // Save a custom ink kit
    fireEvent.change(screen.getByLabelText('Ink hex value'), { target: { value: '#12264a' } });
    fireEvent.change(screen.getByLabelText('Custom kit name'), {
      target: { value: 'Harbor Cobalt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Harbor Cobalt' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    });
    expect(loadInkKits().some(k => k.name === 'Harbor Cobalt')).toBe(true);

    // Apply kit tone recipe to Studio
    fireEvent.click(screen.getByRole('button', { name: 'Apply Kit Tone to Studio' }));
    expect(onApplyRecipe).toHaveBeenCalledTimes(1);
    const [appliedRecipe, appliedName] = onApplyRecipe.mock.calls[0];
    expect(appliedName).toBe('Harbor Cobalt');
    expect(() => parseRecipe(appliedRecipe)).not.toThrow();

    // Delete saved custom kit
    fireEvent.click(screen.getByRole('button', { name: 'Delete Harbor Cobalt' }));
    expect(loadInkKits().some(k => k.name === 'Harbor Cobalt')).toBe(false);

    // Close on Escape dispatched at window capture phase (even outside dialog focus)
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('treats a 0x0 artCanvas as unavailable and disables mockup export', () => {
    const emptyCanvas = document.createElement('canvas');
    emptyCanvas.width = 0;
    emptyCanvas.height = 0;

    render(
      React.createElement(MockupStageModal, {
        open: true,
        artCanvas: emptyCanvas,
        recipeName: 'Empty',
        onApplyRecipe: jest.fn(),
        onClose: jest.fn(),
      })
    );

    expect(screen.getByText(/Load an artwork in Studio/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export 2400px Mockup (.png)' })).toBeDisabled();
  });

  it('exercises all scenes, backdrops, palette controls, hex validation, export paths, focus trap, and backdrop close', async () => {
    jest.useFakeTimers();
    const createObjectUrl = jest.fn(() => 'blob:mock-mockup-url');
    const revokeObjectUrl = jest.fn();
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });

    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const toBlobMock = jest.fn(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(new Blob(['png-bytes'], { type: 'image/png' }));
    });
    const toDataUrlMock = jest.fn(() => 'data:image/png;base64,AAAA');
    HTMLCanvasElement.prototype.toBlob = toBlobMock;
    HTMLCanvasElement.prototype.toDataURL = toDataUrlMock;
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const artCanvas = document.createElement('canvas');
      artCanvas.width = 64;
      artCanvas.height = 48;
      const onApplyRecipe = jest.fn();
      const onClose = jest.fn();

      const { container } = render(
        React.createElement(MockupStageModal, {
          open: true,
          artCanvas,
          recipeName: 'Evening Press',
          onApplyRecipe,
          onClose,
        })
      );

      // Flush focus timer
      jest.runOnlyPendingTimers();

      // Switch through all 4 scene tabs
      for (const label of ['Framed Print', 'Wall Poster', 'Zine Spread', 'Vinyl Sleeve']) {
        const tab = screen.getByRole('tab', { name: label });
        fireEvent.click(tab);
        expect(tab).toHaveAttribute('aria-selected', 'true');
      }

      // Switch through all 4 backdrop pills
      for (const label of ['Plaster', 'Warm Oak', 'Charcoal', 'Concrete']) {
        const pill = screen.getByRole('button', { name: label });
        fireEvent.click(pill);
        expect(pill).toHaveAttribute('aria-pressed', 'true');
      }

      // Switch starter kit card
      fireEvent.click(screen.getByRole('button', { name: 'Obsidian Gold' }));

      // Color picker inputs + hex text validation (invalid then valid)
      fireEvent.change(screen.getByLabelText('Ink hex value'), { target: { value: 'invalid' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByRole('alert')).toHaveTextContent(/valid 6-digit hex/i);

      fireEvent.change(screen.getByLabelText('Ink'), { target: { value: '#10244a' } });
      fireEvent.change(screen.getByLabelText('Accent'), { target: { value: '#e6482e' } });
      fireEvent.change(screen.getByLabelText('Paper'), { target: { value: '#f4eee1' } });
      fireEvent.change(screen.getByLabelText('Ink hex value'), { target: { value: '#112233' } });
      fireEvent.change(screen.getByLabelText('Accent hex value'), { target: { value: '#cc4422' } });
      fireEvent.change(screen.getByLabelText('Paper hex value'), { target: { value: '#f6f1e4' } });

      // Adjust Paper Tooth slider & toggle Apply Kit Over Print
      const tooth = screen.getByLabelText('Paper Tooth');
      fireEvent.change(tooth, { target: { value: '68' } });
      expect(screen.getByText('68%')).toBeInTheDocument();

      const applyToggle = screen.getByLabelText('Apply Kit Over Print');
      fireEvent.click(applyToggle);
      expect(applyToggle).toBeChecked();

      // Edit Print Title & Subtitle
      fireEvent.change(screen.getByLabelText('Print Title'), { target: { value: 'Night Print' } });
      fireEvent.change(screen.getByLabelText('Subtitle'), { target: { value: 'Edition 02' } });

      // Save custom kit with empty name fallback & delete it
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByText(/Saved "Obsidian Gold Custom"\./)).toBeInTheDocument();
      const customDelete = screen.getByRole('button', { name: /Delete .* Custom/i });
      fireEvent.click(customDelete);
      expect(screen.getByText(/Removed custom kit\./)).toBeInTheDocument();

      // Export 2400px Mockup via toBlob + ObjectURL
      const exportBtn = screen.getByRole('button', { name: 'Export 2400px Mockup (.png)' });
      fireEvent.click(exportBtn);
      expect(toBlobMock).toHaveBeenCalledTimes(1);
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/night-print-vinyl-sleeve-2400px\.png/i)).toBeInTheDocument();
      jest.runOnlyPendingTimers();
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mock-mockup-url');

      // Export fallback when toBlob returns null -> uses toDataURL
      toBlobMock.mockImplementationOnce(function (this: HTMLCanvasElement, cb: BlobCallback) {
        cb(null);
      });
      fireEvent.click(exportBtn);
      expect(toDataUrlMock).toHaveBeenCalledTimes(1);

      // Export fallback when toBlob is absent
      Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
        configurable: true,
        value: undefined,
      });
      fireEvent.click(exportBtn);
      expect(toDataUrlMock).toHaveBeenCalledTimes(2);
      Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
        configurable: true,
        value: toBlobMock,
      });

      // Export error path when getContext returns null
      getContextSpy.mockReturnValueOnce(null);
      fireEvent.click(exportBtn);
      expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/i);

      // Keyboard focus trap (Tab & Shift+Tab) + non-input keydown stopPropagation
      const dialog = screen.getByRole('dialog', { name: 'Ink Kit and Mockup Stage' });
      const closeBtn = screen.getByRole('button', { name: 'Close mockup stage' });
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
      );
      const originalOffsetParent = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        'offsetParent'
      );
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
        configurable: true,
        get() {
          return this.parentElement;
        },
      });
      try {
        closeBtn.focus();
        fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(focusable[focusable.length - 1]);

        focusable[focusable.length - 1].focus();
        fireEvent.keyDown(window, { key: 'Tab' });
        expect(document.activeElement).toBe(focusable[0]);
      } finally {
        if (originalOffsetParent) {
          Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
        }
      }

      const stopSpy = jest.fn();
      window.addEventListener('keydown', stopSpy);
      fireEvent.keyDown(closeBtn, { key: 's' });
      window.removeEventListener('keydown', stopSpy);
      expect(stopSpy).not.toHaveBeenCalled();

      // Backdrop click closes modal
      const backdrop = container.querySelector('.mk-backdrop')!;
      fireEvent.mouseDown(backdrop);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Clicking inside dialog does NOT trigger backdrop close
      fireEvent.mouseDown(dialog);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: origCreateObjectUrl,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: origRevokeObjectUrl,
      });
      jest.useRealTimers();
    }
  });

  it('returns null when closed', () => {
    const { container } = render(
      React.createElement(MockupStageModal, {
        open: false,
        artCanvas: null,
        recipeName: 'Test',
        onApplyRecipe: jest.fn(),
        onClose: jest.fn(),
      })
    );
    expect(container.firstChild).toBeNull();
  });
});

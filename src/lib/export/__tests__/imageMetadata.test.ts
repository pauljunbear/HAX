import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createCanvas } from 'canvas';
import { strFromU8, unzipSync } from 'fflate';
import { MockupStageModal } from '@/components/studio/MockupStageModal';
import {
  buildPngPhysChunk,
  crc32,
  detectDisplayP3Support,
  injectPngDpi,
  injectPngDpiBlob,
  readPngDpi,
  supportsWebpEncoding,
} from '../imageMetadata';
import { buildInkPlatesZip } from '../plateExport';

function makeRealPngBytes(width = 8, height = 6): Uint8Array {
  const c = createCanvas(width, height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#224488';
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(c.toBuffer('image/png'));
}

function listPngChunkTypes(bytes: Uint8Array): string[] {
  const types: string[] = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0;
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    types.push(type);
    offset += 12 + len;
    if (type === 'IEND') break;
  }
  return types;
}

function makeBlobWithArrayBuffer(bytes: Uint8Array, type = 'image/png'): Blob {
  const blob = new Blob([bytes.slice()], { type });
  Object.defineProperty(blob, 'arrayBuffer', {
    configurable: true,
    value: async () => bytes.slice().buffer,
  });
  return blob;
}

describe('PNG 300-DPI pHYs metadata injector & parser (imageMetadata)', () => {
  test('computes exact IEEE 802.3 CRC32 and RFC-2083 300-DPI pHYs chunk bytes (11811 px/m, unit=1)', () => {
    // Standard IEEE 802.3 CRC32 check value for ASCII "123456789" is 0xcbf43926
    const checkInput = Uint8Array.from('123456789', ch => ch.charCodeAt(0));
    expect(crc32(checkInput)).toBe(0xcbf43926);

    const chunk = buildPngPhysChunk(300);
    expect(chunk.length).toBe(21); // 4 len + 4 type + 9 data + 4 crc
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    expect(view.getUint32(0, false)).toBe(9);
    expect(String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7])).toBe('pHYs');
    expect(view.getUint32(8, false)).toBe(11811); // round(300 / 0.0254)
    expect(view.getUint32(12, false)).toBe(11811);
    expect(chunk[16]).toBe(1); // meter
    expect(view.getUint32(17, false)).toBe(crc32(chunk, 4, 17));
  });

  test('round-trips real PNG bytes through injectPngDpi -> readPngDpi === 300 without corrupting IDAT/IEND', () => {
    const rawPng = makeRealPngBytes(12, 10);
    const tagged = injectPngDpi(rawPng, 300);

    expect(readPngDpi(tagged)).toBe(300);
    const types = listPngChunkTypes(tagged);
    expect(types[0]).toBe('IHDR');
    expect(types[1]).toBe('pHYs');
    expect(types.filter(t => t === 'pHYs')).toHaveLength(1);
    expect(types).toContain('IDAT');
    expect(types[types.length - 1]).toBe('IEND');

    // Verify every non-pHYs chunk (IHDR, IDAT, IEND) is preserved byte-for-byte
    const rawIdatIdx = rawPng.findIndex(
      (_v, i) =>
        rawPng[i] === 0x49 &&
        rawPng[i + 1] === 0x44 &&
        rawPng[i + 2] === 0x41 &&
        rawPng[i + 3] === 0x54
    );
    const taggedIdatIdx = tagged.findIndex(
      (_v, i) =>
        tagged[i] === 0x49 &&
        tagged[i + 1] === 0x44 &&
        tagged[i + 2] === 0x41 &&
        tagged[i + 3] === 0x54
    );
    expect(rawIdatIdx).toBeGreaterThan(8);
    expect(taggedIdatIdx).toBeGreaterThan(rawIdatIdx);
    expect(Array.from(tagged.subarray(taggedIdatIdx - 4))).toEqual(
      Array.from(rawPng.subarray(rawIdatIdx - 4))
    );
  });

  test('replaces an existing pHYs chunk cleanly without duplicating chunks or corrupting image data', () => {
    const rawPng = makeRealPngBytes(8, 8);
    const dpi72 = injectPngDpi(rawPng, 72);
    expect(readPngDpi(dpi72)).toBe(72);

    const dpi300 = injectPngDpi(dpi72, 300);
    expect(readPngDpi(dpi300)).toBe(300);
    expect(dpi300.length).toBe(dpi72.length);
    const types = listPngChunkTypes(dpi300);
    expect(types.filter(t => t === 'pHYs')).toHaveLength(1);
    expect(types[types.length - 1]).toBe('IEND');
  });

  test('rejects corrupted CRC32, non-meter unit, truncated PNGs, and handles non-PNG buffers safely', () => {
    const notPng = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(injectPngDpi(notPng, 300)).toBe(notPng);
    expect(readPngDpi(notPng)).toBeNull();

    const rawPng = makeRealPngBytes(4, 4);
    expect(readPngDpi(rawPng)).toBeNull();
    expect(injectPngDpi(rawPng, 0)).toBe(rawPng);
    expect(injectPngDpi(rawPng, Number.NaN)).toBe(rawPng);

    // Truncated PNG returns untouched
    const truncated = rawPng.slice(0, 20);
    expect(injectPngDpi(truncated, 300)).toBe(truncated);
    expect(readPngDpi(truncated)).toBeNull();

    // Corrupted CRC32 inside pHYs fails readPngDpi
    const tagged = injectPngDpi(rawPng, 300);
    const badCrc = new Uint8Array(tagged);
    // IHDR is 8..33, pHYs starts at 33, CRC is at 33+17..33+21
    badCrc[33 + 20] ^= 0xff;
    expect(readPngDpi(badCrc)).toBeNull();

    // Non-meter unit (unit = 0) with valid CRC returns null
    const badUnit = new Uint8Array(tagged);
    badUnit[33 + 16] = 0;
    const fixedCrc = crc32(badUnit, 33 + 4, 33 + 17);
    new DataView(badUnit.buffer).setUint32(33 + 17, fixedCrc, false);
    expect(readPngDpi(badUnit)).toBeNull();

    // Preserves trailing bytes after IEND cleanly
    const withTrailing = new Uint8Array(rawPng.length + 4);
    withTrailing.set(rawPng, 0);
    withTrailing.set([0xde, 0xad, 0xbe, 0xef], rawPng.length);
    const taggedTrailing = injectPngDpi(withTrailing, 300);
    expect(readPngDpi(taggedTrailing)).toBe(300);
    expect(Array.from(taggedTrailing.subarray(taggedTrailing.length - 4))).toEqual([
      0xde, 0xad, 0xbe, 0xef,
    ]);
  });

  test('injectPngDpiBlob injects 300-DPI pHYs on Blob with arrayBuffer and falls back cleanly otherwise', async () => {
    const rawPng = makeRealPngBytes(6, 6);
    const blob = makeBlobWithArrayBuffer(rawPng);
    const taggedBlob = await injectPngDpiBlob(blob, 300);

    expect(taggedBlob).not.toBe(blob);
    expect(taggedBlob.type).toBe('image/png');
    expect(taggedBlob.size).toBe(rawPng.length + 21);

    // Non-PNG blob returns original instance unchanged
    const nonPngBlob = makeBlobWithArrayBuffer(new Uint8Array([1, 2, 3, 4]), 'image/jpeg');
    expect(await injectPngDpiBlob(nonPngBlob, 300)).toBe(nonPngBlob);

    // jsdom Blob without arrayBuffer returns original instance safely
    const bareBlob = new Blob(['plain'], { type: 'image/png' });
    expect(await injectPngDpiBlob(bareBlob, 300)).toBe(bareBlob);
  });

  test('buildInkPlatesZip embeds 300-DPI pHYs into every real PNG drum and manifest', async () => {
    const sample = {
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4).fill(180),
    };
    const zipBytes = await buildInkPlatesZip(
      sample,
      [{ effectId: 'risoPrint', settings: { palette: 0 } }],
      plate => makeRealPngBytes(plate.width, plate.height)
    );
    expect(zipBytes).not.toBeNull();
    const files = unzipSync(zipBytes!);
    const pngNames = Object.keys(files).filter(k => k.endsWith('.png'));
    expect(pngNames.length).toBeGreaterThanOrEqual(2);
    for (const name of pngNames) {
      expect(readPngDpi(files[name])).toBe(300);
    }
    const manifest = JSON.parse(strFromU8(files['print-manifest.json']));
    expect(manifest.dpi).toBe(300);
  });

  test('MockupStageModal embeds 300-DPI pHYs metadata into exported PNG blobs when arrayBuffer is available', async () => {
    const rawPng = makeRealPngBytes(8, 8);
    const createdBlobs: Blob[] = [];
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: jest.fn((b: Blob) => {
        createdBlobs.push(b);
        return 'blob:mockup-300dpi';
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: jest.fn(),
    });
    HTMLCanvasElement.prototype.getContext = jest.fn(() => {
      const c = createCanvas(64, 64);
      return c.getContext('2d');
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = jest.fn(function (
      this: HTMLCanvasElement,
      cb: BlobCallback
    ) {
      cb(makeBlobWithArrayBuffer(rawPng, 'image/png'));
    });

    try {
      const artCanvas = createCanvas(32, 32) as unknown as HTMLCanvasElement;
      render(
        React.createElement(MockupStageModal, {
          open: true,
          artCanvas,
          recipeName: 'DPI Test',
          onApplyRecipe: jest.fn(),
          onClose: jest.fn(),
        })
      );

      fireEvent.click(screen.getByRole('button', { name: 'Export 2400px Mockup (.png)' }));
      await waitFor(() => {
        expect(createdBlobs).toHaveLength(1);
      });
      expect(createdBlobs[0].size).toBe(rawPng.length + 21);
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      clickSpy.mockRestore();
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: origCreateObjectUrl,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: origRevokeObjectUrl,
      });
    }
  });
});

describe('Display-P3 and WebP capability helpers', () => {
  test('detectDisplayP3Support checks matchMedia and canvas colorSpace safely', () => {
    const origMatchMedia = window.matchMedia;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    try {
      window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as typeof window.matchMedia;
      expect(detectDisplayP3Support()).toBe(false);

      window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as typeof window.matchMedia;
      HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
        getContextAttributes: () => ({ colorSpace: 'display-p3' }),
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      expect(detectDisplayP3Support()).toBe(true);

      HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
        getContextAttributes: () => ({ colorSpace: 'srgb' }),
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      expect(detectDisplayP3Support()).toBe(false);
    } finally {
      window.matchMedia = origMatchMedia;
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  test('supportsWebpEncoding detects WebP data URL prefix safely', () => {
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    try {
      HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/webp;base64,UklGR');
      expect(supportsWebpEncoding()).toBe(true);

      HTMLCanvasElement.prototype.toDataURL = jest.fn(() => 'data:image/png;base64,iVBOR');
      expect(supportsWebpEncoding()).toBe(false);

      HTMLCanvasElement.prototype.toDataURL = jest.fn(() => {
        throw new Error('blocked');
      });
      expect(supportsWebpEncoding()).toBe(false);
    } finally {
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });
});

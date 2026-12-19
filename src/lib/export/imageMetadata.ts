const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const METERS_PER_INCH = 0.0254;
const PHYS_UNIT_METER = 1;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length + 12) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeUint32BE(out: Uint8Array, offset: number, value: number): void {
  const v = value >>> 0;
  out[offset] = (v >>> 24) & 0xff;
  out[offset + 1] = (v >>> 16) & 0xff;
  out[offset + 2] = (v >>> 8) & 0xff;
  out[offset + 3] = v & 0xff;
}

function chunkTypeAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

export function buildPngPhysChunk(dpi = 300): Uint8Array {
  const pixelsPerMeter = Math.max(1, Math.round(dpi / METERS_PER_INCH));
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  writeUint32BE(chunk, 0, 9);
  chunk[4] = 0x70; // 'p'
  chunk[5] = 0x48; // 'H'
  chunk[6] = 0x59; // 'Y'
  chunk[7] = 0x73; // 's'
  writeUint32BE(chunk, 8, pixelsPerMeter);
  writeUint32BE(chunk, 12, pixelsPerMeter);
  chunk[16] = PHYS_UNIT_METER;
  writeUint32BE(chunk, 17, crc32(chunk, 4, 17));
  return chunk;
}

/**
 * Inject (or replace) an RFC-2083 PNG `pHYs` chunk immediately after `IHDR`
 * with exact IEEE 802.3 CRC32. Non-PNG or malformed buffers are returned safely unchanged.
 */
export function injectPngDpi(bytes: Uint8Array, dpi = 300): Uint8Array {
  if (!Number.isFinite(dpi) || dpi <= 0) return bytes;
  if (!hasPngSignature(bytes)) return bytes;

  const chunks: Array<{ start: number; end: number; type: string }> = [];
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const len = readUint32BE(bytes, offset);
    const total = 12 + len;
    if (offset + total > bytes.length) return bytes;
    const type = chunkTypeAt(bytes, offset + 4);
    chunks.push({ start: offset, end: offset + total, type });
    offset += total;
    if (type === 'IEND') break;
  }

  if (chunks.length === 0 || chunks[0].type !== 'IHDR') return bytes;

  const physChunk = buildPngPhysChunk(dpi);
  let outputLength = PNG_SIGNATURE.length + physChunk.length;
  for (const chunk of chunks) {
    if (chunk.type === 'pHYs') continue;
    outputLength += chunk.end - chunk.start;
  }
  const trailingStart = offset;
  const trailingLen = bytes.length - trailingStart;
  outputLength += trailingLen;

  const out = new Uint8Array(outputLength);
  let cursor = 0;
  out.set(PNG_SIGNATURE, cursor);
  cursor += PNG_SIGNATURE.length;

  const ihdr = chunks[0];
  out.set(bytes.subarray(ihdr.start, ihdr.end), cursor);
  cursor += ihdr.end - ihdr.start;

  out.set(physChunk, cursor);
  cursor += physChunk.length;

  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.type === 'pHYs') continue;
    out.set(bytes.subarray(chunk.start, chunk.end), cursor);
    cursor += chunk.end - chunk.start;
  }

  if (trailingLen > 0) {
    out.set(bytes.subarray(trailingStart), cursor);
  }

  return out;
}

/**
 * Inject a 300-DPI (or custom DPI) `pHYs` chunk into a PNG `Blob`.
 * Falls back cleanly to the original `Blob` when `arrayBuffer()` is unavailable or non-PNG.
 */
export async function injectPngDpiBlob(blob: Blob, dpi = 300): Promise<Blob> {
  if (!blob || typeof blob.arrayBuffer !== 'function') return blob;
  const buf = await blob.arrayBuffer();
  const input = new Uint8Array(buf);
  const tagged = injectPngDpi(input, dpi);
  if (tagged === input) return blob;
  const copy = new Uint8Array(tagged.byteLength);
  copy.set(tagged);
  return new Blob([copy.buffer], { type: blob.type || 'image/png' });
}

/**
 * Parse the horizontal DPI stored in a PNG `pHYs` chunk (unit = meter) after
 * verifying its IEEE 802.3 CRC32. Returns `null` when absent, invalid, or non-PNG.
 */
export function readPngDpi(bytes: Uint8Array): number | null {
  if (!hasPngSignature(bytes)) return null;

  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const len = readUint32BE(bytes, offset);
    const total = 12 + len;
    if (offset + total > bytes.length) return null;
    const type = chunkTypeAt(bytes, offset + 4);
    if (type === 'pHYs') {
      if (len !== 9) return null;
      const expectedCrc = readUint32BE(bytes, offset + 8 + len);
      const actualCrc = crc32(bytes, offset + 4, offset + 8 + len);
      if (expectedCrc !== actualCrc) return null;
      const unit = bytes[offset + 16];
      if (unit !== PHYS_UNIT_METER) return null;
      const pixelsPerMeterX = readUint32BE(bytes, offset + 8);
      if (pixelsPerMeterX === 0) return null;
      return Math.round(pixelsPerMeterX * METERS_PER_INCH);
    }
    offset += total;
    if (type === 'IEND') break;
  }

  return null;
}

/**
 * Safe runtime check for Display-P3 wide-gamut canvas/display support.
 */
export function detectDisplayP3Support(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    if (!window.matchMedia('(color-gamut: p3)').matches) {
      return false;
    }
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext?.('2d', { colorSpace: 'display-p3' }) as
        | (CanvasRenderingContext2D & { getContextAttributes?: () => { colorSpace?: string } })
        | null;
      if (ctx && typeof ctx.getContextAttributes === 'function') {
        return ctx.getContextAttributes()?.colorSpace === 'display-p3';
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Safe runtime check for browser Canvas WebP encoding support.
 */
export function supportsWebpEncoding(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    if (typeof canvas.toDataURL !== 'function') return false;
    return canvas.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
}

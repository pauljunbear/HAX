import { blurPlane } from './performance/OptimizedBlur';
import { unzlibSync } from 'fflate';

export const MAX_SUBJECT_EDGE = 768;
export const MAX_SUBJECT_DATA = 24576;
export const MAX_FEATHER = 16;

// A resolved shape travels with its recipe. Subject recognition runs only on request.
export interface Subject {
  label: string;
  width: number;
  height: number;
  alpha: string;
  feather?: number;
}

function decode({ width, height, alpha }: Subject) {
  const size = width * height;
  try {
    const compressed = Uint8Array.from(atob(alpha), c => c.charCodeAt(0));
    const bytes = unzlibSync(compressed, { out: new Uint8Array(size + 1) });
    if (bytes.length !== size) throw new Error();
    // fflate skips the Adler-32 trailer. A damaged file must not silently change the selection.
    let a = 1,
      b = 0;
    for (const byte of bytes) {
      a = (a + byte) % 65521;
      b = (b + a) % 65521;
    }
    if (new DataView(compressed.buffer).getUint32(compressed.length - 4) !== b * 65536 + a)
      throw new Error();
    return bytes;
  } catch {
    throw new Error('Invalid subject pixels.');
  }
}

export function parseSubject(input: unknown): Subject {
  if (!input || typeof input !== 'object') throw new Error('Expected a subject selection.');
  const { label, width, height, alpha, feather, ...extra } = input as Record<string, unknown>;
  const validEdge = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_SUBJECT_EDGE;
  if (
    Object.keys(extra).length ||
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 64 ||
    /[\p{C}]/u.test(label) ||
    !validEdge(width) ||
    !validEdge(height) ||
    typeof alpha !== 'string' ||
    alpha.length > MAX_SUBJECT_DATA ||
    (feather !== undefined &&
      (typeof feather !== 'number' ||
        !Number.isInteger(feather) ||
        feather < 0 ||
        feather > MAX_FEATHER))
  )
    throw new Error('Invalid subject selection.');
  const shape = { label, width, height, alpha, ...(feather === undefined ? {} : { feather }) };
  decode(shape);
  return shape;
}

export function subjectCoverage(subject: Subject, width: number, height: number) {
  const decoded = decode(subject);
  const { width: w, height: h, feather } = subject;
  const bytes = feather ? Float32Array.from(decoded) : decoded;
  if (feather && bytes instanceof Float32Array)
    blurPlane(bytes, bytes, new Float32Array(bytes.length), w, h, feather);
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, ((y + 0.5) * h) / height - 0.5);
    const top = Math.floor(sy);
    const row = top * w,
      next = Math.min(top + 1, h - 1) * w,
      fy = sy - top;
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, ((x + 0.5) * w) / width - 0.5);
      const left = Math.floor(sx),
        right = Math.min(left + 1, w - 1),
        fx = sx - left;
      const a = bytes[row + left] * (1 - fx) + bytes[row + right] * fx;
      const b = bytes[next + left] * (1 - fx) + bytes[next + right] * fx;
      out[y * width + x] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

export function unionCoverage(
  colors: Uint8ClampedArray | undefined,
  shape: Uint8ClampedArray | undefined
) {
  if (!shape) return colors;
  if (!colors) return shape;
  for (let i = 0; i < shape.length; i++) colors[i] = Math.max(colors[i], shape[i]);
  return colors;
}

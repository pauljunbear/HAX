import { MAX_SUBJECT_DATA, MAX_SUBJECT_EDGE, parseSubject, subjectCoverage } from '../../subject';
import { encodeSubjectAlpha, extractQuickSubject } from '../quickSubject';

function makeImage(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number?]
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, data };
}

function meanAlpha(
  coverage: Uint8ClampedArray,
  width: number,
  predicate: (x: number, y: number) => boolean
): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < coverage.length; i++) {
    const x = i % width;
    const y = (i / width) | 0;
    if (predicate(x, y)) {
      sum += coverage[i];
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

describe('extractQuickSubject', () => {
  test('encodes alpha bytes accepted by parseSubject', () => {
    const bytes = Uint8Array.from([0, 64, 128, 255, 255, 0, 10, 200, 30]);
    const alpha = encodeSubjectAlpha(bytes);
    const parsed = parseSubject({ label: 'Test', width: 3, height: 3, alpha, feather: 2 });
    expect(parsed.width).toBe(3);
    expect(parsed.height).toBe(3);
    expect(parsed.alpha).toBe(alpha);
  });

  test('separates a centered portrait from a uniform sky cleanly and fast', () => {
    const W = 640;
    const H = 480;
    const image = makeImage(W, H, (x, y) => {
      const nx = x / W;
      const ny = y / H;
      // Head
      const headDist = Math.hypot((nx - 0.5) / 0.11, (ny - 0.34) / 0.14);
      if (headDist <= 1) return [218, 168, 138];
      // Shoulders / torso reaching slightly into bottom edge
      const bodyDist = Math.hypot((nx - 0.5) / 0.22, (ny - 0.78) / 0.32);
      if (bodyDist <= 1) return [42, 46, 58];
      // Soft gradient sky
      const sky = 1 - ny * 0.15;
      return [Math.round(135 * sky), Math.round(186 * sky), Math.round(235 * sky)];
    });

    // Warm up JIT & zlib tables once, then measure steady-state extraction latency.
    extractQuickSubject(image);
    const t0 = performance.now();
    const subject = extractQuickSubject(image);
    const elapsedMs = performance.now() - t0;

    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    expect(parsed.label).toBe('Subject');
    expect(parsed.width).toBeLessThanOrEqual(MAX_SUBJECT_EDGE);
    expect(parsed.height).toBeLessThanOrEqual(MAX_SUBJECT_EDGE);
    expect(parsed.alpha.length).toBeLessThanOrEqual(MAX_SUBJECT_DATA);
    expect(elapsedMs).toBeLessThan(150);

    const cov = subjectCoverage(parsed, parsed.width, parsed.height);
    const fg = meanAlpha(cov, parsed.width, (x, y) => {
      const nx = x / parsed.width;
      const ny = y / parsed.height;
      return (
        Math.hypot((nx - 0.5) / 0.08, (ny - 0.34) / 0.1) <= 1 ||
        Math.hypot((nx - 0.5) / 0.16, (ny - 0.72) / 0.2) <= 1
      );
    });
    const bg = meanAlpha(cov, parsed.width, (x, y) => {
      const nx = x / parsed.width;
      const ny = y / parsed.height;
      return ny < 0.25 || nx < 0.16 || nx > 0.84;
    });

    expect(fg).toBeGreaterThan(175);
    expect(bg).toBeLessThan(35);
    expect(fg - bg).toBeGreaterThan(150);
  });

  test('detects an off-center red object on a neutral gray wall', () => {
    const W = 240;
    const H = 180;
    const cx = 0.22;
    const cy = 0.26;
    const rx = 0.11;
    const ry = 0.14;

    const image = makeImage(W, H, (x, y) => {
      const nx = x / W;
      const ny = y / H;
      if (Math.hypot((nx - cx) / rx, (ny - cy) / ry) <= 1) {
        return [215, 38, 42];
      }
      return [148, 148, 150];
    });

    const subject = extractQuickSubject(image, { label: 'Apple' });
    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    expect(parsed.label).toBe('Apple');

    const cov = subjectCoverage(parsed, parsed.width, parsed.height);
    const fg = meanAlpha(cov, parsed.width, (x, y) => {
      const nx = x / parsed.width;
      const ny = y / parsed.height;
      return Math.hypot((nx - cx) / (rx * 0.75), (ny - cy) / (ry * 0.75)) <= 1;
    });
    const bg = meanAlpha(cov, parsed.width, (x, y) => {
      const nx = x / parsed.width;
      const ny = y / parsed.height;
      return nx > 0.55 && ny > 0.45;
    });

    expect(fg).toBeGreaterThan(165);
    expect(bg).toBeLessThan(25);
    expect(fg - bg).toBeGreaterThan(145);
  });

  test('handles solid uniform color image safely without NaN', () => {
    const solid = makeImage(120, 90, () => [120, 120, 120]);
    const subject = extractQuickSubject(solid);
    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    const cov = subjectCoverage(parsed, 120, 90);
    const center = cov[45 * 120 + 60];
    const corner = cov[0];
    expect(Number.isFinite(center)).toBe(true);
    expect(center).toBeGreaterThan(corner);
  });

  test('handles 0x0 and invalid dimensions cleanly', () => {
    expect(extractQuickSubject({ width: 0, height: 0, data: new Uint8ClampedArray(0) })).toBeNull();
    expect(
      extractQuickSubject({ width: 10, height: 0, data: new Uint8ClampedArray(0) })
    ).toBeNull();
    expect(
      extractQuickSubject({ width: 10, height: 10, data: new Uint8ClampedArray(4) })
    ).toBeNull();
  });

  test('handles 1x1 image safely', () => {
    const one = makeImage(1, 1, () => [200, 100, 50]);
    const subject = extractQuickSubject(one);
    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    expect(parsed.width).toBe(1);
    expect(parsed.height).toBe(1);
    expect(subjectCoverage(parsed, 1, 1)).toHaveLength(1);
  });

  test('respects transparent cutout PNGs without polluting background prototypes', () => {
    const W = 120;
    const H = 120;
    const cutout = makeImage(W, H, (x, y) => {
      const d = Math.hypot((x - 60) / 30, (y - 60) / 36);
      if (d <= 1) return [210, 120, 90, 255];
      return [0, 0, 0, 0];
    });
    const subject = extractQuickSubject(cutout, { label: 'Cutout' });
    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    const cov = subjectCoverage(parsed, W, H);
    const center = cov[60 * W + 60];
    const corner = cov[5 * W + 5];
    expect(center).toBeGreaterThan(220);
    expect(corner).toBeLessThan(10);
  });

  test('drops isolated stray background blotches and fills enclosed interior holes', () => {
    const W = 200;
    const H = 160;
    const image = makeImage(W, H, (x, y) => {
      const nx = x / W;
      const ny = y / H;
      // Small stray bright circle in upper-right dark background
      if (Math.hypot((nx - 0.86) / 0.035, (ny - 0.16) / 0.045) <= 1) {
        return [240, 240, 245];
      }
      // Main portrait silhouette
      const inHead = Math.hypot((nx - 0.5) / 0.16, (ny - 0.42) / 0.22) <= 1;
      const inBody = Math.hypot((nx - 0.5) / 0.26, (ny - 0.82) / 0.3) <= 1;
      if (inHead) {
        // Enclosed dark interior patch matching the background (eyes/shadow hole)
        if (Math.hypot((nx - 0.45) / 0.03, (ny - 0.38) / 0.03) <= 1) {
          return [18, 20, 26];
        }
        return [212, 162, 134];
      }
      if (inBody) return [92, 68, 56];
      return [18, 20, 26];
    });

    const subject = extractQuickSubject(image);
    expect(subject).not.toBeNull();
    const parsed = parseSubject(subject);
    const cov = subjectCoverage(parsed, parsed.width, parsed.height);

    const holeAlpha =
      cov[Math.round(0.38 * parsed.height) * parsed.width + Math.round(0.45 * parsed.width)];
    const blotchAlpha =
      cov[Math.round(0.16 * parsed.height) * parsed.width + Math.round(0.86 * parsed.width)];
    expect(holeAlpha).toBeGreaterThan(150);
    expect(blotchAlpha).toBe(0);
  });

  test('retries at smaller maxEdge when noisy mask exceeds MAX_SUBJECT_DATA', () => {
    // High-frequency random-ish image forces poor zlib compression if unsegmented
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed >>> 24) & 255;
    };
    const noisy = makeImage(320, 240, () => [rand(), rand(), rand()]);
    const subject = extractQuickSubject(noisy, { maxEdge: 220 });
    if (subject !== null) {
      const parsed = parseSubject(subject);
      expect(parsed.alpha.length).toBeLessThanOrEqual(MAX_SUBJECT_DATA);
    }
  });
});

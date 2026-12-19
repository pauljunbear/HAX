import { applyLayer } from '../../performance/LayerPipeline';
import { parseLayer } from '../../recipe';
import { DITHER_FIXED_PALETTES, blueNoiseAt } from '../dithering';
import { RISO_PALETTES } from '../risograph';
import { ENGRAVING_PALETTES } from '../engraving';
import { buildSpecs } from '../renderStack';

function makeGraphicScene(width = 64, height = 64) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inBox = x > 14 && x < 48 && y > 12 && y < 44;
      const stripe = ((x >> 2) + (y >> 2)) % 2 === 0;
      if (inBox) {
        data[i] = stripe ? 235 : 42;
        data[i + 1] = stripe ? 64 : 185;
        data[i + 2] = stripe ? 38 : 220;
      } else {
        data[i] = Math.round((x / (width - 1)) * 255);
        data[i + 1] = Math.round((y / (height - 1)) * 240);
        data[i + 2] = Math.round(((width - 1 - x + y) / (width + height - 2)) * 230);
      }
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

async function runEffect(
  effectId: string,
  settings: Record<string, number>,
  source = makeGraphicScene()
) {
  const [spec] = await buildSpecs([parseLayer({ effectId, settings })]);
  const copy = { width: source.width, height: source.height, data: source.data.slice() };
  applyLayer(copy, spec);
  return copy.data;
}

function uniqueHexColors(data: Uint8ClampedArray): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    out.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  }
  return out;
}

describe('Upgraded Dithering Engine', () => {
  test('blue noise tile is well-distributed in (0, 1) and deterministic', () => {
    let sum = 0;
    const seen = new Set<number>();
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const v = blueNoiseAt(x, y);
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(1);
        sum += v;
        seen.add(v);
      }
    }
    expect(seen.size).toBe(1024);
    expect(Math.abs(sum / 1024 - 0.5)).toBeLessThan(0.01);
    expect(blueNoiseAt(35, 67)).toBe(blueNoiseAt(3, 3));
  });

  test('Blue noise (6) and Serpentine FS (7) restrict output to curated print palettes', async () => {
    for (const algorithm of [6, 7]) {
      for (const palette of [8, 9, 10, 11]) {
        const out = await runEffect('advancedDithering', { algorithm, palette });
        const allowed = new Set(
          DITHER_FIXED_PALETTES[palette].map(([r, g, b]) => (r << 16) | (g << 8) | b)
        );
        for (const color of uniqueHexColors(out)) {
          expect(allowed.has(color)).toBe(true);
        }
      }
    }
    const blue = await runEffect('advancedDithering', { algorithm: 6, palette: 8 });
    const serp = await runEffect('advancedDithering', { algorithm: 7, palette: 8 });
    expect(blue).not.toEqual(serp);
  });

  test('Photo 4 and Photo 8 extract adaptive dominant colors from the source photo', async () => {
    const out4 = await runEffect('advancedDithering', { algorithm: 7, palette: 6 });
    const out8 = await runEffect('advancedDithering', { algorithm: 6, palette: 7 });
    const c4 = uniqueHexColors(out4);
    const c8 = uniqueHexColors(out8);
    expect(c4.size).toBeGreaterThanOrEqual(2);
    expect(c4.size).toBeLessThanOrEqual(4);
    expect(c8.size).toBeGreaterThanOrEqual(4);
    expect(c8.size).toBeLessThanOrEqual(8);
    // Deterministic across runs
    expect(await runEffect('advancedDithering', { algorithm: 7, palette: 6 })).toEqual(out4);
  });

  test('pixelSize creates crisp uniform graphic blocks and preserves alpha=0 pixels', async () => {
    const scene = makeGraphicScene(48, 48);
    scene.data.set([12, 34, 56, 0], 0);
    const out = await runEffect(
      'advancedDithering',
      { algorithm: 1, palette: 8, pixelSize: 4 },
      scene
    );
    expect(Array.from(out.slice(0, 4))).toEqual([12, 34, 56, 0]);
    // Inside opaque 4x4 block (x=8..11, y=8..11) all pixels match.
    const ref = Array.from(out.slice((8 * 48 + 8) * 4, (8 * 48 + 8) * 4 + 3));
    for (let y = 8; y < 12; y++) {
      for (let x = 8; x < 12; x++) {
        const i = (y * 48 + x) * 4;
        expect(Array.from(out.slice(i, i + 3))).toEqual(ref);
      }
    }
  });
});

describe('Multi-Plate Risograph Engine', () => {
  test('all 6 ink sets and 3 screens render distinct deterministic results', async () => {
    const renders = new Set<string>();
    for (let palette = 0; palette < RISO_PALETTES.length; palette++) {
      const out = await runEffect('risoPrint', { palette, screen: 0, seed: 7 });
      renders.add(Array.from(out.slice(0, 120)).join(','));
    }
    expect(renders.size).toBe(RISO_PALETTES.length);

    const dots = await runEffect('risoPrint', { palette: 0, screen: 0, seed: 5 });
    const stipple = await runEffect('risoPrint', { palette: 0, screen: 1, seed: 5 });
    const lines = await runEffect('risoPrint', { palette: 0, screen: 2, seed: 5 });
    expect(dots).not.toEqual(stipple);
    expect(dots).not.toEqual(lines);
    expect(stipple).not.toEqual(lines);
    expect(await runEffect('risoPrint', { palette: 0, screen: 0, seed: 5 })).toEqual(dots);
  });

  test('misregistration shifts ink plates and transparent pixels stay untouched', async () => {
    const scene = makeGraphicScene(48, 48);
    scene.data.set([77, 88, 99, 0], 4);
    const aligned = await runEffect('risoPrint', { misregistration: 0, paperGrain: 0 }, scene);
    const slipped = await runEffect('risoPrint', { misregistration: 80, paperGrain: 0 }, scene);
    expect(aligned).not.toEqual(slipped);
    expect(Array.from(slipped.slice(4, 8))).toEqual([77, 88, 99, 0]);
  });
});

describe('Typographic ASCII Engine', () => {
  test('all charsets and color modes produce distinct renders and photo modes keep hue', async () => {
    const classic = await runEffect('asciiArt', { charset: 0, colorMode: 0, scale: 2 });
    const blocks = await runEffect('asciiArt', { charset: 2, colorMode: 0, scale: 2 });
    const swiss = await runEffect('asciiArt', { charset: 3, colorMode: 0, scale: 2 });
    const photoDark = await runEffect('asciiArt', { charset: 1, colorMode: 2, scale: 2 });
    const phosphor = await runEffect('asciiArt', { charset: 0, colorMode: 4, scale: 2 });
    expect(classic).not.toEqual(blocks);
    expect(classic).not.toEqual(swiss);
    expect(classic).not.toEqual(photoDark);
    expect(photoDark).not.toEqual(phosphor);

    // Photo Dark on a red field should produce red-dominant glyph pixels (R > B).
    const redImg = {
      width: 32,
      height: 32,
      data: Uint8ClampedArray.from({ length: 32 * 32 * 4 }, (_, i) => [220, 40, 40, 255][i % 4]),
    };
    const tinted = await runEffect('asciiArt', { charset: 1, colorMode: 2, scale: 2 }, redImg);
    let hasRedGlyph = false;
    for (let i = 0; i < tinted.length; i += 4) {
      if (tinted[i] > tinted[i + 2] + 60) {
        hasRedGlyph = true;
        break;
      }
    }
    expect(hasRedGlyph).toBe(true);
  });

  test('edgeBoost changes contour cells and preserves transparent pixels', async () => {
    const scene = makeGraphicScene(48, 48);
    scene.data.set([5, 6, 7, 0], 0);
    const plain = await runEffect('asciiArt', { scale: 2, edgeBoost: 0 }, scene);
    const boosted = await runEffect('asciiArt', { scale: 2, edgeBoost: 90 }, scene);
    expect(plain).not.toEqual(boosted);
    expect(Array.from(boosted.slice(0, 4))).toEqual([5, 6, 7, 0]);
  });
});

describe('Directional Pixel Sort Engine', () => {
  test('directions, sort keys, and reverse order produce distinct rearrangements', async () => {
    const down = await runEffect('pixelCascade', { direction: 0, sortBy: 0, reverse: 1 });
    const up = await runEffect('pixelCascade', { direction: 1, sortBy: 0, reverse: 1 });
    const right = await runEffect('pixelCascade', { direction: 2, sortBy: 0, reverse: 1 });
    const diag = await runEffect('pixelCascade', { direction: 3, sortBy: 0, reverse: 1 });
    const byHue = await runEffect('pixelCascade', { direction: 0, sortBy: 1, reverse: 1 });
    const flipped = await runEffect('pixelCascade', { direction: 0, sortBy: 0, reverse: 0 });
    expect(down).not.toEqual(up);
    expect(down).not.toEqual(right);
    expect(down).not.toEqual(diag);
    expect(down).not.toEqual(byHue);
    expect(down).not.toEqual(flipped);
  });

  test('edgeBreak constrains streaks and transparent pixels stay anchored', async () => {
    const scene = makeGraphicScene(48, 48);
    scene.data.set([11, 22, 33, 0], 0);
    const free = await runEffect('pixelCascade', { edgeBreak: 0, spanLimit: 100 }, scene);
    const guarded = await runEffect('pixelCascade', { edgeBreak: 95, spanLimit: 100 }, scene);
    expect(free).not.toEqual(guarded);
    expect(Array.from(free.slice(0, 4))).toEqual([11, 22, 33, 0]);
    const collapsed = await runEffect(
      'pixelCascade',
      { lowThreshold: 0.5, highThreshold: 0.5 },
      scene
    );
    expect(collapsed).toEqual(scene.data);
  });
});

describe('Stipple and Contour Engraving Engine', () => {
  test('all 3 modes and 4 palettes produce distinct renders and preserve alpha=0', async () => {
    const scene = makeGraphicScene(64, 64);
    scene.data.set([9, 8, 7, 0], 0);
    const stipple = await runEffect('engraving', { mode: 0, palette: 0 }, scene);
    const currency = await runEffect('engraving', { mode: 1, palette: 0 }, scene);
    const crosshatch = await runEffect('engraving', { mode: 2, palette: 0 }, scene);
    expect(stipple).not.toEqual(currency);
    expect(currency).not.toEqual(crosshatch);
    expect(Array.from(currency.slice(0, 4))).toEqual([9, 8, 7, 0]);

    const palOutputs = new Set<string>();
    for (let palette = 0; palette < ENGRAVING_PALETTES.length; palette++) {
      const out = await runEffect('engraving', { mode: 1, palette }, scene);
      palOutputs.add(Array.from(out.slice(4, 48)).join(','));
    }
    expect(palOutputs.size).toBe(ENGRAVING_PALETTES.length);
  });
});

describe('Regression guards (NaN resilience, semi-alpha sorting, Photo 8 chroma)', () => {
  test('all 5 graphic engines handle NaN settings safely without throwing or blacking out', async () => {
    const { createAdvancedDithering } = await import('../dithering');
    const { createRisoPrint } = await import('../risograph');
    const { createAsciiArt } = await import('../ascii');
    const { createPixelCascade } = await import('../pixelSort');
    const { createEngraving } = await import('../engraving');

    const factories = [
      createAdvancedDithering({ algorithm: NaN, palette: NaN, pixelSize: NaN, contrast: NaN }),
      createRisoPrint({ palette: NaN, screen: NaN, dotSize: NaN, contrast: NaN, seed: NaN }),
      createAsciiArt({ scale: NaN, charset: NaN, colorMode: NaN, contrast: NaN }),
      createPixelCascade({ direction: NaN, sortBy: NaN, lowThreshold: NaN, spanLimit: NaN }),
      createEngraving({ mode: NaN, palette: NaN, density: NaN, contrast: NaN }),
    ];

    for (const fn of factories) {
      const scene = makeGraphicScene(24, 24);
      expect(() => fn(scene)).not.toThrow();
      // Must never silently black out every pixel.
      expect(scene.data.some((v, i) => i % 4 !== 3 && v > 0)).toBe(true);
    }
  });

  test('pixelCascade moves alpha together with RGB on semi-transparent rows', async () => {
    const row = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([
        100, 20, 20, 255, 250, 250, 250, 10, 80, 20, 20, 255, 240, 240, 240, 20,
      ]),
    };
    const out = await runEffect(
      'pixelCascade',
      { direction: 2, lowThreshold: 0, highThreshold: 1, spanLimit: 100, edgeBreak: 0, reverse: 1 },
      row
    );
    // Brightest pixel (250,250,250, alpha=10) moves to index 0 with its own alpha=10 intact.
    expect(Array.from(out.slice(0, 4))).toEqual([250, 250, 250, 10]);
  });

  test('Photo 8 preserves vivid accents even when 80% of the photo is neutral gray', async () => {
    const w = 40,
      h = 40;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x < 8 && y < 20) {
          data.set([230, 35, 30, 255], i);
        } else {
          const g = 90 + ((x + y) % 100);
          data.set([g, g, g, 255], i);
        }
      }
    }
    const out = await runEffect(
      'advancedDithering',
      { algorithm: 6, palette: 7, patternScale: 1 },
      { width: w, height: h, data }
    );
    let hasRed = false;
    for (let i = 0; i < out.length; i += 4) {
      if (out[i] - out[i + 2] > 90) {
        hasRed = true;
        break;
      }
    }
    expect(hasRed).toBe(true);
  });
});

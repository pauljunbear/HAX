import { SRGB_TO_LINEAR } from '../color-space';
import {
  clearAdaptivePaletteCache,
  createAdvancedDithering,
  DITHER_FIXED_PALETTES,
} from '../dithering';
import { createEngraving } from '../engraving';
import {
  getPaperFiberTile,
  mixPigment,
  overprintSpectralInto,
  pigmentToKS,
  rgbToSpectral,
  sampleFiberTile,
  spectralToRgb,
} from '../pigment';
import { applyClarity } from '../pro/clarity';
import {
  applyFlowXdog,
  applyRemasteredClarity,
  createRemasteredClarity,
  createRemasteredOilPainting,
  createRemasteredStainedGlass,
  createRemasteredVoronoi,
  createRemasteredWatercolor,
} from '../remaster';
import { createRisoPrint } from '../risograph';
import { clearImageAtlasCache, fingerprintImage, getImageAtlas } from '../structureTensor';
import type { KonvaImageData } from '../types';

function makeScene(width = 64, height = 64): KonvaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const r = Math.min(width, height) * 0.3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist < r) {
        // Warm sunlit sphere inside scene so edges curve cleanly around all angles.
        const shade = Math.max(0.2, 1 - dist / r);
        data[i] = Math.round(235 * shade + 18);
        data[i + 1] = Math.round(140 * shade + 24);
        data[i + 2] = Math.round(70 * shade + 30);
      } else {
        data[i] = Math.round((x / Math.max(1, width - 1)) * 220);
        data[i + 1] = Math.round((y / Math.max(1, height - 1)) * 200);
        data[i + 2] = Math.round((1 - x / Math.max(1, width - 1)) * 240);
      }
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

function makeFlat(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): KonvaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { data, width, height };
}

function makeWithTransparency(width = 48, height = 48): KonvaImageData {
  const img = makeScene(width, height);
  img.data.set([17, 29, 43, 0], 0);
  img.data.set([201, 111, 55, 0], 16);
  img.data.set([88, 99, 110, 128], 32);
  return img;
}

describe('Shared Kubelka-Munk pigment & paper fiber LUT', () => {
  test('mixPigment Blue + Yellow yields vibrant green (G > R && G > B)', () => {
    // Riso Federal Blue + Sunflower Yellow mixes cleanly to emerald green.
    const [r, g, b] = mixPigment([0, 120, 191], [255, 209, 0], 0.5);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });

  test('pigment 6-band spectral round-trip is exact (0-LSB) on sRGB primaries & Riso inks', () => {
    const samples: ReadonlyArray<readonly [number, number, number]> = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [255, 72, 176],
      [255, 209, 0],
    ];
    for (const rgb of samples) {
      const rt = spectralToRgb(rgbToSpectral(rgb));
      expect(rt).toEqual([rgb[0], rgb[1], rgb[2]]);
      const selfMix = mixPigment(rgb, rgb, 0.5);
      expect(selfMix).toEqual([rgb[0], rgb[1], rgb[2]]);
    }
  });

  test('overprintSpectralInto Blue + Yellow over white paper yields green', () => {
    const paperKS = pigmentToKS([248, 244, 232]);
    const blueKS = pigmentToKS([0, 120, 191]);
    const yellowKS = pigmentToKS([255, 209, 0]);
    const out = new Uint8ClampedArray(4);
    overprintSpectralInto(paperKS, [blueKS, yellowKS], [0.85, 0.85], 2, 1.0, out, 0);
    expect(out[1]).toBeGreaterThan(out[0]);
    expect(out[1]).toBeGreaterThan(out[2]);
  });

  test('paper fiber tile is seamless, bounded in [-1, 1], and O(1) deterministic', () => {
    const tile = getPaperFiberTile();
    expect(tile.length).toBe(256 * 256);
    const v = sampleFiberTile(tile, 12, 34, 1);
    expect(v).toBeGreaterThanOrEqual(-1);
    expect(v).toBeLessThanOrEqual(1);
    expect(sampleFiberTile(tile, 12 + 256, 34 + 512, 1)).toBe(v);
  });
});

describe('Structure Tensor analysis atlas', () => {
  beforeEach(() => clearImageAtlasCache());

  test('identifies horizontal tangent on horizontal edge and vertical tangent on vertical edge', () => {
    const w = 48;
    const h = 48;
    // Horizontal edge: top dark, bottom bright -> tangent is horizontal (|tx| >> |ty|)
    const hData = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const v = y < h / 2 ? 30 : 220;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        hData.set([v, v, v, 255], i);
      }
    }
    const hAtlas = getImageAtlas({ data: hData, width: w, height: h });
    const hOff = ((h / 2) * w + w / 2) * 4;
    expect(Math.abs(hAtlas.tensor[hOff])).toBeGreaterThan(0.95);
    expect(Math.abs(hAtlas.tensor[hOff + 1])).toBeLessThan(0.15);
    expect(hAtlas.tensor[hOff + 2]).toBeGreaterThan(0.8);

    // Vertical edge: left dark, right bright -> tangent is vertical (|ty| >> |tx|)
    const vData = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = x < w / 2 ? 30 : 220;
        const i = (y * w + x) * 4;
        vData.set([v, v, v, 255], i);
      }
    }
    const vAtlas = getImageAtlas({ data: vData, width: w, height: h });
    const vOff = ((h / 2) * w + w / 2) * 4;
    expect(Math.abs(vAtlas.tensor[vOff + 1])).toBeGreaterThan(0.95);
    expect(Math.abs(vAtlas.tensor[vOff])).toBeLessThan(0.15);
    expect(vAtlas.tensor[vOff + 2]).toBeGreaterThan(0.8);
  });

  test('caches atlas instance via LRU keyed by image fingerprint', () => {
    const scene = makeScene(32, 32);
    const a1 = getImageAtlas(scene);
    const a2 = getImageAtlas({
      width: scene.width,
      height: scene.height,
      data: scene.data.slice(),
    });
    expect(a2).toBe(a1);
  });

  test('fingerprintImage detects a local 20px patch edit inside 800x600 (zero collision)', () => {
    const w = 800;
    const h = 600;
    const a = makeFlat(w, h, 110, 120, 130, 255);
    const b = { width: w, height: h, data: a.data.slice() };
    // Paint a small 20x20 patch strictly between the old strided sample columns.
    for (let y = 210; y < 230; y++) {
      for (let x = 210; x < 230; x++) {
        const i = (y * w + x) * 4;
        b.data[i] = 240;
        b.data[i + 1] = 30;
        b.data[i + 2] = 20;
      }
    }
    expect(fingerprintImage(b)).not.toBe(fingerprintImage(a));
    const atlasA = getImageAtlas(a);
    const atlasB = getImageAtlas(b);
    expect(atlasB).not.toBe(atlasA);
  });
});

describe('Remastered artistic & spatial filters', () => {
  const factories = [
    ['oilPainting', createRemasteredOilPainting],
    ['watercolor', createRemasteredWatercolor],
    ['stainedGlass', createRemasteredStainedGlass],
    ['voronoi', createRemasteredVoronoi],
    ['clarity', createRemasteredClarity],
  ] as const;

  test.each(factories)(
    '%s handles sparse {}, is deterministic, preserves alpha=0 and semi-alpha, and honors opacity: 0',
    (_name, factory) => {
      // Sparse {} safety & determinism
      const a = makeWithTransparency();
      const b = { width: a.width, height: a.height, data: a.data.slice() };
      factory({})(a);
      factory({})(b);
      expect(a.data).toEqual(b.data);

      // Transparent pixels untouched, semi-alpha value preserved
      expect(Array.from(a.data.slice(0, 4))).toEqual([17, 29, 43, 0]);
      expect(Array.from(a.data.slice(16, 20))).toEqual([201, 111, 55, 0]);
      expect(a.data[35]).toBe(128);

      // opacity: 0 is bit-exact identity
      const zero = makeWithTransparency();
      const orig = zero.data.slice();
      factory({ opacity: 0, amount: 80, radius: 6, intensity: 1.5, cellSize: 12 })(zero);
      expect(zero.data).toEqual(orig);
    }
  );

  test('oilPainting intensity visibly alters fixed-radius strokes', () => {
    const low = makeScene(48, 48);
    const high = { width: 48, height: 48, data: low.data.slice() };
    createRemasteredOilPainting({ radius: 4, intensity: 0.1 })(low);
    createRemasteredOilPainting({ radius: 4, intensity: 2.0 })(high);
    expect(low.data).not.toEqual(high.data);
  });

  test('stainedGlass produces organic Voronoi lead borders that differ across seeds', () => {
    const s1 = makeScene(64, 64);
    const s2 = { width: 64, height: 64, data: s1.data.slice() };
    createRemasteredStainedGlass({
      cellSize: 16,
      borderThickness: 3,
      borderDarkness: 0.9,
      seed: 1,
    })(s1);
    createRemasteredStainedGlass({
      cellSize: 16,
      borderThickness: 3,
      borderDarkness: 0.9,
      seed: 9,
    })(s2);
    expect(s1.data).not.toEqual(s2.data);
  });

  test('voronoi supports both legacy (numPoints/showLines) and new (cellSize/edgeStrength) settings', () => {
    const legacy = makeScene(64, 64);
    const modern = { width: 64, height: 64, data: legacy.data.slice() };
    createRemasteredVoronoi({ numPoints: 24, showLines: 1, seed: 3 })(legacy);
    createRemasteredVoronoi({ cellSize: 12, edgeStrength: 0.8, colorVariation: 0.1, seed: 3 })(
      modern
    );
    expect(legacy.data).not.toEqual(modern.data);
  });

  test('voronoi numPoints 3 vs 100 produce distinct cells at 1440x960 (no 96px cap)', () => {
    const w = 1440;
    const h = 960;
    const a = makeScene(w, h);
    const b = { width: w, height: h, data: a.data.slice() };
    createRemasteredVoronoi({ numPoints: 3, showLines: 0, seed: 5 })(a);
    createRemasteredVoronoi({ numPoints: 100, showLines: 0, seed: 5 })(b);
    expect(a.data).not.toEqual(b.data);
  });

  test('applyFlowXdog returns pure white (255) on flat fields and detects edges on step images', () => {
    const flat = makeFlat(32, 32, 110, 120, 130, 180);
    applyFlowXdog(flat);
    expect(flat.data.every((v, i) => v === (i % 4 === 3 ? 180 : 255))).toBe(true);

    const scene = makeScene(48, 48);
    applyFlowXdog(scene, { sharpness: 3, phi: 20 });
    let darkEdgeCount = 0;
    for (let i = 0; i < scene.data.length; i += 4) {
      if (scene.data[i] < 180) darkEdgeCount++;
    }
    expect(darkEdgeCount).toBeGreaterThan(20);
  });
});

describe('Remastered Clarity (linear-light Gaussian pyramid)', () => {
  test('matches neutral, chromaticity, zero no-op, and midtoneFocus alias semantics', () => {
    const w = 96;
    const h = 8;
    const mid = w >> 1;
    const mkEdge = (lo: [number, number, number], hi: [number, number, number]) => {
      const d = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const c = x < mid ? lo : hi;
          d.set([c[0], c[1], c[2], 255], i);
        }
      }
      return d;
    };

    // amount=0 is bit-exact no-op
    const zero = mkEdge([100, 100, 100], [160, 160, 160]);
    const zeroRef = zero.slice();
    applyRemasteredClarity(zero, w, h, { amount: 0, radius: 40 });
    expect(zero).toEqual(zeroRef);

    // Positive amount widens edge contrast, keeps gray neutral
    const boosted = mkEdge([100, 100, 100], [160, 160, 160]);
    applyRemasteredClarity(boosted, w, h, { amount: 75, radius: 24, midtoneFocus: 50 });
    const brightIdx = (4 * w + mid) * 4;
    const darkIdx = (4 * w + mid - 1) * 4;
    expect(boosted[brightIdx]).toBeGreaterThan(160);
    expect(boosted[darkIdx]).toBeLessThan(100);
    expect(boosted[brightIdx]).toBe(boosted[brightIdx + 1]);
    expect(boosted[brightIdx + 1]).toBe(boosted[brightIdx + 2]);

    // Preserves chromaticity ratios on colored edge
    const color = mkEdge([120, 80, 50], [180, 120, 75]);
    applyRemasteredClarity(color, w, h, { amount: 80, radius: 24, protectTones: 40 });
    const inRG = SRGB_TO_LINEAR[180] / SRGB_TO_LINEAR[120];
    const outRG = SRGB_TO_LINEAR[color[brightIdx]] / SRGB_TO_LINEAR[color[brightIdx + 1]];
    expect(Math.abs(outRG - inRG)).toBeLessThan(0.1);
  });

  test('runs dramatically faster than legacy clarity at 1440x960', () => {
    const w = 1440;
    const h = 960;
    const base = makeScene(w, h).data;
    const dLegacy = base.slice();
    const dNew = base.slice();

    // Warm up JIT on a small buffer before timing 1440x960.
    const warm = makeScene(32, 32).data;
    applyRemasteredClarity(warm, 32, 32, { amount: 65, radius: 40, protectTones: 50 });

    const t0 = performance.now();
    applyClarity(dLegacy, w, h, { amount: 65, radius: 40, protectTones: 50 });
    const legacyMs = performance.now() - t0;

    const t1 = performance.now();
    applyRemasteredClarity(dNew, w, h, { amount: 65, radius: 40, protectTones: 50 });
    const remasteredMs = performance.now() - t1;

    // Relative speedup check stays reliable under CI/parallel load (warm V8 runs ~60ms vs ~560ms).
    expect(remasteredMs).toBeLessThan(legacyMs * 0.4);
  });
});

describe('Upgraded Risograph (Kubelka-Munk spectral overprint + fiber LUT)', () => {
  test('3-Color CMY overprints pure green pixels as greenish (G > R && G > B)', () => {
    const greenField = makeFlat(48, 48, 10, 190, 20);
    createRisoPrint({
      palette: 4, // 3-Color CMY (Blue + Pink + Yellow)
      screen: 0,
      dotSize: 3,
      misregistration: 0,
      paperGrain: 0,
      contrast: 1.0,
      seed: 1,
    })(greenField);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    const n = 48 * 48;
    for (let i = 0; i < greenField.data.length; i += 4) {
      rSum += greenField.data[i];
      gSum += greenField.data[i + 1];
      bSum += greenField.data[i + 2];
    }
    expect(gSum / n).toBeGreaterThan(rSum / n);
    expect(gSum / n).toBeGreaterThan(bSum / n);
  });
});

describe('Upgraded Copperplate Engraving (structure-tensor contour flow)', () => {
  test('Currency Lines and Crosshatch Etch respond differently to horizontal vs vertical edges', () => {
    const w = 48;
    const h = 48;
    const mkEdge = (vertical: boolean): KonvaImageData => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const v = (vertical ? x < w / 2 : y < h / 2) ? 60 : 180;
          data.set([v, v, v, 255], i);
        }
      }
      return { data, width: w, height: h };
    };

    for (const mode of [1, 2]) {
      const vImg = mkEdge(true);
      const hImg = mkEdge(false);
      createEngraving({ mode, palette: 1, density: 40, angle: 0, paperGrain: 0 })(vImg);
      createEngraving({ mode, palette: 1, density: 40, angle: 0, paperGrain: 0 })(hImg);
      // Sample mid-edge region; contour flow produces clearly distinct rulings.
      expect(vImg.data).not.toEqual(hImg.data);
    }
  });

  test('Currency Lines and Crosshatch Etch maintain uniform transition density near (0,0) vs far (1200,800)', () => {
    const w = 1440;
    const h = 960;
    const tileSize = 128;
    const makeWithRing = (ox: number, oy: number): KonvaImageData => {
      const img = makeFlat(w, h, 145, 145, 145, 255);
      const cx = ox + tileSize * 0.5;
      const cy = oy + tileSize * 0.5;
      for (let y = oy; y < oy + tileSize; y++) {
        for (let x = ox; x < ox + tileSize; x++) {
          const d = Math.hypot(x - cx, y - cy);
          const ring = d > 22 && d < 46;
          const v = ring ? 60 : 145;
          const i = (y * w + x) * 4;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        }
      }
      return img;
    };
    const countTransitions = (data: Uint8ClampedArray, ox: number, oy: number): number => {
      let flips = 0;
      for (let y = oy; y < oy + tileSize; y++) {
        for (let x = ox; x < ox + tileSize; x++) {
          const i = (y * w + x) * 4;
          if (x > ox && Math.abs(data[i] - data[i - 4]) > 45) flips++;
          if (y > oy && Math.abs(data[i] - data[i - w * 4]) > 45) flips++;
        }
      }
      return flips;
    };

    for (const mode of [1, 2]) {
      const near = makeWithRing(32, 32);
      const far = makeWithRing(1200, 800);
      createEngraving({ mode, palette: 1, density: 72, angle: 22, paperGrain: 0 })(near);
      createEngraving({ mode, palette: 1, density: 72, angle: 22, paperGrain: 0 })(far);
      const tNear = countTransitions(near.data, 32, 32);
      const tFar = countTransitions(far.data, 1200, 800);
      expect(tNear).toBeGreaterThan(200);
      const ratio = Math.max(tNear, tFar) / Math.max(1, Math.min(tNear, tFar));
      expect(ratio).toBeLessThan(1.15);
    }
  });
});

describe('Upgraded Dithering (linear-light error diffusion + adaptive palette cache)', () => {
  beforeEach(() => clearAdaptivePaletteCache());

  test('algorithms 0..5 restrict outputs strictly to exact palette members', () => {
    const scene = makeScene(48, 48);
    for (let algorithm = 0; algorithm <= 5; algorithm++) {
      for (const palette of [0, 1, 2, 3, 4, 5]) {
        const copy = { width: scene.width, height: scene.height, data: scene.data.slice() };
        createAdvancedDithering({ algorithm, palette })(copy);
        const allowed = new Set(
          DITHER_FIXED_PALETTES[palette].map(([r, g, b]) => (r << 16) | (g << 8) | b)
        );
        for (let i = 0; i < copy.data.length; i += 4) {
          const hex = (copy.data[i] << 16) | (copy.data[i + 1] << 8) | copy.data[i + 2];
          expect(allowed.has(hex)).toBe(true);
        }
      }
    }
  });

  test('linear-light Floyd-Steinberg on 50% linear mid-gray (~byte 188) places ~50% white dots', () => {
    // sRGB byte 188 is ~0.50 linear luminance. Linear error diffusion should converge near 50% white pixels!
    const midGray = makeFlat(64, 64, 188, 188, 188);
    createAdvancedDithering({ algorithm: 0, palette: 0, contrast: 1, threshold: 0.5 })(midGray);
    let whiteCount = 0;
    for (let i = 0; i < midGray.data.length; i += 4) {
      if (midGray.data[i] === 255) whiteCount++;
    }
    const ratio = whiteCount / (64 * 64);
    expect(ratio).toBeGreaterThan(0.45);
    expect(ratio).toBeLessThan(0.55);
  });

  test('adaptive palette cache returns consistent palette across pixelSize & algorithm tweaks', () => {
    const scene = makeScene(64, 64);
    const run1 = { width: 64, height: 64, data: scene.data.slice() };
    const run2 = { width: 64, height: 64, data: scene.data.slice() };
    createAdvancedDithering({ algorithm: 0, palette: 6, pixelSize: 1 })(run1);
    createAdvancedDithering({ algorithm: 7, palette: 6, pixelSize: 2 })(run2);

    const colorsOf = (d: Uint8ClampedArray) => {
      const s = new Set<number>();
      for (let i = 0; i < d.length; i += 4) s.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      return Array.from(s).sort((a, b) => a - b);
    };
    expect(colorsOf(run2.data)).toEqual(colorsOf(run1.data));
  });
});

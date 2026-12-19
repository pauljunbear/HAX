import { createDctSculptor, DCT_MODES, DCT_SCULPTOR_EFFECT } from '../dctSculptor';
import { createRefractiveGlass, REFRACTIVE_MODES } from '../refractiveGlass';
import {
  buildThreadLoomSvg,
  createThreadLoom,
  THREAD_LOOM_EFFECT,
  THREAD_PALETTES,
} from '../threadLoom';
import {
  computeTuringFields,
  createTuringPrint,
  evalTuringLoads,
  TURING_PALETTES,
} from '../turingPrint';
import type { KonvaImageData } from '../types';

function makeImage(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number]
): KonvaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, data };
}

function makePortrait(width: number, height: number): KonvaImageData {
  return makeImage(width, height, (x, y) => {
    const cx = width * 0.5;
    const cy = height * 0.44;
    const rx = width * 0.24;
    const ry = height * 0.34;
    let lum = 0.88 - (y / height) * 0.28 - Math.abs(x / width - 0.5) * 0.14;

    const nx = (x - cx) / rx;
    const ny = (y - cy) / ry;
    const d2 = nx * nx + ny * ny;
    if (d2 < 1) {
      const nz = Math.sqrt(1 - d2);
      const shade = Math.max(0.08, nx * -0.55 + ny * -0.22 + nz * 0.8);
      lum = 0.12 + shade * 0.76;
      const el = Math.hypot(
        (x - (cx - rx * 0.35)) / (rx * 0.16),
        (y - (cy - ry * 0.12)) / (ry * 0.08)
      );
      const er = Math.hypot(
        (x - (cx + rx * 0.35)) / (rx * 0.16),
        (y - (cy - ry * 0.12)) / (ry * 0.08)
      );
      if (el < 1 || er < 1) lum = 0.06;
    }

    const snx = (x - cx) / (width * 0.44);
    const sny = (y - height * 0.96) / (height * 0.32);
    if (snx * snx + sny * sny < 1) {
      lum = 0.09 + Math.max(0, 1 - Math.abs(snx)) * 0.14;
    }

    // Fine diagonal texture so macroblock scales and optical frost show clearly
    const tex = Math.sin(x * 0.55 + y * 0.35) * 0.04;
    const v = Math.max(0, Math.min(255, Math.round((lum + tex) * 255)));
    return [Math.min(255, Math.round(v * 1.04)), v, Math.max(0, Math.round(v * 0.92)), 255];
  });
}

function cloneImg(img: KonvaImageData): KonvaImageData {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function meanAbsDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function rgbDist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function meanNeighborDiff(img: KonvaImageData): number {
  let sum = 0;
  let cnt = 0;
  for (let y = 1; y < img.height - 1; y++) {
    for (let x = 1; x < img.width - 1; x++) {
      const i = (y * img.width + x) * 4;
      const r = (y * img.width + x + 1) * 4;
      const d = ((y + 1) * img.width + x) * 4;
      sum +=
        Math.abs(img.data[i] - img.data[r]) +
        Math.abs(img.data[i + 1] - img.data[r + 1]) +
        Math.abs(img.data[i + 2] - img.data[r + 2]) +
        Math.abs(img.data[i] - img.data[d]) +
        Math.abs(img.data[i + 1] - img.data[d + 1]) +
        Math.abs(img.data[i + 2] - img.data[d + 2]);
      cnt += 6;
    }
  }
  return sum / cnt;
}

describe('Leap 1A Visual Taste Masterclass Upgrades', () => {
  const portrait = makePortrait(160, 120);

  describe('DCT Sculptor macroblocks & poster boldness', () => {
    it('registers blockScale right after mode with 0..2 range and default 1', () => {
      const settings = DCT_SCULPTOR_EFFECT.settings!;
      expect(settings[0].id).toBe('mode');
      expect(settings[1]).toMatchObject({
        id: 'blockScale',
        min: 0,
        max: 2,
        defaultValue: 1,
        step: 1,
      });
    });

    it('preserves exact lossless identity when strength=0 and chromaCrush=0 even with blockScale=2 & ringing=100', () => {
      for (let mode = 0; mode < DCT_MODES.length; mode++) {
        for (const blockScale of [0, 1, 2]) {
          const img = cloneImg(portrait);
          createDctSculptor({ mode, blockScale, strength: 0, chromaCrush: 0, ringing: 100 })(img);
          expect(img.data).toEqual(portrait.data);
        }
      }
    });

    it('produces distinct macroblock outputs across blockScale 0, 1, 2 and preserves exact alpha', () => {
      const alphaImg = makeImage(128, 96, (x, y) => {
        if (x < 12 && y < 12) return [0, 0, 0, 0];
        return [
          Math.round(127 + 120 * Math.sin(x * 0.22)),
          Math.round(127 + 120 * Math.cos(y * 0.19)),
          Math.round(90 + 110 * Math.sin((x + y) * 0.15)),
          x < 24 ? 140 : 255,
        ];
      });

      const outs: Uint8ClampedArray[] = [];
      for (const blockScale of [0, 1, 2]) {
        const out = cloneImg(alphaImg);
        createDctSculptor({ mode: 0, blockScale })(out);
        for (let i = 3; i < out.data.length; i += 4) {
          expect(out.data[i]).toBe(alphaImg.data[i]);
          if (alphaImg.data[i] === 0) {
            expect(out.data[i - 3]).toBe(alphaImg.data[i - 3]);
            expect(out.data[i - 2]).toBe(alphaImg.data[i - 2]);
            expect(out.data[i - 1]).toBe(alphaImg.data[i - 1]);
          }
        }
        outs.push(out.data);
      }

      expect(meanAbsDiff(outs[0], outs[1])).toBeGreaterThan(4);
      expect(meanAbsDiff(outs[1], outs[2])).toBeGreaterThan(4);
      expect(meanAbsDiff(outs[0], outs[2])).toBeGreaterThan(6);
    });

    it('delivers bold iconic output for Frequency Carve, Brutalist Quantize, and Basis Mosaic', () => {
      for (const mode of [0, 1, 4]) {
        const out = cloneImg(portrait);
        createDctSculptor({ mode })(out);
        expect(meanAbsDiff(out.data, portrait.data)).toBeGreaterThan(5);
      }
    });
  });

  describe('Turing Print 2-ink Kubelka-Munk overprint & multi-scale ridges', () => {
    it('defines rich vivid complementary two-ink pairings on all 5 fixed palettes', () => {
      for (let p = 0; p < 5; p++) {
        const pal = TURING_PALETTES[p];
        expect(pal.accent).toBeDefined();
        expect(rgbDist(pal.ink, pal.accent!)).toBeGreaterThan(120);
        expect(rgbDist(pal.paper, pal.accent!)).toBeGreaterThan(80);
      }
    });

    it('renders rich multi-tone 2-ink overprint colors across portrait tones', () => {
      const out = cloneImg(portrait);
      // Prussian Blue + Vermilion Red overprint produces rich chromatic range (not flat 1-bit)
      createTuringPrint({ palette: 1, style: 0, scale: 2, seed: 42 })(out);
      const uniqueColors = new Set<number>();
      let chromaPixels = 0;
      for (let i = 0; i < out.data.length; i += 4) {
        const r = out.data[i];
        const g = out.data[i + 1];
        const b = out.data[i + 2];
        uniqueColors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
        if (Math.max(r, g, b) - Math.min(r, g, b) > 35) chromaPixels++;
      }
      expect(uniqueColors.size).toBeGreaterThan(18);
      expect(chromaPixels).toBeGreaterThan(out.width * out.height * 0.25);
    });

    it('keeps scale strictly effective across 1..6 and fast at 900x600', () => {
      const img900 = makePortrait(900, 600);
      const t0 = performance.now();
      const s2 = cloneImg(img900);
      createTuringPrint({ scale: 2, palette: 1, seed: 42 })(s2);
      const dt = performance.now() - t0;
      console.log(`[tasteUpgrade timing] turingPrint 900x600: ${dt.toFixed(1)}ms`);
      // Allow headroom for Jest --coverage Istanbul instrumentation (~1.8x slower than raw V8).
      expect(dt).toBeLessThan(2000);

      const outs: Uint8ClampedArray[] = [];
      for (const scale of [1, 2, 4, 6]) {
        const img = cloneImg(portrait);
        createTuringPrint({ scale, iterations: 90, seed: 42 })(img);
        outs.push(img.data);
      }
      for (let i = 0; i < outs.length - 1; i++) {
        expect(meanAbsDiff(outs[i], outs[i + 1])).toBeGreaterThan(5);
      }
    });

    it('exports shared computeTuringFields and evalTuringLoads matching screen render math', () => {
      const a = computeTuringFields(portrait, { style: 0, palette: 1, scale: 2, seed: 42 });
      const b = computeTuringFields(portrait, { style: 0, palette: 1, scale: 2, seed: 42 });
      expect(a.coarseField).toEqual(b.coarseField);
      expect(a.fineField).toEqual(b.fineField);

      const loadOut: [number, number, number] = [0, 0, 0];
      let sumP = 0;
      let sumA = 0;
      for (let y = 0; y < portrait.height; y += 8) {
        for (let x = 0; x < portrait.width; x += 8) {
          evalTuringLoads(a, x, y, loadOut);
          expect(loadOut[0]).toBeGreaterThanOrEqual(0);
          expect(loadOut[0]).toBeLessThanOrEqual(1);
          expect(loadOut[1]).toBeGreaterThanOrEqual(0);
          expect(loadOut[1]).toBeLessThanOrEqual(1);
          expect(a.primaryLoadAt(x, y)).toBe(loadOut[0]);
          expect(a.accentLoadAt(x, y)).toBe(loadOut[1]);
          sumP += loadOut[0];
          sumA += loadOut[1];
        }
      }
      expect(sumP).toBeGreaterThan(5);
      expect(sumA).toBeGreaterThan(5);

      // Zero-dim safety
      const empty = computeTuringFields({ width: 0, height: 0, data: new Uint8ClampedArray(0) });
      expect(empty.simW).toBe(0);
      expect(empty.primaryLoadAt(0, 0)).toBe(0);
      expect(empty.accentLoadAt(0, 0)).toBe(0);
    });
  });

  describe('Thread Loom 2-color duotone weaving & SVG pen groups', () => {
    it('upgrades default threads to 1400 (max 3000) and gives every palette a vivid accent thread', () => {
      const threadsSetting = THREAD_LOOM_EFFECT.settings!.find(s => s.id === 'threads')!;
      expect(threadsSetting.defaultValue).toBe(1400);
      expect(threadsSetting.max).toBe(3000);
      for (const pal of THREAD_PALETTES) {
        expect(pal.accent).toBeDefined();
        expect(rgbDist(pal.ink, pal.accent!)).toBeGreaterThan(140);
      }
    });

    it('exports separated #loom-primary (~82%) and #loom-accent (~18%) SVG groups for Circular and Frame Loom', () => {
      for (const mode of [0, 1]) {
        const svg = buildThreadLoomSvg(portrait, { mode, threads: 1400, pins: 144, seed: 42 });
        expect(svg).toContain('<g id="loom-primary"');
        expect(svg).toContain('<g id="loom-accent"');
        const primaryMatch = svg.match(/<g id="loom-primary"[^>]*>([\s\S]*?)<\/g>/);
        const accentMatch = svg.match(/<g id="loom-accent"[^>]*>([\s\S]*?)<\/g>/);
        expect(primaryMatch).not.toBeNull();
        expect(accentMatch).not.toBeNull();
        const primaryLines = (primaryMatch![1].match(/<line /g) ?? []).length;
        const accentLines = (accentMatch![1].match(/<line /g) ?? []).length;
        const total = primaryLines + accentLines;
        expect(total).toBeGreaterThan(1000);
        const accentRatio = accentLines / total;
        expect(accentRatio).toBeGreaterThan(0.13);
        expect(accentRatio).toBeLessThan(0.24);
      }
    });

    it('renders vivid duotone raster threads and keeps 0x0 / 6x6 SVG guards safe', () => {
      const out = cloneImg(portrait);
      createThreadLoom({ mode: 0, palette: 0, seed: 42 })(out);
      let warmAccentPx = 0;
      for (let i = 0; i < out.data.length; i += 4) {
        if (out.data[i] - out.data[i + 2] > 55) warmAccentPx++;
      }
      expect(warmAccentPx).toBeGreaterThan(100);

      const zeroSvg = buildThreadLoomSvg({ width: 0, height: 0, data: new Uint8ClampedArray(0) });
      expect(zeroSvg).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>'
      );

      const tiny = makePortrait(6, 6);
      const tinySvg = buildThreadLoomSvg(tiny, { mode: 1, pins: 60, threads: 200 });
      expect(tinySvg).not.toMatch(/[xy][12]="-/);
      expect(tinySvg).not.toContain('NaN');
    });
  });

  describe('Refractive Glass cylindrical lens optics & silky optical frost', () => {
    it('smooths high-frequency detail with zero speckle grain when frost is high', () => {
      const sharp = makeImage(128, 96, (x, y) => {
        const stripe = ((x + y) & 3) < 2 ? 235 : 20;
        return [stripe, stripe, stripe, 255];
      });
      const clearOut = cloneImg(sharp);
      const frostedOut = cloneImg(sharp);
      createRefractiveGlass({ mode: 0, refraction: 45, dispersion: 0, frost: 0 })(clearOut);
      createRefractiveGlass({ mode: 0, refraction: 45, dispersion: 0, frost: 80 })(frostedOut);

      const clearNoise = meanNeighborDiff(clearOut);
      const frostNoise = meanNeighborDiff(frostedOut);
      expect(frostNoise).toBeLessThan(clearNoise * 0.45);
    });

    it('keeps uniform flat input silky-smooth and completely speckle-free under high frost', () => {
      const flat = makeImage(96, 64, () => [120, 140, 165, 255]);
      createRefractiveGlass({ mode: 0, refraction: 0, dispersion: 0, frost: 85 })(flat);
      // Zero refraction + flat color -> only smooth cylindrical sheen, zero speckle grain!
      expect(meanNeighborDiff(flat)).toBeLessThan(1.0);
    });

    it('prevents transparent RGB edge spikes under dispersion and high frost', () => {
      const sil = makeImage(96, 64, x => (x < 48 ? [200, 120, 60, 255] : [0, 0, 0, 0]));
      createRefractiveGlass({
        mode: 0,
        pitch: 14,
        refraction: 75,
        dispersion: 100,
        frost: 55,
      })(sil);
      for (let i = 0; i < sil.data.length; i += 4) {
        if (sil.data[i + 3] === 0) continue;
        expect(sil.data[i]).toBeGreaterThan(165);
        expect(sil.data[i]).toBeLessThan(235);
        expect(sil.data[i + 1]).toBeGreaterThan(90);
        expect(sil.data[i + 2]).toBeGreaterThan(40);
      }
    });

    it('differentiates all modes and runs fast at 1440x960', () => {
      const a = cloneImg(portrait);
      const b = cloneImg(portrait);
      createRefractiveGlass({ mode: 0 })(a);
      createRefractiveGlass({ mode: 1 })(b);
      expect(meanAbsDiff(a.data, b.data)).toBeGreaterThan(2);
      expect(REFRACTIVE_MODES.length).toBe(5);

      const big = makePortrait(1440, 960);
      const t0 = performance.now();
      createRefractiveGlass({ mode: 0, frost: 35, dispersion: 45 })(big);
      const dt = performance.now() - t0;
      console.log(`[tasteUpgrade timing] refractiveGlass 1440x960 (frost=35): ${dt.toFixed(1)}ms`);
      // Allow headroom for Jest --coverage Istanbul instrumentation (~1.8x slower than raw V8).
      expect(dt).toBeLessThan(2500);
    });
  });
});

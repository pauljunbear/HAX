import {
  ALT_DARKROOM_EFFECT,
  ALT_DARKROOM_SWATCHES,
  ALT_PROCESS_NAMES,
  createAltDarkroom,
} from '../altDarkroom';
import {
  BLIND_DEBOSS_EFFECT,
  BLIND_DEBOSS_SWATCHES,
  createBlindDeboss,
  DEBOSS_MATERIALS,
} from '../blindDeboss';
import { createDctSculptor, DCT_MODES, DCT_SCULPTOR_EFFECT } from '../dctSculptor';
import {
  createRefractiveGlass,
  REFRACTIVE_GLASS_EFFECT,
  REFRACTIVE_MODES,
} from '../refractiveGlass';
import { createThinFilm, THIN_FILM_EFFECT, THIN_FILM_MODES, THIN_FILM_SWATCHES } from '../thinFilm';
import type { EffectConfig, KonvaImageData } from '../types';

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

function makePortraitProxy(width = 64, height = 64): KonvaImageData {
  return makeImage(width, height, (x, y) => {
    const u = x / width;
    const v = y / height;
    const dx = u - 0.5;
    const dy = v - 0.45;
    const d = Math.hypot(dx * 1.15, dy);
    const inFace = d < 0.28;
    const stripe = (x + y) % 10 < 5 ? 18 : -14;
    if (inFace) {
      const shade = Math.max(0, 1 - d * 2.2);
      return [
        Math.min(255, Math.max(0, Math.round(130 + shade * 105 + stripe * 0.4))),
        Math.min(255, Math.max(0, Math.round(92 + shade * 82 + stripe * 0.35))),
        Math.min(255, Math.max(0, Math.round(74 + shade * 68 + stripe * 0.3))),
        255,
      ];
    }
    const bg = Math.round(32 + v * 165 + (u > 0.65 ? 36 : 0));
    const r = Math.min(255, Math.max(0, bg + (u < 0.35 ? 24 : -10)));
    const g = Math.min(255, Math.max(0, bg - 4 + stripe * 0.45));
    const b = Math.min(255, Math.max(0, bg + (u > 0.65 ? 48 : -8)));
    return [r, g, b, 255];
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

function meanRGB(img: KonvaImageData, x0 = 0, y0 = 0, x1 = img.width, y1 = img.height) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      r += img.data[i];
      g += img.data[i + 1];
      b += img.data[i + 2];
      n++;
    }
  }
  return [r / n, g / n, b / n] as const;
}

function assertValidQuickPillEnum(config: EffectConfig, settingId: string, expectedCount: number) {
  const setting = config.settings?.find(s => s.id === settingId);
  expect(setting).toBeDefined();
  expect(setting?.label).toContain(' (0=');
  expect(setting?.max).toBe(expectedCount - 1);
  const parts = setting!.label.split(' (0=')[1].replace(/\)$/, '').split(', ');
  expect(parts.length).toBe(expectedCount);
}

describe('Pillar 3B: Physical Optics, Signal Processing & Handmade Darkroom', () => {
  const base = makePortraitProxy(64, 64);

  describe('Metadata & QuickPills conventions', () => {
    it('exports valid enum labels and swatch maps for all 5 effects', () => {
      assertValidQuickPillEnum(REFRACTIVE_GLASS_EFFECT, 'mode', REFRACTIVE_MODES.length);
      assertValidQuickPillEnum(THIN_FILM_EFFECT, 'mode', THIN_FILM_MODES.length);
      assertValidQuickPillEnum(DCT_SCULPTOR_EFFECT, 'mode', DCT_MODES.length);
      assertValidQuickPillEnum(BLIND_DEBOSS_EFFECT, 'material', DEBOSS_MATERIALS.length);
      assertValidQuickPillEnum(ALT_DARKROOM_EFFECT, 'process', ALT_PROCESS_NAMES.length);

      expect(REFRACTIVE_GLASS_EFFECT.category).toBe('Special FX');
      expect(THIN_FILM_EFFECT.category).toBe('Color');
      expect(DCT_SCULPTOR_EFFECT.category).toBe('Special FX');
      expect(BLIND_DEBOSS_EFFECT.category).toBe('Texture');
      expect(ALT_DARKROOM_EFFECT.category).toBe('Studios');

      expect(Object.keys(THIN_FILM_SWATCHES)).toHaveLength(THIN_FILM_MODES.length);
      expect(Object.keys(BLIND_DEBOSS_SWATCHES)).toHaveLength(DEBOSS_MATERIALS.length);
      expect(Object.keys(ALT_DARKROOM_SWATCHES)).toHaveLength(ALT_PROCESS_NAMES.length);
    });
  });

  describe('Refractive Glass', () => {
    it('is deterministic and handles sparse settings across all 5 glass modes', () => {
      const sparse = cloneImg(base);
      createRefractiveGlass({})(sparse);
      expect(meanAbsDiff(sparse.data, base.data)).toBeGreaterThan(2);

      const outputs: Uint8ClampedArray[] = [];
      for (let mode = 0; mode < REFRACTIVE_MODES.length; mode++) {
        const a = cloneImg(base);
        const b = cloneImg(base);
        createRefractiveGlass({ mode })(a);
        createRefractiveGlass({ mode })(b);
        expect(a.data).toEqual(b.data);
        expect(meanAbsDiff(a.data, base.data)).toBeGreaterThan(1.5);
        outputs.push(a.data);
      }
      for (let i = 0; i < outputs.length; i++) {
        for (let j = i + 1; j < outputs.length; j++) {
          expect(meanAbsDiff(outputs[i], outputs[j])).toBeGreaterThan(1.5);
        }
      }
    });

    it('separates R and B via chromatic dispersion on an achromatic sharp edge', () => {
      const edge = makeImage(64, 64, x => {
        const v = x < 32 ? 15 : 240;
        return [v, v, v, 255];
      });
      const dispersive = cloneImg(edge);
      createRefractiveGlass({
        mode: 0,
        pitch: 12,
        refraction: 85,
        dispersion: 100,
        frost: 0,
      })(dispersive);

      let maxRB = 0;
      for (let i = 0; i < dispersive.data.length; i += 4) {
        maxRB = Math.max(maxRB, Math.abs(dispersive.data[i] - dispersive.data[i + 2]));
      }
      expect(maxRB).toBeGreaterThan(18);

      const achromatic = cloneImg(edge);
      createRefractiveGlass({
        mode: 0,
        pitch: 12,
        refraction: 85,
        dispersion: 0,
        frost: 0,
      })(achromatic);
      let maxAchromaticRB = 0;
      for (let i = 0; i < achromatic.data.length; i += 4) {
        maxAchromaticRB = Math.max(
          maxAchromaticRB,
          Math.abs(achromatic.data[i] - achromatic.data[i + 2])
        );
      }
      // Slight Fresnel cool tint is bounded to a few bytes while R/B refraction matches.
      expect(maxAchromaticRB).toBeLessThan(12);
    });

    it('keeps transparent silhouettes transparent', () => {
      const cut = makeImage(48, 48, (x, y) => {
        const inside = Math.hypot(x - 24, y - 24) < 10;
        return inside ? [200, 140, 110, 255] : [0, 0, 0, 0];
      });
      createRefractiveGlass({ mode: 3, refraction: 75, dispersion: 60 })(cut);
      // Far exterior corners must remain strictly transparent.
      expect(cut.data[3]).toBe(0);
      expect(cut.data[(47 * 48 + 47) * 4 + 3]).toBe(0);
    });

    it('avoids chromatic edge spikes on a uniform RGB silhouette over transparency', () => {
      const sil = makeImage(64, 32, x => (x < 32 ? [200, 120, 60, 255] : [0, 0, 0, 0]));
      createRefractiveGlass({
        mode: 0,
        pitch: 12,
        refraction: 75,
        dispersion: 100,
        frost: 0,
      })(sil);
      for (let i = 0; i < sil.data.length; i += 4) {
        if (sil.data[i + 3] === 0) continue;
        // Must stay close to (200, 120, 60) with modest caustic/Fresnel variation — never spiking R>230 or dropping G<85.
        expect(sil.data[i]).toBeGreaterThan(175);
        expect(sil.data[i]).toBeLessThan(230);
        expect(sil.data[i + 1]).toBeGreaterThan(95);
        expect(sil.data[i + 2]).toBeGreaterThan(40);
      }
    });
  });

  describe('Thin-Film Optics', () => {
    it('preserves input RGBA identically when opacity is 0', () => {
      for (let mode = 0; mode < THIN_FILM_MODES.length; mode++) {
        const img = cloneImg(base);
        createThinFilm({ mode, opacity: 0, iridescence: 100 })(img);
        expect(img.data).toEqual(base.data);
      }
    });

    it('is deterministic, preserves alpha, and produces distinct modes & thickness shifts', () => {
      const alphaImg = makeImage(48, 48, (x, y) => [
        (x * 5) & 255,
        (y * 5) & 255,
        140,
        x < 10 ? 0 : y < 20 ? 128 : 255,
      ]);
      const outputs: Uint8ClampedArray[] = [];
      for (let mode = 0; mode < THIN_FILM_MODES.length; mode++) {
        const a = cloneImg(alphaImg);
        const b = cloneImg(alphaImg);
        createThinFilm({ mode })(a);
        createThinFilm({ mode })(b);
        expect(a.data).toEqual(b.data);
        for (let i = 3; i < a.data.length; i += 4) {
          expect(a.data[i]).toBe(alphaImg.data[i]);
        }
        outputs.push(a.data);
      }
      for (let i = 0; i < outputs.length; i++) {
        for (let j = i + 1; j < outputs.length; j++) {
          expect(meanAbsDiff(outputs[i], outputs[j])).toBeGreaterThan(2);
        }
      }

      const t1 = cloneImg(base);
      const t2 = cloneImg(base);
      createThinFilm({ mode: 0, thickness: 220 })(t1);
      createThinFilm({ mode: 0, thickness: 640 })(t2);
      expect(meanAbsDiff(t1.data, t2.data)).toBeGreaterThan(6);

      const sparse = cloneImg(base);
      createThinFilm({})(sparse);
      expect(meanAbsDiff(sparse.data, base.data)).toBeGreaterThan(3);
    });

    it('produces a smooth monotonic ramp with zero OPD modulo wrap seam at high thickness', () => {
      const ramp = makeImage(256, 8, x => [x, x, x, 255]);
      for (const [mode, thickness] of [
        [0, 900],
        [1, 600],
      ] as const) {
        const out = cloneImg(ramp);
        createThinFilm({ mode, thickness, relief: 55, iridescence: 78, metallic: 60 })(out);
        let maxJump = 0;
        const row = 4 * 256;
        for (let x = 1; x < 256; x++) {
          const i0 = (row + x - 1) * 4;
          const i1 = (row + x) * 4;
          const jump = Math.max(
            Math.abs(out.data[i1] - out.data[i0]),
            Math.abs(out.data[i1 + 1] - out.data[i0 + 1]),
            Math.abs(out.data[i1 + 2] - out.data[i0 + 2])
          );
          if (jump > maxJump) maxJump = jump;
        }
        // Prior modulo wrap jumped 46–79 RGB units in 1px; clamped 6400nm LUT stays smooth!
        expect(maxJump).toBeLessThan(28);
      }
    });
  });

  describe('DCT Sculptor', () => {
    it('achieves accurate DCT/Haar round-trip when strength, chromaCrush, and ringing are 0', () => {
      for (let mode = 0; mode < DCT_MODES.length; mode++) {
        const img = cloneImg(base);
        createDctSculptor({ mode, strength: 0, chromaCrush: 0, ringing: 0 })(img);
        expect(meanAbsDiff(img.data, base.data)).toBeLessThan(2.0);
      }
    });

    it('keeps Wavelet Ghost exact identity at strength=0, chromaCrush=0 even with ringing=100', () => {
      const img = cloneImg(base);
      createDctSculptor({ mode: 3, strength: 0, chromaCrush: 0, ringing: 100 })(img);
      expect(img.data).toEqual(base.data);
    });

    it('is deterministic, preserves transparent silhouettes, and differentiates all 5 modes', () => {
      const alphaImg = makeImage(40, 40, (x, y) => {
        if (x < 10 || y < 10) return [0, 0, 0, 0];
        return [(x * 6) & 255, (y * 6) & 255, ((x + y) * 3) & 255, x < 16 ? 120 : 255];
      });
      const sparse = cloneImg(base);
      createDctSculptor({})(sparse);
      expect(meanAbsDiff(sparse.data, base.data)).toBeGreaterThan(1.5);

      const outputs: Uint8ClampedArray[] = [];
      for (let mode = 0; mode < DCT_MODES.length; mode++) {
        const a = cloneImg(alphaImg);
        const b = cloneImg(alphaImg);
        createDctSculptor({ mode, strength: 78, freqCutoff: 4, chromaCrush: 75, ringing: 60 })(a);
        createDctSculptor({ mode, strength: 78, freqCutoff: 4, chromaCrush: 75, ringing: 60 })(b);
        expect(a.data).toEqual(b.data);
        for (let i = 3; i < a.data.length; i += 4) {
          expect(a.data[i]).toBe(alphaImg.data[i]);
        }
        outputs.push(a.data);
      }

      for (let i = 0; i < outputs.length; i++) {
        for (let j = i + 1; j < outputs.length; j++) {
          expect(meanAbsDiff(outputs[i], outputs[j])).toBeGreaterThan(1.0);
        }
      }
    });
  });

  describe('Blind Deboss', () => {
    it('responds directionally to lightAngle on a raised disc', () => {
      const disc = makeImage(64, 64, (x, y) => {
        const d = Math.hypot(x - 32, y - 32);
        const v = d < 16 ? 225 : 40;
        return [v, v, v, 255];
      });
      const leftLit = cloneImg(disc);
      const rightLit = cloneImg(disc);
      createBlindDeboss({ material: 3, lightAngle: 180, elevation: 25, depth: 85, paperTooth: 0 })(
        leftLit
      );
      createBlindDeboss({ material: 3, lightAngle: 0, elevation: 25, depth: 85, paperTooth: 0 })(
        rightLit
      );

      expect(meanAbsDiff(leftLit.data, rightLit.data)).toBeGreaterThan(6);
      // Left edge of disc should be brighter under left lighting than under right lighting.
      const leftEdgeL = meanRGB(leftLit, 14, 28, 19, 36);
      const leftEdgeR = meanRGB(rightLit, 14, 28, 19, 36);
      expect(leftEdgeL[0]).toBeGreaterThan(leftEdgeR[0]);
    });

    it('is deterministic, preserves alpha, and distinguishes all 5 materials', () => {
      const sparse = cloneImg(base);
      createBlindDeboss({})(sparse);
      expect(meanAbsDiff(sparse.data, base.data)).toBeGreaterThan(5);

      const alphaImg = makeImage(40, 40, (x, y) => [
        Math.round((x / 40) * 255),
        Math.round((y / 40) * 255),
        120,
        x < 8 ? 0 : 210,
      ]);
      const outputs: Uint8ClampedArray[] = [];
      for (let material = 0; material < DEBOSS_MATERIALS.length; material++) {
        const a = cloneImg(alphaImg);
        const b = cloneImg(alphaImg);
        createBlindDeboss({ material })(a);
        createBlindDeboss({ material })(b);
        expect(a.data).toEqual(b.data);
        for (let i = 3; i < a.data.length; i += 4) {
          expect(a.data[i]).toBe(alphaImg.data[i]);
        }
        outputs.push(a.data);
      }
      for (let i = 0; i < outputs.length; i++) {
        for (let j = i + 1; j < outputs.length; j++) {
          expect(meanAbsDiff(outputs[i], outputs[j])).toBeGreaterThan(4);
        }
      }
    });

    it('keeps flat Gold Foil regions clean without salt-and-pepper sparkle', () => {
      const flat = makeImage(64, 64, () => [140, 140, 140, 255]);
      createBlindDeboss({ material: 1, depth: 65, paperTooth: 40 })(flat);
      let maxNeighborDiff = 0;
      for (let y = 2; y < 62; y++) {
        for (let x = 2; x < 62; x++) {
          const i = (y * 64 + x) * 4;
          const r = (y * 64 + x + 1) * 4;
          maxNeighborDiff = Math.max(maxNeighborDiff, Math.abs(flat.data[i] - flat.data[r]));
        }
      }
      expect(maxNeighborDiff).toBeLessThan(55);
    });
  });

  describe('Alt Darkroom', () => {
    it('is deterministic by seed, preserves alpha, and differentiates all 5 processes', () => {
      const sparse = cloneImg(base);
      createAltDarkroom({})(sparse);
      expect(meanAbsDiff(sparse.data, base.data)).toBeGreaterThan(5);

      const alphaImg = makeImage(48, 48, (x, y) => [
        Math.round((x / 48) * 255),
        Math.round((y / 48) * 255),
        130,
        y < 6 ? 0 : 190,
      ]);
      const outputs: Uint8ClampedArray[] = [];
      for (let process = 0; process < ALT_PROCESS_NAMES.length; process++) {
        const a = cloneImg(alphaImg);
        const b = cloneImg(alphaImg);
        createAltDarkroom({ process, seed: 42 })(a);
        createAltDarkroom({ process, seed: 42 })(b);
        expect(a.data).toEqual(b.data);
        for (let i = 3; i < a.data.length; i += 4) {
          expect(a.data[i]).toBe(alphaImg.data[i]);
        }
        outputs.push(a.data);
      }

      for (let i = 0; i < outputs.length; i++) {
        for (let j = i + 1; j < outputs.length; j++) {
          expect(meanAbsDiff(outputs[i], outputs[j])).toBeGreaterThan(5);
        }
      }

      // Changing seed varies the hand-brushed emulsion border deterministically.
      const s1 = cloneImg(base);
      const s2 = cloneImg(base);
      createAltDarkroom({ process: 0, border: 70, seed: 11 })(s1);
      createAltDarkroom({ process: 0, border: 70, seed: 77 })(s2);
      expect(meanAbsDiff(s1.data, s2.data)).toBeGreaterThan(0.3);
    });

    it('renders Prussian blue cyanotype shadows and orthochromatic wet-plate response', () => {
      const cyano = cloneImg(base);
      createAltDarkroom({ process: 0, border: 0 })(cyano);
      const cMean = meanRGB(cyano);
      expect(cMean[2]).toBeGreaterThan(cMean[0] + 20);

      // Pure red vs pure blue patches of equal 8-bit brightness under Wet-Plate Collodion.
      const split = makeImage(48, 32, x => (x < 24 ? [220, 40, 40, 255] : [40, 40, 220, 255]));
      createAltDarkroom({ process: 4, border: 0, grain: 0 })(split);
      const redSide = meanRGB(split, 4, 8, 20, 24);
      const blueSide = meanRGB(split, 28, 8, 44, 24);
      const redLum = 0.299 * redSide[0] + 0.587 * redSide[1] + 0.114 * redSide[2];
      const blueLum = 0.299 * blueSide[0] + 0.587 * blueSide[1] + 0.114 * blueSide[2];
      expect(blueLum).toBeGreaterThan(redLum + 35);
    });

    it('creates bright Mackie edge lines in Sabattier Solarize', () => {
      const split = makeImage(64, 32, x => {
        const v = x < 32 ? 25 : 230;
        return [v, v, v, 255];
      });
      createAltDarkroom({ process: 1, border: 0, grain: 0 })(split);
      const leftFlat = meanRGB(split, 6, 12, 16, 20)[0];
      const rightFlat = meanRGB(split, 48, 12, 58, 20)[0];
      const edgeBand = meanRGB(split, 30, 12, 34, 20)[0];
      expect(edgeBand).toBeGreaterThan(Math.min(leftFlat, rightFlat) + 15);
    });
  });
});

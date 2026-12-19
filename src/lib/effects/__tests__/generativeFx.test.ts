import { createKineticType, KINETIC_PALETTES, KINETIC_TYPE_EFFECT } from '../kineticType';
import { createPlotterFlow, PLOTTER_FLOW_EFFECT, PLOTTER_PALETTES } from '../plotterFlow';
import { createStippleField, STIPPLE_FIELD_EFFECT, STIPPLE_PALETTES } from '../stippleField';
import { createThreadLoom, THREAD_LOOM_EFFECT, THREAD_PALETTES } from '../threadLoom';
import { createTuringPrint, TURING_PALETTES, TURING_PRINT_EFFECT } from '../turingPrint';
import type { KonvaFilterFunction, KonvaImageData } from '../types';
import { canExportSvg, exportRecipeToSvg, VECTOR_EFFECT_IDS } from '../../export/svgExport';

/** Create a rich shaded portrait-like synthetic test photo with contours, gradient, and alpha holes. */
function makePortraitTestImage(
  width: number,
  height: number,
  withAlphaHoles = false
): KonvaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.44;
  const rx = width * 0.24;
  const ry = height * 0.34;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Soft studio backdrop gradient
      let lum = 0.88 - (y / height) * 0.26 - Math.abs(x / width - 0.5) * 0.16;

      // Sculpted head oval with dramatic side lighting
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d2 = nx * nx + ny * ny;
      if (d2 < 1.0) {
        const nz = Math.sqrt(1 - d2);
        const shade = Math.max(0.08, nx * -0.52 + ny * -0.25 + nz * 0.82);
        lum = 0.14 + shade * 0.72;
        // Eyes
        const el = Math.hypot(
          (x - (cx - rx * 0.36)) / (rx * 0.16),
          (y - (cy - ry * 0.12)) / (ry * 0.08)
        );
        const er = Math.hypot(
          (x - (cx + rx * 0.36)) / (rx * 0.16),
          (y - (cy - ry * 0.12)) / (ry * 0.08)
        );
        if (el < 1 || er < 1) lum = 0.08;
        // Lip curve
        const mouth = Math.hypot((x - cx) / (rx * 0.32), (y - (cy + ry * 0.36)) / (ry * 0.06));
        if (mouth < 1) lum = 0.16;
      }

      // Shoulders silhouette
      const snx = (x - cx) / (width * 0.44);
      const sny = (y - height * 0.96) / (height * 0.32);
      if (snx * snx + sny * sny < 1.0) {
        lum = 0.11 + Math.max(0, 1 - Math.abs(snx)) * 0.14;
      }

      const v = Math.max(0, Math.min(255, Math.round(lum * 255)));
      const off = (y * width + x) * 4;
      data[off] = Math.min(255, Math.round(v * 1.04));
      data[off + 1] = v;
      data[off + 2] = Math.max(0, Math.round(v * 0.94));
      data[off + 3] = 255;

      if (withAlphaHoles) {
        if (x < 6 && y < 6) data[off + 3] = 0;
        else if (x >= width - 6 && y < 6) data[off + 3] = 128;
      }
    }
  }
  return { width, height, data };
}

function cloneImage(img: KonvaImageData): KonvaImageData {
  return {
    width: img.width,
    height: img.height,
    data: new Uint8ClampedArray(img.data),
  };
}

function countDiffAndRange(
  orig: KonvaImageData,
  out: KonvaImageData
): { diffPixels: number; uniqueLumBuckets: number } {
  let diffPixels = 0;
  const buckets = new Set<number>();
  for (let i = 0; i < orig.data.length; i += 4) {
    if (
      orig.data[i] !== out.data[i] ||
      orig.data[i + 1] !== out.data[i + 1] ||
      orig.data[i + 2] !== out.data[i + 2]
    ) {
      diffPixels++;
    }
    const lum = Math.round(
      (out.data[i] * 0.299 + out.data[i + 1] * 0.587 + out.data[i + 2] * 0.114) / 16
    );
    buckets.add(lum);
  }
  return { diffPixels, uniqueLumBuckets: buckets.size };
}

interface EffectEntry {
  id: string;
  config: typeof TURING_PRINT_EFFECT;
  palettes: readonly { name: string; ink: readonly number[]; paper: readonly number[] }[];
  modeKey: string;
  modeCount: number;
  factory: (settings?: Record<string, number>) => KonvaFilterFunction;
}

const EFFECTS: EffectEntry[] = [
  {
    id: 'turingPrint',
    config: TURING_PRINT_EFFECT,
    palettes: TURING_PALETTES,
    modeKey: 'style',
    modeCount: 5,
    factory: createTuringPrint,
  },
  {
    id: 'plotterFlow',
    config: PLOTTER_FLOW_EFFECT,
    palettes: PLOTTER_PALETTES,
    modeKey: 'mode',
    modeCount: 4,
    factory: createPlotterFlow,
  },
  {
    id: 'stippleField',
    config: STIPPLE_FIELD_EFFECT,
    palettes: STIPPLE_PALETTES,
    modeKey: 'mode',
    modeCount: 4,
    factory: createStippleField,
  },
  {
    id: 'kineticType',
    config: KINETIC_TYPE_EFFECT,
    palettes: KINETIC_PALETTES,
    modeKey: 'mode',
    modeCount: 5,
    factory: createKineticType,
  },
  {
    id: 'threadLoom',
    config: THREAD_LOOM_EFFECT,
    palettes: THREAD_PALETTES,
    modeKey: 'mode',
    modeCount: 4,
    factory: createThreadLoom,
  },
];

describe('Pillar 3A Generative & Vector FX', () => {
  const baseSmall = makePortraitTestImage(160, 120, true);

  test('all 5 configs expose QuickPills enum labels and palette swatches', () => {
    for (const fx of EFFECTS) {
      expect(fx.config.label.length).toBeGreaterThan(2);
      expect(fx.palettes.length).toBeGreaterThanOrEqual(4);
      for (const pal of fx.palettes) {
        expect(pal.ink.length).toBe(3);
        expect(pal.paper.length).toBe(3);
      }
      const modeSetting = fx.config.settings?.find(s => s.id === fx.modeKey);
      const palSetting = fx.config.settings?.find(s => s.id === 'palette');
      expect(modeSetting?.label).toMatch(/\(0=.*,\s*1=/);
      expect(palSetting?.label).toMatch(/\(0=.*,\s*1=/);
    }
  });

  for (const fx of EFFECTS) {
    describe(fx.id, () => {
      test('handles sparse settings {} deterministically and preserves exact alpha', () => {
        const a = cloneImage(baseSmall);
        const b = cloneImage(baseSmall);
        fx.factory({})(a);
        fx.factory({})(b);

        expect(a.data).toEqual(b.data);

        // Alpha must match source pixel-for-pixel, and alpha=0 pixels stay untouched
        for (let i = 0; i < baseSmall.data.length; i += 4) {
          expect(a.data[i + 3]).toBe(baseSmall.data[i + 3]);
          if (baseSmall.data[i + 3] === 0) {
            expect(a.data[i]).toBe(baseSmall.data[i]);
            expect(a.data[i + 1]).toBe(baseSmall.data[i + 1]);
            expect(a.data[i + 2]).toBe(baseSmall.data[i + 2]);
          }
        }
      });

      test('every mode renders non-blank, visually distinctive output', () => {
        const hashes = new Set<string>();
        for (let m = 0; m < fx.modeCount; m++) {
          const img = cloneImage(baseSmall);
          fx.factory({ [fx.modeKey]: m, seed: 42 })(img);
          const { diffPixels, uniqueLumBuckets } = countDiffAndRange(baseSmall, img);
          expect(diffPixels).toBeGreaterThan(baseSmall.width * baseSmall.height * 0.25);
          expect(uniqueLumBuckets).toBeGreaterThanOrEqual(3);

          // Sample a small deterministic fingerprint to confirm modes genuinely differ
          let h = 0;
          for (let i = 0; i < img.data.length; i += 64) {
            h = (Math.imul(h, 31) + img.data[i]) | 0;
          }
          hashes.add(String(h));
        }
        expect(hashes.size).toBe(fx.modeCount);
      });

      test('changing seed produces deterministic variation', () => {
        const a = cloneImage(baseSmall);
        const b = cloneImage(baseSmall);
        fx.factory({ seed: 11 })(a);
        fx.factory({ seed: 77 })(b);
        let diffs = 0;
        for (let i = 0; i < a.data.length; i += 4) {
          if (
            a.data[i] !== b.data[i] ||
            a.data[i + 1] !== b.data[i + 1] ||
            a.data[i + 2] !== b.data[i + 2]
          ) {
            diffs++;
          }
        }
        expect(diffs).toBeGreaterThan(50);
      });
    });
  }

  describe('Unified SVG Exporter', () => {
    test('VECTOR_EFFECT_IDS matches the 4 vector-exportable effects', () => {
      expect(Array.from(VECTOR_EFFECT_IDS).sort()).toEqual([
        'kineticType',
        'plotterFlow',
        'stippleField',
        'threadLoom',
      ]);
    });

    test('canExportSvg respects visibility, opacity, and non-vector layers', () => {
      expect(canExportSvg([])).toBe(false);
      expect(canExportSvg([{ effectId: 'turingPrint', visible: true, opacity: 1 }])).toBe(false);
      expect(canExportSvg([{ effectId: 'plotterFlow', visible: false, opacity: 1 }])).toBe(false);
      expect(canExportSvg([{ effectId: 'plotterFlow', visible: true, opacity: 0 }])).toBe(false);
      expect(canExportSvg([{ effectId: 'stippleField', visible: true, opacity: 0.8 }])).toBe(true);
      expect(exportRecipeToSvg(baseSmall, [{ effectId: 'turingPrint' }])).toBeNull();
    });

    test('exports valid standalone SVG for all 4 vector engines across every mode', () => {
      const specs: { id: string; modeKey: string; modes: number; expectTag: RegExp[] }[] = [
        { id: 'plotterFlow', modeKey: 'mode', modes: 4, expectTag: [/<path /] },
        { id: 'stippleField', modeKey: 'mode', modes: 4, expectTag: [/<circle |<ellipse /] },
        {
          id: 'kineticType',
          modeKey: 'mode',
          modes: 5,
          expectTag: [/<rect |<path |<circle |<polygon /],
        },
        { id: 'threadLoom', modeKey: 'mode', modes: 4, expectTag: [/<line |<path /] },
      ];

      for (const spec of specs) {
        for (let m = 0; m < spec.modes; m++) {
          const svg = exportRecipeToSvg(baseSmall, [
            {
              effectId: spec.id,
              settings: { [spec.modeKey]: m, seed: 42 },
              visible: true,
              opacity: 1,
            },
          ]);
          expect(svg).not.toBeNull();
          expect(svg!.startsWith('<svg ')).toBe(true);
          expect(svg!.endsWith('</svg>')).toBe(true);
          expect(svg).toContain(`viewBox="0 0 ${baseSmall.width} ${baseSmall.height}"`);
          for (const re of spec.expectTag) {
            expect(svg).toMatch(re);
          }
          expect(svg!.length).toBeGreaterThan(200);
        }
      }

      // Constellation specifically includes <line elements
      const constellationSvg = exportRecipeToSvg(baseSmall, [
        { effectId: 'stippleField', settings: { mode: 2, seed: 42 }, visible: true, opacity: 1 },
      ]);
      expect(constellationSvg).toContain('<line ');
      expect(constellationSvg).toContain('<circle ');

      // Thread Loom Circular includes <line chords; Op-Art Wave includes <path waves
      const loomSvg = exportRecipeToSvg(baseSmall, [
        {
          effectId: 'threadLoom',
          settings: { mode: 0, threads: 300, seed: 42 },
          visible: true,
          opacity: 1,
        },
      ]);
      const moireSvg = exportRecipeToSvg(baseSmall, [
        { effectId: 'threadLoom', settings: { mode: 2, seed: 42 }, visible: true, opacity: 1 },
      ]);
      expect(loomSvg).toContain('<line ');
      expect(moireSvg).toContain('<path ');
    });

    test('handles zero-dimension, 1x1, and tiny 6x6 inputs safely without NaN or negative coords', () => {
      const zeroImages: KonvaImageData[] = [
        { width: 0, height: 0, data: new Uint8ClampedArray(0) },
        { width: 0, height: 5, data: new Uint8ClampedArray(0) },
        { width: 5, height: 0, data: new Uint8ClampedArray(0) },
      ];
      for (const id of Array.from(VECTOR_EFFECT_IDS)) {
        for (const img of zeroImages) {
          const svg = exportRecipeToSvg(img, [{ effectId: id, settings: { mode: 3 } }]);
          expect(svg).toBe(
            '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>'
          );
          expect(svg).not.toContain('NaN');
        }
      }

      // 1x1 stippleField emits exactly 1 dot, not 1,782
      const img1x1: KonvaImageData = {
        width: 1,
        height: 1,
        data: new Uint8ClampedArray([20, 20, 20, 255]),
      };
      const stipple1x1 = exportRecipeToSvg(img1x1, [
        { effectId: 'stippleField', settings: { mode: 0 } },
      ])!;
      expect((stipple1x1.match(/<circle /g) ?? []).length).toBe(1);

      // 6x6 Frame Loom emits zero negative line coordinates
      const img6x6 = makePortraitTestImage(6, 6);
      const frame6x6 = exportRecipeToSvg(img6x6, [
        { effectId: 'threadLoom', settings: { mode: 1, pins: 60, threads: 200 } },
      ])!;
      expect(frame6x6).not.toMatch(/[xy][12]="-/);
      expect(frame6x6).not.toContain('NaN');

      // Constellation emits zero invisible stroke-opacity="0" lines
      const constellationSvg = exportRecipeToSvg(baseSmall, [
        { effectId: 'stippleField', settings: { mode: 2, seed: 42 }, visible: true, opacity: 1 },
      ])!;
      expect(constellationSvg).not.toContain('stroke-opacity="0"');

      // Op-Art Wave seeds congruent mod 37 produce distinct results
      const wA = cloneImage(baseSmall);
      const wB = cloneImage(baseSmall);
      createThreadLoom({ mode: 2, seed: 5 })(wA);
      createThreadLoom({ mode: 2, seed: 42 })(wB);
      expect(wA.data).not.toEqual(wB.data);

      // Plotter Flow Single-Line Spiral respects seed & photoColor
      const sA = exportRecipeToSvg(baseSmall, [
        { effectId: 'plotterFlow', settings: { mode: 1, seed: 5, palette: 4 } },
      ])!;
      const sB = exportRecipeToSvg(baseSmall, [
        { effectId: 'plotterFlow', settings: { mode: 1, seed: 42, palette: 4 } },
      ])!;
      expect(sA).not.toBe(sB);
    });

    test('turingPrint scale slider stays live across 1..3 on 800x600', () => {
      const img800 = makePortraitTestImage(800, 600);
      const a = cloneImage(img800);
      const b = cloneImage(img800);
      createTuringPrint({ scale: 1, iterations: 60, seed: 42 })(a);
      createTuringPrint({ scale: 3, iterations: 60, seed: 42 })(b);
      let diffs = 0;
      for (let i = 0; i < a.data.length; i += 16) {
        if (a.data[i] !== b.data[i]) diffs++;
      }
      expect(diffs).toBeGreaterThan(200);
    });
  });

  test('CPU timing benchmark at 320x240 and 640x480', () => {
    const img320 = makePortraitTestImage(320, 240);
    const img640 = makePortraitTestImage(640, 480);
    const report: string[] = [];

    for (const fx of EFFECTS) {
      const a = cloneImage(img320);
      const t0 = performance.now();
      fx.factory({})(a);
      const dt320 = performance.now() - t0;

      const b = cloneImage(img640);
      const t1 = performance.now();
      fx.factory({})(b);
      const dt640 = performance.now() - t1;

      report.push(`${fx.id}: 320x240=${dt320.toFixed(1)}ms, 640x480=${dt640.toFixed(1)}ms`);
      expect(dt320).toBeLessThan(1500);
      expect(dt640).toBeLessThan(3500);
    }
    console.log('[generativeFx timing]\n' + report.join('\n'));
  });
});

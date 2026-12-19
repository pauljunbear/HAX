import { strFromU8, unzipSync } from 'fflate';
import { createAsciiArt } from '../../effects/ascii';
import { buildKineticSvg, createKineticType } from '../../effects/kineticType';
import { computeTuringFields, evalTuringLoads } from '../../effects/turingPrint';
import type { KonvaImageData } from '../../effects/types';
import {
  buildInkPlatesZip,
  canExportPlates,
  extractInkPlates,
  PLATE_EFFECT_IDS,
  type InkPlate,
} from '../plateExport';
import { canExportSvg, escapeXml, exportRecipeToSvg, optimizePlotterPaths } from '../svgExport';

function makePortraitImage(width = 64, height = 64): KonvaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.45;
  const rx = width * 0.28;
  const ry = height * 0.34;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d2 = nx * nx + ny * ny;
      let r = 215 - (y / height) * 80;
      let g = 195 - (x / width) * 65;
      let b = 175 - (y / height) * 40;
      if (d2 < 1) {
        const shade = Math.max(0.08, Math.sqrt(1 - d2) * 0.85 - nx * 0.35);
        r = 35 + shade * 195;
        g = 28 + shade * 160;
        b = 26 + shade * 135;
      }
      data[i] = Math.max(0, Math.min(255, Math.round(r)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function cloneImage(img: KonvaImageData): KonvaImageData {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function hasBlackInkInRegion(
  plate: InkPlate,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): boolean {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const off = (y * plate.width + x) * 4;
      if (plate.data[off] === 0 && plate.data[off + 1] === 0 && plate.data[off + 2] === 0) {
        return true;
      }
    }
  }
  return false;
}

function assertMonochromeMaster(plate: InkPlate, srcW: number, srcH: number): void {
  expect(plate.width).toBeGreaterThan(srcW);
  expect(plate.height).toBeGreaterThan(srcH);
  expect(plate.data.length).toBe(plate.width * plate.height * 4);
  expect(plate.coveragePct).toBeGreaterThanOrEqual(0);
  expect(plate.coveragePct).toBeLessThanOrEqual(100);
  expect(plate.inkHex).toMatch(/^#[0-9a-f]{6}$/i);

  // Every pixel must be monochrome black-ink-on-white RGBA with full opacity
  for (let i = 0; i < plate.data.length; i += 4) {
    expect(plate.data[i]).toBe(plate.data[i + 1]);
    expect(plate.data[i + 1]).toBe(plate.data[i + 2]);
    expect(plate.data[i + 3]).toBe(255);
  }

  // Registration margin corner quadrants must contain crisp black crop/crosshair marks
  const mX = Math.floor((plate.width - srcW) / 2);
  const mY = Math.floor((plate.height - srcH) / 2);
  expect(hasBlackInkInRegion(plate, 0, 0, mX, mY)).toBe(true); // top-left
  expect(hasBlackInkInRegion(plate, plate.width - mX, 0, plate.width, mY)).toBe(true); // top-right
  expect(hasBlackInkInRegion(plate, 0, plate.height - mY, mX, plate.height)).toBe(true); // bottom-left
  expect(
    hasBlackInkInRegion(plate, plate.width - mX, plate.height - mY, plate.width, plate.height)
  ).toBe(true); // bottom-right
}

function fakeEncodePng(plate: InkPlate): Uint8Array {
  // Minimal fake PNG signature + plate dims metadata bytes for archive verification
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, plate.width & 255, plate.height & 255]);
}

describe('Printmaker Ink-Plate Separations (plateExport)', () => {
  const sample = makePortraitImage(48, 48);

  test('canExportPlates respects visibility, opacity, and PLATE_EFFECT_IDS', () => {
    expect(Array.from(PLATE_EFFECT_IDS).sort()).toEqual([
      'altDarkroom',
      'overprint',
      'risoPrint',
      'turingPrint',
    ]);
    expect(canExportPlates([{ effectId: 'risoPrint' }])).toBe(true);
    expect(canExportPlates([{ effectId: 'risoPrint', visible: false }])).toBe(false);
    expect(canExportPlates([{ effectId: 'overprint', opacity: 0 }])).toBe(false);
    expect(canExportPlates([{ effectId: 'turingPrint', opacity: 0.5 }])).toBe(true);
    expect(canExportPlates([{ effectId: 'gaussianBlur' }])).toBe(false);
    expect(
      extractInkPlates({ width: 0, height: 0, data: new Uint8ClampedArray(0) }, [
        { effectId: 'risoPrint' },
      ])
    ).toBeNull();
  });

  test('extracts 2-color and 3-color CMY Risograph drums with registration marks', () => {
    const duo = extractInkPlates(sample, [
      { effectId: 'risoPrint', settings: { palette: 0, screen: 0, dotSize: 5 } },
    ]);
    expect(duo).not.toBeNull();
    expect(duo!.effectId).toBe('risoPrint');
    expect(duo!.plates).toHaveLength(2);
    expect(duo!.plates[0].name).toContain('Federal Blue');
    expect(duo!.plates[1].name).toContain('Fluorescent Pink');
    duo!.plates.forEach(p => {
      assertMonochromeMaster(p, sample.width, sample.height);
      expect(p.coveragePct).toBeGreaterThan(0);
    });

    const cmy = extractInkPlates(sample, [
      { effectId: 'risoPrint', settings: { palette: 4, screen: 2, dotSize: 4 } },
    ]);
    expect(cmy).not.toBeNull();
    expect(cmy!.plates).toHaveLength(3);
    cmy!.plates.forEach(p => {
      assertMonochromeMaster(p, sample.width, sample.height);
      expect(p.coveragePct).toBeGreaterThan(0);
    });
  });

  test('extracts overprint, altDarkroom (single + Gum 3-coat), and turingPrint plates', async () => {
    const over = extractInkPlates(sample, [
      { effectId: 'overprint', settings: { separation: 55, grain: 20 } },
    ]);
    expect(over).not.toBeNull();
    expect(over!.plates).toHaveLength(2);
    over!.plates.forEach(p => assertMonochromeMaster(p, sample.width, sample.height));

    // Gum Bichromate -> 3 mineral coats: Ochre, Burnt Sienna, Indigo
    const gum = extractInkPlates(sample, [{ effectId: 'altDarkroom', settings: { process: 2 } }]);
    expect(gum).not.toBeNull();
    expect(gum!.plates).toHaveLength(3);
    expect(gum!.plates.map(p => p.name)).toEqual([
      'Ochre Coat',
      'Burnt Sienna Coat',
      'Indigo Coat',
    ]);
    gum!.plates.forEach(p => assertMonochromeMaster(p, sample.width, sample.height));

    // Cyanotype, Sabattier, Platinum, Collodion -> 1 UV exposure plate
    for (const process of [0, 1, 3, 4]) {
      const uv = extractInkPlates(sample, [
        { effectId: 'altDarkroom', settings: { process, exposure: 10, contrast: 1.3, grain: 25 } },
      ]);
      expect(uv).not.toBeNull();
      expect(uv!.plates).toHaveLength(1);
      assertMonochromeMaster(uv!.plates[0], sample.width, sample.height);
      expect(uv!.plates[0].coveragePct).toBeGreaterThan(0);
    }

    // Risograph alternate palettes & screen modes (lines / grain)
    for (const [palette, screen] of [
      [1, 1],
      [2, 2],
      [3, 0],
    ]) {
      const r = extractInkPlates(sample, [
        { effectId: 'risoPrint', settings: { palette, screen, dotSize: 6, paperGrain: 30 } },
      ]);
      expect(r).not.toBeNull();
      expect(r!.plates.length).toBeGreaterThanOrEqual(2);
      r!.plates.forEach(p => assertMonochromeMaster(p, sample.width, sample.height));
    }

    // Unsupported stack returns null from buildInkPlatesZip
    expect(await buildInkPlatesZip(sample, [{ effectId: 'brightness' }], fakeEncodePng)).toBeNull();

    // Turing Print -> Primary + Accent matching shared computeTuringFields/evalTuringLoads exactly
    const turingSettings = { style: 0, palette: 2, iterations: 40, seed: 42 };
    const turing = extractInkPlates(sample, [
      { effectId: 'turingPrint', settings: turingSettings },
    ]);
    expect(turing).not.toBeNull();
    expect(turing!.plates).toHaveLength(2);
    expect(turing!.plates[0].name).toBe('Primary Ink Plate');
    expect(turing!.plates[1].name).toBe('Accent Ink Plate');
    turing!.plates.forEach(p => assertMonochromeMaster(p, sample.width, sample.height));

    const fields = computeTuringFields(sample, turingSettings);
    const margin = Math.round((turing!.plates[0].width - sample.width) / 2);
    const loads: [number, number, number] = [0, 0, 0];
    for (const [x, y] of [
      [12, 14],
      [24, 24],
      [36, 30],
    ]) {
      evalTuringLoads(fields, x, y, loads);
      const off = ((y + margin) * turing!.plates[0].width + (x + margin)) * 4;
      expect(turing!.plates[0].data[off]).toBe(Math.round((1 - loads[0]) * 255));
      expect(turing!.plates[1].data[off]).toBe(Math.round((1 - loads[1]) * 255));
    }
  });

  test('buildInkPlatesZip packages valid PK ZIP with PNG drums, manifest, and README', async () => {
    const zipBytes = await buildInkPlatesZip(
      sample,
      [{ effectId: 'risoPrint', settings: { palette: 4, misregistration: 35 } }],
      fakeEncodePng
    );
    expect(zipBytes).not.toBeNull();
    // Standard ZIP magic header "PK\x03\x04"
    expect(zipBytes![0]).toBe(0x50);
    expect(zipBytes![1]).toBe(0x4b);

    const files = unzipSync(zipBytes!);
    const names = Object.keys(files).sort();
    expect(names).toEqual([
      '01-blue.png',
      '02-fluorescent-pink.png',
      '03-sunflower-yellow.png',
      'README-print-shop.txt',
      'print-manifest.json',
    ]);

    const manifest = JSON.parse(strFromU8(files['print-manifest.json']));
    expect(manifest.effectId).toBe('risoPrint');
    expect(manifest.sourceWidth).toBe(sample.width);
    expect(manifest.sourceHeight).toBe(sample.height);
    expect(manifest.plates).toHaveLength(3);
    expect(manifest.plates[0].filename).toBe('01-blue.png');
    expect(manifest.plates[0].inkHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.misregistrationSetting).toBe(35);

    const readme = strFromU8(files['README-print-shop.txt']);
    expect(readme).toContain('01-blue.png');
    expect(readme).toContain('crop marks');
  });
});

describe('AxiDraw Pen-Plotter Path Optimizer (svgExport)', () => {
  test('reduces pen-up travel distance significantly with path reversal while preserving count', () => {
    // Intentionally scrambled zig-zag paths bouncing between (0,0) and (500,500)
    const rawSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" width="500" height="500">',
      '<g stroke="#000" fill="none">',
      '<path d="M500 500 L480 480" stroke-width="1"/>',
      '<path d="M20 20 L0 0" stroke-width="1"/>',
      '<path d="M480 470 L460 450" stroke-width="1"/>',
      '<path d="M40 40 L20 20" stroke-width="1"/>',
      '<path d="M460 440 L440 420" stroke-width="1"/>',
      '<path d="M60 60 L40 40" stroke-width="1"/>',
      '</g></svg>',
    ].join('');

    const result = optimizePlotterPaths(rawSvg);
    expect(result.pathCount).toBe(6);
    expect(result.optimizedTravel).toBeLessThan(result.originalTravel * 0.5);
    expect(result.svg.startsWith('<svg ')).toBe(true);
    expect(result.svg.endsWith('</svg>')).toBe(true);
    expect((result.svg.match(/<path /g) ?? []).length).toBe(6);
    // First path should be reversed to start at (0,0) directly from AxiDraw home
    expect(result.svg).toContain('d="M0 0 L20 20"');
  });

  test('reverses <line> and <polyline> elements accurately while preserving attributes', () => {
    const rawSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">',
      '<g>',
      '<line x1="200" y1="200" x2="180" y2="180" stroke="#f00" stroke-opacity="0.5"/>',
      '<line x1="20" y1="20" x2="0" y2="0" stroke="#f00" stroke-opacity="0.5"/>',
      '</g>',
      '<g>',
      '<polyline points="200,200 190,190 180,180" stroke="#00f" fill="none"/>',
      '<polyline points="20,20 10,10 0,0" stroke="#00f" fill="none"/>',
      '</g></svg>',
    ].join('');

    const res = optimizePlotterPaths(rawSvg);
    expect(res.pathCount).toBe(4);
    expect(res.optimizedTravel).toBeLessThan(res.originalTravel);
    expect(res.svg).toContain('x1="0" y1="0" x2="20" y2="20"');
    expect(res.svg).toContain('points="0,0 10,10 20,20"');
    expect(res.svg).toContain('stroke="#00f"');
    expect(res.svg).toContain('stroke-opacity="0.5"');
  });

  test('rejects relative lowercase l paths and never interleaves different pen styles', () => {
    // Lowercase relative `l` must NOT be parsed as absolute coords or reversed.
    const relSvg =
      '<svg xmlns="http://www.w3.org/2000/svg"><g><path d="M50 50 l20 0"/><path d="M10 10 l10 0"/></g></svg>';
    const relRes = optimizePlotterPaths(relSvg);
    expect(relRes.pathCount).toBe(0);
    expect(relRes.svg).toBe(relSvg);

    // Paths with different stroke colors must stay grouped in their original paint-order runs.
    const multiColorSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg"><g>',
      '<path d="M100 100 L90 90" stroke="#f00"/>',
      '<path d="M10 10 L0 0" stroke="#00f"/>',
      '<path d="M120 120 L110 110" stroke="#f00"/>',
      '</g></svg>',
    ].join('');
    const multiRes = optimizePlotterPaths(multiColorSvg);
    const strokes = [...multiRes.svg.matchAll(/stroke="([^"]+)"/g)].map(m => m[1]);
    expect(strokes).toEqual(['#f00', '#00f', '#f00']);
  });

  test('exportRecipeToSvg optimizes plotterFlow paths and wraps layer opacity < 1', () => {
    const sample = makePortraitImage(64, 64);
    const unopt = exportRecipeToSvg(
      sample,
      [{ effectId: 'plotterFlow', settings: { mode: 0, seed: 42 }, visible: true, opacity: 1 }],
      { optimizePlotter: false }
    )!;
    const opt = exportRecipeToSvg(sample, [
      { effectId: 'plotterFlow', settings: { mode: 0, seed: 42 }, visible: true, opacity: 1 },
    ])!;
    const stats = optimizePlotterPaths(unopt);
    expect(stats.pathCount).toBeGreaterThan(0);
    expect(stats.optimizedTravel).toBeLessThanOrEqual(stats.originalTravel);
    expect(opt).toBe(stats.svg);

    const faded = exportRecipeToSvg(sample, [
      { effectId: 'plotterFlow', settings: { mode: 0, seed: 42 }, visible: true, opacity: 0.5 },
    ])!;
    expect(faded).toContain('<g opacity="0.5">');
    expect(canExportSvg([{ effectId: 'kineticType', text: 'HELLO', visible: true }])).toBe(true);
  });
});

describe('Custom Text in ASCII Art & Kinetic Type', () => {
  const sample = makePortraitImage(64, 64);

  test('createAsciiArt preserves exact byte-identical default output and renders custom text', () => {
    const a = cloneImage(sample);
    const b = cloneImage(sample);
    const c = cloneImage(sample);
    const d = cloneImage(sample);

    createAsciiArt({ scale: 2, charset: 0, colorMode: 0 })(a);
    createAsciiArt({ scale: 2, charset: 0, colorMode: 0 }, undefined)(b);
    createAsciiArt({ scale: 2, charset: 0, colorMode: 0 }, '')(c);
    createAsciiArt({ scale: 2, charset: 0, colorMode: 0 }, '   ')(d);

    expect(b.data).toEqual(a.data);
    expect(c.data).toEqual(a.data);
    expect(d.data).toEqual(a.data);

    const custom = cloneImage(sample);
    createAsciiArt({ scale: 2, charset: 0, colorMode: 0 }, 'IMHAX')(custom);
    expect(custom.data).not.toEqual(a.data);

    // Every printable supported symbol renders cleanly
    const allChars = cloneImage(sample);
    createAsciiArt(
      { scale: 2, charset: 0, colorMode: 2 },
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 !?&*+-/:#@.'
    )(allChars);
    expect(allChars.data).not.toEqual(a.data);
  });

  test('createKineticType & buildKineticSvg keep byte-identical default and emit XML-safe stroke paths', () => {
    const rDefault = cloneImage(sample);
    const rEmpty = cloneImage(sample);
    const rSpace = cloneImage(sample);
    const rCustom = cloneImage(sample);

    createKineticType({ mode: 0, cellSize: 12, seed: 42 })(rDefault);
    createKineticType({ mode: 0, cellSize: 12, seed: 42 }, '')(rEmpty);
    createKineticType({ mode: 0, cellSize: 12, seed: 42 }, '   ')(rSpace);
    createKineticType({ mode: 0, cellSize: 12, seed: 42 }, 'TOKYO 2026')(rCustom);

    expect(rEmpty.data).toEqual(rDefault.data);
    expect(rSpace.data).toEqual(rDefault.data);
    expect(rCustom.data).not.toEqual(rDefault.data);

    const svgDefault = buildKineticSvg(sample, { mode: 0, cellSize: 12, seed: 42 });
    const svgEmpty = buildKineticSvg(sample, { mode: 0, cellSize: 12, seed: 42 }, '');
    const svgSpace = buildKineticSvg(sample, { mode: 0, cellSize: 12, seed: 42 }, '   ');
    expect(svgEmpty).toBe(svgDefault);
    expect(svgSpace).toBe(svgDefault);

    // Custom text generates single-stroke AxiDraw <path> letters and escapes XML cleanly
    const svgSpecial = exportRecipeToSvg(sample, [
      {
        effectId: 'kineticType',
        settings: { mode: 0, cellSize: 12, seed: 42 },
        text: 'A&B<C>',
        visible: true,
        opacity: 1,
      },
    ])!;
    expect(svgSpecial).toContain('<path d="M');
    expect(svgSpecial).toContain('data-custom-text="A&amp;BC"');
    expect(svgSpecial).not.toContain('<C>');
    expect(svgSpecial).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
    expect(svgSpecial).not.toContain('NaN');
    expect(escapeXml('A&B<C>"\'')).toBe('A&amp;B&lt;C&gt;&quot;&apos;');
  });
});

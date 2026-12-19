import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  effectsConfig,
  effectCategories,
  getEffectCategory,
  getEffectSettings,
  getFilterConfig,
  ensureKonvaInitialized,
  hiddenLegacyEffects,
} from '../registry';
import { FILM_STOCKS } from '../filmStocksData';
import { applyEffect } from '../cpuRuntime';
import { buildSpecs as buildSpecsMeta, type EffectResolver } from '../renderStackMeta';
import { buildSpecs } from '../renderStack';
import * as barrel from '../../effects';
import * as palettes from '../config/palettes';
import { DARKROOM_EFFECT } from '../film/development';
import { CLARITY_EFFECT } from '../pro/clarity';
import { COLORBALANCE_EFFECT } from '../pro/colorBalance';
import { SPLITTONE_EFFECT } from '../pro/splitTone';
import { PROMIST_EFFECT } from '../pro/proMist';
import { GRADND_EFFECT } from '../pro/gradND';
import { HSLSECONDARY_EFFECT } from '../pro/hslSecondary';
import { EXPOSURE_EFFECT } from '../pro/exposure';
import { CHANNELMIXER_EFFECT } from '../pro/channelMixer';
import { BLEACHBYPASS_EFFECT } from '../pro/bleachBypass';
import { SURFACEBLUR_EFFECT } from '../pro/surfaceBlur';
import { DYE_TRANSFER_EFFECT, CROSS_SCREEN_EFFECT, SILVER_PRINT_EFFECT } from '../darkroom';
import { LINOCUT_EFFECT, OVERPRINT_EFFECT } from '../printmaking';
import { PRESS_EFFECT } from '../pressScreen';
import {
  ADVANCED_DITHERING_EFFECT,
  DITHER_ALGORITHM_NAMES,
  DITHER_FIXED_PALETTES,
  DITHER_PALETTE_NAMES,
} from '../dithering';
import { RISO_PALETTES, RISO_PRINT_EFFECT, RISO_SCREEN_NAMES } from '../risograph';
import { ASCII_ART_EFFECT, ASCII_CHARSET_NAMES, ASCII_COLOR_NAMES } from '../ascii';
import {
  PIXEL_CASCADE_EFFECT,
  PIXEL_SORT_DIRECTION_NAMES,
  PIXEL_SORT_KEY_NAMES,
  PIXEL_SORT_ORDER_NAMES,
} from '../pixelSort';
import { ENGRAVING_EFFECT, ENGRAVING_MODE_NAMES, ENGRAVING_PALETTES } from '../engraving';
import { TURING_PALETTES, TURING_PRINT_EFFECT } from '../turingPrint';
import { PLOTTER_FLOW_EFFECT, PLOTTER_PALETTES } from '../plotterFlow';
import { STIPPLE_FIELD_EFFECT, STIPPLE_PALETTES } from '../stippleField';
import { KINETIC_PALETTES, KINETIC_TYPE_EFFECT } from '../kineticType';
import { THREAD_LOOM_EFFECT, THREAD_PALETTES } from '../threadLoom';
import { REFRACTIVE_GLASS_EFFECT } from '../refractiveGlass';
import { THIN_FILM_EFFECT, THIN_FILM_SWATCHES } from '../thinFilm';
import { DCT_SCULPTOR_EFFECT } from '../dctSculptor';
import { BLIND_DEBOSS_EFFECT, BLIND_DEBOSS_SWATCHES } from '../blindDeboss';
import { ALT_DARKROOM_EFFECT, ALT_DARKROOM_SWATCHES } from '../altDarkroom';
import { applyLayer } from '../../performance/LayerPipeline';
import type { EffectConfig } from '../types';

const EFFECTS_DIR = path.resolve(__dirname, '..');
const LIB_DIR = path.resolve(EFFECTS_DIR, '..');

const sha256 = (value: unknown) =>
  crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const collectRuntimeImports = (filePath: string): string[] => {
  const source = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const isTypeOnly =
        clause?.isTypeOnly === true ||
        (clause !== undefined &&
          !clause.name &&
          clause.namedBindings !== undefined &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.every(el => el.isTypeOnly));
      if (!isTypeOnly) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!node.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return specifiers;
};

const adaptPro = (
  eff: {
    label: string;
    category: string;
    settings: ReadonlyArray<{
      id: string;
      label: string;
      min: number;
      max: number;
      default: number;
      step: number;
      description?: string;
    }>;
  },
  category?: string
): EffectConfig =>
  JSON.parse(
    JSON.stringify({
      label: eff.label,
      category: category ?? eff.category,
      settings: eff.settings.map(s => ({
        id: s.id,
        label: s.label,
        min: s.min,
        max: s.max,
        defaultValue: s.default,
        step: s.step,
        description: s.description,
      })),
    })
  );

const makeGradientImage = (width = 24, height = 24) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x / (width - 1)) * 255);
      data[i + 1] = Math.round((y / (height - 1)) * 255);
      data[i + 2] = Math.round(((x + y) / (width + height - 2)) * 255);
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
};

describe('effects split — registry purity and parity', () => {
  it('preserves all 133 effectsConfig entries byte-for-byte in exact key order', async () => {
    expect(Object.keys(effectsConfig)).toHaveLength(133);
    expect(sha256(effectsConfig)).toBe(
      '92737126bc96ed33e242e7b1fd2cc6fb86e4e50c7fcab913c27770eb36a2e3e5'
    );
    expect(getFilterConfig()).toBe(effectsConfig);
    expect(barrel.effectsConfig).toBe(effectsConfig);
    expect(barrel.FILM_STOCKS).toBe(FILM_STOCKS);
    expect(barrel.applyEffect).toBe(applyEffect);
    expect(getEffectCategory('brightness')).toBe('Adjust');
    expect(getEffectSettings('brightness')).toEqual(effectsConfig.brightness.settings);
    expect(getEffectSettings(null)).toEqual([]);
    expect(hiddenLegacyEffects.has('sepia')).toBe(true);
    expect(Object.keys(effectCategories).length).toBeGreaterThan(0);
    await expect(ensureKonvaInitialized()).resolves.toBeUndefined();
  });

  it('preserves frozen FILM_STOCKS data byte-for-byte and unifiedFilm presetNames parity', () => {
    expect(FILM_STOCKS).toHaveLength(28);
    expect(sha256(FILM_STOCKS)).toBe(
      '1a6ca964915ca3220f1f3f07ea2fc7bcf58ac290450d7be3418582def678d1fb'
    );
    expect(effectsConfig.unifiedFilm.presetNames).toEqual(
      FILM_STOCKS.map(s => s.displayName ?? s.name)
    );
    const presetSetting = effectsConfig.unifiedFilm.settings?.find(s => s.id === 'preset');
    expect(presetSetting?.max).toBe(FILM_STOCKS.length - 1);
  });

  it('keeps pure metadata descriptors in sync with engine module descriptors and palettes', () => {
    const directPairs: Array<[string, EffectConfig]> = [
      ['darkroom', DARKROOM_EFFECT],
      ['dyeTransfer', DYE_TRANSFER_EFFECT],
      ['crossScreen', CROSS_SCREEN_EFFECT],
      ['silverPrint', SILVER_PRINT_EFFECT],
      ['overprint', OVERPRINT_EFFECT],
      ['linocut', LINOCUT_EFFECT],
      ['risoPrint', RISO_PRINT_EFFECT],
      ['pixelCascade', PIXEL_CASCADE_EFFECT],
      ['engraving', ENGRAVING_EFFECT],
      ['turingPrint', TURING_PRINT_EFFECT],
      ['plotterFlow', PLOTTER_FLOW_EFFECT],
      ['stippleField', STIPPLE_FIELD_EFFECT],
      ['kineticType', KINETIC_TYPE_EFFECT],
      ['threadLoom', THREAD_LOOM_EFFECT],
      ['refractiveGlass', REFRACTIVE_GLASS_EFFECT],
      ['thinFilm', THIN_FILM_EFFECT],
      ['dctSculptor', DCT_SCULPTOR_EFFECT],
      ['blindDeboss', BLIND_DEBOSS_EFFECT],
      ['altDarkroom', ALT_DARKROOM_EFFECT],
      ['pressScreen', PRESS_EFFECT],
      ['asciiArt', ASCII_ART_EFFECT],
      ['advancedDithering', ADVANCED_DITHERING_EFFECT],
      ['clarity', adaptPro(CLARITY_EFFECT)],
      ['exposure', adaptPro(EXPOSURE_EFFECT)],
      ['colorBalance', adaptPro(COLORBALANCE_EFFECT)],
      ['splitTone', adaptPro(SPLITTONE_EFFECT)],
      ['hslSecondary', adaptPro(HSLSECONDARY_EFFECT)],
      ['channelMixer', adaptPro(CHANNELMIXER_EFFECT)],
      ['proMist', adaptPro(PROMIST_EFFECT, 'Special FX')],
      ['gradND', adaptPro(GRADND_EFFECT, 'Special FX')],
      ['bleachBypass', adaptPro(BLEACHBYPASS_EFFECT, 'Special FX')],
      ['surfaceBlur', adaptPro(SURFACEBLUR_EFFECT, 'Special FX')],
    ];

    for (const [id, expected] of directPairs) {
      expect(effectsConfig[id]).toEqual(JSON.parse(JSON.stringify(expected)));
    }

    expect(palettes.ASCII_CHARSET_NAMES).toEqual(ASCII_CHARSET_NAMES);
    expect(palettes.ASCII_COLOR_NAMES).toEqual(ASCII_COLOR_NAMES);
    expect(palettes.DITHER_ALGORITHM_NAMES).toEqual(DITHER_ALGORITHM_NAMES);
    expect(palettes.DITHER_PALETTE_NAMES).toEqual(DITHER_PALETTE_NAMES);
    expect(palettes.DITHER_FIXED_PALETTES).toEqual(DITHER_FIXED_PALETTES);
    expect(palettes.ENGRAVING_MODE_NAMES).toEqual(ENGRAVING_MODE_NAMES);
    expect(palettes.ENGRAVING_PALETTES).toEqual(
      ENGRAVING_PALETTES.map(({ name, ink, paper }) => ({ name, ink, paper }))
    );
    expect(palettes.PIXEL_SORT_DIRECTION_NAMES).toEqual(PIXEL_SORT_DIRECTION_NAMES);
    expect(palettes.PIXEL_SORT_KEY_NAMES).toEqual(PIXEL_SORT_KEY_NAMES);
    expect(palettes.PIXEL_SORT_ORDER_NAMES).toEqual(PIXEL_SORT_ORDER_NAMES);
    expect(palettes.RISO_SCREEN_NAMES).toEqual(RISO_SCREEN_NAMES);
    expect(palettes.RISO_PALETTES).toEqual(RISO_PALETTES.map(({ name, inks }) => ({ name, inks })));
    expect(palettes.TURING_PALETTES).toEqual(
      TURING_PALETTES.map(({ name, ink, accent, paper }) => ({
        name,
        ink,
        ...(accent ? { accent } : {}),
        paper,
      }))
    );
    expect(palettes.PLOTTER_PALETTES).toEqual(
      PLOTTER_PALETTES.map(({ name, ink, paper }) => ({ name, ink, paper }))
    );
    expect(palettes.STIPPLE_PALETTES).toEqual(
      STIPPLE_PALETTES.map(({ name, ink, paper }) => ({ name, ink, paper }))
    );
    expect(palettes.KINETIC_PALETTES).toEqual(
      KINETIC_PALETTES.map(({ name, ink, paper }) => ({ name, ink, paper }))
    );
    expect(palettes.THREAD_PALETTES).toEqual(
      THREAD_PALETTES.map(({ name, ink, accent, paper }) => ({
        name,
        ink,
        ...(accent ? { accent } : {}),
        paper,
      }))
    );
    expect(palettes.THIN_FILM_SWATCHES).toEqual(THIN_FILM_SWATCHES);
    expect(palettes.BLIND_DEBOSS_SWATCHES).toEqual(BLIND_DEBOSS_SWATCHES);
    expect(palettes.ALT_DARKROOM_SWATCHES).toEqual(ALT_DARKROOM_SWATCHES);
  });

  it('enforces zero runtime engine imports in registry.ts, config/*.ts, filmStocksData.ts, and renderStackMeta.ts', () => {
    const registryImports = collectRuntimeImports(path.join(EFFECTS_DIR, 'registry.ts'));
    for (const spec of registryImports) {
      expect(spec === './categories' || spec === './legacy' || spec.startsWith('./config/')).toBe(
        true
      );
    }

    const configDir = path.join(EFFECTS_DIR, 'config');
    for (const file of fs.readdirSync(configDir).filter(f => f.endsWith('.ts'))) {
      const fullPath = path.join(configDir, file);
      expect(collectRuntimeImports(fullPath)).toEqual([]);
      expect(fs.readFileSync(fullPath, 'utf8').split('\n').length).toBeLessThanOrEqual(1000);
    }

    const filmStocksImports = collectRuntimeImports(path.join(EFFECTS_DIR, 'filmStocksData.ts'));
    expect(filmStocksImports.length).toBe(5);
    for (const spec of filmStocksImports) {
      expect(spec.startsWith('./film/stocks/')).toBe(true);
      const stockPath = path.join(EFFECTS_DIR, `${spec}.ts`);
      expect(collectRuntimeImports(stockPath)).toEqual([]);
    }

    const renderStackMetaImports = collectRuntimeImports(
      path.join(EFFECTS_DIR, 'renderStackMeta.ts')
    );
    expect(renderStackMetaImports).toEqual(['./registry']);

    const enginesDir = path.join(EFFECTS_DIR, 'engines');
    for (const file of fs.readdirSync(enginesDir).filter(f => f.endsWith('.ts'))) {
      const lines = fs.readFileSync(path.join(enginesDir, file), 'utf8').split('\n').length;
      expect(lines).toBeLessThanOrEqual(1000);
    }

    const barrelLines = fs
      .readFileSync(path.join(LIB_DIR, 'effects.ts'), 'utf8')
      .split('\n').length;
    expect(barrelLines).toBeLessThan(80);
  });

  it('produces identical deterministic pixel output across representative engines and renderStackMeta', async () => {
    const cases: Array<{ effectId: string; settings: Record<string, number> }> = [
      { effectId: 'brightness', settings: { value: 25 } },
      { effectId: 'contrast', settings: { value: 30 } },
      { effectId: 'hue', settings: { value: 45 } },
      { effectId: 'unifiedFilm', settings: { preset: 1, strength: 1, grain: 0.4, seed: 7 } },
      { effectId: 'unifiedFilm', settings: { preset: 6, strength: 1, grain: 0.3, seed: 11 } },
      { effectId: 'unifiedGlitch', settings: { preset: 0, amount: 10, seed: 3 } },
      { effectId: 'unifiedPrint', settings: { preset: 0, colorCount: 3, seed: 5 } },
      { effectId: 'unifiedWarp', settings: { preset: 1, amount: 0.5 } },
      { effectId: 'unifiedBlur', settings: { preset: 0, radius: 4 } },
      { effectId: 'unifiedGlow', settings: { preset: 0, intensity: 0.6 } },
      { effectId: 'unifiedSketch', settings: { style: 0, density: 80 } },
      { effectId: 'unifiedPattern', settings: { pattern: 0, size: 6 } },
      { effectId: 'unifiedVintage', settings: { preset: 0, intensity: 0.8, seed: 2 } },
      { effectId: 'unifiedMono', settings: { tone: 1, contrast: 15 } },
      { effectId: 'clarity', settings: { amount: 40, radius: 3, protectTones: 0.5 } },
      { effectId: 'proMist', settings: { strength: 0.6, radius: 6, warmth: 0.2 } },
      { effectId: 'y2kChrome', settings: { intensity: 0.7, tint: 0.5 } },
      { effectId: 'brokenGlass', settings: { cracks: 6, displacement: 8, seed: 4 } },
      { effectId: 'frostedGlass', settings: { blur: 4, clarity: 0.2, seed: 4 } },
      { effectId: 'cutout', settings: { levels: 5, edgeStrength: 0.4 } },
      { effectId: 'orton', settings: { blur: 4, brightness: 0.2, glow: 0.5 } },
      { effectId: 'sharpen', settings: { value: 3, opacity: 1 } },
    ];

    for (const tc of cases) {
      const a = makeGradientImage();
      const b = makeGradientImage();
      const specsA = await buildSpecs([tc]);
      const specsB = await buildSpecsMeta([tc], applyEffect as unknown as EffectResolver);
      expect(specsA).toHaveLength(1);
      expect(specsB).toHaveLength(1);
      expect(specsA[0].sig).toBe(specsB[0].sig);
      applyLayer(a, specsA[0]);
      applyLayer(b, specsB[0]);
      expect(a.data).toEqual(b.data);
    }
  });
});

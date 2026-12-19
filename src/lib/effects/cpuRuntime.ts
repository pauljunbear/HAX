import { withOpacity } from '../performance/LayerPipeline';
import type { FilterParams, KonvaFilterFunction } from './types';
import { Blur, Contrast, HSL, Invert, Pixelate, Sepia } from './basicFilters';
import { createDarkroom } from './film/development';
import { applyColorBalance } from './pro/colorBalance';
import { applySplitTone } from './pro/splitTone';
import { applyProMist } from './pro/proMist';
import { applyGradND } from './pro/gradND';
import { applyHslSecondary } from './pro/hslSecondary';
import { applyExposure } from './pro/exposure';
import { applyChannelMixer } from './pro/channelMixer';
import { applyBleachBypass } from './pro/bleachBypass';
import { applySurfaceBlur } from './pro/surfaceBlur';
import { createDyeTransfer, createCrossScreen, createSilverPrint } from './darkroom';
import { createLinocut, createOverprint } from './printmaking';
import { createPressScreen } from './pressScreen';
import { createAdvancedDithering } from './dithering';
import { createRisoPrint } from './risograph';
import { createAsciiArt } from './ascii';
import { createPixelCascade } from './pixelSort';
import { createEngraving } from './engraving';
import {
  createRemasteredClarity,
  createRemasteredOilPainting,
  createRemasteredStainedGlass,
  createRemasteredVoronoi,
  createRemasteredWatercolor,
} from './remaster';
import { createTuringPrint } from './turingPrint';
import { createPlotterFlow } from './plotterFlow';
import { createStippleField } from './stippleField';
import { createKineticType } from './kineticType';
import { createThreadLoom } from './threadLoom';
import { createRefractiveGlass } from './refractiveGlass';
import { createThinFilm } from './thinFilm';
import { createDctSculptor } from './dctSculptor';
import { createBlindDeboss } from './blindDeboss';
import { createAltDarkroom } from './altDarkroom';
import { runPro } from './engines/helpers';
import {
  createBrightnessEffect,
  createSaturationEffect,
  createGrayscaleEffect,
  createBlackAndWhiteEffect,
  createUnifiedMonoEffect,
  createDuotoneEffect,
  createColorQuantizationEffect,
  createHeatmapEffect,
  createColorTemperatureEffect,
  createSelectiveColorEffect,
  createDehazeEffect,
  createToneCurveEffect,
  createGradientMapEffect,
  createCinematicLutEffect,
  createRelightEffect,
  createThermalPaletteEffect,
  createPosterizeFallback,
  createThresholdFallback,
} from './engines/colorEngines';
import {
  createUnifiedVintageEffect,
  createUnifiedFilmEffect,
  createOldPhotoEffect,
  createScratchedFilmEffect,
  createRetroRasterEffect,
} from './engines/vintageEngines';
import {
  createNoiseEffect,
  createScanLinesEffect,
  createPixelSortEffect,
  createRgbShiftEffect,
  createGlitchArtEffect,
  createAnaglyphEffect,
  createUnifiedGlitchEffect,
  createChromaticGlitchEffect,
  createChromaticGrainEffect,
  createDatabendingEffect,
  createTemporalEchoEffect,
} from './engines/glitchEngines';
import {
  createHalftoneEffect,
  createUnifiedPatternEffect,
  createDotScreenEffect,
  createUnifiedPrintEffect,
  createHalftonePatternEffect,
} from './engines/printEngines';
import {
  createRetroDitheringEffect,
  createAtkinsonDitheringEffect,
  createOrderedDitheringEffect,
  createBlueNoiseDitheringEffect,
  createRetroPaletteEffect,
} from './engines/ditherEngines';
import {
  createSwirlEffect,
  createMosaicEffect,
  createKaleidoscopeEffect,
  createUnifiedWarpEffect,
  createPixelExplosionEffect,
  createFisheyeWarpEffect,
  createKaleidoscopeFractureEffect,
  createDispersionShatterEffect,
} from './engines/warpEngines';
import {
  createOrtonFallback,
  createSharpenEffect,
  createBloomEffect,
  createUnifiedGlowEffect,
  createVignetteEffect,
  createChromaticAberrationEffect,
  createUnifiedBlurEffect,
  createHalationGlowEffect,
  createLensFlareEffect,
  createBokehEffect,
  createDepthBlurEffect,
  createTiltShiftMiniatureEffect,
} from './engines/opticsEngines';
import {
  createPencilSketchEffect,
  createUnifiedSketchEffect,
  createCrosshatchEffect,
  createEdgeDetectionEffect,
  createInkBleedEffect,
  createEtchedLinesEffect,
  createInkWashEffect,
  createPaperReliefEffect,
  createInkOutlinePopEffect,
  createPosterEdgesEffect,
  createCutoutEffect,
  createToonEffect,
  createPaperCutArtEffect,
} from './engines/artisticEngines';
import {
  createGeometricAbstraction,
  createStipplingEffect,
  createCellularAutomataEffect,
} from './engines/generativeEngines';
import {
  createY2kChromeEffect,
  createFractalNoiseEffect,
  createCircuitBoardEffect,
  createLiquidMetalEffect,
  createIridescentSheenEffect,
  createCrystalFacetEffect,
  createNeuralDreamEffect,
  createHolographicInterferenceEffect,
  createMagneticFieldEffect,
  createDoubleExposureEffect,
  createTopographicContoursEffect,
  createWeavePatternEffect,
} from './engines/creativeEngines';
import {
  createBrokenGlassEffect,
  createFrostedGlassEffect,
  createBioluminescenceEffect,
  createNeonGlowEdgesEffect,
} from './engines/glassEngines';

export const applyEffect = async (
  effectName: string | null,
  settings: Record<string, number>,
  customText?: string
  // Return the Konva Filter function and parameters object
): Promise<[KonvaFilterFunction | null, FilterParams | null]> => {
  if (!effectName) return [null, null];

  try {
    switch (effectName) {
      case 'brightness':
        return [createBrightnessEffect(settings), {}];

      case 'contrast': {
        // Contrast already uses -100 to 100 range
        const contrastValue = settings.value ?? 0;
        return [Contrast as KonvaFilterFunction, { contrast: contrastValue }];
      }

      case 'saturation':
        return [createSaturationEffect(settings), {}];

      case 'hue': {
        const hueDegrees = settings.value !== undefined ? settings.value : 0;
        return [HSL as KonvaFilterFunction, { hue: hueDegrees }];
      }

      case 'blur': {
        const radius = settings.radius ?? settings.value ?? 5;
        return [Blur as KonvaFilterFunction, { blurRadius: radius }];
      }

      case 'sharpen':
        return [createSharpenEffect(settings), {}];

      case 'pixelate':
        return [
          withOpacity(Pixelate as KonvaFilterFunction, settings.opacity),
          { pixelSize: settings.pixelSize ?? 8 },
        ];

      case 'noise':
        return [createNoiseEffect(settings), {}];

      case 'threshold': {
        const value = settings.value ?? 0.5;
        return [withOpacity(createThresholdFallback(value), settings.opacity), null];
      }

      case 'posterize': {
        const levels = settings.levels ?? 4;
        const opacity = settings.opacity ?? 1;
        return [createPosterizeFallback(levels, opacity), null];
      }

      case 'grayscale':
        return [createGrayscaleEffect(), {}];

      case 'blackAndWhite':
        return [createBlackAndWhiteEffect(settings), {}];

      case 'sepia':
        return [Sepia as KonvaFilterFunction, {}];

      case 'unifiedMono':
        return [createUnifiedMonoEffect(settings), {}];

      case 'invert':
        return [Invert as KonvaFilterFunction, {}];

      // Keep custom filters for ones Konva doesn't have built-in
      case 'pencilSketch':
        return [withOpacity(createPencilSketchEffect(settings), settings.opacity), {}];
      case 'unifiedSketch':
        return [createUnifiedSketchEffect(settings), {}];
      case 'halftone':
        return [createHalftoneEffect(settings), {}];
      case 'unifiedPattern':
        return [createUnifiedPatternEffect(settings), {}];
      case 'duotone':
        return [createDuotoneEffect(settings), {}];
      case 'bloom':
        return [withOpacity(createBloomEffect(settings), settings.opacity), {}];
      case 'unifiedGlow':
        return [createUnifiedGlowEffect(settings), {}];
      case 'oilPainting': // Anisotropic Kuwahara (structure-tensor remaster)
        return [createRemasteredOilPainting(settings), {}];
      case 'geometric':
        return [withOpacity(createGeometricAbstraction(settings), settings.opacity), {}];
      case 'stippling':
        return [withOpacity(createStipplingEffect(settings), settings.opacity), {}];
      case 'cellular':
        return [withOpacity(createCellularAutomataEffect(settings), settings.opacity), {}];
      case 'vignette':
        return [createVignetteEffect(settings), {}];
      case 'chromaticAberration':
        return [withOpacity(createChromaticAberrationEffect(settings), settings.opacity), {}];
      case 'scanLines':
        return [createScanLinesEffect(settings), {}];

      // Add cases for the newly added effects
      case 'crosshatch':
        return [withOpacity(createCrosshatchEffect(settings), settings.opacity), {}];
      case 'dotScreen':
        return [withOpacity(createDotScreenEffect(settings), settings.opacity), {}];
      case 'oldPhoto':
        return [createOldPhotoEffect(settings), {}];
      case 'pixelSort':
        return [createPixelSortEffect(settings), {}];
      case 'rgbShift':
        return [createRgbShiftEffect(settings), {}];

      // --- Add cases for NEW effects ---
      case 'glitchArt':
        return [createGlitchArtEffect(settings), {}];
      case 'colorQuantization':
        return [createColorQuantizationEffect(settings), {}];
      case 'asciiArt':
        return [createAsciiArt(settings, customText), {}];
      case 'edgeDetection':
        return [withOpacity(createEdgeDetectionEffect(settings), settings.opacity), {}];
      case 'swirl':
        return [withOpacity(createSwirlEffect(settings), settings.opacity), {}];
      case 'lensFlare':
        return [withOpacity(createLensFlareEffect(settings), settings.opacity), {}];
      case 'colorTemperature':
        return [createColorTemperatureEffect(settings), {}];
      case 'mosaic':
        return [createMosaicEffect(settings), {}];
      case 'selectiveColor':
        return [createSelectiveColorEffect(settings), {}];
      case 'fractalNoise':
        return [createFractalNoiseEffect(settings), {}];
      // --- END NEW effects cases ---

      // --- Add cases for MORE UNIQUE effects ---
      case 'voronoi':
        return [createRemasteredVoronoi(settings), {}];

      case 'kaleidoscope':
        return [createKaleidoscopeEffect(settings), {}];
      case 'inkBleed':
        return [createInkBleedEffect(settings), {}];
      case 'heatmap':
        return [createHeatmapEffect(settings), {}];
      case 'anaglyph':
        return [createAnaglyphEffect(settings), {}];
      case 'iridescentSheen':
        return [createIridescentSheenEffect(settings), {}];
      case 'chromaticGrain':
        return [createChromaticGrainEffect(settings), {}];
      case 'halationGlow':
        return [createHalationGlowEffect(settings), {}];
      case 'etchedLines':
        return [createEtchedLinesEffect(settings), {}];
      case 'inkWash':
        return [createInkWashEffect(settings), {}];
      case 'retroRaster':
        return [createRetroRasterEffect(settings), {}];
      case 'crystalFacet':
        return [createCrystalFacetEffect(settings), {}];
      case 'thermalPalette':
        return [createThermalPaletteEffect(settings), {}];
      case 'darkroom':
        return [createDarkroom(settings), {}];
      case 'dyeTransfer':
        return [createDyeTransfer(settings), {}];
      case 'crossScreen':
        return [createCrossScreen(settings), {}];
      case 'silverPrint':
        return [createSilverPrint(settings), {}];
      case 'overprint':
        return [createOverprint(settings), {}];
      case 'linocut':
        return [createLinocut(settings), {}];
      case 'risoPrint':
        return [createRisoPrint(settings), {}];
      case 'pixelCascade':
        return [createPixelCascade(settings), {}];
      case 'engraving':
        return [createEngraving(settings), {}];
      case 'turingPrint':
        return [createTuringPrint(settings), {}];
      case 'plotterFlow':
        return [createPlotterFlow(settings), {}];
      case 'stippleField':
        return [createStippleField(settings), {}];
      case 'kineticType':
        return [createKineticType(settings, customText), {}];
      case 'threadLoom':
        return [createThreadLoom(settings), {}];
      case 'refractiveGlass':
        return [createRefractiveGlass(settings), {}];
      case 'thinFilm':
        return [createThinFilm(settings), {}];
      case 'dctSculptor':
        return [createDctSculptor(settings), {}];
      case 'blindDeboss':
        return [createBlindDeboss(settings), {}];
      case 'altDarkroom':
        return [createAltDarkroom(settings), {}];
      case 'pressScreen':
        return [createPressScreen(settings), {}];
      case 'paperRelief':
        return [createPaperReliefEffect(settings), {}];
      case 'inkOutlinePop':
        return [createInkOutlinePopEffect(settings), {}];
      case 'scratchedFilm':
        return [createScratchedFilmEffect(settings), {}];
      case 'circuitBoard':
        return [createCircuitBoardEffect(settings), {}];
      case 'pixelExplosion':
        return [createPixelExplosionEffect(settings), {}];
      case 'fisheyeWarp':
        return [createFisheyeWarpEffect(settings), {}];

      // --- MORE UNIQUE EFFECTS END HERE ---

      // --- NEW UNIQUE EFFECTS ---
      case 'chromaticGlitch':
        return [createChromaticGlitchEffect(settings), {}];
      case 'liquidMetal':
        return [createLiquidMetalEffect(settings), {}];
      case 'temporalEcho':
        return [createTemporalEchoEffect(settings), {}];
      case 'kaleidoscopeFracture':
        return [createKaleidoscopeFractureEffect(settings), {}];
      case 'neuralDream':
        return [createNeuralDreamEffect(settings), {}];
      case 'holographicInterference':
        return [createHolographicInterferenceEffect(settings), {}];
      case 'magneticField':
        return [createMagneticFieldEffect(settings), {}];
      case 'databending':
        return [createDatabendingEffect(settings), {}];

      // --- NEW 10 EFFECTS ---
      case 'paperCutArt':
        return [createPaperCutArtEffect(settings), {}];
      case 'tiltShiftMiniature':
        return [createTiltShiftMiniatureEffect(settings), {}];
      case 'neonGlowEdges':
        return [createNeonGlowEdgesEffect(settings), {}];
      case 'dispersionShatter':
        return [createDispersionShatterEffect(settings), {}];
      case 'retroDithering':
        return [createRetroDitheringEffect(settings), {}];
      case 'advancedDithering':
        return [createAdvancedDithering(settings), {}];
      case 'atkinsonDithering':
        return [createAtkinsonDitheringEffect(settings), {}];
      case 'orderedDithering':
        return [createOrderedDitheringEffect(settings), {}];
      case 'blueNoiseDithering':
        return [createBlueNoiseDitheringEffect(settings), {}];
      case 'halftonePattern':
        return [createHalftonePatternEffect(settings), {}];
      case 'retroPalette':
        return [createRetroPaletteEffect(settings), {}];
      case 'topographicContours':
        return [createTopographicContoursEffect(settings), {}];
      case 'weavePattern':
        return [createWeavePatternEffect(settings), {}];
      case 'bioluminescence':
        return [createBioluminescenceEffect(settings), {}];

      // --- NEW UNIFIED EFFECTS ---
      case 'unifiedGlitch':
        return [createUnifiedGlitchEffect(settings), {}];
      case 'unifiedVintage':
        return [createUnifiedVintageEffect(settings), {}];
      case 'unifiedWarp':
        return [createUnifiedWarpEffect(settings), {}];
      case 'unifiedBlur':
        return [createUnifiedBlurEffect(settings), {}];

      // --- NEW POPULAR EFFECTS ---
      case 'watercolor':
        return [createRemasteredWatercolor(settings), {}];
      case 'cutout':
        return [withOpacity(createCutoutEffect(settings), settings.opacity), {}];
      case 'stainedGlass':
        return [createRemasteredStainedGlass(settings), {}];
      case 'posterEdges':
        return [withOpacity(createPosterEdgesEffect(settings), settings.opacity), {}];
      case 'toon':
        return [createToonEffect(settings), {}];
      case 'gradientMap':
        return [createGradientMapEffect(settings), {}];
      case 'bokeh':
        return [createBokehEffect(settings), {}];
      case 'doubleExposure':
        return [createDoubleExposureEffect(settings), {}];
      case 'toneCurve':
        return [createToneCurveEffect(settings), {}];
      case 'cinematicLut':
        return [createCinematicLutEffect(settings), {}];
      case 'dehaze':
        return [createDehazeEffect(settings), {}];
      case 'depthBlur':
        return [createDepthBlurEffect(settings), {}];
      case 'relight':
        return [createRelightEffect(settings), {}];

      // 3D Effects - DISABLED due to poor user experience
      case 'threeDPlane':
      case 'threeDCube':
      case 'threeDTilt':
      case 'threeDParallax':
        console.warn(`3D effect '${effectName}' has been disabled due to poor user experience`);
        return [null, null];

      // Orton Effect Implementation
      case 'orton':
        return [createOrtonFallback(settings), null];

      // --- ANALOG/PRINT EFFECTS ---
      case 'unifiedPrint':
        return [createUnifiedPrintEffect(settings), {}];
      case 'unifiedFilm':
        return [createUnifiedFilmEffect(settings), {}];

      // --- PRO-GRADE EFFECTS (separate verified modules in effects/pro/) ---
      case 'clarity':
        return [createRemasteredClarity(settings), {}];
      case 'colorBalance':
        return [runPro(applyColorBalance, settings), {}];
      case 'splitTone':
        return [runPro(applySplitTone, settings), {}];
      case 'proMist':
        return [runPro(applyProMist, settings), {}];
      case 'gradND':
        return [runPro(applyGradND, settings), {}];
      case 'hslSecondary':
        return [runPro(applyHslSecondary, settings), {}];
      case 'exposure':
        return [runPro(applyExposure, settings), {}];
      case 'channelMixer':
        return [runPro(applyChannelMixer, settings), {}];
      case 'bleachBypass':
        return [runPro(applyBleachBypass, settings), {}];
      case 'surfaceBlur':
        return [runPro(applySurfaceBlur, settings), {}];

      // --- TRENDING EFFECTS ---
      case 'y2kChrome':
        return [createY2kChromeEffect(settings), {}];
      case 'brokenGlass':
        return [createBrokenGlassEffect(settings), {}];
      case 'frostedGlass':
        return [createFrostedGlassEffect(settings), {}];

      default:
        console.warn(`Unknown effect or no Konva filter: ${effectName}`);
        return [null, null];
    }
  } catch (error) {
    console.error(`Error getting filter for ${effectName}:`, error);
    return [null, null];
  }
};

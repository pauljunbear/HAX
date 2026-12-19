import { withOpacity } from '../performance/LayerPipeline';
import type { FilterParams, KonvaFilterFunction } from './types';

export const applyEffect = async (
  effectName: string | null,
  settings: Record<string, number>,
  customText?: string
): Promise<[KonvaFilterFunction | null, FilterParams | null]> => {
  if (!effectName) return [null, null];

  try {
    switch (effectName) {
      case 'contrast': {
        const { Contrast } = await import('./basicFilters');
        return [Contrast as KonvaFilterFunction, { contrast: settings.value ?? 0 }];
      }
      case 'hue': {
        const { HSL } = await import('./basicFilters');
        return [
          HSL as KonvaFilterFunction,
          { hue: settings.value !== undefined ? settings.value : 0 },
        ];
      }
      case 'blur': {
        const { Blur } = await import('./basicFilters');
        return [
          Blur as KonvaFilterFunction,
          { blurRadius: settings.radius ?? settings.value ?? 5 },
        ];
      }
      case 'pixelate': {
        const { Pixelate } = await import('./basicFilters');
        return [
          withOpacity(Pixelate as KonvaFilterFunction, settings.opacity),
          { pixelSize: settings.pixelSize ?? 8 },
        ];
      }
      case 'sepia': {
        const { Sepia } = await import('./basicFilters');
        return [Sepia as KonvaFilterFunction, {}];
      }
      case 'invert': {
        const { Invert } = await import('./basicFilters');
        return [Invert as KonvaFilterFunction, {}];
      }

      case 'advancedDithering': {
        const { createAdvancedDithering } = await import('./dithering');
        return [createAdvancedDithering(settings), {}];
      }
      case 'retroDithering': {
        const { createRetroDitheringEffect } = await import('./engines/ditherEngines');
        return [createRetroDitheringEffect(settings), {}];
      }
      case 'atkinsonDithering': {
        const { createAtkinsonDitheringEffect } = await import('./engines/ditherEngines');
        return [createAtkinsonDitheringEffect(settings), {}];
      }
      case 'orderedDithering': {
        const { createOrderedDitheringEffect } = await import('./engines/ditherEngines');
        return [createOrderedDitheringEffect(settings), {}];
      }
      case 'blueNoiseDithering': {
        const { createBlueNoiseDitheringEffect } = await import('./engines/ditherEngines');
        return [createBlueNoiseDitheringEffect(settings), {}];
      }
      case 'retroPalette': {
        const { createRetroPaletteEffect } = await import('./engines/ditherEngines');
        return [createRetroPaletteEffect(settings), {}];
      }

      case 'brightness':
      case 'saturation':
      case 'grayscale':
      case 'blackAndWhite':
      case 'unifiedMono':
      case 'duotone':
      case 'colorQuantization':
      case 'heatmap':
      case 'colorTemperature':
      case 'selectiveColor':
      case 'dehaze':
      case 'toneCurve':
      case 'gradientMap':
      case 'cinematicLut':
      case 'relight':
      case 'thermalPalette':
      case 'posterize':
      case 'threshold': {
        const m = await import('./engines/colorEngines');
        switch (effectName) {
          case 'brightness':
            return [m.createBrightnessEffect(settings), {}];
          case 'saturation':
            return [m.createSaturationEffect(settings), {}];
          case 'grayscale':
            return [m.createGrayscaleEffect(), {}];
          case 'blackAndWhite':
            return [m.createBlackAndWhiteEffect(settings), {}];
          case 'unifiedMono':
            return [m.createUnifiedMonoEffect(settings), {}];
          case 'duotone':
            return [m.createDuotoneEffect(settings), {}];
          case 'colorQuantization':
            return [m.createColorQuantizationEffect(settings), {}];
          case 'heatmap':
            return [m.createHeatmapEffect(settings), {}];
          case 'colorTemperature':
            return [m.createColorTemperatureEffect(settings), {}];
          case 'selectiveColor':
            return [m.createSelectiveColorEffect(settings), {}];
          case 'dehaze':
            return [m.createDehazeEffect(settings), {}];
          case 'toneCurve':
            return [m.createToneCurveEffect(settings), {}];
          case 'gradientMap':
            return [m.createGradientMapEffect(settings), {}];
          case 'cinematicLut':
            return [m.createCinematicLutEffect(settings), {}];
          case 'relight':
            return [m.createRelightEffect(settings), {}];
          case 'thermalPalette':
            return [m.createThermalPaletteEffect(settings), {}];
          case 'posterize':
            return [m.createPosterizeFallback(settings.levels ?? 4, settings.opacity ?? 1), null];
          case 'threshold':
            return [
              withOpacity(m.createThresholdFallback(settings.value ?? 0.5), settings.opacity),
              null,
            ];
        }
      }

      case 'unifiedVintage':
      case 'unifiedFilm':
      case 'oldPhoto':
      case 'scratchedFilm':
      case 'retroRaster': {
        const m = await import('./engines/vintageEngines');
        switch (effectName) {
          case 'unifiedVintage':
            return [m.createUnifiedVintageEffect(settings), {}];
          case 'unifiedFilm':
            return [m.createUnifiedFilmEffect(settings), {}];
          case 'oldPhoto':
            return [m.createOldPhotoEffect(settings), {}];
          case 'scratchedFilm':
            return [m.createScratchedFilmEffect(settings), {}];
          case 'retroRaster':
            return [m.createRetroRasterEffect(settings), {}];
        }
      }

      case 'noise':
      case 'scanLines':
      case 'pixelSort':
      case 'rgbShift':
      case 'glitchArt':
      case 'anaglyph':
      case 'unifiedGlitch':
      case 'chromaticGlitch':
      case 'chromaticGrain':
      case 'databending':
      case 'temporalEcho': {
        const m = await import('./engines/glitchEngines');
        switch (effectName) {
          case 'noise':
            return [m.createNoiseEffect(settings), {}];
          case 'scanLines':
            return [m.createScanLinesEffect(settings), {}];
          case 'pixelSort':
            return [m.createPixelSortEffect(settings), {}];
          case 'rgbShift':
            return [m.createRgbShiftEffect(settings), {}];
          case 'glitchArt':
            return [m.createGlitchArtEffect(settings), {}];
          case 'anaglyph':
            return [m.createAnaglyphEffect(settings), {}];
          case 'unifiedGlitch':
            return [m.createUnifiedGlitchEffect(settings), {}];
          case 'chromaticGlitch':
            return [m.createChromaticGlitchEffect(settings), {}];
          case 'chromaticGrain':
            return [m.createChromaticGrainEffect(settings), {}];
          case 'databending':
            return [m.createDatabendingEffect(settings), {}];
          case 'temporalEcho':
            return [m.createTemporalEchoEffect(settings), {}];
        }
      }

      case 'halftone':
      case 'unifiedPattern':
      case 'dotScreen':
      case 'unifiedPrint':
      case 'halftonePattern': {
        const m = await import('./engines/printEngines');
        switch (effectName) {
          case 'halftone':
            return [m.createHalftoneEffect(settings), {}];
          case 'unifiedPattern':
            return [m.createUnifiedPatternEffect(settings), {}];
          case 'dotScreen':
            return [withOpacity(m.createDotScreenEffect(settings), settings.opacity), {}];
          case 'unifiedPrint':
            return [m.createUnifiedPrintEffect(settings), {}];
          case 'halftonePattern':
            return [m.createHalftonePatternEffect(settings), {}];
        }
      }

      case 'swirl':
      case 'mosaic':
      case 'kaleidoscope':
      case 'unifiedWarp':
      case 'pixelExplosion':
      case 'fisheyeWarp':
      case 'kaleidoscopeFracture':
      case 'dispersionShatter': {
        const m = await import('./engines/warpEngines');
        switch (effectName) {
          case 'swirl':
            return [withOpacity(m.createSwirlEffect(settings), settings.opacity), {}];
          case 'mosaic':
            return [m.createMosaicEffect(settings), {}];
          case 'kaleidoscope':
            return [m.createKaleidoscopeEffect(settings), {}];
          case 'unifiedWarp':
            return [m.createUnifiedWarpEffect(settings), {}];
          case 'pixelExplosion':
            return [m.createPixelExplosionEffect(settings), {}];
          case 'fisheyeWarp':
            return [m.createFisheyeWarpEffect(settings), {}];
          case 'kaleidoscopeFracture':
            return [m.createKaleidoscopeFractureEffect(settings), {}];
          case 'dispersionShatter':
            return [m.createDispersionShatterEffect(settings), {}];
        }
      }

      case 'orton':
      case 'sharpen':
      case 'bloom':
      case 'unifiedGlow':
      case 'vignette':
      case 'chromaticAberration':
      case 'unifiedBlur':
      case 'halationGlow':
      case 'lensFlare':
      case 'bokeh':
      case 'depthBlur':
      case 'tiltShiftMiniature': {
        const m = await import('./engines/opticsEngines');
        switch (effectName) {
          case 'orton':
            return [m.createOrtonFallback(settings), null];
          case 'sharpen':
            return [m.createSharpenEffect(settings), {}];
          case 'bloom':
            return [withOpacity(m.createBloomEffect(settings), settings.opacity), {}];
          case 'unifiedGlow':
            return [m.createUnifiedGlowEffect(settings), {}];
          case 'vignette':
            return [m.createVignetteEffect(settings), {}];
          case 'chromaticAberration':
            return [withOpacity(m.createChromaticAberrationEffect(settings), settings.opacity), {}];
          case 'unifiedBlur':
            return [m.createUnifiedBlurEffect(settings), {}];
          case 'halationGlow':
            return [m.createHalationGlowEffect(settings), {}];
          case 'lensFlare':
            return [withOpacity(m.createLensFlareEffect(settings), settings.opacity), {}];
          case 'bokeh':
            return [m.createBokehEffect(settings), {}];
          case 'depthBlur':
            return [m.createDepthBlurEffect(settings), {}];
          case 'tiltShiftMiniature':
            return [m.createTiltShiftMiniatureEffect(settings), {}];
        }
      }

      case 'pencilSketch':
      case 'unifiedSketch':
      case 'crosshatch':
      case 'edgeDetection':
      case 'inkBleed':
      case 'etchedLines':
      case 'inkWash':
      case 'paperRelief':
      case 'inkOutlinePop':
      case 'posterEdges':
      case 'cutout':
      case 'toon':
      case 'paperCutArt': {
        const m = await import('./engines/artisticEngines');
        switch (effectName) {
          case 'pencilSketch':
            return [withOpacity(m.createPencilSketchEffect(settings), settings.opacity), {}];
          case 'unifiedSketch':
            return [m.createUnifiedSketchEffect(settings), {}];
          case 'crosshatch':
            return [withOpacity(m.createCrosshatchEffect(settings), settings.opacity), {}];
          case 'edgeDetection':
            return [withOpacity(m.createEdgeDetectionEffect(settings), settings.opacity), {}];
          case 'inkBleed':
            return [m.createInkBleedEffect(settings), {}];
          case 'etchedLines':
            return [m.createEtchedLinesEffect(settings), {}];
          case 'inkWash':
            return [m.createInkWashEffect(settings), {}];
          case 'paperRelief':
            return [m.createPaperReliefEffect(settings), {}];
          case 'inkOutlinePop':
            return [m.createInkOutlinePopEffect(settings), {}];
          case 'posterEdges':
            return [withOpacity(m.createPosterEdgesEffect(settings), settings.opacity), {}];
          case 'cutout':
            return [withOpacity(m.createCutoutEffect(settings), settings.opacity), {}];
          case 'toon':
            return [m.createToonEffect(settings), {}];
          case 'paperCutArt':
            return [m.createPaperCutArtEffect(settings), {}];
        }
      }

      case 'geometric':
      case 'stippling':
      case 'cellular': {
        const m = await import('./engines/generativeEngines');
        switch (effectName) {
          case 'geometric':
            return [withOpacity(m.createGeometricAbstraction(settings), settings.opacity), {}];
          case 'stippling':
            return [withOpacity(m.createStipplingEffect(settings), settings.opacity), {}];
          case 'cellular':
            return [withOpacity(m.createCellularAutomataEffect(settings), settings.opacity), {}];
        }
      }

      case 'y2kChrome':
      case 'fractalNoise':
      case 'circuitBoard':
      case 'liquidMetal':
      case 'iridescentSheen':
      case 'crystalFacet':
      case 'neuralDream':
      case 'holographicInterference':
      case 'magneticField':
      case 'doubleExposure':
      case 'topographicContours':
      case 'weavePattern': {
        const m = await import('./engines/creativeEngines');
        switch (effectName) {
          case 'y2kChrome':
            return [m.createY2kChromeEffect(settings), {}];
          case 'fractalNoise':
            return [m.createFractalNoiseEffect(settings), {}];
          case 'circuitBoard':
            return [m.createCircuitBoardEffect(settings), {}];
          case 'liquidMetal':
            return [m.createLiquidMetalEffect(settings), {}];
          case 'iridescentSheen':
            return [m.createIridescentSheenEffect(settings), {}];
          case 'crystalFacet':
            return [m.createCrystalFacetEffect(settings), {}];
          case 'neuralDream':
            return [m.createNeuralDreamEffect(settings), {}];
          case 'holographicInterference':
            return [m.createHolographicInterferenceEffect(settings), {}];
          case 'magneticField':
            return [m.createMagneticFieldEffect(settings), {}];
          case 'doubleExposure':
            return [m.createDoubleExposureEffect(settings), {}];
          case 'topographicContours':
            return [m.createTopographicContoursEffect(settings), {}];
          case 'weavePattern':
            return [m.createWeavePatternEffect(settings), {}];
        }
      }

      case 'brokenGlass':
      case 'frostedGlass':
      case 'bioluminescence':
      case 'neonGlowEdges': {
        const m = await import('./engines/glassEngines');
        switch (effectName) {
          case 'brokenGlass':
            return [m.createBrokenGlassEffect(settings), {}];
          case 'frostedGlass':
            return [m.createFrostedGlassEffect(settings), {}];
          case 'bioluminescence':
            return [m.createBioluminescenceEffect(settings), {}];
          case 'neonGlowEdges':
            return [m.createNeonGlowEdgesEffect(settings), {}];
        }
      }

      case 'oilPainting':
      case 'voronoi':
      case 'watercolor':
      case 'stainedGlass':
      case 'clarity': {
        const m = await import('./remaster');
        switch (effectName) {
          case 'oilPainting':
            return [m.createRemasteredOilPainting(settings), {}];
          case 'voronoi':
            return [m.createRemasteredVoronoi(settings), {}];
          case 'watercolor':
            return [m.createRemasteredWatercolor(settings), {}];
          case 'stainedGlass':
            return [m.createRemasteredStainedGlass(settings), {}];
          case 'clarity':
            return [m.createRemasteredClarity(settings), {}];
        }
      }

      case 'colorBalance':
      case 'splitTone':
      case 'proMist':
      case 'gradND':
      case 'hslSecondary':
      case 'exposure':
      case 'channelMixer':
      case 'bleachBypass':
      case 'surfaceBlur': {
        const { runPro } = await import('./engines/helpers');
        switch (effectName) {
          case 'colorBalance': {
            const { applyColorBalance } = await import('./pro/colorBalance');
            return [runPro(applyColorBalance, settings), {}];
          }
          case 'splitTone': {
            const { applySplitTone } = await import('./pro/splitTone');
            return [runPro(applySplitTone, settings), {}];
          }
          case 'proMist': {
            const { applyProMist } = await import('./pro/proMist');
            return [runPro(applyProMist, settings), {}];
          }
          case 'gradND': {
            const { applyGradND } = await import('./pro/gradND');
            return [runPro(applyGradND, settings), {}];
          }
          case 'hslSecondary': {
            const { applyHslSecondary } = await import('./pro/hslSecondary');
            return [runPro(applyHslSecondary, settings), {}];
          }
          case 'exposure': {
            const { applyExposure } = await import('./pro/exposure');
            return [runPro(applyExposure, settings), {}];
          }
          case 'channelMixer': {
            const { applyChannelMixer } = await import('./pro/channelMixer');
            return [runPro(applyChannelMixer, settings), {}];
          }
          case 'bleachBypass': {
            const { applyBleachBypass } = await import('./pro/bleachBypass');
            return [runPro(applyBleachBypass, settings), {}];
          }
          case 'surfaceBlur': {
            const { applySurfaceBlur } = await import('./pro/surfaceBlur');
            return [runPro(applySurfaceBlur, settings), {}];
          }
        }
      }

      case 'darkroom': {
        const { createDarkroom } = await import('./film/development');
        return [createDarkroom(settings), {}];
      }
      case 'dyeTransfer': {
        const { createDyeTransfer } = await import('./darkroom');
        return [createDyeTransfer(settings), {}];
      }
      case 'crossScreen': {
        const { createCrossScreen } = await import('./darkroom');
        return [createCrossScreen(settings), {}];
      }
      case 'silverPrint': {
        const { createSilverPrint } = await import('./darkroom');
        return [createSilverPrint(settings), {}];
      }
      case 'overprint': {
        const { createOverprint } = await import('./printmaking');
        return [createOverprint(settings), {}];
      }
      case 'linocut': {
        const { createLinocut } = await import('./printmaking');
        return [createLinocut(settings), {}];
      }
      case 'risoPrint': {
        const { createRisoPrint } = await import('./risograph');
        return [createRisoPrint(settings), {}];
      }
      case 'asciiArt': {
        const { createAsciiArt } = await import('./ascii');
        return [createAsciiArt(settings, customText), {}];
      }
      case 'pixelCascade': {
        const { createPixelCascade } = await import('./pixelSort');
        return [createPixelCascade(settings), {}];
      }
      case 'engraving': {
        const { createEngraving } = await import('./engraving');
        return [createEngraving(settings), {}];
      }
      case 'turingPrint': {
        const { createTuringPrint } = await import('./turingPrint');
        return [createTuringPrint(settings), {}];
      }
      case 'plotterFlow': {
        const { createPlotterFlow } = await import('./plotterFlow');
        return [createPlotterFlow(settings), {}];
      }
      case 'stippleField': {
        const { createStippleField } = await import('./stippleField');
        return [createStippleField(settings), {}];
      }
      case 'kineticType': {
        const { createKineticType } = await import('./kineticType');
        return [createKineticType(settings, customText), {}];
      }
      case 'threadLoom': {
        const { createThreadLoom } = await import('./threadLoom');
        return [createThreadLoom(settings), {}];
      }
      case 'refractiveGlass': {
        const { createRefractiveGlass } = await import('./refractiveGlass');
        return [createRefractiveGlass(settings), {}];
      }
      case 'thinFilm': {
        const { createThinFilm } = await import('./thinFilm');
        return [createThinFilm(settings), {}];
      }
      case 'dctSculptor': {
        const { createDctSculptor } = await import('./dctSculptor');
        return [createDctSculptor(settings), {}];
      }
      case 'blindDeboss': {
        const { createBlindDeboss } = await import('./blindDeboss');
        return [createBlindDeboss(settings), {}];
      }
      case 'altDarkroom': {
        const { createAltDarkroom } = await import('./altDarkroom');
        return [createAltDarkroom(settings), {}];
      }
      case 'pressScreen': {
        const { createPressScreen } = await import('./pressScreen');
        return [createPressScreen(settings), {}];
      }

      case 'threeDPlane':
      case 'threeDCube':
      case 'threeDTilt':
      case 'threeDParallax':
        console.warn(`3D effect '${effectName}' has been disabled due to poor user experience`);
        return [null, null];

      default:
        console.warn(`Unknown effect or no Konva filter: ${effectName}`);
        return [null, null];
    }
  } catch (error) {
    console.error(`Error getting filter for ${effectName}:`, error);
    return [null, null];
  }
};

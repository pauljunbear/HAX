import { buildKineticSvg } from '../effects/kineticType';
import { buildPlotterSvg } from '../effects/plotterFlow';
import { buildStippleSvg } from '../effects/stippleField';
import { buildThreadLoomSvg } from '../effects/threadLoom';
import type { KonvaImageData } from '../effects/types';

export const VECTOR_EFFECT_IDS = new Set([
  'plotterFlow',
  'stippleField',
  'kineticType',
  'threadLoom',
]);

export interface SvgExportLayer {
  effectId: string;
  settings?: Record<string, number>;
  visible?: boolean;
  opacity?: number;
}

function findActiveVectorLayer<T extends SvgExportLayer>(layers: readonly T[]): T | null {
  // Prefer the topmost visible vector layer with non-zero opacity
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (!layer) continue;
    if (layer.visible === false) continue;
    if (typeof layer.opacity === 'number' && layer.opacity <= 0) continue;
    if (VECTOR_EFFECT_IDS.has(layer.effectId)) return layer;
  }
  return null;
}

/** Return true when the recipe stack contains at least one visible vector-exportable effect. */
export function canExportSvg(
  layers: readonly { effectId: string; visible?: boolean; opacity?: number }[]
): boolean {
  return findActiveVectorLayer(layers) !== null;
}

/**
 * Generate a clean standalone SVG string from the topmost visible vector effect layer.
 * Returns null if no visible vector effect is active.
 */
export function exportRecipeToSvg(
  imageData: KonvaImageData,
  layers: readonly SvgExportLayer[]
): string | null {
  const active = findActiveVectorLayer(layers);
  if (!active) return null;
  const settings = active.settings ?? {};

  switch (active.effectId) {
    case 'plotterFlow':
      return buildPlotterSvg(imageData, settings);
    case 'stippleField':
      return buildStippleSvg(imageData, settings);
    case 'kineticType':
      return buildKineticSvg(imageData, settings);
    case 'threadLoom':
      return buildThreadLoomSvg(imageData, settings);
    default:
      return null;
  }
}

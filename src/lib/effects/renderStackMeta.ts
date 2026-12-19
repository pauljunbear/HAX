import { effectsConfig } from './registry';
import type { Compositing } from './blend';
import type { LayerSpec, PipelineFilter, PipelineImage } from '../performance/LayerPipeline';

export type { LayerSpec, PipelineFilter, PipelineImage };

export interface SerializableLayer extends Compositing {
  effectId: string;
  settings: Record<string, number>;
  text?: string;
  opacity?: number;
  visible?: boolean;
}

export type ClosureResult = [PipelineFilter | null, Record<string, number> | null];

export type EffectResolver = (
  effectName: string | null,
  settings: Record<string, number>,
  customText?: string
) => Promise<ClosureResult>;

export interface LayerMetaSpec extends Compositing {
  sig: string;
  cacheKey: string;
  effectId: string;
  settings: Record<string, number>;
  text?: string;
  opacity: number;
}

export function buildLayerMeta(layers: SerializableLayer[]): LayerMetaSpec[] {
  const metas: LayerMetaSpec[] = [];
  for (const layer of layers) {
    if (layer.visible === false || !layer.effectId || (layer.opacity ?? 1) <= 0) continue;
    const settings = (layer.settings || {}) as Record<string, number>;
    const textKey = layer.text ? `|txt:${layer.text}` : '';
    const cacheKey = `${layer.effectId}:${JSON.stringify(settings)}${textKey}`;
    const opacity = layer.opacity ?? 1;
    const { blend, tone, mask } = layer;
    const composite = blend || tone ? '|' + (blend ?? 'normal') + '|' + (tone ?? 'all') : '';
    metas.push({
      sig: `${cacheKey}|o${opacity}${composite}${mask ? '|m' + JSON.stringify(mask) : ''}`,
      cacheKey,
      effectId: layer.effectId,
      settings,
      text: layer.text,
      opacity,
      blend,
      tone,
      mask,
    });
  }
  return metas;
}

export async function buildSpecs(
  layers: SerializableLayer[],
  resolveEffect: EffectResolver,
  closureCache?: Map<string, ClosureResult>
): Promise<LayerSpec[]> {
  const specs: LayerSpec[] = [];
  for (const meta of buildLayerMeta(layers)) {
    let cached = closureCache?.get(meta.cacheKey);
    if (!cached) {
      cached = await resolveEffect(meta.effectId, meta.settings, meta.text);
      if (!cached[0] && Object.hasOwn(effectsConfig, meta.effectId)) {
        throw new Error(`Cannot initialize filter ${meta.effectId}`);
      }
      if (closureCache) {
        closureCache.set(meta.cacheKey, cached);
        if (closureCache.size > 50) {
          const oldest = closureCache.keys().next().value;
          if (oldest !== undefined) closureCache.delete(oldest);
        }
      }
    }

    const [filter, params] = cached;
    if (!filter) continue;
    specs.push({
      sig: meta.sig,
      mask: meta.mask,
      blend: meta.blend,
      tone: meta.tone,
      effectId: meta.effectId,
      filter,
      params: (params || {}) as Record<string, number>,
      settings: meta.settings,
      opacity: meta.opacity,
    });
  }
  return specs;
}

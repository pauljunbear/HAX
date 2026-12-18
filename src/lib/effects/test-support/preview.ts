import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { effectsConfig } from '../../effects';
import { buildSpecs } from '../renderStack';
import { applyLayer, type PipelineImage } from '../../performance/LayerPipeline';

export function previewDirectory(destination = process.env.RENDER_DIR) {
  if (!destination) return mkdtempSync(join(tmpdir(), 'imhax-preview-'));
  mkdirSync(destination, { recursive: true });
  return destination;
}

/** Explicit inputs must exist. A clean checkout can use its bundled street photo. */
export function previewSamples(...names: string[]) {
  const root = resolve(__dirname, '../../../..');
  const requested = process.env.RENDER_SAMPLE_DIR;
  const directory = requested || join(root, 'design-system/studio/samples');
  const samples = names.map(name => {
    const file = join(directory, name + '.jpg');
    if (existsSync(file)) return file;
    if (requested) throw new Error('Missing requested preview image ' + file);
    return join(root, 'public/studio-sample.jpg');
  });
  return [...new Set(samples)];
}

export async function applyPreview(
  image: PipelineImage,
  effectId: string,
  overrides: Record<string, number> = {}
) {
  const config = effectsConfig[effectId];
  if (!config) throw new Error('Unknown preview filter ' + effectId);
  const settings = Object.fromEntries((config.settings ?? []).map(s => [s.id, s.defaultValue]));
  const [spec] = await buildSpecs([{ effectId, settings: { ...settings, ...overrides } }]);
  if (!spec) throw new Error('Filter was skipped in preview ' + effectId);
  applyLayer(image, spec);
}

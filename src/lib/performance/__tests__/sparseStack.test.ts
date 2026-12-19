import { effectsConfig } from '../../effects';
import { buildSpecs, renderStackInto } from '../../effects/renderStack';
import { PrefixRenderCache } from '../LayerPipeline';

// Direct callers (including Classic) can supply a partial settings object.
// Test the real dispatch path on a small, odd-width transparent image.
function source() {
  const width = 37,
    height = 23;
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3 ? (i * 23) % 256 : (i * 29 + Math.floor(i / 148) * 5 + (i >> 3)) % 256
  );
  return { width, height, data };
}
const ids = Object.keys(effectsConfig);
// Resampling moves or averages transparency along with the colors. In those
// cases test a transparent silhouette, not the position of its individual pixels.
const spatial = new Set([
  'blur',
  'unifiedBlur',
  'pixelate',
  'glitchArt',
  'swirl',
  'mosaic',
  'voronoi',
  'pixelExplosion',
  'pixelCascade',
  'refractiveGlass',
  'dctSculptor',
  'fisheyeWarp',
  'liquidMetal',
  'kaleidoscopeFracture',
  'neuralDream',
  'dispersionShatter',
]);
test.each(ids)('%s accepts a sparse layer and agrees across cold render paths', async effectId => {
  const layers = [{ effectId, settings: {} }];
  const actual = source(),
    raw = actual.data.slice();
  const [spec] = await buildSpecs(layers);
  expect(spec.effectId).toBe(effectId);
  expect(await renderStackInto(actual, layers, new PrefixRenderCache())).toBe(1);
  const reference = source();
  new PrefixRenderCache(0).renderUncached(reference, [spec]);
  if (spatial.has(effectId)) {
    const transparent = source();
    for (let i = 3; i < transparent.data.length; i += 4) transparent.data[i] = 0;
    await renderStackInto(transparent, layers, new PrefixRenderCache(0));
    expect(transparent.data.some((byte, i) => i % 4 === 3 && byte !== 0)).toBe(false);
  } else {
    expect(actual.data.filter((_, i) => i % 4 === 3)).toEqual(raw.filter((_, i) => i % 4 === 3));
  }
  expect(Buffer.from(actual.data).equals(Buffer.from(reference.data))).toBe(true);
});

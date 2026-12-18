import { act, renderHook } from '@testing-library/react';
import { renderStackInto } from '@/lib/effects/renderStack';
import { PrefixRenderCache } from '@/lib/performance/LayerPipeline';
import useEffectLayers from './useEffectLayers';

function openStack() {
  const { result } = renderHook(useEffectLayers);
  const cache = new PrefixRenderCache();
  async function sample() {
    const data = new Uint8ClampedArray([16, 16, 16, 255, 240, 240, 240, 255]);
    await renderStackInto(
      { data, width: 2, height: 1 },
      result.current.getCombinedEffect() ?? [],
      cache
    );
    return [data[0], data[4]];
  }
  return { result, sample };
}

it('keeps the shadow mask on its own layer through moves, bypass and removal', async () => {
  const { result, sample } = openStack();
  act(() =>
    result.current.setStack([
      { effectId: 'invert', settings: {}, blend: 'difference', tone: 'shadows', locked: true },
      { effectId: 'invert', settings: {} },
    ])
  );
  const [masked, plain] = result.current.layers;
  // The shadow is |16 - (255 - 16)| = 223 before the plain inversion.
  expect(await sample()).toEqual([32, 15]);
  act(() => result.current.reorderLayers(0, 1));
  expect(result.current.activeLayerId).toBe(plain.id);
  expect(await sample()).toEqual([239, 225]);
  act(() => result.current.updateLayer(plain.id, { visible: false }));
  expect(await sample()).toEqual([223, 240]);
  act(() => result.current.removeLayer(plain.id));
  expect(result.current.activeLayer).toMatchObject({
    id: masked.id,
    locked: true,
    blend: 'difference',
    tone: 'shadows',
  });
  expect(await sample()).toEqual([223, 240]);
  act(() => result.current.clearLayers());
  expect(result.current.activeLayerId).toBeNull();
  expect(await sample()).toEqual([16, 240]);
});

it('edits a duplicate independently and restores the original without altering the saved recipe', () => {
  const { result } = openStack();
  const saved = {
    effectId: 'unifiedFilm',
    settings: { strength: 74, seed: 407 },
    opacity: 0.42,
    locked: true,
    blend: 'screen',
    tone: 'midtones',
  } as const;
  act(() => result.current.setStack([saved]));
  const first = result.current.activeLayerId!;
  act(() => result.current.duplicateLayer(first));
  const second = result.current.activeLayerId!;
  expect(second).not.toBe(first);
  expect(result.current.activeLayer).toMatchObject(saved);
  act(() => {
    result.current.toggleLayerLock(second);
    result.current.updateLayerSettings(second, 'strength', 16);
    result.current.updateLayer(second, { opacity: 0.65, tone: 'highlights' });
  });
  expect(result.current.activeLayer).toMatchObject({
    locked: false,
    settings: { strength: 16, seed: 407 },
    blend: 'screen',
    tone: 'highlights',
    opacity: 0.65,
  });
  act(() => result.current.setActiveLayer(first));
  expect(result.current.activeLayer).toMatchObject(saved);
  act(() => result.current.updateLayerSettings(first, 'seed', 901));
  act(() => result.current.setStack([saved]));
  expect(result.current.layers).toHaveLength(1);
  expect(result.current.activeLayer?.settings).toEqual({ strength: 74, seed: 407 });
});

import { useEffect, useMemo, useState } from 'react';
import { PRESS_PREVIEW_EDGE, suggestPress, pressRecipe, type PressStyle } from '@/lib/press';
import { type Recipe, MAX_LAYERS } from '@/lib/recipe';
import { Session, raster, blend } from './surface';
import { useMotionFrames } from './useMotionFrames';
export { phaseAt, phaseStep } from './useMotionFrames';

// Only reopen a layer whose entire behavior is represented in the lab.
export function pressBase(recipe: Recipe) {
  const top = recipe.layers.at(-1);
  const previous =
    top?.effectId === 'pressScreen' &&
    !top.locked &&
    top.visible &&
    !top.animation &&
    !top.blend &&
    !top.tone
      ? top
      : undefined;
  return {
    base: previous ? { ...recipe, layers: recipe.layers.slice(0, -1) } : recipe,
    previous,
  };
}

export function blockedPress(recipe: Recipe) {
  if (recipe.mix === 0) return 'Raise Mix above zero to see a texture.';
  if (pressBase(recipe).base.layers.length >= MAX_LAYERS)
    return 'Remove a layer to make room for a texture.';
  return '';
}

export type Proof = Awaited<ReturnType<typeof prepare>>;

export async function prepare(session: Session, recipe: Recipe) {
  const { base, previous } = pressBase(recipe);
  const result = await session.render(base.layers);
  const before = blend(session.source, result.data, base.mix);
  const initial = suggestPress(before, 'PRESS');
  let style = initial.styles[0];
  if (previous) {
    const { style: id, density, angle } = previous.settings;
    style = { style: id, density, angle, opacity: previous.opacity };
    initial.styles = initial.styles.map(item => (item.style === id ? style : item));
  }
  return {
    session,
    base,
    before,
    initial,
    style,
    phase: previous?.settings.phase ?? 50,
    keepColor: previous?.settings.keepColor !== 0,
    replacing: !!previous,
    mask: previous?.mask,
  };
}

export function useProof(image: HTMLImageElement, recipe: Recipe) {
  const [proof, ready] = useState<Proof>();
  const [error, fail] = useState('');
  useEffect(() => {
    let session: Session | undefined;
    let closed = false;
    async function open() {
      session = new Session(raster(image, PRESS_PREVIEW_EDGE));
      const result = await prepare(session, recipe);
      if (!closed) ready(result);
    }
    void open().catch(() => {
      if (!closed) fail('Could not prepare the photo. Try a smaller edit.');
    });
    return () => {
      closed = true;
      session?.close();
    };
  }, [image, recipe]);
  return { proof, error };
}

export async function proofFrame(proof: Proof, recipe: Recipe) {
  const { data } = await proof.session.render(recipe.layers);
  return blend(proof.session.source, data, recipe.mix);
}

export function useSequence(proof: Proof, style: PressStyle, keepColor: boolean, phase: number) {
  const plan = useMemo(
    () => ({
      recipeAt: (value: number) => pressRecipe(proof.base, style, keepColor, value, proof.mask),
      renderFrame: (recipe: Recipe) => proofFrame(proof, recipe),
      errorMessage: 'Could not render this texture. Try another style.',
    }),
    [proof, style, keepColor]
  );
  return useMotionFrames(plan, phase);
}

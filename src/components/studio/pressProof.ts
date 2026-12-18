import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  PRESS_PHASES,
  PRESS_PREVIEW_EDGE,
  suggestPress,
  pressRecipe,
  type PressStyle,
} from '@/lib/press';
import { type Recipe, MAX_LAYERS } from '@/lib/recipe';
import { Session, raster, blend } from './surface';

const last = PRESS_PHASES.length - 1;
export const phaseAt = (progress: number) =>
  PRESS_PHASES[Math.round(last * Math.max(0, Math.min(1, progress)))];
export const phaseStep = PRESS_PHASES[1];

// Only reopen a layer whose entire behavior is represented in the lab.
export function pressBase(recipe: Recipe) {
  const top = recipe.layers.at(-1);
  const previous =
    top?.effectId === 'pressScreen' && !top.locked && top.visible && !top.blend && !top.tone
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

type Sequence = { frames: ImageData[]; recipes: Recipe[] };

// A new adjustment invalidates the whole strip. Prioritize the touched frame,
// then fill the rest once the sliders settle. Playback only reads completed frames.
export function useSequence(proof: Proof, style: PressStyle, keepColor: boolean, phase: number) {
  const target = useRef(phase);
  const active = useRef<Promise<void>>(Promise.resolve());
  const recipes = useMemo(
    () => PRESS_PHASES.map(value => pressRecipe(proof.base, style, keepColor, value, proof.mask)),
    [proof, style, keepColor]
  );
  const [sequence, finish] = useState<Sequence>();
  const [single, show] = useState<{ recipes: Recipe[]; phase: number; frame: ImageData }>();
  const [error, fail] = useState('');
  useLayoutEffect(() => {
    target.current = phase;
  }, [phase]);
  useEffect(() => {
    let stopped = false;
    const frames: ImageData[] = [];
    let shown = -1;
    const display = (value: number, frame: ImageData) => {
      shown = value;
      show({ recipes, phase: value, frame });
    };
    const load = async (value: number) => {
      const i = value / phaseStep;
      // An imported layer can have a phase between the 21 playback samples.
      const recipe = recipes[i] ?? pressRecipe(proof.base, style, keepColor, value, proof.mask);
      const frame = await proofFrame(proof, recipe);
      if (stopped) return;
      if (Number.isInteger(i)) frames[i] = frame;
      if (target.current === value) display(value, frame);
    };
    let wake: (() => void) | undefined;
    const render = async () => {
      finish(undefined);
      fail('');
      await load(target.current);
      if (stopped) return;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 120);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      for (const next of PRESS_PHASES) {
        if (stopped) return;
        const priority = target.current;
        if (priority !== shown) {
          const cached = frames[priority / phaseStep];
          if (cached) display(priority, cached);
          else await load(priority);
        }
        if (stopped) return;
        if (!frames[next / phaseStep]) await load(next);
        if (stopped) return;
        // Yield between synchronous CPU fallback frames as well as worker jobs.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (!stopped) finish({ frames, recipes });
    };
    // A drag can outpace the worker. Skip superseded settings before sending another frame.
    active.current = active.current
      .then(() => {
        if (!stopped) return render();
      })
      .catch(() => {
        if (!stopped) fail('Could not render this texture. Try another style.');
      });
    return () => {
      stopped = true;
      wake?.();
    };
  }, [recipes, proof, style, keepColor]);
  const current = sequence?.recipes === recipes ? sequence : undefined;
  const frame =
    current?.frames[phase / phaseStep] ??
    (single?.recipes === recipes && single.phase === phase ? single.frame : undefined);
  return { frame, sequence: current, error };
}

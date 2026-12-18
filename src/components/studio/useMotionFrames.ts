import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PRESS_PHASES } from '@/lib/press';
import type { Recipe } from '@/lib/recipe';

const last = PRESS_PHASES.length - 1;
export const phaseAt = (progress: number) =>
  PRESS_PHASES[Math.round(last * Math.max(0, Math.min(1, progress)))];
export const phaseStep = PRESS_PHASES[1];

type Sequence = { frames: ImageData[]; recipes: Recipe[] };

// A new adjustment invalidates the whole strip. Prioritize the touched frame,
// then fill the rest once the sliders settle. Playback only reads completed frames.
export function useMotionFrames(
  plan: {
    recipeAt: (phase: number) => Recipe;
    renderFrame: (recipe: Recipe) => Promise<ImageData>;
    errorMessage: string;
  },
  phase: number
) {
  const target = useRef(phase);
  const active = useRef<Promise<void>>(Promise.resolve());
  const recipes = useMemo(() => PRESS_PHASES.map(plan.recipeAt), [plan]);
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
      const recipe = recipes[i] ?? plan.recipeAt(value);
      const frame = await plan.renderFrame(recipe);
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
        if (!stopped) fail(plan.errorMessage);
      });
    return () => {
      stopped = true;
      wake?.();
    };
  }, [recipes, plan]);
  const current = sequence?.recipes === recipes ? sequence : undefined;
  // Jumping to an imported key between playback samples needs its own still.
  useEffect(() => {
    if (!current || !(phase % phaseStep)) return;
    let stopped = false;
    active.current = active.current
      .then(async () => {
        if (stopped) return;
        const next = await plan.renderFrame(plan.recipeAt(phase));
        if (!stopped) show({ recipes, phase, frame: next });
      })
      .catch(() => {
        if (!stopped) fail(plan.errorMessage);
      });
    return () => {
      stopped = true;
    };
  }, [current, plan, phase, recipes]);
  const frame =
    current?.frames[phase / phaseStep] ??
    (single?.recipes === recipes && single.phase === phase ? single.frame : undefined);
  return { frame, sequence: current, error };
}

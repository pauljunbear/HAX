import { roundMaskCoordinate, type BrushMask, type BrushStroke, hasSelection } from '@/lib/mask';

export type Point = BrushStroke['points'][number];
export type Tool = BrushStroke['mode'];
export const blank: BrushMask = { inverted: false, strokes: [] };

export function position(x: number, y: number): Point {
  const unit = (n: number) => roundMaskCoordinate(Math.min(1, Math.max(0, n)));
  return [unit(x), unit(y)];
}

export function appendPoint(stroke: BrushStroke, point: Point, ratio: number, last: boolean) {
  const prev = stroke.points.at(-1);
  if (prev) {
    const dx = (point[0] - prev[0]) * Math.max(1, ratio);
    const dy = (point[1] - prev[1]) * Math.max(1, 1 / ratio);
    // Keep final endpoints and sub-brush detail, ignoring repeated device samples.
    const distance = Math.hypot(dx, dy);
    if (!distance || (!last && distance < Math.min(0.003, stroke.radius / 10))) return;
  }
  stroke.points.push(point);
}

// Inversion happens after all strokes. Paint always reveals in the current view.
export function startStroke(
  mask: BrushMask,
  tool: Tool,
  size: number,
  soft: number,
  strength: number,
  point: Point,
  edge = 0
): BrushStroke {
  return {
    mode: mask.inverted ? (tool === 'paint' ? 'erase' : 'paint') : tool,
    radius: size / 200,
    softness: soft / 100,
    opacity: strength / 100,
    ...(edge > 0 ? { edge: edge / 100 } : {}),
    points: [point],
  };
}

// Empty drafts can be repainted. Only Remove motion should drop the saved path.
export function clearMarks(mask: BrushMask): BrushMask {
  return mask.motion ? { ...blank, motion: mask.motion } : blank;
}

export function withoutSample(mask: BrushMask, index: number): BrushMask {
  if (!mask.color) return mask;
  const samples = mask.color.samples.filter((_, i) => i !== index);
  if (!samples.length) {
    const next = { ...mask, color: undefined };
    return hasSelection(next) ? next : clearMarks(mask);
  }
  return { ...mask, color: { ...mask.color, samples } };
}

type Draft = { past: BrushMask[]; current: BrushMask; future: BrushMask[] };
export function draft(current: BrushMask): Draft {
  return { past: [], current, future: [] };
}

export function revise(
  { past, current, future }: Draft,
  action: BrushMask | 'undo' | 'redo' | { start: Tool } | { adjust: BrushMask }
): Draft {
  if (action === 'undo')
    return past.length
      ? { past: past.slice(0, -1), current: past[past.length - 1], future: [current, ...future] }
      : { past, current, future };
  if (action === 'redo')
    return future.length
      ? { past: [...past, current], current: future[0], future: future.slice(1) }
      : { past, current, future };
  if ('adjust' in action) return { past, current: action.adjust, future: [] };
  // Tool selection previews the correct starting coverage. Only the mark adds history.
  if ('start' in action)
    return {
      past,
      current: hasSelection(current)
        ? current
        : { ...clearMarks(current), inverted: action.start === 'erase' },
      future,
    };
  return { past: [...past.slice(-79), current], current: action, future: [] };
}

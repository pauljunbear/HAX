import { subjectCoverage, unionCoverage } from '../subject';
import type { BrushMask, BrushStroke } from '../mask';
import { smoothstep } from './glow';
import { edgeStroke } from './edgeStroke';
import { colorCoverage, moveCoverage, rangeCoverage } from './maskSelection';
export { colorCoverage, moveCoverage, sampleColor } from './maskSelection';

function inputPixels(before: Uint8ClampedArray | undefined, width: number, height: number) {
  if (!before || before.length !== 4 * width * height)
    throw new Error('Color and edge masks need the pixels before this layer.');
  return before;
}

interface Segment {
  x: number;
  y: number;
  dx: number;
  dy: number;
  inverseLengthSquared: number;
}

function project(s: Segment, x: number, y: number): number {
  const dot = (x - s.x) * s.dx + (y - s.y) * s.dy;
  return Math.max(0, Math.min(1, dot * s.inverseLengthSquared));
}

function distanceSquared(s: Segment, x: number, y: number): number {
  const t = project(s, x, y);
  const dx = x - s.x - t * s.dx;
  const dy = y - s.y - t * s.dy;
  return dx * dx + dy * dy;
}

// Use tighter bounds when many samples crowd together or a stroke doubles back.
// The reference segment is always retained. A candidate can be discarded only
// when the reference wins across the entire tile.
function pruneDenseTile(
  segments: Segment[],
  distances: Float64Array,
  limit2: number,
  candidates: Segment[],
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  const closest = candidates[0];
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const t = project(closest, cx, cy);
  const endpoint = t === 0 || t === 1;
  const dx0 = x0 - closest.x - t * closest.dx;
  const dy0 = y0 - closest.y - t * closest.dy;
  const dx1 = dx0 + x1 - x0;
  const dy1 = dy0 + y1 - y0;
  const d00 = endpoint ? dx0 * dx0 + dy0 * dy0 : Math.sqrt(distanceSquared(closest, x0, y0));
  const d01 = endpoint ? dx0 * dx0 + dy1 * dy1 : Math.sqrt(distanceSquared(closest, x0, y1));
  const d10 = endpoint ? dx1 * dx1 + dy0 * dy0 : Math.sqrt(distanceSquared(closest, x1, y0));
  const d11 = endpoint ? dx1 * dx1 + dy1 * dy1 : Math.sqrt(distanceSquared(closest, x1, y1));

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s === closest || distances[i] > limit2) continue;
    if (endpoint) {
      // The region closer to a fixed endpoint than any other point is convex.
      if (
        distanceSquared(s, x0, y0) >= d00 &&
        distanceSquared(s, x0, y1) >= d01 &&
        distanceSquared(s, x1, y0) >= d10 &&
        distanceSquared(s, x1, y1) >= d11
      )
        continue;
    } else {
      // Distance to a segment is convex, so its tangent plane is a lower bound.
      const d = Math.sqrt(distances[i]);
      const u = project(s, cx, cy);
      const dx = ((cx - s.x - u * s.dx) * (cx - x0)) / d;
      const dy = ((cy - s.y - u * s.dy) * (cy - y0)) / d;
      if (d - dx - dy >= d00 && d - dx + dy >= d01 && d + dx - dy >= d10 && d + dx + dy >= d11)
        continue;
    }
    candidates.push(s);
  }
}

/** Apply one whole stroke to the un-inverted mask. A self-crossing path paints each pixel once. */
export function applyStroke(
  coverage: Uint8ClampedArray,
  stroke: BrushStroke,
  width: number,
  height: number,
  before?: Uint8ClampedArray
): void {
  const { radius, points, opacity, softness, mode } = stroke;
  if (!points.length || opacity <= 0) return;
  const target = mode === 'paint' ? 255 : 0;
  const r = radius * Math.min(width, height);
  // Keep a one-pixel antialiased edge even on the hardest brush.
  const feather = r * softness;
  const core = Math.max(0, r - feather - Math.max(0, 1 - feather) / 2);
  const edge = core + Math.max(1, feather);
  const core2 = core * core;
  const edge2 = edge * edge;

  const path: Segment[] = [];
  const seen = new Set<string>();
  let x = points[0][0] * width - 0.5;
  let y = points[0][1] * height - 0.5;
  let left = x,
    right = x,
    top = y,
    bottom = y;
  for (let i = 1; i < points.length; i++) {
    const nextX = points[i][0] * width - 0.5;
    const nextY = points[i][1] * height - 0.5;
    const dx = nextX - x;
    const dy = nextY - y;
    if (dx === 0 && dy === 0) continue;
    const key =
      dx > 0 || (dx === 0 && dy > 0)
        ? `${x},${y},${nextX},${nextY}`
        : `${nextX},${nextY},${x},${y}`;
    if (!seen.has(key)) {
      path.push({ x, y, dx, dy, inverseLengthSquared: 1 / (dx * dx + dy * dy) });
      seen.add(key);
    }
    x = nextX;
    y = nextY;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (!path.length) path.push({ x, y, dx: 0, dy: 0, inverseLengthSquared: 0 });

  const minX = Math.max(0, Math.ceil(left - edge));
  const minY = Math.max(0, Math.ceil(top - edge));
  const maxX = Math.min(width - 1, Math.floor(right + edge));
  const maxY = Math.min(height - 1, Math.floor(bottom + edge));
  const span = maxX - minX + 1;
  const guided = stroke.edge
    ? edgeStroke(
        inputPixels(before, width, height),
        coverage,
        width,
        height,
        minX,
        minY,
        span,
        maxY - minY + 1,
        points[0],
        stroke.edge
      )
    : undefined;
  const output = guided?.values ?? coverage;

  // Distance to the path changes by at most the distance moved. A tile's center
  // and half-diagonal bound every pixel in it, including on long diagonals.
  const scratch: Segment[][] = [];
  const distances = new Float64Array(path.length);
  function tile(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    segments: Segment[],
    depth: number
  ) {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const reach = Math.hypot(cx - x0, cy - y0);
    let best = 0;
    for (let i = 0; i < segments.length; i++) {
      distances[i] = distanceSquared(segments[i], cx, cy);
      if (distances[i] < distances[best]) best = i;
    }
    const nearest = Math.sqrt(distances[best]);
    if (nearest >= edge + reach) return;
    const solid = nearest + reach <= core;
    const size = Math.max(x1 - x0, y1 - y0);
    if (!solid && size >= (segments.length > 8 ? 4 : 16)) {
      const candidates = (scratch[depth] ??= []);
      candidates.length = 0;
      const limit = Math.min(edge + reach, nearest + 2 * reach);
      const closest = segments[best];
      candidates.push(closest);
      if (segments.length > 8 && nearest > reach) {
        pruneDenseTile(segments, distances, limit * limit, candidates, x0, y0, x1, y1);
      } else {
        for (let i = 0; i < segments.length; i++) {
          if (i !== best && distances[i] <= limit * limit) candidates.push(segments[i]);
        }
      }
      if (x1 - x0 > y1 - y0) {
        tile(x0, y0, Math.floor(cx), y1, candidates, depth + 1);
        tile(Math.floor(cx) + 1, y0, x1, y1, candidates, depth + 1);
      } else {
        tile(x0, y0, x1, Math.floor(cy), candidates, depth + 1);
        tile(x0, Math.floor(cy) + 1, x1, y1, candidates, depth + 1);
      }
      return;
    }

    for (let row = y0; row <= y1; row++) {
      let index = row * width + x0;
      let out = guided ? (row - minY) * span + x0 - minX : index;
      if (solid && opacity === 1) {
        output.fill(target, out, out + x1 - x0 + 1);
        guided?.available.fill(1, out, out + x1 - x0 + 1);
        continue;
      }
      for (let col = x0; col <= x1; col++, index++, out++) {
        const previous = coverage[index];
        if (!guided && previous === target) continue;
        let d2 = solid ? 0 : edge2;
        for (let i = 0; d2 > core2 && i < segments.length; i++) {
          d2 = Math.min(d2, distanceSquared(segments[i], col, row));
        }
        if (d2 >= edge2) continue;
        const weight = d2 <= core2 ? 1 : 1 - smoothstep(core, edge, Math.sqrt(d2));
        output[out] = previous + (target - previous) * (weight * opacity);
        if (guided) guided.available[out] = 1;
      }
    }
  }

  tile(minX, minY, maxX, maxY, path, 0);
  guided?.commit();
}

export function rasterMask(
  mask: BrushMask,
  width: number,
  height: number,
  before?: Uint8ClampedArray
): Uint8ClampedArray {
  const colors = mask.color
    ? colorCoverage(mask.color, width, height, inputPixels(before, width, height))
    : undefined;
  const base = unionCoverage(colors, mask.subject && subjectCoverage(mask.subject, width, height));
  let coverage =
    rangeCoverage(base, width, height, before, mask.luma, mask.gradient) ??
    new Uint8ClampedArray(width * height);
  for (const stroke of mask.strokes) applyStroke(coverage, stroke, width, height, before);
  if (mask.motion?.progress) coverage = moveCoverage(coverage, width, height, mask.motion);
  if (mask.inverted) invertCoverage(coverage);
  return coverage;
}

export function invertCoverage(coverage: Uint8ClampedArray): void {
  for (let i = 0; i < coverage.length; i++) coverage[i] = 255 - coverage[i];
}

/** Mix the fully composited adjustment back over its input, including changes to alpha. */
export function mixMask(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  coverage: Uint8ClampedArray
): void {
  for (let i = 0; i < coverage.length; i++) {
    const amount = coverage[i];
    if (amount === 255) continue;
    for (let j = i * 4; j < i * 4 + 4; j++) {
      after[j] = before[j] + ((after[j] - before[j]) * amount) / 255;
    }
  }
}

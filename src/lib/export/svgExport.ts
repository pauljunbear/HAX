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
  text?: string;
}

export interface SvgExportOptions {
  optimizePlotter?: boolean;
  mix?: number;
}

export interface PlotterOptimizationResult {
  svg: string;
  originalTravel: number;
  optimizedTravel: number;
  pathCount: number;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface SortablePrimitive {
  kind: 'path' | 'line' | 'polyline';
  raw: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  points: [number, number][];
}

const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

function fmtCoord(v: number): string {
  return (Math.round(v * 100) / 100).toString();
}

function getAttr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  const match = re.exec(tag);
  return match ? match[1] : null;
}

function replaceAttr(tag: string, name: string, value: string): string {
  const re = new RegExp(`(\\b${name}=")[^"]*(")`);
  return tag.replace(re, `$1${value}$2`);
}

function parseSimpleMLPath(d: string): [number, number][] | null {
  const trimmed = d.trim();
  if (!trimmed) return null;
  // Strictly allow only absolute M/L coordinates; reject lowercase `l`, curves, arcs, Z, etc.
  if (/[^ML0-9\s,.eE+-]/.test(trimmed)) return null;
  const segments = trimmed.split(/(?=[ML])/);
  if (segments.length === 0 || !segments[0].startsWith('M')) return null;

  const pts: [number, number][] = [];
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    if (s > 0 && seg[0] === 'M') return null; // multiple subpaths
    const nums = seg.slice(1).match(NUM_RE);
    if (!nums || nums.length < 2 || nums.length % 2 !== 0) return null;
    for (let i = 0; i < nums.length; i += 2) {
      const x = Number(nums[i]);
      const y = Number(nums[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      pts.push([x, y]);
    }
  }
  return pts.length >= 2 ? pts : null;
}

function parsePointPairs(pointsAttr: string): [number, number][] | null {
  const nums = pointsAttr.match(NUM_RE);
  if (!nums || nums.length < 4 || nums.length % 2 !== 0) return null;
  const pts: [number, number][] = [];
  for (let i = 0; i < nums.length; i += 2) {
    const x = Number(nums[i]);
    const y = Number(nums[i + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    pts.push([x, y]);
  }
  return pts;
}

function parseSortablePrimitive(tag: string): SortablePrimitive | null {
  if (tag.startsWith('<path')) {
    const d = getAttr(tag, 'd');
    if (!d) return null;
    const pts = parseSimpleMLPath(d);
    if (!pts) return null;
    const last = pts[pts.length - 1];
    return {
      kind: 'path',
      raw: tag,
      startX: pts[0][0],
      startY: pts[0][1],
      endX: last[0],
      endY: last[1],
      points: pts,
    };
  }
  if (tag.startsWith('<line')) {
    const x1 = Number(getAttr(tag, 'x1'));
    const y1 = Number(getAttr(tag, 'y1'));
    const x2 = Number(getAttr(tag, 'x2'));
    const y2 = Number(getAttr(tag, 'y2'));
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    return {
      kind: 'line',
      raw: tag,
      startX: x1,
      startY: y1,
      endX: x2,
      endY: y2,
      points: [
        [x1, y1],
        [x2, y2],
      ],
    };
  }
  if (tag.startsWith('<polyline')) {
    const rawPts = getAttr(tag, 'points');
    if (!rawPts) return null;
    const pts = parsePointPairs(rawPts);
    if (!pts) return null;
    const last = pts[pts.length - 1];
    return {
      kind: 'polyline',
      raw: tag,
      startX: pts[0][0],
      startY: pts[0][1],
      endX: last[0],
      endY: last[1],
      points: pts,
    };
  }
  return null;
}

function reversePrimitive(prim: SortablePrimitive): string {
  if (prim.kind === 'line') {
    const x1 = getAttr(prim.raw, 'x1')!;
    const y1 = getAttr(prim.raw, 'y1')!;
    const x2 = getAttr(prim.raw, 'x2')!;
    const y2 = getAttr(prim.raw, 'y2')!;
    let out = prim.raw;
    out = replaceAttr(out, 'x1', '__X1_TMP__');
    out = replaceAttr(out, 'y1', '__Y1_TMP__');
    out = replaceAttr(out, 'x2', x1);
    out = replaceAttr(out, 'y2', y1);
    out = out.replace('__X1_TMP__', x2).replace('__Y1_TMP__', y2);
    return out;
  }
  const rev = [...prim.points].reverse();
  if (prim.kind === 'polyline') {
    const ptsStr = rev.map(([x, y]) => `${fmtCoord(x)},${fmtCoord(y)}`).join(' ');
    return replaceAttr(prim.raw, 'points', ptsStr);
  }
  const d = rev.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${fmtCoord(x)} ${fmtCoord(y)}`).join(' ');
  return replaceAttr(prim.raw, 'd', d);
}

function measureTravel(
  items: readonly { startX: number; startY: number; endX: number; endY: number }[]
): number {
  let travel = 0;
  let px = 0;
  let py = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    travel += Math.hypot(it.startX - px, it.startY - py);
    px = it.endX;
    py = it.endY;
  }
  return travel;
}

function sortBlockNearestNeighbor(prims: SortablePrimitive[]): {
  tags: string[];
  originalTravel: number;
  optimizedTravel: number;
} {
  const originalTravel = measureTravel(prims);
  if (prims.length <= 1) {
    return {
      tags: prims.map(p => p.raw),
      originalTravel,
      optimizedTravel: originalTravel,
    };
  }

  const remaining = prims.length;
  const used = new Uint8Array(remaining);
  const sortedTags: string[] = [];
  let penX = 0;
  let penY = 0;
  let optimizedTravel = 0;

  for (let step = 0; step < remaining; step++) {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    let bestReverse = false;

    for (let i = 0; i < remaining; i++) {
      if (used[i]) continue;
      const p = prims[i];
      const dxStart = p.startX - penX;
      const dyStart = p.startY - penY;
      const dStartSq = dxStart * dxStart + dyStart * dyStart;
      if (dStartSq < bestDistSq) {
        bestDistSq = dStartSq;
        bestIdx = i;
        bestReverse = false;
      }
      const dxEnd = p.endX - penX;
      const dyEnd = p.endY - penY;
      const dEndSq = dxEnd * dxEnd + dyEnd * dyEnd;
      if (dEndSq < bestDistSq) {
        bestDistSq = dEndSq;
        bestIdx = i;
        bestReverse = true;
      }
    }

    if (bestIdx === -1) break;
    used[bestIdx] = 1;
    const chosen = prims[bestIdx];
    optimizedTravel += Math.sqrt(bestDistSq);

    if (bestReverse) {
      sortedTags.push(reversePrimitive(chosen));
      penX = chosen.startX;
      penY = chosen.startY;
    } else {
      sortedTags.push(chosen.raw);
      penX = chosen.endX;
      penY = chosen.endY;
    }
  }

  // Never emit a worse ordering than the input.
  if (optimizedTravel > originalTravel) {
    return {
      tags: prims.map(p => p.raw),
      originalTravel,
      optimizedTravel: originalTravel,
    };
  }

  return { tags: sortedTags, originalTravel, optimizedTravel };
}

const ELEMENT_RE = /<(?:path|line|polyline|rect|circle|ellipse|polygon|text|title|desc)\b[^>]*\/>/g;

function styleKey(prim: SortablePrimitive): string {
  // Strip geometry-only attributes so paths are grouped strictly by matching pen style/paint order.
  const stripped = prim.raw
    .replace(/^<[a-z]+/i, '')
    .replace(/\/>$/, '')
    .replace(/\b(?:d|x1|y1|x2|y2|points)="[^"]*"/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  return `${prim.kind}|${stripped}`;
}

function optimizeContainerBody(body: string): {
  body: string;
  originalTravel: number;
  optimizedTravel: number;
  pathCount: number;
} {
  let originalTravel = 0;
  let optimizedTravel = 0;
  let pathCount = 0;

  // Partition into contiguous runs of sortable vector primitives sharing the exact same
  // non-geometry attributes so multi-color/multi-weight pens never interleave or change paint order.
  const tokens: { text: string; prim: SortablePrimitive | null; isWs: boolean }[] = [];
  let cursor = 0;
  ELEMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ELEMENT_RE.exec(body)) !== null) {
    if (match.index > cursor) {
      const gap = body.slice(cursor, match.index);
      tokens.push({ text: gap, prim: null, isWs: /^\s*$/.test(gap) });
    }
    const raw = match[0];
    const prim = parseSortablePrimitive(raw);
    tokens.push({ text: raw, prim, isWs: false });
    cursor = match.index + raw.length;
  }
  if (cursor < body.length) {
    const tail = body.slice(cursor);
    tokens.push({ text: tail, prim: null, isWs: /^\s*$/.test(tail) });
  }

  const out: string[] = [];
  let run: SortablePrimitive[] = [];
  let runKey = '';

  const flushRun = () => {
    if (run.length === 0) return;
    const res = sortBlockNearestNeighbor(run);
    originalTravel += res.originalTravel;
    optimizedTravel += res.optimizedTravel;
    pathCount += run.length;
    out.push(res.tags.join(''));
    run = [];
    runKey = '';
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.prim) {
      const key = styleKey(tok.prim);
      if (run.length > 0 && key !== runKey) {
        flushRun();
      }
      runKey = key;
      run.push(tok.prim);
    } else if (tok.isWs && run.length > 0) {
      // Collapse whitespace between sortable paths inside a run.
      continue;
    } else {
      flushRun();
      out.push(tok.text);
    }
  }
  flushRun();

  return { body: out.join(''), originalTravel, optimizedTravel, pathCount };
}

/**
 * Reorder open polylines, lines, and M-L paths inside each SVG group using greedy
 * nearest-neighbor ordering with automatic path reversal to minimize AxiDraw pen-up travel.
 */
export function optimizePlotterPaths(svg: string): PlotterOptimizationResult {
  if (!svg || !svg.includes('<svg')) {
    return { svg, originalTravel: 0, optimizedTravel: 0, pathCount: 0 };
  }

  let totalOriginal = 0;
  let totalOptimized = 0;
  let totalCount = 0;

  // Optimize leaf <g> groups first (preserving group attributes and layer structure).
  const hasGroups = /<g(?:\s[^>]*)?>[\s\S]*?<\/g>/.test(svg);
  let optimizedSvg = svg;

  if (hasGroups) {
    optimizedSvg = svg.replace(
      /(<g(?:\s[^>]*)?>)((?:(?!<g[\s>])[\s\S])*?)(<\/g>)/g,
      (_full, open: string, inner: string, close: string) => {
        const res = optimizeContainerBody(inner);
        totalOriginal += res.originalTravel;
        totalOptimized += res.optimizedTravel;
        totalCount += res.pathCount;
        return `${open}${res.body}${close}`;
      }
    );
  } else {
    optimizedSvg = svg.replace(
      /(<svg\b[^>]*>)([\s\S]*?)(<\/svg>)/,
      (_full, open: string, inner: string, close: string) => {
        const res = optimizeContainerBody(inner);
        totalOriginal += res.originalTravel;
        totalOptimized += res.optimizedTravel;
        totalCount += res.pathCount;
        return `${open}${res.body}${close}`;
      }
    );
  }

  return {
    svg: optimizedSvg,
    originalTravel: Math.round(totalOriginal * 100) / 100,
    optimizedTravel: Math.round(totalOptimized * 100) / 100,
    pathCount: totalCount,
  };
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
export function canExportSvg(layers: readonly SvgExportLayer[]): boolean {
  return findActiveVectorLayer(layers) !== null;
}

function applyLayerOpacity(svg: string, opacity: number): string {
  const clamped = Math.max(0, Math.min(1, opacity));
  if (clamped >= 0.999) return svg;
  const match = /^(<svg\b[^>]*>)([\s\S]*)(<\/svg>)$/.exec(svg);
  if (!match || match[2].length === 0) return svg;
  const opStr = (Math.round(clamped * 1000) / 1000).toString();
  return `${match[1]}<g opacity="${opStr}">${match[2]}</g>${match[3]}`;
}

/**
 * Generate a clean standalone SVG string from the topmost visible vector effect layer.
 * Applies AxiDraw pen-plotter path sorting & reversal by default (`options.optimizePlotter !== false`).
 * Returns null if no visible vector effect is active.
 */
export function exportRecipeToSvg(
  imageData: KonvaImageData,
  layers: readonly SvgExportLayer[],
  options?: SvgExportOptions
): string | null {
  const active = findActiveVectorLayer(layers);
  if (!active) return null;
  const settings = active.settings ?? {};

  let svg: string | null = null;
  switch (active.effectId) {
    case 'plotterFlow':
      svg = buildPlotterSvg(imageData, settings);
      break;
    case 'stippleField':
      svg = buildStippleSvg(imageData, settings);
      break;
    case 'kineticType':
      svg = buildKineticSvg(imageData, settings, active.text);
      break;
    case 'threadLoom':
      svg = buildThreadLoomSvg(imageData, settings);
      break;
    default:
      return null;
  }

  if (!svg) return null;
  // Preserve exact empty zero-dimension SVG output.
  if (svg.endsWith('></svg>') && svg.includes('width="0" height="0"')) {
    return svg;
  }

  if (options?.optimizePlotter !== false) {
    svg = optimizePlotterPaths(svg).svg;
  }

  const layerOp = typeof active.opacity === 'number' ? active.opacity : 1;
  const mix = typeof options?.mix === 'number' ? options.mix : 1;
  const effectiveOpacity = layerOp * mix;
  if (effectiveOpacity < 0.999) {
    svg = applyLayerOpacity(svg, effectiveOpacity);
  }

  return svg;
}

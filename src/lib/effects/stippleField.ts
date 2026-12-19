import { clamp01, clampByteRound, finite, mulberry32 } from './color-space';
import { getPaperFiberTile, sampleFiberTile, type RGB } from './pigment';
import { getImageAtlas } from './structureTensor';
import type { EffectConfig, KonvaFilterFunction, KonvaImageData } from './types';

export interface StipplePalette {
  name: string;
  ink: RGB;
  paper: RGB;
  accent?: RGB;
  photoColor?: boolean;
}

export const STIPPLE_MODE_NAMES = [
  'Fine Hedcut',
  'Variable Dots',
  'Constellation',
  'Pebble Ink',
] as const;

export const STIPPLE_PALETTES: readonly StipplePalette[] = [
  { name: 'India Ink', ink: [18, 18, 22], paper: [248, 244, 234], accent: [96, 86, 74] },
  { name: 'Newspaper Rag', ink: [34, 32, 28], paper: [236, 228, 208], accent: [120, 112, 98] },
  { name: 'Indigo Print', ink: [22, 42, 108], paper: [244, 244, 240], accent: [188, 62, 46] },
  { name: 'Silver on Black', ink: [236, 238, 244], paper: [16, 18, 22], accent: [132, 148, 178] },
  {
    name: 'Photo Dots',
    ink: [24, 24, 28],
    paper: [248, 245, 238],
    accent: [110, 110, 116],
    photoColor: true,
  },
];

export const STIPPLE_FIELD_EFFECT: EffectConfig = {
  label: 'Stipple Field',
  category: 'Texture',
  settings: [
    {
      id: 'mode',
      label: 'Mode (0=Fine Hedcut, 1=Variable Dots, 2=Constellation, 3=Pebble Ink)',
      min: 0,
      max: STIPPLE_MODE_NAMES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Weighted stippling dot geometry and optional constellation threads',
    },
    {
      id: 'palette',
      label:
        'Palette (0=India Ink, 1=Newspaper Rag, 2=Indigo Print, 3=Silver on Black, 4=Photo Dots)',
      min: 0,
      max: STIPPLE_PALETTES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Ink and paper stock combination',
    },
    {
      id: 'dotCount',
      label: 'Dot Count',
      min: 1500,
      max: 18000,
      defaultValue: 6500,
      step: 250,
      description: 'Number of importance-sampled stipple dots across the canvas',
    },
    {
      id: 'dotSize',
      label: 'Dot Size',
      min: 0.6,
      max: 3.5,
      defaultValue: 1.5,
      step: 0.1,
      description: 'Base stipple dot radius',
    },
    {
      id: 'relaxation',
      label: 'Lloyd Smoothing',
      min: 0,
      max: 6,
      defaultValue: 3,
      step: 1,
      description: 'Grid-accelerated weighted centroidal Voronoi relaxation passes',
    },
    {
      id: 'seed',
      label: 'Seed',
      min: 1,
      max: 999,
      defaultValue: 42,
      step: 1,
      description: 'Deterministic seed controlling dot nucleation',
    },
  ],
};

export interface StippleFieldSettings {
  mode?: number;
  palette?: number;
  dotCount?: number;
  dotSize?: number;
  relaxation?: number;
  seed?: number;
}

interface StippleDot {
  x: number;
  y: number;
  r: number;
  angle: number;
  aspect: number;
  color: RGB;
}

interface StippleEdge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  alpha: number;
}

interface StippleScene {
  width: number;
  height: number;
  paper: RGB;
  isDarkPaper: boolean;
  edgeColor: RGB;
  dots: StippleDot[];
  edges: StippleEdge[];
}

function paperIsDark(paper: RGB): boolean {
  return paper[0] * 0.299 + paper[1] * 0.587 + paper[2] * 0.114 < 128;
}

function generateStippleScene(
  imageData: KonvaImageData,
  settings: StippleFieldSettings = {}
): StippleScene {
  const { width, height, data } = imageData;
  const mode = Math.max(
    0,
    Math.min(STIPPLE_MODE_NAMES.length - 1, Math.round(finite(settings.mode, 0)))
  );
  const palIdx = Math.max(
    0,
    Math.min(STIPPLE_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
  );
  const rawDotCount = Math.max(1500, Math.min(18000, Math.round(finite(settings.dotCount, 6500))));
  const dotSize = Math.max(0.6, Math.min(3.5, finite(settings.dotSize, 1.5)));
  const relaxation = Math.max(0, Math.min(6, Math.round(finite(settings.relaxation, 3))));
  const seed = Math.max(1, Math.min(999, Math.round(finite(settings.seed, 42))));

  const pal = STIPPLE_PALETTES[palIdx];
  const isDarkPaper = paperIsDark(pal.paper);
  const atlas = getImageAtlas(imageData);
  const { luma, tensor } = atlas;
  const rng = mulberry32(seed * 9311 + mode * 31337 + 7);

  // Scale dot count gently to canvas area and cap to pixel count so 1x1 never emits 1,782 dots
  const areaScale = Math.min(1.0, Math.max(0.18, Math.sqrt((width * height) / (320 * 240)) * 0.62));
  const scaledDots = Math.max(
    1,
    Math.min(rawDotCount, Math.round(rawDotCount * areaScale * (mode === 2 ? 0.55 : 1.0)))
  );
  const dotCount = Math.min(scaledDots, Math.max(1, width * height));

  // Build compact tone density plane rho in [0.008, 1]
  const rho = new Float32Array(width * height);
  let maxRho = 0.01;
  for (let i = 0; i < width * height; i++) {
    const lum = Math.sqrt(clamp01(luma[i]));
    const tone = isDarkPaper ? lum : 1 - lum;
    const d = Math.pow(tone, 1.35) + 0.012;
    rho[i] = d;
    if (d > maxRho) maxRho = d;
  }

  // Importance-sample initial stipple sites
  const sx = new Float32Array(dotCount);
  const sy = new Float32Array(dotCount);
  const invMaxRho = 1 / maxRho;
  let placed = 0;
  let attempts = 0;
  const maxAttempts = dotCount * 18;
  while (placed < dotCount && attempts < maxAttempts) {
    attempts++;
    const x = rng() * (width - 1);
    const y = rng() * (height - 1);
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (rng() <= rho[iy * width + ix] * invMaxRho) {
      sx[placed] = x;
      sy[placed] = y;
      placed++;
    }
  }
  while (placed < dotCount) {
    sx[placed] = rng() * (width - 1);
    sy[placed] = rng() * (height - 1);
    placed++;
  }

  // Grid-accelerated weighted Lloyd relaxation (stratified weighted samples -> nearest site)
  if (relaxation > 0) {
    const cellSize = Math.max(3, Math.sqrt((width * height) / dotCount) * 1.45);
    const cols = Math.max(1, Math.ceil(width / cellSize));
    const rows = Math.max(1, Math.ceil(height / cellSize));
    const numCells = cols * rows;

    // Sample grid scaled to balance fidelity and CPU speed
    const targetSamples = Math.min(28000, Math.max(9000, dotCount * 4));
    const stride = Math.max(1, Math.sqrt((width * height) / targetSamples));
    const sampleXs: number[] = [];
    const sampleYs: number[] = [];
    const sampleWs: number[] = [];
    for (let y = stride * 0.5; y < height; y += stride) {
      const iy = Math.min(height - 1, Math.round(y));
      for (let x = stride * 0.5; x < width; x += stride) {
        const ix = Math.min(width - 1, Math.round(x));
        const w = rho[iy * width + ix];
        if (w < 0.02) continue;
        sampleXs.push(x);
        sampleYs.push(y);
        sampleWs.push(w);
      }
    }

    const head = new Int32Array(numCells);
    const next = new Int32Array(dotCount);
    const accX = new Float64Array(dotCount);
    const accY = new Float64Array(dotCount);
    const accW = new Float64Array(dotCount);

    for (let iter = 0; iter < relaxation; iter++) {
      head.fill(-1);
      accX.fill(0);
      accY.fill(0);
      accW.fill(0);

      for (let i = 0; i < dotCount; i++) {
        const cx = Math.max(0, Math.min(cols - 1, Math.floor(sx[i] / cellSize)));
        const cy = Math.max(0, Math.min(rows - 1, Math.floor(sy[i] / cellSize)));
        const cIdx = cy * cols + cx;
        next[i] = head[cIdx];
        head[cIdx] = i;
      }

      for (let s = 0; s < sampleXs.length; s++) {
        const px = sampleXs[s];
        const py = sampleYs[s];
        const w = sampleWs[s];
        const cx = Math.max(0, Math.min(cols - 1, Math.floor(px / cellSize)));
        const cy = Math.max(0, Math.min(rows - 1, Math.floor(py / cellSize)));

        let bestIdx = -1;
        let bestD2 = Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          const ry = cy + dy;
          if (ry < 0 || ry >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const rx = cx + dx;
            if (rx < 0 || rx >= cols) continue;
            let j = head[ry * cols + rx];
            while (j !== -1) {
              const ddx = px - sx[j];
              const ddy = py - sy[j];
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestIdx = j;
              }
              j = next[j];
            }
          }
        }
        if (bestIdx !== -1) {
          accX[bestIdx] += px * w;
          accY[bestIdx] += py * w;
          accW[bestIdx] += w;
        }
      }

      // Move each site toward its weighted centroid (relaxed step = 0.85 for stability)
      for (let i = 0; i < dotCount; i++) {
        const tw = accW[i];
        if (tw > 1e-6) {
          const tx = accX[i] / tw;
          const ty = accY[i] / tw;
          sx[i] = Math.max(0, Math.min(width - 1, sx[i] * 0.15 + tx * 0.85));
          sy[i] = Math.max(0, Math.min(height - 1, sy[i] * 0.15 + ty * 0.85));
        }
      }
    }
  }

  // Build final stipple dot descriptors
  const dots: StippleDot[] = new Array(dotCount);
  const resScale = Math.max(0.75, Math.min(1.6, Math.hypot(width, height) / 620));

  for (let i = 0; i < dotCount; i++) {
    const x = sx[i];
    const y = sy[i];
    const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
    const pIdx = iy * width + ix;
    const lum = Math.sqrt(clamp01(luma[pIdx]));
    const tone = isDarkPaper ? lum : 1 - lum;
    const tOff = pIdx * 4;
    const tx = tensor[tOff];
    const ty = tensor[tOff + 1];
    const coh = tensor[tOff + 2];

    let r = dotSize * resScale;
    let aspect = 1.0;
    let angle = 0;
    if (mode === 0) {
      // Fine Hedcut: crisp nearly-uniform dots with subtle weight response
      r *= 0.65 + tone * 0.55;
    } else if (mode === 1) {
      // Variable Dots: bold dramatic tone-driven dot radius
      r *= 0.35 + Math.pow(tone, 0.9) * 1.48;
    } else if (mode === 2) {
      // Constellation: crisp star nodes
      r *= 0.52 + tone * 0.72;
    } else {
      // Pebble Ink: oriented organic ink pebbles aligned with contours
      r *= 0.58 + tone * 0.66;
      aspect = 1.25 + coh * 0.95;
      angle = Math.atan2(ty, tx);
    }

    let color: RGB = pal.ink;
    if (pal.photoColor) {
      const off = pIdx * 4;
      color = [data[off], data[off + 1], data[off + 2]];
    } else if (pal.accent && mode === 2 && tone > 0.72 && (i & 7) === 0) {
      color = pal.accent;
    }

    dots[i] = { x, y, r: Math.max(0.45, r), angle, aspect, color };
  }

  // Constellation edges: connect nearest neighbor stipples within adaptive radius in midtones/shadows
  const edges: StippleEdge[] = [];
  if (mode === 2 && dotCount > 2) {
    const maxDist = Math.max(8, Math.sqrt((width * height) / dotCount) * 2.15);
    const maxDist2 = maxDist * maxDist;
    const cols = Math.max(1, Math.ceil(width / maxDist));
    const rows = Math.max(1, Math.ceil(height / maxDist));
    const head = new Int32Array(cols * rows).fill(-1);
    const next = new Int32Array(dotCount);

    for (let i = 0; i < dotCount; i++) {
      const cx = Math.max(0, Math.min(cols - 1, Math.floor(dots[i].x / maxDist)));
      const cy = Math.max(0, Math.min(rows - 1, Math.floor(dots[i].y / maxDist)));
      const cIdx = cy * cols + cx;
      next[i] = head[cIdx];
      head[cIdx] = i;
    }

    for (let i = 0; i < dotCount; i++) {
      const d = dots[i];
      const ix = Math.max(0, Math.min(width - 1, Math.round(d.x)));
      const iy = Math.max(0, Math.min(height - 1, Math.round(d.y)));
      const lum = Math.sqrt(clamp01(luma[iy * width + ix]));
      const tone = isDarkPaper ? lum : 1 - lum;
      if (tone < 0.24) continue;

      const cx = Math.max(0, Math.min(cols - 1, Math.floor(d.x / maxDist)));
      const cy = Math.max(0, Math.min(rows - 1, Math.floor(d.y / maxDist)));
      let linked = 0;
      const maxLinks = tone > 0.6 ? 3 : 2;
      for (let dy = -1; dy <= 1 && linked < maxLinks; dy++) {
        const ry = cy + dy;
        if (ry < 0 || ry >= rows) continue;
        for (let dx = -1; dx <= 1 && linked < maxLinks; dx++) {
          const rx = cx + dx;
          if (rx < 0 || rx >= cols) continue;
          let j = head[ry * cols + rx];
          while (j !== -1 && linked < maxLinks) {
            if (j > i) {
              const other = dots[j];
              const ddx = other.x - d.x;
              const ddy = other.y - d.y;
              const dist2 = ddx * ddx + ddy * ddy;
              if (dist2 > 1.5 && dist2 <= maxDist2) {
                const distNorm = 1 - Math.sqrt(dist2) / maxDist;
                const edgeAlpha = Math.min(0.68, distNorm * (0.28 + tone * 0.45));
                if (edgeAlpha >= 0.08) {
                  edges.push({
                    x0: d.x,
                    y0: d.y,
                    x1: other.x,
                    y1: other.y,
                    alpha: edgeAlpha,
                  });
                  linked++;
                }
              }
            }
            j = next[j];
          }
        }
      }
    }
  }

  return {
    width,
    height,
    paper: pal.paper,
    isDarkPaper,
    edgeColor: pal.accent ?? pal.ink,
    dots,
    edges,
  };
}

function drawDotAA(
  cov: Float32Array,
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  width: number,
  height: number,
  dot: StippleDot,
  useColorBuf: boolean
): void {
  const { x: cx, y: cy, r, angle, aspect, color } = dot;
  const maxR = r * aspect + 0.85;
  const minX = Math.max(0, Math.floor(cx - maxR));
  const maxX = Math.min(width - 1, Math.ceil(cx + maxR));
  const minY = Math.max(0, Math.floor(cy - maxR));
  const maxY = Math.min(height - 1, Math.ceil(cy + maxR));
  const cosA = aspect > 1.02 ? Math.cos(-angle) : 1;
  const sinA = aspect > 1.02 ? Math.sin(-angle) : 0;
  const invA = 1 / Math.max(0.4, r * aspect);
  const invB = 1 / Math.max(0.4, r);
  const isRound = aspect <= 1.02;

  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    const dy = y - cy;
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx;
      let alpha = 0;
      if (isRound) {
        const dist = Math.hypot(dx, dy);
        if (dist >= r + 0.65) continue;
        alpha = Math.min(1, Math.max(0, r + 0.65 - dist));
      } else {
        const lx = dx * cosA - dy * sinA;
        const ly = dx * sinA + dy * cosA;
        const nd = Math.hypot(lx * invA, ly * invB);
        const edge = 1 + 0.65 / Math.max(0.8, r);
        if (nd >= edge) continue;
        alpha = Math.min(1, Math.max(0, (edge - nd) * r));
      }
      const idx = row + x;
      if (useColorBuf) {
        const prev = cov[idx];
        const next = prev + alpha * (1 - prev);
        if (next > 1e-4) {
          const w = alpha / next;
          rBuf[idx] = rBuf[idx] * (1 - w) + color[0] * w;
          gBuf[idx] = gBuf[idx] * (1 - w) + color[1] * w;
          bBuf[idx] = bBuf[idx] * (1 - w) + color[2] * w;
          cov[idx] = next;
        }
      } else {
        cov[idx] = cov[idx] + alpha * (1 - cov[idx]);
      }
    }
  }
}

function drawEdgeAA(
  cov: Float32Array,
  rBuf: Float32Array,
  gBuf: Float32Array,
  bBuf: Float32Array,
  width: number,
  height: number,
  e: StippleEdge,
  color: RGB,
  useColorBuf: boolean
): void {
  const halfW = 0.35;
  const pad = 1.0;
  const minX = Math.max(0, Math.floor(Math.min(e.x0, e.x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(e.x0, e.x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(e.y0, e.y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(e.y0, e.y1) + pad));
  const dx = e.x1 - e.x0;
  const dy = e.y1 - e.y0;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-4) return;
  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    for (let x = minX; x <= maxX; x++) {
      let t = ((x - e.x0) * dx + (y - e.y0) * dy) / len2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dist = Math.hypot(x - (e.x0 + t * dx), y - (e.y0 + t * dy));
      if (dist >= halfW + 0.65) continue;
      const a = Math.min(1, Math.max(0, halfW + 0.65 - dist)) * e.alpha;
      const idx = row + x;
      if (useColorBuf) {
        const prev = cov[idx];
        const next = prev + a * (1 - prev);
        if (next > 1e-4) {
          const w = a / next;
          rBuf[idx] = rBuf[idx] * (1 - w) + color[0] * w;
          gBuf[idx] = gBuf[idx] * (1 - w) + color[1] * w;
          bBuf[idx] = bBuf[idx] * (1 - w) + color[2] * w;
          cov[idx] = next;
        }
      } else {
        cov[idx] = cov[idx] + a * (1 - cov[idx]);
      }
    }
  }
}

export function createStippleField(settings: StippleFieldSettings = {}): KonvaFilterFunction {
  return (imageData: KonvaImageData) => {
    const { width, height, data } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    const palIdx = Math.max(
      0,
      Math.min(STIPPLE_PALETTES.length - 1, Math.round(finite(settings.palette, 0)))
    );
    const pal = STIPPLE_PALETTES[palIdx];
    const scene = generateStippleScene(imageData, settings);
    const count = width * height;
    const cov = new Float32Array(count);
    const useColorBuf = Boolean(pal.photoColor || scene.edges.length > 0);
    const rBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);
    const gBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);
    const bBuf = useColorBuf ? new Float32Array(count) : new Float32Array(0);

    for (let i = 0; i < scene.edges.length; i++) {
      drawEdgeAA(
        cov,
        rBuf,
        gBuf,
        bBuf,
        width,
        height,
        scene.edges[i],
        scene.edgeColor,
        useColorBuf
      );
    }
    for (let i = 0; i < scene.dots.length; i++) {
      drawDotAA(cov, rBuf, gBuf, bBuf, width, height, scene.dots[i], useColorBuf);
    }

    const fiberTile = getPaperFiberTile();
    const pr = scene.paper[0];
    const pg = scene.paper[1];
    const pb = scene.paper[2];
    const ir = pal.ink[0];
    const ig = pal.ink[1];
    const ib = pal.ink[2];

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const off = idx * 4;
        const alpha = data[off + 3];
        if (alpha === 0) continue;

        const fiber = sampleFiberTile(fiberTile, x, y, 0.95);
        const grain = 1 + fiber * (scene.isDarkPaper ? 0.04 : 0.025);
        const bgR = pr * grain;
        const bgG = pg * grain;
        const bgB = pb * grain;
        const c = cov[idx];
        const fgR = useColorBuf && c > 0.001 ? rBuf[idx] : ir;
        const fgG = useColorBuf && c > 0.001 ? gBuf[idx] : ig;
        const fgB = useColorBuf && c > 0.001 ? bBuf[idx] : ib;

        data[off] = clampByteRound(bgR + (fgR - bgR) * c);
        data[off + 1] = clampByteRound(bgG + (fgG - bgG) * c);
        data[off + 2] = clampByteRound(bgB + (fgB - bgB) * c);
        data[off + 3] = alpha;
      }
    }
  };
}

function fmt(v: number): string {
  return (Math.round(v * 10) / 10).toString();
}

function rgbStr(c: RGB): string {
  return `rgb(${clampByteRound(c[0])},${clampByteRound(c[1])},${clampByteRound(c[2])})`;
}

export function buildStippleSvg(
  imageData: KonvaImageData,
  settings: StippleFieldSettings = {}
): string {
  const { width, height, data } = imageData;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" viewBox="0 0 0 0"></svg>';
  }
  const scene = generateStippleScene(imageData, settings);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.width} ${scene.height}" width="${scene.width}" height="${scene.height}">`,
    `<rect width="${scene.width}" height="${scene.height}" fill="${rgbStr(scene.paper)}"/>`,
  ];

  if (scene.edges.length > 0) {
    parts.push(`<g stroke="${rgbStr(scene.edgeColor)}" stroke-width="0.6" stroke-linecap="round">`);
    for (let i = 0; i < scene.edges.length; i++) {
      const e = scene.edges[i];
      parts.push(
        `<line x1="${fmt(e.x0)}" y1="${fmt(e.y0)}" x2="${fmt(e.x1)}" y2="${fmt(e.y1)}" stroke-opacity="${fmt(e.alpha)}"/>`
      );
    }
    parts.push(`</g>`);
  }

  parts.push(`<g>`);
  for (let i = 0; i < scene.dots.length; i++) {
    const d = scene.dots[i];
    if (d.aspect <= 1.02) {
      parts.push(
        `<circle cx="${fmt(d.x)}" cy="${fmt(d.y)}" r="${fmt(d.r)}" fill="${rgbStr(d.color)}"/>`
      );
    } else {
      const deg = Math.round((d.angle * 180) / Math.PI);
      parts.push(
        `<ellipse cx="${fmt(d.x)}" cy="${fmt(d.y)}" rx="${fmt(d.r * d.aspect)}" ry="${fmt(d.r)}" transform="rotate(${deg} ${fmt(d.x)} ${fmt(d.y)})" fill="${rgbStr(d.color)}"/>`
      );
    }
  }
  parts.push(`</g></svg>`);
  return parts.join('');
}

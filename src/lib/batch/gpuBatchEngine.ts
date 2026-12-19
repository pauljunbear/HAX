/**
 * gpuBatchEngine.ts — Persistent single-context GPU batch processor,
 * pure deterministic Contact Sheet / Diptych / Zine Spread composer,
 * and zero-compression ZIP packager.
 */

import { renderFullFrame } from '../export/fullFrame';
import type { Recipe, RecipeLayer } from '../recipe';
import { GpuStage, type GpuLayerSpec } from '../webgl/GpuStage';
import { isGpuShaderEffect } from '../webgl/gpuShaderLibrary';

export interface BatchSourceItem {
  id: string;
  name: string;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface BatchFrameResult {
  id: string;
  name: string;
  image: ImageData;
  ms: number;
  engine: 'gpu' | 'cpu';
}

export type BatchSheetLayout = 'grid-3x3' | 'pair-2up' | 'zine-spread';
export type BatchSheetPaper = 'cotton' | 'charcoal';

export interface BatchSheetOptions {
  layout: BatchSheetLayout;
  paper: BatchSheetPaper;
  title: string;
  recipeName: string;
  subtitle?: string;
  outputWidth?: number; // default 2400
}

export interface BatchProcessOptions {
  mixById?: Record<string, number>;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, result: BatchFrameResult) => void;
}

export interface BatchProcessSummary {
  results: BatchFrameResult[];
  totalMs: number;
  gpuCount: number;
  cpuCount: number;
}

export interface BatchSheetFrame {
  name: string;
  image: { width: number; height: number; data: Uint8ClampedArray };
}

export interface BatchSheetImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface GpuBatchRunnerOptions {
  /** Optional injected stage (primarily for deterministic testing). */
  stage?: GpuStage | null;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 255 ? 255 : r;
}

function makeImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  const owned = new Uint8ClampedArray(data.byteLength);
  owned.set(data);
  return new ImageData(owned, width, height);
}

function toGpuLayerSpecs(layers: readonly RecipeLayer[]): GpuLayerSpec[] {
  return layers.map((layer, idx) => ({
    sig: `batch:${idx}:${layer.effectId}`,
    effectId: layer.effectId,
    settings: layer.settings,
    text: layer.text,
    visible: layer.visible,
    opacity: layer.opacity,
    blend: layer.blend ?? 'normal',
    tone: layer.tone ?? 'all',
  }));
}

function isRecipeGpuEligible(activeLayers: readonly RecipeLayer[]): boolean {
  if (activeLayers.length === 0) return true;
  for (let i = 0; i < activeLayers.length; i++) {
    const layer = activeLayers[i];
    if (layer.mask) return false;
    if (!isGpuShaderEffect(layer.effectId, layer.settings)) return false;
  }
  return true;
}

export function formatBatchDuration(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 1000) return `${(safe / 1000).toFixed(2)}s`;
  return `${(safe / 1000).toFixed(safe < 10000 ? 2 : 1)}s`;
}

/**
 * Generates 4 tasteful tonal/framing variations from a single source frame so
 * users can immediately preview batch rendering & Zine Spread layouts.
 */
export function createDemoVariationItems(source: {
  name: string;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}): BatchSourceItem[] {
  const baseName = source.name.replace(/\.[^.]+$/, '') || 'Frame';
  const { width, height, data } = source;

  const transformTone = (
    mulR: number,
    mulG: number,
    mulB: number,
    gamma: number,
    bias: number
  ): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(data.length);
    const invG = 1 / gamma;
    const lutR = new Uint8Array(256);
    const lutG = new Uint8Array(256);
    const lutB = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const n = Math.pow(i / 255, invG) * 255;
      lutR[i] = clampByte(n * mulR + bias);
      lutG[i] = clampByte(n * mulG + bias);
      lutB[i] = clampByte(n * mulB + bias);
    }
    for (let p = 0; p < data.length; p += 4) {
      out[p] = lutR[data[p]];
      out[p + 1] = lutG[data[p + 1]];
      out[p + 2] = lutB[data[p + 2]];
      out[p + 3] = data[p + 3];
    }
    return out;
  };

  const centerCrop = (zoom: number, shiftX: number, shiftY: number): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(data.length);
    const cropW = Math.max(1, width / zoom);
    const cropH = Math.max(1, height / zoom);
    const x0 = Math.max(0, Math.min(width - cropW, (width - cropW) * shiftX));
    const y0 = Math.max(0, Math.min(height - cropH, (height - cropH) * shiftY));
    sampleRectInto(
      { width, height, data },
      out,
      width,
      height,
      0,
      0,
      width,
      height,
      'cover',
      x0,
      y0,
      cropW,
      cropH
    );
    return out;
  };

  const stamp = `${Date.now().toString(36)}`;
  return [
    {
      id: `demo-${stamp}-1`,
      name: `${baseName} — 01 Key`,
      width,
      height,
      data: data.slice(),
    },
    {
      id: `demo-${stamp}-2`,
      name: `${baseName} — 02 Soft Pull`,
      width,
      height,
      data: transformTone(0.98, 0.99, 1.04, 1.12, 8),
    },
    {
      id: `demo-${stamp}-3`,
      name: `${baseName} — 03 Warm Push`,
      width,
      height,
      data: transformTone(1.06, 1.0, 0.9, 0.9, -4),
    },
    {
      id: `demo-${stamp}-4`,
      name: `${baseName} — 04 Tight Detail`,
      width,
      height,
      data: centerCrop(1.32, 0.5, 0.36),
    },
  ];
}

/**
 * Single persistent WebGL2 GPU stage runner for batch processing 2–50+ frames
 * without creating or leaking multiple WebGL contexts.
 */
export class GpuBatchRunner {
  private stage: GpuStage | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ownsStage = false;
  private stageChecked = false;
  private disposed = false;

  constructor(options?: GpuBatchRunnerOptions) {
    if (options && 'stage' in options) {
      this.stage = options.stage ?? null;
      this.stageChecked = true;
      this.ownsStage = false;
    }
  }

  private ensureStage(): GpuStage | null {
    if (this.disposed) return null;
    if (this.stageChecked) {
      if (this.stage && !this.stage.isSupported()) {
        if (this.ownsStage) this.stage.dispose();
        this.stage = null;
      }
      return this.stage;
    }
    this.stageChecked = true;
    if (typeof document === 'undefined') {
      this.stage = null;
      return null;
    }
    try {
      const canvas = document.createElement('canvas');
      const stage = new GpuStage(canvas);
      if (!stage.isSupported()) {
        stage.dispose();
        canvas.width = 0;
        this.stage = null;
        return null;
      }
      this.canvas = canvas;
      this.stage = stage;
      this.ownsStage = true;
      return stage;
    } catch {
      this.stage = null;
      return null;
    }
  }

  async processBatch(
    items: BatchSourceItem[],
    recipe: Recipe,
    options?: BatchProcessOptions
  ): Promise<BatchProcessSummary> {
    const t0 = nowMs();
    if (this.disposed || items.length === 0 || options?.signal?.aborted) {
      return { results: [], totalMs: 0, gpuCount: 0, cpuCount: 0 };
    }

    const activeLayers = recipe.layers.filter(l => l.visible && l.opacity > 0);
    const gpuEligible = isRecipeGpuEligible(activeLayers);
    const gpuLayers = gpuEligible ? toGpuLayerSpecs(activeLayers) : [];
    const stage = gpuEligible ? this.ensureStage() : null;

    const results: BatchFrameResult[] = [];
    let gpuCount = 0;
    let cpuCount = 0;

    for (let i = 0; i < items.length; i++) {
      if (this.disposed || options?.signal?.aborted) break;

      const item = items[i];
      const itemStart = nowMs();
      const rawMix =
        options?.mixById && Object.prototype.hasOwnProperty.call(options.mixById, item.id)
          ? options.mixById[item.id]
          : recipe.mix;
      const mix = clamp01(Number.isFinite(rawMix) ? rawMix : recipe.mix);

      if (
        item.width <= 0 ||
        item.height <= 0 ||
        item.data.length !== item.width * item.height * 4
      ) {
        continue;
      }

      let image: ImageData | null = null;
      let engine: 'gpu' | 'cpu' = 'cpu';

      if (activeLayers.length === 0 || mix === 0) {
        image = makeImageData(item.data, item.width, item.height);
        engine = stage ? 'gpu' : 'cpu';
      } else if (stage && gpuEligible) {
        try {
          const rendered = await stage.renderTiledExport(
            { width: item.width, height: item.height, data: item.data },
            gpuLayers,
            { mix }
          );
          if (this.disposed || options?.signal?.aborted) break;
          if (rendered) {
            image = rendered;
            engine = 'gpu';
          }
        } catch {
          image = null;
        }
      }

      if (!image) {
        if (this.disposed || options?.signal?.aborted) break;
        const cpuBuf = item.data.slice();
        const frame = { width: item.width, height: item.height, data: cpuBuf };
        await renderFullFrame(frame, { ...recipe, mix });
        if (this.disposed || options?.signal?.aborted) break;
        image = makeImageData(cpuBuf, item.width, item.height);
        engine = 'cpu';
      }

      if (engine === 'gpu') gpuCount++;
      else cpuCount++;

      const result: BatchFrameResult = {
        id: item.id,
        name: item.name,
        image,
        ms: Math.max(0, nowMs() - itemStart),
        engine,
      };
      results.push(result);
      options?.onProgress?.(results.length, items.length, result);
    }

    return {
      results,
      totalMs: Math.max(0, nowMs() - t0),
      gpuCount,
      cpuCount,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const stage = this.stage;
    this.stage = null;
    if (stage) stage.dispose();
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas = null;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Pure Deterministic Contact Sheet / Diptych / Zine Spread Composer          */
/* -------------------------------------------------------------------------- */

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface PaperPalette {
  bg: RgbColor;
  cardBg: RgbColor;
  ink: RgbColor;
  muted: RgbColor;
  accent: RgbColor;
  rule: RgbColor;
  border: RgbColor;
  shadow: RgbColor;
  shadowAlpha: number;
  grain: number;
}

const PAPER_PALETTES: Record<BatchSheetPaper, PaperPalette> = {
  cotton: {
    bg: { r: 245, g: 242, b: 235 },
    cardBg: { r: 252, g: 250, b: 246 },
    ink: { r: 28, g: 26, b: 23 },
    muted: { r: 108, g: 101, b: 91 },
    accent: { r: 229, g: 76, b: 36 },
    rule: { r: 207, g: 200, b: 187 },
    border: { r: 218, g: 212, b: 200 },
    shadow: { r: 42, g: 36, b: 26 },
    shadowAlpha: 0.085,
    grain: 2,
  },
  charcoal: {
    bg: { r: 22, g: 22, b: 25 },
    cardBg: { r: 30, g: 30, b: 35 },
    ink: { r: 241, g: 238, b: 231 },
    muted: { r: 150, g: 145, b: 136 },
    accent: { r: 243, g: 92, b: 48 },
    rule: { r: 62, g: 62, b: 68 },
    border: { r: 74, g: 74, b: 82 },
    shadow: { r: 0, g: 0, b: 0 },
    shadowAlpha: 0.36,
    grain: 1.4,
  },
};

// Crisp 5x7 pixel font for deterministic Node + Browser sheet typography.
const FONT_5X7: Record<string, readonly string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  _: ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '·': ['00000', '00000', '00000', '00100', '00000', '00000', '00000'],
  '—': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '×': ['00000', '10001', '01010', '00100', '01010', '10001', '00000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
};

function sanitizeText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim().toUpperCase();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}.`;
}

function sanitizeLabel(text: string, maxChars: number): string {
  return sanitizeText(text.replace(/\.[^.]+$/, ''), maxChars);
}

function measureBitmapText(text: string, scale: number, tracking = 1): number {
  if (!text.length) return 0;
  return text.length * (5 + tracking) * scale - tracking * scale;
}

function fillPaper(data: Uint8ClampedArray, w: number, h: number, pal: PaperPalette): void {
  const { bg, grain } = pal;
  for (let y = 0; y < h; y++) {
    let rowHash = Math.imul(y + 11, 0x27d4eb2d);
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      rowHash = Math.imul(rowHash ^ (x + 31), 0x165667b1);
      const n = (((rowHash >>> 24) & 0xff) / 255 - 0.5) * 2 * grain;
      const o = rowOff + x * 4;
      data[o] = clampByte(bg.r + n);
      data[o + 1] = clampByte(bg.g + n);
      data[o + 2] = clampByte(bg.b + n);
      data[o + 3] = 255;
    }
  }
}

function fillRect(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  color: RgbColor,
  alpha = 1
): void {
  const sx = Math.max(0, Math.round(x0));
  const sy = Math.max(0, Math.round(y0));
  const ex = Math.min(w, Math.round(x0 + rw));
  const ey = Math.min(h, Math.round(y0 + rh));
  const a = clamp01(alpha);
  if (sx >= ex || sy >= ey || a <= 0) return;

  if (a >= 0.999) {
    for (let y = sy; y < ey; y++) {
      let o = (y * w + sx) * 4;
      for (let x = sx; x < ex; x++) {
        data[o] = color.r;
        data[o + 1] = color.g;
        data[o + 2] = color.b;
        data[o + 3] = 255;
        o += 4;
      }
    }
    return;
  }

  const inv = 1 - a;
  for (let y = sy; y < ey; y++) {
    let o = (y * w + sx) * 4;
    for (let x = sx; x < ex; x++) {
      data[o] = clampByte(data[o] * inv + color.r * a);
      data[o + 1] = clampByte(data[o + 1] * inv + color.g * a);
      data[o + 2] = clampByte(data[o + 2] * inv + color.b * a);
      data[o + 3] = 255;
      o += 4;
    }
  }
}

function strokeRect(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  thickness: number,
  color: RgbColor,
  alpha = 1
): void {
  const t = Math.max(1, Math.round(thickness));
  fillRect(data, w, h, x0, y0, rw, t, color, alpha);
  fillRect(data, w, h, x0, y0 + rh - t, rw, t, color, alpha);
  fillRect(data, w, h, x0, y0 + t, t, Math.max(0, rh - 2 * t), color, alpha);
  fillRect(data, w, h, x0 + rw - t, y0 + t, t, Math.max(0, rh - 2 * t), color, alpha);
}

function drawBitmapText(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  text: string,
  x: number,
  y: number,
  scale: number,
  color: RgbColor,
  align: 'left' | 'center' | 'right' = 'left',
  tracking = 1,
  alpha = 1
): void {
  const s = Math.max(1, Math.round(scale));
  const upper = text.toUpperCase();
  const totalW = measureBitmapText(upper, s, tracking);
  let cursorX = Math.round(
    align === 'center' ? x - totalW / 2 : align === 'right' ? x - totalW : x
  );
  const startY = Math.round(y);
  const advance = (5 + tracking) * s;

  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
    for (let gy = 0; gy < 7; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] === '1') {
          fillRect(data, w, h, cursorX + gx * s, startY + gy * s, s, s, color, alpha);
        }
      }
    }
    cursorX += advance;
  }
}

function drawDropShadow(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  spread: number,
  offsetY: number,
  color: RgbColor,
  alpha: number
): void {
  const steps = 4;
  for (let i = steps; i >= 1; i--) {
    const pad = Math.round((spread * i) / steps);
    const layerAlpha = (alpha * (steps - i + 1)) / (steps * 2.1);
    fillRect(
      data,
      w,
      h,
      x0 - pad,
      y0 - Math.round(pad * 0.4) + offsetY,
      rw + pad * 2,
      rh + pad * 2,
      color,
      layerAlpha
    );
  }
}

function sampleRectInto(
  src: { width: number; height: number; data: Uint8ClampedArray },
  dst: Uint8ClampedArray,
  dstW: number,
  dstH: number,
  dx0: number,
  dy0: number,
  dw: number,
  dh: number,
  fit: 'contain' | 'cover',
  cropX0 = 0,
  cropY0 = 0,
  cropW = src.width,
  cropH = src.height
): { x: number; y: number; w: number; h: number } {
  if (src.width <= 0 || src.height <= 0 || src.data.length < src.width * src.height * 4) {
    return { x: Math.round(dx0), y: Math.round(dy0), w: 0, h: 0 };
  }
  const targetW = Math.max(1, Math.round(dw));
  const targetH = Math.max(1, Math.round(dh));
  const srcAspect = cropW / Math.max(1, cropH);
  const dstAspect = targetW / targetH;

  let drawX = Math.round(dx0);
  let drawY = Math.round(dy0);
  let drawW = targetW;
  let drawH = targetH;
  let sx0 = cropX0;
  let sy0 = cropY0;
  let sw = cropW;
  let sh = cropH;

  if (fit === 'contain') {
    if (srcAspect > dstAspect) {
      drawH = Math.max(1, Math.round(targetW / srcAspect));
      drawY = Math.round(dy0 + (targetH - drawH) * 0.5);
    } else {
      drawW = Math.max(1, Math.round(targetH * srcAspect));
      drawX = Math.round(dx0 + (targetW - drawW) * 0.5);
    }
  } else {
    if (srcAspect > dstAspect) {
      sw = cropH * dstAspect;
      sx0 = cropX0 + (cropW - sw) * 0.5;
    } else {
      sh = cropW / dstAspect;
      sy0 = cropY0 + (cropH - sh) * 0.5;
    }
  }

  const ratioX = sw / drawW;
  const ratioY = sh / drawH;
  const useBox = ratioX > 1.5 || ratioY > 1.5;

  const minX = Math.max(0, drawX);
  const minY = Math.max(0, drawY);
  const maxX = Math.min(dstW, drawX + drawW);
  const maxY = Math.min(dstH, drawY + drawH);

  const srcW = src.width;
  const srcH = src.height;
  const sData = src.data;

  for (let y = minY; y < maxY; y++) {
    const uY = y - drawY;
    const dstRow = y * dstW * 4;
    if (useBox) {
      const fY0 = Math.max(0, Math.floor(sy0 + uY * ratioY));
      const fY1 = Math.min(srcH, Math.max(fY0 + 1, Math.ceil(sy0 + (uY + 1) * ratioY)));
      const yStep = Math.max(1, Math.floor((fY1 - fY0) / 3));
      for (let x = minX; x < maxX; x++) {
        const uX = x - drawX;
        const fX0 = Math.max(0, Math.floor(sx0 + uX * ratioX));
        const fX1 = Math.min(srcW, Math.max(fX0 + 1, Math.ceil(sx0 + (uX + 1) * ratioX)));
        const xStep = Math.max(1, Math.floor((fX1 - fX0) / 3));
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let count = 0;
        for (let py = fY0; py < fY1; py += yStep) {
          const pRow = py * srcW * 4;
          for (let px = fX0; px < fX1; px += xStep) {
            const pOff = pRow + px * 4;
            sr += sData[pOff];
            sg += sData[pOff + 1];
            sb += sData[pOff + 2];
            count++;
          }
        }
        const dOff = dstRow + x * 4;
        dst[dOff] = clampByte(sr / count);
        dst[dOff + 1] = clampByte(sg / count);
        dst[dOff + 2] = clampByte(sb / count);
        dst[dOff + 3] = 255;
      }
    } else {
      const fy = Math.max(0, Math.min(srcH - 1, sy0 + (uY + 0.5) * ratioY - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const ty = fy - y0;
      const r0 = y0 * srcW * 4;
      const r1 = y1 * srcW * 4;
      for (let x = minX; x < maxX; x++) {
        const uX = x - drawX;
        const fx = Math.max(0, Math.min(srcW - 1, sx0 + (uX + 0.5) * ratioX - 0.5));
        const x0 = Math.floor(fx);
        const x1 = Math.min(srcW - 1, x0 + 1);
        const tx = fx - x0;
        const o00 = r0 + x0 * 4;
        const o10 = r0 + x1 * 4;
        const o01 = r1 + x0 * 4;
        const o11 = r1 + x1 * 4;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;
        const dOff = dstRow + x * 4;
        dst[dOff] = clampByte(
          sData[o00] * w00 + sData[o10] * w10 + sData[o01] * w01 + sData[o11] * w11
        );
        dst[dOff + 1] = clampByte(
          sData[o00 + 1] * w00 + sData[o10 + 1] * w10 + sData[o01 + 1] * w01 + sData[o11 + 1] * w11
        );
        dst[dOff + 2] = clampByte(
          sData[o00 + 2] * w00 + sData[o10 + 2] * w10 + sData[o01 + 2] * w01 + sData[o11 + 2] * w11
        );
        dst[dOff + 3] = 255;
      }
    }
  }

  return { x: drawX, y: drawY, w: drawW, h: drawH };
}

function drawZineCrease(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  paper: BatchSheetPaper
): void {
  const centerX = Math.floor(w / 2);
  const creaseWidth = Math.max(12, Math.round(w * 0.036));
  const darkPeak = paper === 'cotton' ? 0.16 : 0.42;
  const ridgeBoost = paper === 'cotton' ? 8 : 6;

  for (let dx = -creaseWidth; dx <= creaseWidth; dx++) {
    const x = centerX + dx;
    if (x < 0 || x >= w) continue;
    const norm = Math.abs(dx) / creaseWidth;
    const shade = darkPeak * Math.pow(1 - norm, 2.6);
    const inv = 1 - shade;
    const ridge = dx === 2 || dx === 3 ? ridgeBoost : dx === -1 ? -ridgeBoost * 0.7 : 0;

    for (let y = 0; y < h; y++) {
      const o = (y * w + x) * 4;
      data[o] = clampByte(data[o] * inv + ridge);
      data[o + 1] = clampByte(data[o + 1] * inv + ridge);
      data[o + 2] = clampByte(data[o + 2] * inv + ridge);
    }
  }

  // Faint saddle-stitch staples centered on the spine crease.
  const stapleColor = paper === 'cotton' ? { r: 176, g: 170, b: 158 } : { r: 88, g: 88, b: 96 };
  const stapleH = Math.max(12, Math.round(h * 0.025));
  fillRect(data, w, h, centerX - 1, Math.round(h * 0.24), 2, stapleH, stapleColor, 0.85);
  fillRect(data, w, h, centerX - 1, Math.round(h * 0.74), 2, stapleH, stapleColor, 0.85);
}

/**
 * Pure deterministic pixel composer for printable Gallery Contact Sheets,
 * Museum Diptychs, and Editorial Zine Spreads. Works identically in both
 * browsers and Jest/Node without DOM requirements.
 */
export function composeBatchSheet(
  frames: readonly BatchSheetFrame[],
  options: BatchSheetOptions
): BatchSheetImage {
  const width = Math.max(240, Math.min(4096, Math.round(options.outputWidth ?? 2400)));
  const pal = PAPER_PALETTES[options.paper] ?? PAPER_PALETTES.cotton;
  const titleText = sanitizeText(options.title || 'BATCH SHOOT', 32);
  const recipeText = sanitizeText(options.recipeName || 'STUDIO RECIPE', 28);
  const subtitleText = options.subtitle
    ? sanitizeText(options.subtitle, 34)
    : `${frames.length} ${frames.length === 1 ? 'FRAME' : 'FRAMES'}`;

  const titleScale = Math.max(1, Math.round(width / 540));
  const labelScale = Math.max(1, Math.round(width / 1080));
  const tinyScale = Math.max(1, Math.round(width / 1280));
  const ruleT = Math.max(1, Math.round(width / 1200));

  if (options.layout === 'zine-spread') {
    const height = Math.round(width * 0.675);
    const data = new Uint8ClampedArray(width * height * 4);
    fillPaper(data, width, height, pal);

    const outerX = Math.round(width * 0.042);
    const outerTop = Math.round(height * 0.068);
    const outerBot = Math.round(height * 0.088);
    const innerPad = Math.round(width * 0.032);
    const halfW = Math.floor(width / 2);

    // Subtle page-edge hairline framing both sides of the open spread.
    const footerY = height - outerBot + Math.round(outerBot * 0.24);
    fillRect(data, width, height, outerX, footerY, halfW - outerX - innerPad, ruleT, pal.rule);
    fillRect(
      data,
      width,
      height,
      halfW + innerPad,
      footerY,
      width - outerX - halfW - innerPad,
      ruleT,
      pal.rule
    );

    // Colophon bar across bottom of left & right pages.
    const colTextY = footerY + Math.round(outerBot * 0.26);
    drawBitmapText(data, width, height, 'P.01', outerX, colTextY, tinyScale, pal.muted, 'left', 1);
    drawBitmapText(
      data,
      width,
      height,
      `${titleText} — ${recipeText}`,
      halfW - innerPad,
      colTextY,
      tinyScale,
      pal.ink,
      'right',
      1
    );
    drawBitmapText(
      data,
      width,
      height,
      subtitleText,
      halfW + innerPad,
      colTextY,
      tinyScale,
      pal.muted,
      'left',
      1
    );
    drawBitmapText(
      data,
      width,
      height,
      'P.02',
      width - outerX,
      colTextY,
      tinyScale,
      pal.muted,
      'right',
      1
    );

    // Left page: editorial hero plate + crisp title kicker above.
    const leftX = outerX;
    const leftW = halfW - outerX - innerPad;
    const leftTitleY = outerTop;
    drawBitmapText(
      data,
      width,
      height,
      titleText,
      leftX,
      leftTitleY,
      titleScale,
      pal.ink,
      'left',
      1
    );
    drawBitmapText(
      data,
      width,
      height,
      recipeText,
      leftX,
      leftTitleY + 9 * titleScale + Math.round(width * 0.008),
      labelScale,
      pal.accent,
      'left',
      2
    );

    const heroTop = leftTitleY + Math.round(height * 0.105);
    const heroH = Math.max(40, footerY - heroTop - Math.round(height * 0.055));
    if (frames[0]) {
      drawDropShadow(
        data,
        width,
        height,
        leftX,
        heroTop,
        leftW,
        heroH,
        Math.round(width * 0.01),
        Math.round(width * 0.004),
        pal.shadow,
        pal.shadowAlpha
      );
      fillRect(data, width, height, leftX, heroTop, leftW, heroH, pal.cardBg);
      sampleRectInto(frames[0].image, data, width, height, leftX, heroTop, leftW, heroH, 'cover');
      strokeRect(data, width, height, leftX, heroTop, leftW, heroH, ruleT, pal.border);
      drawBitmapText(
        data,
        width,
        height,
        `01 / ${sanitizeLabel(frames[0].name, 22)}`,
        leftX,
        heroTop + heroH + Math.round(height * 0.016),
        tinyScale,
        pal.muted,
        'left',
        1
      );
    } else {
      strokeRect(data, width, height, leftX, heroTop, leftW, heroH, ruleT, pal.rule);
      drawBitmapText(
        data,
        width,
        height,
        'NO FRAMES SELECTED',
        leftX + leftW / 2,
        heroTop + heroH / 2,
        labelScale,
        pal.muted,
        'center'
      );
    }

    // Right page: asymmetrical pacing — upper wide plate + lower contact strip.
    const rightX = halfW + innerPad;
    const rightW = width - outerX - rightX;
    const rightH = footerY - outerTop - Math.round(height * 0.04);
    const gap = Math.round(width * 0.018);

    const leadFrame = frames[1] ?? frames[0];
    const leadH = Math.round(rightH * 0.56);
    if (leadFrame) {
      drawDropShadow(
        data,
        width,
        height,
        rightX,
        outerTop,
        rightW,
        leadH,
        Math.round(width * 0.009),
        Math.round(width * 0.004),
        pal.shadow,
        pal.shadowAlpha
      );
      fillRect(data, width, height, rightX, outerTop, rightW, leadH, pal.cardBg);
      sampleRectInto(
        leadFrame.image,
        data,
        width,
        height,
        rightX,
        outerTop,
        rightW,
        leadH,
        'cover'
      );
      strokeRect(data, width, height, rightX, outerTop, rightW, leadH, ruleT, pal.border);
      const leadNum = frames[1] ? '02' : '01';
      drawBitmapText(
        data,
        width,
        height,
        `${leadNum} / ${sanitizeLabel(leadFrame.name, 20)}`,
        rightX + rightW,
        outerTop + leadH + Math.round(height * 0.014),
        tinyScale,
        pal.muted,
        'right',
        1
      );
    } else {
      strokeRect(data, width, height, rightX, outerTop, rightW, leadH, ruleT, pal.rule);
    }

    const subTop = outerTop + leadH + Math.round(height * 0.055);
    const subH = Math.max(24, footerY - subTop - Math.round(height * 0.045));
    const subFrames = frames.slice(2, 5);
    const subCols = subFrames.length > 0 ? Math.min(3, Math.max(2, subFrames.length)) : 2;
    const subW = Math.floor((rightW - gap * (subCols - 1)) / subCols);

    for (let i = 0; i < subCols; i++) {
      const sx = rightX + i * (subW + gap);
      const f = subFrames[i];
      if (f) {
        fillRect(data, width, height, sx, subTop, subW, subH, pal.cardBg);
        sampleRectInto(f.image, data, width, height, sx, subTop, subW, subH, 'cover');
        strokeRect(data, width, height, sx, subTop, subW, subH, ruleT, pal.border);
        drawBitmapText(
          data,
          width,
          height,
          `${String(i + 3).padStart(2, '0')}`,
          sx,
          subTop + subH + Math.round(height * 0.012),
          tinyScale,
          pal.muted,
          'left',
          1
        );
      } else {
        strokeRect(data, width, height, sx, subTop, subW, subH, ruleT, pal.rule, 0.7);
      }
    }

    // Extra note if spread holds > 5 frames.
    if (frames.length > 5) {
      drawBitmapText(
        data,
        width,
        height,
        `+${frames.length - 5} MORE IN ARCHIVE`,
        rightX + rightW,
        subTop + subH + Math.round(height * 0.012),
        tinyScale,
        pal.accent,
        'right',
        1
      );
    }

    drawZineCrease(data, width, height, options.paper);
    return { width, height, data };
  }

  if (options.layout === 'pair-2up') {
    const cols = 2;
    const count = Math.max(1, frames.length);
    const rows = Math.max(1, Math.ceil(count / cols));
    const marginX = Math.round(width * 0.088);
    const headerH = Math.round(width * 0.115);
    const footerH = Math.round(width * 0.068);
    const gutterX = Math.round(width * 0.056);
    const gutterY = Math.round(width * 0.064);
    const cellW = Math.floor((width - marginX * 2 - gutterX) / cols);
    const cellH = Math.round(cellW * 1.08);
    const captionH = Math.round(width * 0.036);
    const height = headerH + rows * (cellH + captionH) + Math.max(0, rows - 1) * gutterY + footerH;
    const data = new Uint8ClampedArray(width * height * 4);
    fillPaper(data, width, height, pal);

    // Centered museum diptych header.
    drawBitmapText(
      data,
      width,
      height,
      titleText,
      width / 2,
      Math.round(headerH * 0.28),
      titleScale,
      pal.ink,
      'center',
      2
    );
    drawBitmapText(
      data,
      width,
      height,
      `${recipeText} · ${subtitleText}`,
      width / 2,
      Math.round(headerH * 0.58),
      tinyScale,
      pal.muted,
      'center',
      2
    );
    fillRect(
      data,
      width,
      height,
      marginX,
      headerH - Math.round(width * 0.022),
      width - marginX * 2,
      ruleT,
      pal.rule
    );

    for (let i = 0; i < frames.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = marginX + col * (cellW + gutterX);
      const cy = headerH + row * (cellH + captionH + gutterY);
      const matPad = Math.max(6, Math.round(cellW * 0.045));

      drawDropShadow(
        data,
        width,
        height,
        cx,
        cy,
        cellW,
        cellH,
        Math.round(width * 0.008),
        Math.round(width * 0.004),
        pal.shadow,
        pal.shadowAlpha
      );
      fillRect(data, width, height, cx, cy, cellW, cellH, pal.cardBg);
      strokeRect(data, width, height, cx, cy, cellW, cellH, ruleT, pal.border);

      const placed = sampleRectInto(
        frames[i].image,
        data,
        width,
        height,
        cx + matPad,
        cy + matPad,
        cellW - matPad * 2,
        cellH - matPad * 2,
        'contain'
      );
      strokeRect(
        data,
        width,
        height,
        placed.x - 1,
        placed.y - 1,
        placed.w + 2,
        placed.h + 2,
        1,
        pal.border,
        0.7
      );

      const capY = cy + cellH + Math.round(captionH * 0.34);
      drawBitmapText(
        data,
        width,
        height,
        `PLATE ${String(i + 1).padStart(2, '0')} — ${sanitizeLabel(frames[i].name, 20)}`,
        cx + cellW / 2,
        capY,
        tinyScale,
        pal.muted,
        'center',
        1
      );
    }

    if (frames.length === 0) {
      strokeRect(
        data,
        width,
        height,
        marginX,
        headerH,
        width - marginX * 2,
        cellH,
        ruleT,
        pal.rule
      );
      drawBitmapText(
        data,
        width,
        height,
        'NO FRAMES SELECTED',
        width / 2,
        headerH + cellH / 2,
        labelScale,
        pal.muted,
        'center'
      );
    }

    // Footer colophon.
    const footLineY = height - footerH + Math.round(footerH * 0.25);
    fillRect(data, width, height, marginX, footLineY, width - marginX * 2, ruleT, pal.rule);
    drawBitmapText(
      data,
      width,
      height,
      'IMHAX DIPTYCH FOLIO',
      marginX,
      footLineY + Math.round(footerH * 0.28),
      tinyScale,
      pal.muted,
      'left',
      1
    );
    drawBitmapText(
      data,
      width,
      height,
      recipeText,
      width - marginX,
      footLineY + Math.round(footerH * 0.28),
      tinyScale,
      pal.ink,
      'right',
      1
    );

    return { width, height, data };
  }

  // Default: 'grid-3x3' architectural gallery contact sheet.
  const cols = 3;
  const rows = Math.max(1, Math.min(17, Math.ceil(Math.max(1, frames.length) / cols)));
  const marginX = Math.round(width * 0.052);
  const headerH = Math.round(width * 0.098);
  const footerH = Math.round(width * 0.056);
  const gutterX = Math.round(width * 0.026);
  const gutterY = Math.round(width * 0.032);
  const captionH = Math.round(width * 0.028);
  const cellW = Math.floor((width - marginX * 2 - gutterX * (cols - 1)) / cols);
  const cellH = Math.round(cellW * 0.78);
  const height = headerH + rows * (cellH + captionH) + Math.max(0, rows - 1) * gutterY + footerH;
  const data = new Uint8ClampedArray(width * height * 4);
  fillPaper(data, width, height, pal);

  // Header band: title left, recipe/count right, hairline divider below.
  const headY = Math.round(headerH * 0.34);
  drawBitmapText(data, width, height, titleText, marginX, headY, titleScale, pal.ink, 'left', 1);
  drawBitmapText(
    data,
    width,
    height,
    recipeText,
    width - marginX,
    headY,
    labelScale,
    pal.accent,
    'right',
    1
  );
  drawBitmapText(
    data,
    width,
    height,
    subtitleText,
    width - marginX,
    headY + 10 * labelScale,
    tinyScale,
    pal.muted,
    'right',
    1
  );
  fillRect(
    data,
    width,
    height,
    marginX,
    headerH - Math.round(width * 0.02),
    width - marginX * 2,
    ruleT,
    pal.rule
  );

  const totalSlots = Math.min(frames.length, cols * rows);
  for (let i = 0; i < totalSlots; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cx = marginX + col * (cellW + gutterX);
    const cy = headerH + row * (cellH + captionH + gutterY);
    const pad = Math.max(4, Math.round(cellW * 0.028));

    drawDropShadow(
      data,
      width,
      height,
      cx,
      cy,
      cellW,
      cellH,
      Math.round(width * 0.006),
      Math.round(width * 0.003),
      pal.shadow,
      pal.shadowAlpha
    );
    fillRect(data, width, height, cx, cy, cellW, cellH, pal.cardBg);
    strokeRect(data, width, height, cx, cy, cellW, cellH, ruleT, pal.border);

    sampleRectInto(
      frames[i].image,
      data,
      width,
      height,
      cx + pad,
      cy + pad,
      cellW - pad * 2,
      cellH - pad * 2,
      'contain'
    );

    const capY = cy + cellH + Math.round(captionH * 0.34);
    drawBitmapText(
      data,
      width,
      height,
      String(i + 1).padStart(2, '0'),
      cx,
      capY,
      tinyScale,
      pal.accent,
      'left',
      1
    );
    drawBitmapText(
      data,
      width,
      height,
      sanitizeLabel(frames[i].name, 16),
      cx + Math.round(width * 0.024),
      capY,
      tinyScale,
      pal.muted,
      'left',
      1
    );
  }

  if (frames.length === 0) {
    strokeRect(data, width, height, marginX, headerH, width - marginX * 2, cellH, ruleT, pal.rule);
    drawBitmapText(
      data,
      width,
      height,
      'NO FRAMES SELECTED',
      width / 2,
      headerH + cellH / 2,
      labelScale,
      pal.muted,
      'center'
    );
  }

  // Footer colophon bar.
  const footY = height - footerH + Math.round(footerH * 0.24);
  fillRect(data, width, height, marginX, footY, width - marginX * 2, ruleT, pal.rule);
  drawBitmapText(
    data,
    width,
    height,
    `IMHAX CONTACT SHEET · ${frames.length} ${frames.length === 1 ? 'FRAME' : 'FRAMES'}`,
    marginX,
    footY + Math.round(footerH * 0.3),
    tinyScale,
    pal.muted,
    'left',
    1
  );
  drawBitmapText(
    data,
    width,
    height,
    options.paper.toUpperCase(),
    width - marginX,
    footY + Math.round(footerH * 0.3),
    tinyScale,
    pal.muted,
    'right',
    1
  );

  return { width, height, data };
}

/**
 * Package processed full-resolution image files plus `batch-manifest.json`
 * into a zero-compression ZIP archive via dynamic `import('fflate')`.
 */
export async function buildBatchZip(
  files: ReadonlyArray<{ filename: string; bytes: Uint8Array }>,
  manifest: Record<string, unknown>
): Promise<Uint8Array> {
  const { strToU8, zipSync } = await import('fflate');
  const entries: Record<string, Uint8Array> = {};
  for (let i = 0; i < files.length; i++) {
    entries[files[i].filename] = files[i].bytes;
  }
  const fullManifest: Record<string, unknown> = {
    generator: 'imHAX Batch Shoot',
    exportedAt: new Date().toISOString(),
    fileCount: files.length,
    ...manifest,
  };
  entries['batch-manifest.json'] = strToU8(JSON.stringify(fullManifest, null, 2));
  return zipSync(entries, { level: 0 });
}

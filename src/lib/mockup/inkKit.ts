import { clamp01, clampByteRound, linearToSrgbByte, SRGB_TO_LINEAR } from '../effects/color-space';
import {
  getPaperFiberTile,
  mixPigment,
  overprintSpectralInto,
  pigmentToKS,
  sampleFiberTile,
  type RGB,
  type Spectral6,
} from '../effects/pigment';
import { parseRecipe, type Recipe, type RecipeLayer } from '../recipe';

export interface InkPaperKit {
  id: string;
  name: string;
  inkHex: string; // Primary shadow ink, e.g. #142850
  accentHex: string; // Midtone / highlight accent ink, e.g. #e6482e
  paperHex: string; // Paper stock color, e.g. #f4eee1
  paperGrain: number; // 0..100 paper fiber tooth
  strength: number; // 0..100 overall ink wash intensity
  builtIn?: boolean;
}

export interface PixelSurface {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export const INK_KIT_STORAGE_KEY = 'imhax:ink-kits:v1';
export const MAX_CUSTOM_INK_KITS = 24;

const HEX_PATTERN = /^#[0-9a-f]{6}$/i;

export const STARTER_INK_KITS: readonly InkPaperKit[] = [
  {
    id: 'tokyo-risograph',
    name: 'Tokyo Risograph',
    inkHex: '#0b2c68',
    accentHex: '#f34b1b',
    paperHex: '#f6f0e4',
    paperGrain: 42,
    strength: 86,
    builtIn: true,
  },
  {
    id: 'klein-and-bone',
    name: 'Klein & Bone',
    inkHex: '#002fa7',
    accentHex: '#3869e0',
    paperHex: '#f4f1ea',
    paperGrain: 36,
    strength: 84,
    builtIn: true,
  },
  {
    id: 'noir-newsprint',
    name: 'Noir Newsprint',
    inkHex: '#161618',
    accentHex: '#c84b31',
    paperHex: '#e9e2d2',
    paperGrain: 58,
    strength: 88,
    builtIn: true,
  },
  {
    id: 'obsidian-gold',
    name: 'Obsidian Gold',
    inkHex: '#d8b25a',
    accentHex: '#f5ebd4',
    paperHex: '#141416',
    paperGrain: 32,
    strength: 90,
    builtIn: true,
  },
  {
    id: 'botanical-matcha',
    name: 'Botanical Matcha',
    inkHex: '#173c2b',
    accentHex: '#6b9b47',
    paperHex: '#f3efe2',
    paperGrain: 44,
    strength: 82,
    builtIn: true,
  },
  {
    id: 'silver-gelatin',
    name: 'Silver Gelatin',
    inkHex: '#1a181c',
    accentHex: '#6e737b',
    paperHex: '#f7f6f2',
    paperGrain: 24,
    strength: 80,
    builtIn: true,
  },
];

const BUILT_IN_IDS = new Set(STARTER_INK_KITS.map(kit => kit.id));

export function isValidHex(hex: unknown): hex is string {
  return typeof hex === 'string' && HEX_PATTERN.test(hex.trim());
}

export function normalizeHex(hex: string, fallback = '#000000'): string {
  if (typeof hex !== 'string') return fallback;
  const trimmed = hex.trim().toLowerCase();
  return HEX_PATTERN.test(trimmed) ? trimmed : fallback;
}

export function hexToRgb(hex: string): [number, number, number] {
  const safe = normalizeHex(hex, '#000000');
  const value = parseInt(safe.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export function rgbToHex(rgb: RGB): string {
  const toPart = (v: number) => clampByteRound(v).toString(16).padStart(2, '0');
  return `#${toPart(rgb[0])}${toPart(rgb[1])}${toPart(rgb[2])}`;
}

export function hexToInt(hex: string): number {
  const safe = normalizeHex(hex, '#000000');
  return parseInt(safe.slice(1), 16) & 0xffffff;
}

/** WCAG-style relative luminance in linear light [0..1]. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * SRGB_TO_LINEAR[r] + 0.7152 * SRGB_TO_LINEAR[g] + 0.0722 * SRGB_TO_LINEAR[b];
}

function clampPercent(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function sanitizeName(name: unknown, fallback = 'Custom Ink Kit'): string {
  if (typeof name !== 'string') return fallback;
  const trimmed = name.trim().replace(/\s+/g, ' ').slice(0, 40);
  return trimmed || fallback;
}

function sanitizeCustomId(rawId: unknown, name: string): string {
  if (typeof rawId === 'string') {
    const cleaned = rawId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    if (cleaned && !BUILT_IN_IDS.has(cleaned)) return cleaned;
  }
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const stamp = Date.now().toString(36).slice(-5);
  return `custom-${slug || 'kit'}-${stamp}`;
}

function parseCustomKit(entry: unknown): InkPaperKit | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const raw = entry as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id.trim() || BUILT_IN_IDS.has(raw.id.trim())) {
    return null;
  }
  if (!isValidHex(raw.inkHex) || !isValidHex(raw.accentHex) || !isValidHex(raw.paperHex)) {
    return null;
  }
  const name = sanitizeName(raw.name);
  return {
    id: sanitizeCustomId(raw.id, name),
    name,
    inkHex: normalizeHex(raw.inkHex),
    accentHex: normalizeHex(raw.accentHex),
    paperHex: normalizeHex(raw.paperHex),
    paperGrain: clampPercent(raw.paperGrain, 35),
    strength: clampPercent(raw.strength, 85),
    builtIn: false,
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readCustomKitsFromStorage(): InkPaperKit[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(INK_KIT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const kits: InkPaperKit[] = [];
    for (const item of parsed) {
      const kit = parseCustomKit(item);
      if (!kit || seen.has(kit.id)) continue;
      seen.add(kit.id);
      kits.push(kit);
      if (kits.length >= MAX_CUSTOM_INK_KITS) break;
    }
    return kits;
  } catch {
    return [];
  }
}

function writeCustomKitsToStorage(kits: readonly InkPaperKit[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const bounded = kits.slice(0, MAX_CUSTOM_INK_KITS).map(k => ({
      id: k.id,
      name: k.name,
      inkHex: k.inkHex,
      accentHex: k.accentHex,
      paperHex: k.paperHex,
      paperGrain: k.paperGrain,
      strength: k.strength,
      builtIn: false,
    }));
    storage.setItem(INK_KIT_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Gracefully ignore QuotaExceededError / private browsing storage restrictions.
  }
}

/** Return built-in starter kits followed by validated custom kits from localStorage. */
export function loadInkKits(): InkPaperKit[] {
  const starters = STARTER_INK_KITS.map(kit => ({ ...kit }));
  return [...starters, ...readCustomKitsFromStorage()];
}

/** Validate and save a custom ink kit to localStorage (capped at 24 custom kits). */
export function saveCustomInkKit(kit: InkPaperKit): InkPaperKit[] {
  if (!isValidHex(kit.inkHex) || !isValidHex(kit.accentHex) || !isValidHex(kit.paperHex)) {
    throw new Error('Ink, accent, and paper colors must be 6-digit hex values (e.g. #0b2c68).');
  }
  const name = sanitizeName(kit.name);
  const id = BUILT_IN_IDS.has(kit.id) ? sanitizeCustomId('', name) : sanitizeCustomId(kit.id, name);
  const normalized: InkPaperKit = {
    id,
    name,
    inkHex: normalizeHex(kit.inkHex),
    accentHex: normalizeHex(kit.accentHex),
    paperHex: normalizeHex(kit.paperHex),
    paperGrain: clampPercent(kit.paperGrain, 35),
    strength: clampPercent(kit.strength, 85),
    builtIn: false,
  };

  const existing = readCustomKitsFromStorage();
  const idx = existing.findIndex(item => item.id === normalized.id);
  const next =
    idx >= 0
      ? existing.map((item, i) => (i === idx ? normalized : item))
      : [normalized, ...existing].slice(0, MAX_CUSTOM_INK_KITS);

  writeCustomKitsToStorage(next);
  return [...STARTER_INK_KITS.map(k => ({ ...k })), ...next];
}

/** Remove a custom ink kit by id; built-in kits are never deleted. */
export function deleteCustomInkKit(id: string): InkPaperKit[] {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  if (!trimmed || BUILT_IN_IDS.has(trimmed)) {
    return loadInkKits();
  }
  const next = readCustomKitsFromStorage().filter(kit => kit.id !== trimmed);
  writeCustomKitsToStorage(next);
  return [...STARTER_INK_KITS.map(k => ({ ...k })), ...next];
}

function createOutputSurface(width: number, height: number, data: Uint8ClampedArray): PixelSurface {
  if (typeof ImageData === 'function') {
    try {
      return new ImageData(new Uint8ClampedArray(data), width, height);
    } catch {
      // Fallback to plain object in constrained test environments.
    }
  }
  return { width, height, data };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Apply genuine 6-band Kubelka-Munk spectral ink simulation + cotton paper fiber tooth.
 *
 * - Light paper (`relativeLuminance(paperHex) >= 0.25`): translucent subtractive overprint
 *   using `overprintSpectralInto` onto the paper substrate's K/S curve.
 * - Dark paper (`relativeLuminance(paperHex) < 0.25`, e.g. Obsidian Gold): opaque metallic /
 *   silkscreen pigment layering built with Kubelka-Munk `mixPigment`.
 */
export function applyInkKitToPixels(
  image: PixelSurface,
  kit: InkPaperKit
): ImageData | PixelSurface {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0 || data.length === 0) {
    return {
      width: Math.max(0, width),
      height: Math.max(0, height),
      data: new Uint8ClampedArray(0),
    };
  }

  const pixelCount = width * height;
  const out = new Uint8ClampedArray(data.length);
  const strength = clamp01(kit.strength / 100);
  const grainAmount = clamp01(kit.paperGrain / 100);

  if (strength <= 0 && grainAmount <= 0) {
    out.set(data);
    return createOutputSurface(width, height, out);
  }

  const inkRgb = hexToRgb(kit.inkHex);
  const accentRgb = hexToRgb(kit.accentHex);
  const paperRgb = hexToRgb(kit.paperHex);
  const paperLuma = relativeLuminance(kit.paperHex);
  const isDarkPaper = paperLuma < 0.25;

  const fiberTile = grainAmount > 0 ? getPaperFiberTile() : null;
  const fiberScale = Math.max(
    0.5,
    Math.min(2.2, 256 / Math.max(128, Math.min(width, height) * 0.45))
  );

  const tempRgb = new Uint8ClampedArray(4);
  const loads = new Float32Array(2);

  // Precompute spectral curves outside the hot pixel loop.
  const paperKS: Spectral6 = pigmentToKS(paperRgb);
  const inkKSList: readonly Spectral6[] = [pigmentToKS(inkRgb), pigmentToKS(accentRgb)];

  // Precompute 256-entry opaque metallic/silkscreen ramp for dark paper stocks.
  const darkRamp = isDarkPaper
    ? Array.from({ length: 256 }, (_, i): [number, number, number] => {
        const t = i / 255;
        if (t < 0.56) {
          // Matte dark paper -> primary metallic ink (e.g. Obsidian -> Champagne Gold).
          const u = smoothstep(0.08, 0.62, t);
          return mixPigment(paperRgb, inkRgb, u);
        }
        // Primary metallic ink -> luminous highlight silkscreen ink (e.g. Gold -> Warm Ivory).
        const u = smoothstep(0.54, 0.96, t);
        return mixPigment(inkRgb, accentRgb, u);
      })
    : null;

  const maxIdx = Math.min(pixelCount, Math.floor(data.length / 4));

  for (let i = 0; i < maxIdx; i++) {
    const off = i * 4;
    const sa = data[off + 3];
    if (sa === 0) {
      out[off] = 0;
      out[off + 1] = 0;
      out[off + 2] = 0;
      out[off + 3] = 0;
      continue;
    }
    const sr = data[off];
    const sg = data[off + 1];
    const sb = data[off + 2];

    // Linear perceptual luminance for accurate tonal plate separation.
    const lumaLin =
      0.2126 * SRGB_TO_LINEAR[sr] + 0.7152 * SRGB_TO_LINEAR[sg] + 0.0722 * SRGB_TO_LINEAR[sb];
    // Convert softly toward display perception so midtones retain sculptural separation.
    const luma = clamp01(Math.pow(lumaLin, 1 / 2.15));

    const x = i % width;
    const y = (i / width) | 0;
    const fiber = fiberTile ? sampleFiberTile(fiberTile, x, y, fiberScale) : 0;

    let tr = sr;
    let tg = sg;
    let tb = sb;

    if (isDarkPaper && darkRamp) {
      // Dark paper: bright artwork pixels deposit opaque metallic & highlight silkscreen ink.
      const idx = clampByteRound(luma * 255);
      const mapped = darkRamp[idx];
      // Faint tooth reveals paper ground slightly beneath thin metallic films.
      const toothMod = 1 + fiber * grainAmount * (0.045 + 0.055 * (1 - luma));
      tr = mapped[0] * toothMod;
      tg = mapped[1] * toothMod;
      tb = mapped[2] * toothMod;
    } else {
      // Light paper: genuine Kubelka-Munk translucent overprint of shadow ink + midtone accent.
      const density = clamp01(1 - luma);
      // Primary shadow ink anchors deep values and structural contrast.
      const primaryLoad = Math.pow(density, 1.08) * 1.18;
      // Accent ink peaks warmly through midtones and upper shadows for classic 2-color riso depth.
      const midBand =
        smoothstep(0.06, 0.42, density) * (1 - smoothstep(0.62, 0.98, density) * 0.48);
      const accentLoad = midBand * 0.92;
      // Paper fiber tooth slightly perturbs ink absorption & local paper reflectance.
      const absorptionTooth = 1 + fiber * grainAmount * 0.14;
      loads[0] = primaryLoad * absorptionTooth;
      loads[1] = accentLoad * absorptionTooth;

      const paperShift = Math.max(0.84, Math.min(1.12, 1 + fiber * grainAmount * 0.048));
      overprintSpectralInto(paperKS, inkKSList, loads, 2, paperShift, tempRgb, 0);
      tr = tempRgb[0];
      tg = tempRgb[1];
      tb = tempRgb[2];
    }

    // Subtle linear-light blend controlled by `strength` preserves original depth when dialed back.
    const outR = sr + (tr - sr) * strength;
    const outG = sg + (tg - sg) * strength;
    const outB = sb + (tb - sb) * strength;

    // Tiny residual physical surface grain even if strength is low.
    const finalGrain =
      grainAmount > 0 && strength < 0.99 ? fiber * grainAmount * (1 - strength) * 9 : 0;

    out[off] = clampByteRound(outR + finalGrain);
    out[off + 1] = clampByteRound(outG + finalGrain);
    out[off + 2] = clampByteRound(outB + finalGrain);
    out[off + 3] = sa;
  }

  return createOutputSurface(width, height, out);
}

function rgbToHueDeg(rgb: RGB): number {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-4) return 220;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}

function rgbSaturationPct(rgb: RGB): number {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 1e-4) return 0;
  return Math.round(((max - min) / max) * 100);
}

function computeTemperature(paperHex: string): number {
  const [r, g, b] = hexToRgb(paperHex);
  const warmth = ((r - b) / 255) * 110;
  // Slightly soften green-heavy warm papers.
  const shift = warmth + ((g - b) / 255) * 12;
  return Math.max(-45, Math.min(45, Math.round(shift)));
}

/**
 * Convert an InkPaperKit into a clean, editable `parseRecipe()`-valid Studio Recipe
 * so the user can drop the kit straight onto the live layer stack.
 */
export function buildInkKitRecipe(kit: InkPaperKit): Recipe {
  const inkHex = normalizeHex(kit.inkHex, '#142850');
  const accentHex = normalizeHex(kit.accentHex, '#e6482e');
  const paperHex = normalizeHex(kit.paperHex, '#f4eee1');
  const strengthNorm = Math.round(clamp01(kit.strength / 100) * 20) / 20; // step 0.05
  const grainNorm = clamp01(kit.paperGrain / 100);

  const isDarkPaper = relativeLuminance(paperHex) < 0.25;
  const shadowColor = hexToInt(isDarkPaper ? paperHex : inkHex);
  const midColor = hexToInt(isDarkPaper ? inkHex : accentHex);
  const highlightColor = hexToInt(isDarkPaper ? accentHex : paperHex);

  const inkRgb = hexToRgb(inkHex);
  const accentRgb = hexToRgb(accentHex);

  const layers: RecipeLayer[] = [
    {
      effectId: 'gradientMap',
      settings: {
        shadowColor,
        midColor,
        highlightColor,
        midpoint: isDarkPaper ? 0.56 : 0.48,
        strength: Math.max(0.15, Math.min(1, strengthNorm || 0.85)),
      },
      opacity: 0.88,
      visible: true,
      locked: false,
    },
    {
      effectId: 'splitTone',
      settings: {
        shadowHue: rgbToHueDeg(inkRgb),
        shadowSat: Math.min(60, Math.max(12, Math.round(rgbSaturationPct(inkRgb) * 0.65))),
        highlightHue: rgbToHueDeg(accentRgb),
        highlightSat: Math.min(48, Math.max(10, Math.round(rgbSaturationPct(accentRgb) * 0.5))),
        balance: isDarkPaper ? 18 : -8,
      },
      opacity: 0.62,
      visible: true,
      locked: false,
    },
  ];

  const temperature = computeTemperature(paperHex);
  if (Math.abs(temperature) >= 3) {
    layers.push({
      effectId: 'colorTemperature',
      settings: {
        temperature,
        tint: 0,
      },
      opacity: 0.55,
      visible: true,
      locked: false,
    });
  }

  if (grainNorm > 0.02) {
    layers.push({
      effectId: 'chromaticGrain',
      settings: {
        grain: Math.round(Math.min(0.42, grainNorm * 0.34) * 100) / 100,
        chroma: 0.08,
        seed: (hexToInt(inkHex) ^ hexToInt(paperHex)) % 999999,
      },
      opacity: Math.round(Math.min(0.75, 0.25 + grainNorm * 0.45) * 100) / 100,
      visible: true,
      locked: false,
    });
  }

  return parseRecipe({
    version: 1,
    layers,
    mix: Math.max(0.1, Math.min(1, linearToSrgbByte(strengthNorm) / 255 || 0.9)),
  });
}

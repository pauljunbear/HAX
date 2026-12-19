import { getBufferPool } from '../../performance/BufferPool';
import {
  makeExposureLUT,
  SRGB_TO_LINEAR,
  linearToSrgbByte,
  rgbToOklab,
  oklabToRgb,
  oklabLerp,
  type Triplet,
} from '../color-space';
import type { KonvaFilterFunction, KonvaImageData } from '../types';
import { clamp, clampByte, lerp, applyOpacityBlend, hexToRgb, toneCurve01 } from './helpers';

export const createBrightnessEffect = (settings: Record<string, number>) => {
  const value = clamp(settings.value ?? 0, -100, 100);
  const lut = makeExposureLUT(value / 100);
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
      // Alpha untouched.
    }
  };
};

export const createSaturationEffect = (settings: Record<string, number>) => {
  const value = clamp(settings.value ?? 0, -100, 100);
  const factor = 1 + value / 100; // -100 -> 0 (gray), 0 -> 1 (identity), +100 -> 2 (boost)
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      data[i] = clampByte(luma + (r - luma) * factor);
      data[i + 1] = clampByte(luma + (g - luma) * factor);
      data[i + 2] = clampByte(luma + (b - luma) * factor);
    }
  };
};

export const createGrayscaleEffect = () => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    for (let i = 0; i < data.length; i += 4) {
      const y =
        0.2126 * SRGB_TO_LINEAR[data[i]] +
        0.7152 * SRGB_TO_LINEAR[data[i + 1]] +
        0.0722 * SRGB_TO_LINEAR[data[i + 2]];
      const gray = linearToSrgbByte(y);
      data[i] = gray;
      data[i + 1] = gray;
      data[i + 2] = gray;
      // Alpha untouched.
    }
  };
};

export const createBlackAndWhiteEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const contrast = settings.contrast ?? 1.2;
    const brightness = settings.brightness ?? 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Convert to grayscale using luminance formula
      let gray = r * 0.299 + g * 0.587 + b * 0.114;

      // Apply brightness adjustment
      gray = gray + brightness * 255;

      // Apply contrast adjustment (centered at 128)
      gray = (gray - 128) * contrast + 128;

      // Clamp to valid range
      gray = clampByte(gray);

      data[i] = gray;
      data[i + 1] = gray;
      data[i + 2] = gray;
      // Preserve alpha channel
    }
  };
};

export const createUnifiedMonoEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const tone = Math.floor(settings.tone ?? 0);
    const intensity = (settings.intensity ?? 100) / 100;
    const contrast = (settings.contrast ?? 100) / 100;
    const brightness = (settings.brightness ?? 0) / 100;

    // Split-tone offsets in OKLab chroma (a, b) applied around the neutral gray
    // axis: [shadowA, shadowB, highlightA, highlightB]. Tone 0 (Gray) is all
    // zero => a TRUE grayscale. The tints add chroma to the shadows/highlights
    // while OKLab L (the gray's lightness) is preserved, so nothing is
    // multiplied down -- the old `gray*(h*t + s*(1-t))` with t = gray/255
    // crushed neutral mid-gray to gray^2/255 (128 -> 64).
    const toneTints: Array<[number, number, number, number]> = [
      [0, 0, 0, 0], // Gray: neutral (true grayscale)
      [0.035, 0.045, 0.02, 0.085], // Sepia: warm-brown shadows -> warm-yellow highlights
      [-0.02, -0.11, -0.04, -0.06], // Cyanotype: deep blue
      [-0.015, -0.05, -0.01, -0.035], // Cool: gentle blue
      [0.05, 0.05, 0.03, 0.075], // Warm: red shadows -> orange highlights
    ];
    const [sa, sb, ha, hb] = toneTints[tone] || toneTints[0];

    // The tinted output depends only on the post-tone gray byte, so precompute
    // gray -> RGB once and keep the per-pixel path a table read.
    const rLut = new Uint8ClampedArray(256);
    const gLut = new Uint8ClampedArray(256);
    const bLut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      const L = rgbToOklab([v, v, v])[0];
      const t = v / 255; // 0 = shadow, 1 = highlight
      const aa = sa * (1 - t) + ha * t;
      const bb = sb * (1 - t) + hb * t;
      const [or, og, ob] = oklabToRgb([L, aa, bb]);
      rLut[v] = or;
      gLut[v] = og;
      bLut[v] = ob;
    }

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Convert to grayscale, then apply brightness + contrast (centered at 128).
      let gray = r * 0.299 + g * 0.587 + b * 0.114;
      gray = gray + brightness * 255;
      gray = (gray - 128) * contrast + 128;
      const gv = clampByte(gray);

      const outR = rLut[gv];
      const outG = gLut[gv];
      const outB = bLut[gv];

      // Blend with original based on intensity.
      data[i] = clampByte(r * (1 - intensity) + outR * intensity);
      data[i + 1] = clampByte(g * (1 - intensity) + outG * intensity);
      data[i + 2] = clampByte(b * (1 - intensity) + outB * intensity);
    }
  };
};

export const createDuotoneEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const color1 = settings.color1 ? hexToRgb(settings.color1) : { r: 0, g: 0, b: 255 };
    const color2 = settings.color2 ? hexToRgb(settings.color2) : { r: 255, g: 255, b: 0 };
    const opacity = settings.opacity ?? 1;

    // Ramp shadow -> highlight in OKLab so the midtones keep their colour instead
    // of dipping through the muddy, desaturated gray a naive sRGB lerp produces.
    // The mapping depends only on luma, so bake it into a 256-entry LUT keyed by
    // the Rec.601 luma byte and keep the per-pixel path a table read.
    const a: Triplet = [color1.r, color1.g, color1.b];
    const b: Triplet = [color2.r, color2.g, color2.b];
    const rLut = new Uint8ClampedArray(256);
    const gLut = new Uint8ClampedArray(256);
    const bLut = new Uint8ClampedArray(256);
    for (let t = 0; t < 256; t++) {
      const [or, og, ob] = oklabLerp(a, b, t / 255);
      rLut[t] = or;
      gLut[t] = og;
      bLut[t] = ob;
    }

    const pool = getBufferPool();
    const original = opacity < 1 ? pool.acquire(data.length) : null;
    try {
      if (original) original.set(data);
      for (let i = 0; i < data.length; i += 4) {
        const luma = clampByte(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
        data[i] = rLut[luma];
        data[i + 1] = gLut[luma];
        data[i + 2] = bLut[luma];
      }
      // Honour layer/blend opacity so the randomizer's intensity + hero envelope
      // actually scale duotone (it has no other strength control).
      if (original) applyOpacityBlend(data, original, opacity);
    } finally {
      if (original) pool.release(original);
    }
  };
};

export const createColorQuantizationEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const numColors = Math.max(2, Math.floor(settings.numColors ?? 16));
    const dithering = (settings.dithering ?? 0) > 0.5;

    // Calculate quantization step
    const step = 256 / numColors;

    if (dithering) {
      // Floyd-Steinberg dithering
      const tempData = new Uint8ClampedArray(data.length);
      tempData.set(data);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;

          for (let channel = 0; channel < 3; channel++) {
            const oldPixel = tempData[index + channel];
            const newPixel = Math.round(oldPixel / step) * step;
            const error = oldPixel - newPixel;

            data[index + channel] = clampByte(newPixel);

            // Distribute error to neighboring pixels
            if (x + 1 < width) {
              tempData[index + 4 + channel] += (error * 7) / 16;
            }
            if (y + 1 < height) {
              if (x > 0) {
                tempData[index + (width - 1) * 4 + channel] += (error * 3) / 16;
              }
              tempData[index + width * 4 + channel] += (error * 5) / 16;
              if (x + 1 < width) {
                tempData[index + (width + 1) * 4 + channel] += (error * 1) / 16;
              }
            }
          }
        }
      }
    } else {
      // Simple quantization without dithering
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(data[i] / step) * step; // Red
        data[i + 1] = Math.round(data[i + 1] / step) * step; // Green
        data[i + 2] = Math.round(data[i + 2] / step) * step; // Blue
        // Alpha channel remains unchanged
      }
    }
  };
};

export const createHeatmapEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const gradientType = Math.floor(settings.gradientType ?? 0);

    // Define color gradients (example: [position, r, g, b])
    const gradients = [
      // Classic Rainbow (0)
      [
        [0, 0, 0, 255],
        [0.25, 0, 255, 255],
        [0.5, 0, 255, 0],
        [0.75, 255, 255, 0],
        [1, 255, 0, 0],
      ],
      // Inferno (1) (perceptually uniform)
      [
        [0, 0, 0, 4],
        [0.25, 59, 18, 77],
        [0.5, 144, 41, 49],
        [0.75, 218, 87, 4],
        [1, 252, 175, 62],
      ],
      // Grayscale (2)
      [
        [0, 0, 0, 0],
        [1, 255, 255, 255],
      ],
      // Viridis (3) (perceptually uniform)
      [
        [0, 68, 1, 84],
        [0.25, 59, 82, 139],
        [0.5, 33, 145, 140],
        [0.75, 94, 201, 98],
        [1, 253, 231, 37],
      ],
    ];
    const selectedGradient = gradients[gradientType % gradients.length];

    // Ensure lerp handles edge cases correctly
    const safeLerp = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

    const getColorFromGradient = (value: number) => {
      value = Math.max(0, Math.min(1, value)); // Clamp value to 0-1
      for (let i = 1; i < selectedGradient.length; i++) {
        const [prevPos, prevR, prevG, prevB] = selectedGradient[i - 1];
        const [currPos, currR, currG, currB] = selectedGradient[i];
        if (value <= currPos) {
          const range = currPos - prevPos;
          // Handle potential division by zero if positions are identical
          const t = range === 0 ? 0 : (value - prevPos) / range;
          return [
            Math.round(safeLerp(prevR, currR, t)),
            Math.round(safeLerp(prevG, currG, t)),
            Math.round(safeLerp(prevB, currB, t)),
          ];
        }
      }
      // Should only reach here if value > 1 (handled by clamp), return last color
      const lastColor = selectedGradient[selectedGradient.length - 1];
      return [lastColor[1], lastColor[2], lastColor[3]];
    };

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // Calculate luminance (brightness)
      const brightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      const [newR, newG, newB] = getColorFromGradient(brightness);
      data[i] = newR;
      data[i + 1] = newG;
      data[i + 2] = newB;
      // Keep original alpha: data[i + 3] stays the same
    }
  };
};

export const createColorTemperatureEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const data = imageData.data;
    const temperature = settings.temperature ?? 0; // -100 to 100 (Cool to Warm)
    const tint = settings.tint ?? 0; // -100 to 100 (Green to Magenta)

    // White balance is a per-channel gain that belongs in LINEAR light, and
    // it should preserve luminance (a temperature move shouldn't brighten or
    // darken the image). The old code multiplied gamma bytes with no
    // luminance normalisation, so warming brightened and cooling darkened.
    const tempFactor = temperature / 200.0; // Range -0.5 to 0.5
    const tintFactor = tint / 200.0; // Range -0.5 to 0.5
    const gainR = (1 + tempFactor) * (1 + tintFactor);
    const gainG = 1 - tintFactor;
    const gainB = (1 - tempFactor) * (1 + tintFactor);
    // Rec.709 luminance weights (linear light)
    const LR = 0.2126;
    const LG = 0.7152;
    const LB = 0.0722;

    for (let i = 0; i < data.length; i += 4) {
      const lr = SRGB_TO_LINEAR[data[i]];
      const lg = SRGB_TO_LINEAR[data[i + 1]];
      const lb = SRGB_TO_LINEAR[data[i + 2]];

      let nr = lr * gainR;
      let ng = lg * gainG;
      let nb = lb * gainB;

      // Renormalise so output luminance == input luminance (per pixel)
      const yIn = LR * lr + LG * lg + LB * lb;
      const yOut = LR * nr + LG * ng + LB * nb;
      if (yOut > 1e-6) {
        const k = yIn / yOut;
        nr *= k;
        ng *= k;
        nb *= k;
      }

      data[i] = linearToSrgbByte(nr);
      data[i + 1] = linearToSrgbByte(ng);
      data[i + 2] = linearToSrgbByte(nb);
    }
  };
};

export const createSelectiveColorEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const targetHue = settings.hue ?? 0; // Target hue in degrees
    const range = settings.range ?? 30; // Hue range in degrees
    const saturationBoost = settings.saturation ?? 1.5;
    // Feather band beyond the hard range: the selection eases from full to none
    // across it, so the edge of the kept-colour region isn't a 1px aliased step.
    const feather = Math.max(8, range * 0.5);

    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;

      // Convert RGB to HSL (for hue selection + saturation manipulation).
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 2;
      let h = 0;
      let s = 0;

      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

        switch (max) {
          case r:
            h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
            break;
          case g:
            h = ((b - r) / d + 2) / 6;
            break;
          case b:
            h = ((r - g) / d + 4) / 6;
            break;
        }
      }

      h *= 360; // Convert to degrees

      let hueDiff = Math.abs(h - targetHue);
      if (hueDiff > 180) hueDiff = 360 - hueDiff;

      // Smooth membership weight: 1 inside the range, smoothstep down to 0 across
      // the feather band (replaces the old hard, aliased in/out cutoff).
      let w: number;
      if (hueDiff <= range) {
        w = 1;
      } else if (hueDiff >= range + feather) {
        w = 0;
      } else {
        const x = (hueDiff - range) / feather;
        w = 1 - x * x * (3 - 2 * x);
      }

      // Out-of-selection target: desaturate using Rec.601 LUMA (perceptually
      // weighted), not HSL lightness (the simple max/min midpoint, which reads
      // too bright for blue and too dark for yellow).
      const grayLuma = 0.299 * r + 0.587 * g + 0.114 * b;

      // In-selection target: same hue/lightness with boosted saturation.
      const sBoost = Math.min(1, s * saturationBoost);
      const q = l < 0.5 ? l * (1 + sBoost) : l + sBoost - l * sBoost;
      const p = 2 * l - q;
      const hNorm = h / 360;
      const selR = hue2rgb(p, q, hNorm + 1 / 3);
      const selG = hue2rgb(p, q, hNorm);
      const selB = hue2rgb(p, q, hNorm - 1 / 3);

      // Blend desaturated -> selected by the feathered weight.
      data[i] = clampByte((grayLuma + (selR - grayLuma) * w) * 255);
      data[i + 1] = clampByte((grayLuma + (selG - grayLuma) * w) * 255);
      data[i + 2] = clampByte((grayLuma + (selB - grayLuma) * w) * 255);
    }
  };
};

export const createDehazeEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const amount = clamp(settings.amount ?? 0.35, 0, 1);
    const k = 1 + amount * 6;
    const sat = 1 + amount * 0.5;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const l2 = toneCurve01(l, k);
      const ratio = l > 0 ? l2 / l : 0;

      let nr = r * ratio;
      let ng = g * ratio;
      let nb = b * ratio;

      const gray = l2 * 255;
      nr = gray + (nr - gray) * sat;
      ng = gray + (ng - gray) * sat;
      nb = gray + (nb - gray) * sat;

      const darken = amount * 10;
      data[i] = clampByte(nr - darken);
      data[i + 1] = clampByte(ng - darken);
      data[i + 2] = clampByte(nb - darken);
      data[i + 3] = a;
    }
  };
};

export const createToneCurveEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const amount = clamp(settings.amount ?? 0.25, -1, 1);
    const k = Math.exp(amount * 1.8);

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      data[i] = clampByte(toneCurve01(data[i] / 255, k) * 255);
      data[i + 1] = clampByte(toneCurve01(data[i + 1] / 255, k) * 255);
      data[i + 2] = clampByte(toneCurve01(data[i + 2] / 255, k) * 255);
      data[i + 3] = a;
    }
  };
};

export const createGradientMapEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const shadow =
      settings.shadowColor != null ? hexToRgb(settings.shadowColor) : { r: 27, g: 31, b: 58 };
    const mid =
      settings.midColor != null ? hexToRgb(settings.midColor) : { r: 185, g: 198, b: 211 };
    const highlight =
      settings.highlightColor != null
        ? hexToRgb(settings.highlightColor)
        : { r: 255, g: 214, b: 165 };

    const midpoint = clamp(settings.midpoint ?? 0.5, 0.1, 0.9);
    const strength = clamp(settings.strength ?? 1, 0, 1);

    // Interpolate the shadow -> mid -> highlight ramp in OKLab so the midtones
    // keep their colour rather than muddying through a naive sRGB lerp. The map
    // depends only on luma, so bake it into a 256-entry LUT keyed by luma byte.
    const sh: Triplet = [shadow.r, shadow.g, shadow.b];
    const md: Triplet = [mid.r, mid.g, mid.b];
    const hl: Triplet = [highlight.r, highlight.g, highlight.b];
    const rLut = new Uint8ClampedArray(256);
    const gLut = new Uint8ClampedArray(256);
    const bLut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      const t = v / 255;
      const mapped =
        t <= midpoint
          ? oklabLerp(sh, md, midpoint > 0 ? t / midpoint : 0)
          : oklabLerp(md, hl, midpoint < 1 ? (t - midpoint) / (1 - midpoint) : 1);
      rLut[v] = mapped[0];
      gLut[v] = mapped[1];
      bLut[v] = mapped[2];
    }

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      const r0 = data[i];
      const g0 = data[i + 1];
      const b0 = data[i + 2];
      const luma = clampByte(0.299 * r0 + 0.587 * g0 + 0.114 * b0);

      data[i] = clampByte(lerp(r0, rLut[luma], strength));
      data[i + 1] = clampByte(lerp(g0, gLut[luma], strength));
      data[i + 2] = clampByte(lerp(b0, bLut[luma], strength));
      data[i + 3] = a;
    }
  };
};

export const createCinematicLutEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const preset = Math.floor(settings.preset ?? 0);
    const strength = clamp(settings.strength ?? 0.75, 0, 1);

    // Grade at FULL intensity here; `strength` is applied exactly once, by the
    // outer lerp toward this graded colour. Previously every preset scaled its
    // own terms by `strength` AND the loop lerped by `strength` again -- a
    // double-dip that made the slider behave roughly quadratically.
    const applyPreset = (r: number, g: number, b: number): [number, number, number] => {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const t = l / 255;

      switch (preset) {
        case 1: {
          const k = 1 + 5;
          const l2 = toneCurve01(t, k) * 255;
          const desat = 0.65;
          const rr = lerp(r, l2, desat);
          const gg = lerp(g, l2, desat);
          const bb = lerp(b, l2, desat);
          return [rr, gg, bb];
        }
        case 2: {
          const lift = 18;
          const fade = 1 - 0.15;
          const rr = r * fade + lift + (t > 0.6 ? 10 : 0);
          const gg = g * fade + lift;
          const bb = b * fade + lift - (t > 0.6 ? 8 : 0);
          return [rr, gg, bb];
        }
        case 3: {
          const k = Math.max(0.2, 1 - 0.6);
          const l2 = toneCurve01(t, k) * 255;
          const sat = 1 - 0.35;
          let rr = l2 + (r - l2) * sat;
          let gg = l2 + (g - l2) * sat;
          const bb = l2 + (b - l2) * sat;
          rr += 10;
          gg += 4;
          return [rr, gg, bb];
        }
        default: {
          const shadow = clamp((0.55 - t) / 0.55, 0, 1);
          const highlight = clamp((t - 0.35) / 0.65, 0, 1);

          let rr = r;
          let gg = g;
          let bb = b;

          rr *= 1 - 0.12 * shadow;
          gg += 18 * shadow;
          bb += 28 * shadow;

          rr += 34 * highlight;
          gg += 14 * highlight;
          bb *= 1 - 0.12 * highlight;

          return [rr, gg, bb];
        }
      }
    };

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      const r0 = data[i];
      const g0 = data[i + 1];
      const b0 = data[i + 2];
      const [rr, gg, bb] = applyPreset(r0, g0, b0);

      data[i] = clampByte(lerp(r0, rr, strength));
      data[i + 1] = clampByte(lerp(g0, gg, strength));
      data[i + 2] = clampByte(lerp(b0, bb, strength));
      data[i + 3] = a;
    }
  };
};

export const createRelightEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data, width, height } = imageData;
    const az = ((settings.angle ?? 45) * Math.PI) / 180;
    const strength = clamp(settings.strength ?? 0.4, 0, 1);
    const ambient = clamp(settings.ambient ?? 0.2, 0, 1);
    if (strength <= 0) return;

    // Light direction: azimuth (0°=right, 90°=top) + fixed elevation.
    const elev = Math.PI / 4;
    const cosEl = Math.cos(elev);
    const lx = Math.cos(az) * cosEl;
    const ly = -Math.sin(az) * cosEl; // canvas y is downward
    const lz = Math.sin(elev);

    const n = width * height;
    const lum = new Float32Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      lum[p] =
        0.2126 * SRGB_TO_LINEAR[data[i]] +
        0.7152 * SRGB_TO_LINEAR[data[i + 1]] +
        0.0722 * SRGB_TO_LINEAR[data[i + 2]];
    }

    const bump = 2.5; // surface relief scale
    for (let y = 0; y < height; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < height - 1 ? y + 1 : height - 1;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const a = data[idx + 3];
        if (a === 0) continue;
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < width - 1 ? x + 1 : width - 1;

        const tl = lum[ym * width + xm];
        const tc = lum[ym * width + x];
        const tr = lum[ym * width + xp];
        const ml = lum[y * width + xm];
        const mr = lum[y * width + xp];
        const bl = lum[yp * width + xm];
        const bc = lum[yp * width + x];
        const br = lum[yp * width + xp];

        // Sobel luminance gradient → surface normal N = normalize(-dx*s, -dy*s, 1).
        const dx = tr + 2 * mr + br - (tl + 2 * ml + bl);
        const dy = bl + 2 * bc + br - (tl + 2 * tc + tr);
        let nx = -dx * bump;
        let ny = -dy * bump;
        let nz = 1;
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= inv;
        ny *= inv;
        nz *= inv;

        let diffuse = nx * lx + ny * ly + nz * lz;
        if (diffuse < 0) diffuse = 0;

        const factor = ambient + (1 - ambient) * diffuse;
        const mult = 1 + (factor - 1) * strength;

        data[idx] = linearToSrgbByte(SRGB_TO_LINEAR[data[idx]] * mult);
        data[idx + 1] = linearToSrgbByte(SRGB_TO_LINEAR[data[idx + 1]] * mult);
        data[idx + 2] = linearToSrgbByte(SRGB_TO_LINEAR[data[idx + 2]] * mult);
        data[idx + 3] = a;
      }
    }
  };
};

export const createThermalPaletteEffect = (settings: Record<string, number>) => {
  return function (imageData: KonvaImageData) {
    const { data } = imageData;
    const sensitivity = settings.sensitivity ?? 0.5;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Calculate brightness as "temperature"
      const brightness = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const temp = brightness * sensitivity + (1 - sensitivity) * 0.5;

      // Map to thermal colors (cold=blue, warm=red, hot=white)
      if (temp < 0.25) {
        // Cold - Black to Blue
        const t = temp * 4;
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = Math.floor(255 * t);
      } else if (temp < 0.5) {
        // Cool - Blue to Cyan
        const t = (temp - 0.25) * 4;
        data[i] = 0;
        data[i + 1] = Math.floor(255 * t);
        data[i + 2] = 255;
      } else if (temp < 0.75) {
        // Warm - Cyan to Yellow
        const t = (temp - 0.5) * 4;
        data[i] = Math.floor(255 * t);
        data[i + 1] = 255;
        data[i + 2] = Math.floor(255 * (1 - t));
      } else {
        // Hot - Yellow to White
        const t = (temp - 0.75) * 4;
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = Math.floor(255 * t);
      }
    }
  };
};

export const createPosterizeFallback = (
  levels: number,
  opacity: number = 1
): KonvaFilterFunction => {
  const normalizedLevels = clamp(Math.floor(levels), 2, 32);
  const step = 255 / (normalizedLevels - 1);

  return imageData => {
    const { data } = imageData;
    const pool = getBufferPool();
    const original = opacity < 1 ? pool.acquire(data.length) : null;

    try {
      if (original) {
        original.set(data);
      }

      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(Math.round(data[i] / step) * step);
        data[i + 1] = Math.round(Math.round(data[i + 1] / step) * step);
        data[i + 2] = Math.round(Math.round(data[i + 2] / step) * step);
      }

      if (original) {
        applyOpacityBlend(data, original, opacity);
      }
    } finally {
      if (original) {
        pool.release(original);
      }
    }
  };
};

export const createThresholdFallback = (threshold: number): KonvaFilterFunction => {
  const level = clamp(threshold, 0, 1);

  return imageData => {
    const { data } = imageData;
    for (let i = 0; i < data.length; i += 4) {
      const brightness = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      const value = brightness >= level ? 255 : 0;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
    }
  };
};

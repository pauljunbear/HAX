import type { KonvaImageData } from './types';

// Pure zero-dependency equivalents of the six basic Konva pixel filters so Studio
// and the render Web Worker never pull Konva's 2D scene-graph runtime (~70+ KB)
// into client bundles, while keeping 0-LSB byte-exact parity with existing goldens.

export function Invert(imageData: KonvaImageData): void {
  const data = imageData.data;
  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
}

export function Sepia(imageData: KonvaImageData): void {
  const data = imageData.data;
  const nPixels = data.length;
  for (let i = 0; i < nPixels; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    data[i] = Math.min(255, r * 0.393 + g * 0.769 + b * 0.189);
    data[i + 1] = Math.min(255, r * 0.349 + g * 0.686 + b * 0.168);
    data[i + 2] = Math.min(255, r * 0.272 + g * 0.534 + b * 0.131);
  }
}

interface ContrastHost {
  contrast(): number;
}

export function Contrast(this: ContrastHost, imageData: KonvaImageData): void {
  const adjust = Math.pow((this.contrast() + 100) / 100, 2);
  const data = imageData.data;
  const nPixels = data.length;
  for (let i = 0; i < nPixels; i += 4) {
    let red = ((data[i] / 255 - 0.5) * adjust + 0.5) * 255;
    let green = ((data[i + 1] / 255 - 0.5) * adjust + 0.5) * 255;
    let blue = ((data[i + 2] / 255 - 0.5) * adjust + 0.5) * 255;
    red = red < 0 ? 0 : red > 255 ? 255 : red;
    green = green < 0 ? 0 : green > 255 ? 255 : green;
    blue = blue < 0 ? 0 : blue > 255 ? 255 : blue;
    data[i] = red;
    data[i + 1] = green;
    data[i + 2] = blue;
  }
}

interface HslHost {
  hue(): number;
  saturation(): number;
  luminance(): number;
}

export function HSL(this: HslHost, imageData: KonvaImageData): void {
  const data = imageData.data;
  const nPixels = data.length;
  const v = 1;
  const s = Math.pow(2, this.saturation());
  const h = Math.abs(this.hue() + 360) % 360;
  const l = this.luminance() * 127;
  const vsu = v * s * Math.cos((h * Math.PI) / 180);
  const vsw = v * s * Math.sin((h * Math.PI) / 180);
  const rr = 0.299 * v + 0.701 * vsu + 0.167 * vsw;
  const rg = 0.587 * v - 0.587 * vsu + 0.33 * vsw;
  const rb = 0.114 * v - 0.114 * vsu - 0.497 * vsw;
  const gr = 0.299 * v - 0.299 * vsu - 0.328 * vsw;
  const gg = 0.587 * v + 0.413 * vsu + 0.035 * vsw;
  const gb = 0.114 * v - 0.114 * vsu + 0.293 * vsw;
  const br = 0.299 * v - 0.3 * vsu + 1.25 * vsw;
  const bg = 0.587 * v - 0.586 * vsu - 1.05 * vsw;
  const bb = 0.114 * v + 0.886 * vsu - 0.2 * vsw;
  for (let i = 0; i < nPixels; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    data[i] = rr * r + rg * g + rb * b + l;
    data[i + 1] = gr * r + gg * g + gb * b + l;
    data[i + 2] = br * r + bg * g + bb * b + l;
    data[i + 3] = a;
  }
}

interface PixelateHost {
  pixelSize(): number;
}

export function Pixelate(this: PixelateHost, imageData: KonvaImageData): void {
  const pixelSize = Math.ceil(this.pixelSize());
  if (pixelSize <= 0) return;
  const width = imageData.width;
  const height = imageData.height;
  const nBinsX = Math.ceil(width / pixelSize);
  const nBinsY = Math.ceil(height / pixelSize);
  const data = imageData.data;

  for (let xBin = 0; xBin < nBinsX; xBin++) {
    const xBinStart = xBin * pixelSize;
    const xBinEnd = Math.min(width, xBinStart + pixelSize);
    for (let yBin = 0; yBin < nBinsY; yBin++) {
      const yBinStart = yBin * pixelSize;
      const yBinEnd = Math.min(height, yBinStart + pixelSize);
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      let pixelsInBin = 0;
      for (let x = xBinStart; x < xBinEnd; x++) {
        for (let y = yBinStart; y < yBinEnd; y++) {
          const i = (width * y + x) * 4;
          red += data[i];
          green += data[i + 1];
          blue += data[i + 2];
          alpha += data[i + 3];
          pixelsInBin++;
        }
      }
      if (!pixelsInBin) continue;
      red /= pixelsInBin;
      green /= pixelsInBin;
      blue /= pixelsInBin;
      alpha /= pixelsInBin;
      for (let x = xBinStart; x < xBinEnd; x++) {
        for (let y = yBinStart; y < yBinEnd; y++) {
          const i = (width * y + x) * 4;
          data[i] = red;
          data[i + 1] = green;
          data[i + 2] = blue;
          data[i + 3] = alpha;
        }
      }
    }
  }
}

interface BlurStackNode {
  r: number;
  g: number;
  b: number;
  a: number;
  next: BlurStackNode;
}

const MUL_TABLE = [
  512, 512, 456, 512, 328, 456, 335, 512, 405, 328, 271, 456, 388, 335, 292, 512, 454, 405, 364,
  328, 298, 271, 496, 456, 420, 388, 360, 335, 312, 292, 273, 512, 482, 454, 428, 405, 383, 364,
  345, 328, 312, 298, 284, 271, 259, 496, 475, 456, 437, 420, 404, 388, 374, 360, 347, 335, 323,
  312, 302, 292, 282, 273, 265, 512, 497, 482, 468, 454, 441, 428, 417, 405, 394, 383, 373, 364,
  354, 345, 337, 328, 320, 312, 305, 298, 291, 284, 278, 271, 265, 259, 507, 496, 485, 475, 465,
  456, 446, 437, 428, 420, 412, 404, 396, 388, 381, 374, 367, 360, 354, 347, 341, 335, 329, 323,
  318, 312, 307, 302, 297, 292, 287, 282, 278, 273, 269, 265, 261, 512, 505, 497, 489, 482, 475,
  468, 461, 454, 447, 441, 435, 428, 422, 417, 411, 405, 399, 394, 389, 383, 378, 373, 368, 364,
  359, 354, 350, 345, 341, 337, 332, 328, 324, 320, 316, 312, 309, 305, 301, 298, 294, 291, 287,
  284, 281, 278, 274, 271, 268, 265, 262, 259, 257, 507, 501, 496, 491, 485, 480, 475, 470, 465,
  460, 456, 451, 446, 442, 437, 433, 428, 424, 420, 416, 412, 408, 404, 400, 396, 392, 388, 385,
  381, 377, 374, 370, 367, 363, 360, 357, 354, 350, 347, 344, 341, 338, 335, 332, 329, 326, 323,
  320, 318, 315, 312, 310, 307, 304, 302, 299, 297, 294, 292, 289, 287, 285, 282, 280, 278, 275,
  273, 271, 269, 267, 265, 263, 261, 259,
];

const SHG_TABLE = [
  9, 11, 12, 13, 13, 14, 14, 15, 15, 15, 15, 16, 16, 16, 16, 17, 17, 17, 17, 17, 17, 17, 18, 18, 18,
  18, 18, 18, 18, 18, 18, 19, 19, 19, 19, 19, 19, 19, 19, 19, 19, 19, 19, 19, 19, 20, 20, 20, 20,
  20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21,
  21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 21, 22, 22, 22, 22, 22, 22, 22,
  22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22,
  22, 22, 22, 22, 22, 22, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23,
  23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23,
  23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 23, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
  24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24, 24,
];

function makeBlurStack(count: number): { start: BlurStackNode; end: BlurStackNode } {
  const start = { r: 0, g: 0, b: 0, a: 0 } as BlurStackNode;
  let stack = start;
  let end = start;
  const radiusPlus1 = (count + 1) >> 1;
  for (let i = 1; i < count; i++) {
    const next = { r: 0, g: 0, b: 0, a: 0 } as BlurStackNode;
    stack.next = next;
    stack = next;
    if (i === radiusPlus1) end = stack;
  }
  stack.next = start;
  return { start, end };
}

function filterGaussBlurRGBA(imageData: KonvaImageData, radius: number): void {
  const pixels = imageData.data;
  const width = imageData.width;
  const height = imageData.height;
  const div = radius + radius + 1;
  const widthMinus1 = width - 1;
  const heightMinus1 = height - 1;
  const radiusPlus1 = radius + 1;
  const sumFactor = (radiusPlus1 * (radiusPlus1 + 1)) / 2;
  const { start: stackStart, end: stackEnd } = makeBlurStack(div);
  const mulSum = MUL_TABLE[Math.min(radius, MUL_TABLE.length - 1)];
  const shgSum = SHG_TABLE[Math.min(radius, SHG_TABLE.length - 1)];

  let yw = 0;
  let yi = 0;
  for (let y = 0; y < height; y++) {
    let rIn = 0;
    let gIn = 0;
    let bIn = 0;
    let aIn = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let aSum = 0;
    let pr = pixels[yi];
    let pg = pixels[yi + 1];
    let pb = pixels[yi + 2];
    let pa = pixels[yi + 3];
    let rOut = radiusPlus1 * pr;
    let gOut = radiusPlus1 * pg;
    let bOut = radiusPlus1 * pb;
    let aOut = radiusPlus1 * pa;
    rSum += sumFactor * pr;
    gSum += sumFactor * pg;
    bSum += sumFactor * pb;
    aSum += sumFactor * pa;
    let stack = stackStart;
    for (let i = 0; i < radiusPlus1; i++) {
      stack.r = pr;
      stack.g = pg;
      stack.b = pb;
      stack.a = pa;
      stack = stack.next;
    }
    for (let i = 1; i < radiusPlus1; i++) {
      const p = yi + ((widthMinus1 < i ? widthMinus1 : i) << 2);
      const rbs = radiusPlus1 - i;
      rSum += (stack.r = pr = pixels[p]) * rbs;
      gSum += (stack.g = pg = pixels[p + 1]) * rbs;
      bSum += (stack.b = pb = pixels[p + 2]) * rbs;
      aSum += (stack.a = pa = pixels[p + 3]) * rbs;
      rIn += pr;
      gIn += pg;
      bIn += pb;
      aIn += pa;
      stack = stack.next;
    }
    let stackIn = stackStart;
    let stackOut = stackEnd;
    for (let x = 0; x < width; x++) {
      pixels[yi + 3] = pa = (aSum * mulSum) >> shgSum;
      if (pa !== 0) {
        const inv = 255 / pa;
        pixels[yi] = ((rSum * mulSum) >> shgSum) * inv;
        pixels[yi + 1] = ((gSum * mulSum) >> shgSum) * inv;
        pixels[yi + 2] = ((bSum * mulSum) >> shgSum) * inv;
      } else {
        pixels[yi] = pixels[yi + 1] = pixels[yi + 2] = 0;
      }
      rSum -= rOut;
      gSum -= gOut;
      bSum -= bOut;
      aSum -= aOut;
      rOut -= stackIn.r;
      gOut -= stackIn.g;
      bOut -= stackIn.b;
      aOut -= stackIn.a;
      const p = (yw + (x + radius + 1 < widthMinus1 ? x + radius + 1 : widthMinus1)) << 2;
      rIn += stackIn.r = pixels[p];
      gIn += stackIn.g = pixels[p + 1];
      bIn += stackIn.b = pixels[p + 2];
      aIn += stackIn.a = pixels[p + 3];
      rSum += rIn;
      gSum += gIn;
      bSum += bIn;
      aSum += aIn;
      stackIn = stackIn.next;
      rOut += pr = stackOut.r;
      gOut += pg = stackOut.g;
      bOut += pb = stackOut.b;
      aOut += pa = stackOut.a;
      rIn -= pr;
      gIn -= pg;
      bIn -= pb;
      aIn -= pa;
      stackOut = stackOut.next;
      yi += 4;
    }
    yw += width;
  }

  for (let x = 0; x < width; x++) {
    let rIn = 0;
    let gIn = 0;
    let bIn = 0;
    let aIn = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let aSum = 0;
    yi = x << 2;
    let pr = pixels[yi];
    let pg = pixels[yi + 1];
    let pb = pixels[yi + 2];
    let pa = pixels[yi + 3];
    let rOut = radiusPlus1 * pr;
    let gOut = radiusPlus1 * pg;
    let bOut = radiusPlus1 * pb;
    let aOut = radiusPlus1 * pa;
    rSum += sumFactor * pr;
    gSum += sumFactor * pg;
    bSum += sumFactor * pb;
    aSum += sumFactor * pa;
    let stack = stackStart;
    for (let i = 0; i < radiusPlus1; i++) {
      stack.r = pr;
      stack.g = pg;
      stack.b = pb;
      stack.a = pa;
      stack = stack.next;
    }
    let yp = width;
    for (let i = 1; i <= radius; i++) {
      yi = (yp + x) << 2;
      const rbs = radiusPlus1 - i;
      rSum += (stack.r = pr = pixels[yi]) * rbs;
      gSum += (stack.g = pg = pixels[yi + 1]) * rbs;
      bSum += (stack.b = pb = pixels[yi + 2]) * rbs;
      aSum += (stack.a = pa = pixels[yi + 3]) * rbs;
      rIn += pr;
      gIn += pg;
      bIn += pb;
      aIn += pa;
      stack = stack.next;
      if (i < heightMinus1) yp += width;
    }
    yi = x;
    let stackIn = stackStart;
    let stackOut = stackEnd;
    for (let y = 0; y < height; y++) {
      let p = yi << 2;
      pixels[p + 3] = pa = (aSum * mulSum) >> shgSum;
      if (pa > 0) {
        const inv = 255 / pa;
        pixels[p] = ((rSum * mulSum) >> shgSum) * inv;
        pixels[p + 1] = ((gSum * mulSum) >> shgSum) * inv;
        pixels[p + 2] = ((bSum * mulSum) >> shgSum) * inv;
      } else {
        pixels[p] = pixels[p + 1] = pixels[p + 2] = 0;
      }
      rSum -= rOut;
      gSum -= gOut;
      bSum -= bOut;
      aSum -= aOut;
      rOut -= stackIn.r;
      gOut -= stackIn.g;
      bOut -= stackIn.b;
      aOut -= stackIn.a;
      p = (x + (y + radiusPlus1 < heightMinus1 ? y + radiusPlus1 : heightMinus1) * width) << 2;
      rSum += rIn += stackIn.r = pixels[p];
      gSum += gIn += stackIn.g = pixels[p + 1];
      bSum += bIn += stackIn.b = pixels[p + 2];
      aSum += aIn += stackIn.a = pixels[p + 3];
      stackIn = stackIn.next;
      rOut += pr = stackOut.r;
      gOut += pg = stackOut.g;
      bOut += pb = stackOut.b;
      aOut += pa = stackOut.a;
      rIn -= pr;
      gIn -= pg;
      bIn -= pb;
      aIn -= pa;
      stackOut = stackOut.next;
      yi += width;
    }
  }
}

interface BlurHost {
  blurRadius(): number;
}

export function Blur(this: BlurHost, imageData: KonvaImageData): void {
  const radius = Math.round(this.blurRadius());
  if (radius > 0) {
    filterGaussBlurRGBA(imageData, radius);
  }
}

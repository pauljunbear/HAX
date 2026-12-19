import { clampByteRound, finite } from './color-space';
import type { EffectConfig, KonvaFilterFunction } from './types';

export const DCT_MODES = [
  'Frequency Carve',
  'Brutalist Quantize',
  'Chroma Smear',
  'Wavelet Ghost',
  'Basis Mosaic',
] as const;

export const DCT_SCULPTOR_EFFECT: EffectConfig = {
  label: 'DCT Sculptor',
  category: 'Special FX',
  settings: [
    {
      id: 'mode',
      label:
        'Transform (0=Frequency Carve, 1=Brutalist Quantize, 2=Chroma Smear, 3=Wavelet Ghost, 4=Basis Mosaic)',
      min: 0,
      max: DCT_MODES.length - 1,
      defaultValue: 0,
      step: 1,
      description: 'Frequency-domain 8x8 DCT or Haar wavelet sculpture algorithm',
    },
    {
      id: 'blockScale',
      label: 'Block Size (0=8px Fine, 1=16px Poster, 2=32px Brutalist)',
      min: 0,
      max: 2,
      defaultValue: 1,
      step: 1,
      description:
        'Macroblock pixel scale for 8x8 cosine tiles (8px fine, 16px poster, 32px brutalist)',
    },
    {
      id: 'strength',
      label: 'Strength',
      min: 0,
      max: 100,
      defaultValue: 62,
      step: 1,
      description: 'Intensity of frequency sculpting, quantization, or wavelet shrinkage',
    },
    {
      id: 'freqCutoff',
      label: 'Freq Cutoff',
      min: 1,
      max: 14,
      defaultValue: 6,
      step: 1,
      description: 'Diagonal spatial frequency cutoff (u + v) preserved in each 8x8 block',
    },
    {
      id: 'chromaCrush',
      label: 'Chroma Crush',
      min: 0,
      max: 100,
      defaultValue: 45,
      step: 1,
      description: 'Cb/Cr chrominance subsampling and quantization aggressiveness',
    },
    {
      id: 'ringing',
      label: 'Ringing',
      min: 0,
      max: 100,
      defaultValue: 35,
      step: 1,
      description: 'Harmonic resonance amplification producing tactile Gibbs edge ringing',
    },
  ],
};

// Orthonormal 8x8 DCT-II basis table: C[u * 8 + x] = alpha(u) * cos((2x + 1) * u * PI / 16).
const COS8 = new Float32Array(64);
(() => {
  const s0 = Math.SQRT1_2 * 0.5; // sqrt(1/8)
  const s = 0.5; // sqrt(2/8)
  for (let u = 0; u < 8; u++) {
    const a = u === 0 ? s0 : s;
    for (let x = 0; x < 8; x++) {
      COS8[u * 8 + x] = a * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
  }
})();

// Classic JPEG luminance quantization table (used as sculptural blueprint in Brutalist Quantize).
const JPEG_LUMA_Q = new Float32Array([
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
]);

const JPEG_CHROMA_Q = new Float32Array([
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
]);

/** Separable 8x8 forward 2D DCT-II: out = C * src * C^T. */
function fwdDCT8x8(src: Float32Array, tmp: Float32Array, out: Float32Array): void {
  // Row pass: tmp[y, u] = sum_x src[y, x] * COS8[u, x]
  for (let y = 0; y < 8; y++) {
    const r = y * 8;
    for (let u = 0; u < 8; u++) {
      const cu = u * 8;
      let sum = 0;
      for (let x = 0; x < 8; x++) sum += src[r + x] * COS8[cu + x];
      tmp[r + u] = sum;
    }
  }
  // Col pass: out[v, u] = sum_y COS8[v, y] * tmp[y, u]
  for (let v = 0; v < 8; v++) {
    const cv = v * 8;
    const ov = v * 8;
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 8; y++) sum += COS8[cv + y] * tmp[y * 8 + u];
      out[ov + u] = sum;
    }
  }
}

/** Separable 8x8 inverse 2D DCT-II: out = C^T * coeff * C. */
function invDCT8x8(coeff: Float32Array, tmp: Float32Array, out: Float32Array): void {
  // Row pass: tmp[v, x] = sum_u coeff[v, u] * COS8[u, x]
  for (let v = 0; v < 8; v++) {
    const rv = v * 8;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let u = 0; u < 8; u++) sum += coeff[rv + u] * COS8[u * 8 + x];
      tmp[rv + x] = sum;
    }
  }
  // Col pass: out[y, x] = sum_v COS8[v, y] * tmp[v, x]
  for (let y = 0; y < 8; y++) {
    const oy = y * 8;
    for (let x = 0; x < 8; x++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) sum += COS8[v * 8 + y] * tmp[v * 8 + x];
      out[oy + x] = sum;
    }
  }
}

const INV_SQRT2 = Math.SQRT1_2;

/** In-place 1D Haar wavelet forward step of length `len` (power of 2). */
function haar1DFwd(
  buf: Float32Array,
  stride: number,
  offset: number,
  len: number,
  scratch: Float32Array
): void {
  const half = len >> 1;
  for (let i = 0; i < half; i++) {
    const a = buf[offset + i * 2 * stride];
    const b = buf[offset + (i * 2 + 1) * stride];
    scratch[i] = (a + b) * INV_SQRT2;
    scratch[half + i] = (a - b) * INV_SQRT2;
  }
  for (let i = 0; i < len; i++) {
    buf[offset + i * stride] = scratch[i];
  }
}

/** In-place 1D Haar wavelet inverse step of length `len`. */
function haar1DInv(
  buf: Float32Array,
  stride: number,
  offset: number,
  len: number,
  scratch: Float32Array
): void {
  const half = len >> 1;
  for (let i = 0; i < half; i++) {
    const s = buf[offset + i * stride];
    const d = buf[offset + (half + i) * stride];
    scratch[i * 2] = (s + d) * INV_SQRT2;
    scratch[i * 2 + 1] = (s - d) * INV_SQRT2;
  }
  for (let i = 0; i < len; i++) {
    buf[offset + i * stride] = scratch[i];
  }
}

/** 3-level 2D separable Haar wavelet forward transform on an 8x8 tile. */
function fwdHaar8x8(block: Float32Array, scratch: Float32Array): void {
  for (const len of [8, 4, 2]) {
    for (let y = 0; y < len; y++) haar1DFwd(block, 1, y * 8, len, scratch);
    for (let x = 0; x < len; x++) haar1DFwd(block, 8, x, len, scratch);
  }
}

/** 3-level 2D separable Haar wavelet inverse transform on an 8x8 tile. */
function invHaar8x8(block: Float32Array, scratch: Float32Array): void {
  for (const len of [2, 4, 8]) {
    for (let x = 0; x < len; x++) haar1DInv(block, 8, x, len, scratch);
    for (let y = 0; y < len; y++) haar1DInv(block, 1, y * 8, len, scratch);
  }
}

export function createDctSculptor(
  settings: Record<string, number | undefined> = {}
): KonvaFilterFunction {
  const mode = Math.max(0, Math.min(DCT_MODES.length - 1, Math.round(finite(settings.mode, 0))));
  const blockScale = Math.max(0, Math.min(2, Math.round(finite(settings.blockScale, 1))));
  const scaleFactor = blockScale === 2 ? 4 : blockScale === 1 ? 2 : 1;
  const strength = Math.max(0, Math.min(100, finite(settings.strength, 62))) / 100;
  const freqCutoff = Math.max(1, Math.min(14, finite(settings.freqCutoff, 6)));
  const chromaCrush = Math.max(0, Math.min(100, finite(settings.chromaCrush, 45))) / 100;
  const ringing = Math.max(0, Math.min(100, finite(settings.ringing, 35))) / 100;

  return function dctSculptorFilter(imageData) {
    const { data, width, height } = imageData;
    if (width <= 0 || height <= 0 || data.length === 0) return;

    // Exact lossless identity when both strength and chromaCrush are 0 (even if ringing > 0 or blockScale > 0).
    if (strength <= 0 && chromaCrush <= 0) return;

    const fullSrc = new Uint8ClampedArray(data);
    // Use macroblock downscale -> 8x8 DCT/Wavelet -> crisp nearest-neighbor upsample when blockScale > 0.
    const sf =
      scaleFactor > 1 && width >= scaleFactor * 2 && height >= scaleFactor * 2 ? scaleFactor : 1;
    const procW = sf > 1 ? Math.ceil(width / sf) : width;
    const procH = sf > 1 ? Math.ceil(height / sf) : height;
    const src = sf > 1 ? new Uint8ClampedArray(procW * procH * 4) : fullSrc;
    const dst = sf > 1 ? new Uint8ClampedArray(procW * procH * 4) : data;

    if (sf > 1) {
      // Alpha-safe box downscale so transparent silhouettes never contaminate border macroblocks.
      for (let dy = 0; dy < procH; dy++) {
        const y0 = dy * sf;
        const y1 = Math.min(height, y0 + sf);
        for (let dx = 0; dx < procW; dx++) {
          const x0 = dx * sf;
          const x1 = Math.min(width, x0 + sf);
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let aSum = 0;
          let count = 0;
          for (let y = y0; y < y1; y++) {
            const row = y * width;
            for (let x = x0; x < x1; x++) {
              const p = (row + x) * 4;
              const a = fullSrc[p + 3];
              count++;
              if (a === 0) continue;
              rSum += fullSrc[p] * a;
              gSum += fullSrc[p + 1] * a;
              bSum += fullSrc[p + 2] * a;
              aSum += a;
            }
          }
          const outP = (dy * procW + dx) * 4;
          if (aSum > 0) {
            src[outP] = clampByteRound(rSum / aSum);
            src[outP + 1] = clampByteRound(gSum / aSum);
            src[outP + 2] = clampByteRound(bSum / aSum);
            src[outP + 3] = clampByteRound(aSum / count);
          } else {
            src[outP] = 0;
            src[outP + 1] = 0;
            src[outP + 2] = 0;
            src[outP + 3] = 0;
          }
        }
      }
    }

    const blkY = new Float32Array(64);
    const blkCb = new Float32Array(64);
    const blkCr = new Float32Array(64);
    const cY = new Float32Array(64);
    const cCb = new Float32Array(64);
    const cCr = new Float32Array(64);
    const tmp = new Float32Array(64);
    const scratch8 = new Float32Array(8);
    const orderIdx = new Int32Array(63);
    const keepMask = new Uint8Array(64);

    // Precompute how many dominant AC basis waves Basis Mosaic keeps (1..5) for iconic kinetic tiles.
    const keepK = Math.max(1, Math.min(5, Math.round(1 + (freqCutoff / 14) * 3.8)));

    for (let by = 0; by < procH; by += 8) {
      const th = Math.min(8, procH - by);
      for (let bx = 0; bx < procW; bx += 8) {
        const tw = Math.min(8, procW - bx);

        // First compute opaque tile mean so transparent silhouette pixels don't pull dark edges into DCT.
        let sumY = 0;
        let sumCb = 0;
        let sumCr = 0;
        let opaqueCount = 0;
        for (let ly = 0; ly < th; ly++) {
          const row = (by + ly) * procW;
          for (let lx = 0; lx < tw; lx++) {
            const p = (row + bx + lx) * 4;
            if (src[p + 3] === 0) continue;
            const r = src[p];
            const g = src[p + 1];
            const b = src[p + 2];
            sumY += 0.299 * r + 0.587 * g + 0.114 * b - 128;
            sumCb += -0.168736 * r - 0.331264 * g + 0.5 * b;
            sumCr += 0.5 * r - 0.418688 * g - 0.081312 * b;
            opaqueCount++;
          }
        }
        if (opaqueCount === 0) continue;
        const meanY = sumY / opaqueCount;
        const meanCb = sumCb / opaqueCount;
        const meanCr = sumCr / opaqueCount;

        // Fill 8x8 YCbCr blocks with edge clamping and mean fill for transparent silhouettes.
        for (let ly = 0; ly < 8; ly++) {
          const sy = by + (ly < th ? ly : th - 1);
          const row = sy * procW;
          for (let lx = 0; lx < 8; lx++) {
            const sx = bx + (lx < tw ? lx : tw - 1);
            const p = (row + sx) * 4;
            const bi = ly * 8 + lx;
            if (src[p + 3] === 0) {
              blkY[bi] = meanY;
              blkCb[bi] = meanCb;
              blkCr[bi] = meanCr;
            } else {
              const r = src[p];
              const g = src[p + 1];
              const b = src[p + 2];
              blkY[bi] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
              blkCb[bi] = -0.168736 * r - 0.331264 * g + 0.5 * b;
              blkCr[bi] = 0.5 * r - 0.418688 * g - 0.081312 * b;
            }
          }
        }

        if (mode === 3) {
          // Real 3-level 2D Haar wavelet transform.
          fwdHaar8x8(blkY, scratch8);
          fwdHaar8x8(blkCb, scratch8);
          fwdHaar8x8(blkCr, scratch8);

          const threshY = strength * (1.8 + (15 - freqCutoff) * 3.8);
          const threshC = (strength * 0.6 + chromaCrush * 1.1) * 14;

          for (let v = 0; v < 8; v++) {
            for (let u = 0; u < 8; u++) {
              const idx = v * 8 + u;
              if (idx === 0) continue; // Keep DC scaling anchor
              const magY = Math.abs(blkY[idx]);
              if (magY < threshY) {
                blkY[idx] = 0;
              } else {
                // Softly boost surviving high-energy wavelet edges for crisp ghostly sheen.
                const boost = 1 + ringing * 0.55;
                blkY[idx] =
                  (blkY[idx] > 0 ? magY - threshY * 0.32 : -(magY - threshY * 0.32)) * boost;
              }

              const magCb = Math.abs(blkCb[idx]);
              const magCr = Math.abs(blkCr[idx]);
              blkCb[idx] = magCb < threshC ? 0 : blkCb[idx] * (1 - chromaCrush * 0.45);
              blkCr[idx] = magCr < threshC ? 0 : blkCr[idx] * (1 - chromaCrush * 0.45);
            }
          }

          invHaar8x8(blkY, scratch8);
          invHaar8x8(blkCb, scratch8);
          invHaar8x8(blkCr, scratch8);
        } else {
          // Real separable 8x8 2D DCT-II.
          fwdDCT8x8(blkY, tmp, cY);
          fwdDCT8x8(blkCb, tmp, cCb);
          fwdDCT8x8(blkCr, tmp, cCr);

          if (mode === 0) {
            // Frequency Carve: iconic Ryoji-Ikeda / poster-bold sculptural cutoff with crisp Gibbs ringing.
            // Macroblock scales (16px Poster / 32px Brutalist) carve harder so cosine terraces read immediately.
            const isPoster = sf >= 2;
            const effCutoff = Math.max(
              1,
              Math.min(8, Math.round((freqCutoff / 14) * (isPoster ? 3.8 : 4.8)))
            );
            const lumaQ =
              strength > 0.01 ? (isPoster ? 6 : 2) + strength * strength * (isPoster ? 68 : 48) : 0;
            const acLift = 1 + strength * (isPoster ? 0.38 : 0.2);
            for (let v = 0; v < 8; v++) {
              for (let u = 0; u < 8; u++) {
                const idx = v * 8 + u;
                if (idx === 0) continue;
                const freq = u + v;
                if (freq > effCutoff) {
                  // Aggressively carve high AC bands into graphic cosine terraces.
                  const atten = Math.max(
                    0,
                    1 - strength * ((isPoster ? 2.1 : 1.85) + (freq - effCutoff) * 0.55)
                  );
                  cY[idx] *= atten;
                } else {
                  // Quantize kept mid-low AC for unmistakable porcelain sculpture + crisp harmonic resonance.
                  let val = lumaQ > 0 ? Math.round(cY[idx] / lumaQ) * lumaQ : cY[idx];
                  const dist = Math.abs(freq - effCutoff);
                  const res =
                    dist <= 1.2
                      ? 1 + ringing * ((isPoster ? 3.6 : 3.1) - dist * 0.9) * strength
                      : 1 + ringing * (isPoster ? 0.48 : 0.38) * strength;
                  val *= res * acLift;
                  cY[idx] = val;
                }

                // Independent brutal 4:1:0 chroma cutoff & block quantization.
                const cCutoff = Math.max(0, Math.round(effCutoff * (1 - chromaCrush * 0.92)));
                if (freq > cCutoff && chromaCrush > 0.01) {
                  cCb[idx] *= Math.max(0, 1 - chromaCrush * 1.5);
                  cCr[idx] *= Math.max(0, 1 - chromaCrush * 1.5);
                } else if (chromaCrush > 0.02) {
                  const qc = (isPoster ? 14 : 8) + chromaCrush * (isPoster ? 124 : 108);
                  cCb[idx] = Math.round(cCb[idx] / qc) * qc;
                  cCr[idx] = Math.round(cCr[idx] / qc) * qc;
                }
              }
            }
          } else if (mode === 1) {
            // Brutalist Quantize: graphic-poster JPEG matrix quantization + architectural block reliefs.
            const qScaleL =
              strength > 0.001
                ? 0.6 + strength * strength * 13.5 + (15 - freqCutoff) * 0.72 * strength
                : 0;
            const qScaleC =
              strength * 0.5 + chromaCrush * 1.1 > 0.001
                ? 0.75 + chromaCrush * chromaCrush * 11.0 + strength * 3.0
                : 0;
            const ringCut = Math.max(2, Math.round(freqCutoff * 0.5));
            for (let v = 0; v < 8; v++) {
              for (let u = 0; u < 8; u++) {
                const idx = v * 8 + u;
                if (qScaleL > 0) {
                  const ql = Math.max(1, JPEG_LUMA_Q[idx] * qScaleL);
                  let val = Math.round(cY[idx] / ql) * ql;
                  if (idx > 0 && u + v >= ringCut && val !== 0) {
                    val *= 1 + ringing * 1.65;
                  }
                  cY[idx] = val;
                }
                if (qScaleC > 0 && idx > 0) {
                  const qc = Math.max(1, JPEG_CHROMA_Q[idx] * qScaleC);
                  cCb[idx] = Math.round(cCb[idx] / qc) * qc;
                  cCr[idx] = Math.round(cCr[idx] / qc) * qc;
                }
              }
            }
          } else if (mode === 2) {
            // Chroma Smear: crisp luma structure paired with brutal macroblock chroma bleed.
            const bleedY = strength * 0.28;
            for (let v = 0; v < 8; v++) {
              for (let u = 0; u < 8; u++) {
                const idx = v * 8 + u;
                if (idx === 0) continue;
                // Keep crisp horizontal structure while letting gentle vertical smear + ringing emerge.
                if (u + v > freqCutoff) {
                  cY[idx] *= 1 - bleedY * 0.65;
                } else if (u >= 2 && v === 0) {
                  cY[idx] *= 1 + ringing * 0.65 * strength;
                }
                // Brutal 8:1:0 / 4:1:0 chroma collapse: erase vertical AC & heavily smear horizontal.
                const isLowHoriz = v === 0 && u <= Math.max(1, Math.round(freqCutoff * 0.22));
                if (!isLowHoriz) {
                  const wipe = Math.min(1, chromaCrush * 1.15 + strength * 0.55);
                  cCb[idx] *= 1 - wipe;
                  cCr[idx] *= 1 - wipe;
                } else {
                  // Slight chromatic phase-shift boost along the horizontal smear axis.
                  cCb[idx] *= 1 + ringing * 0.45 * strength;
                  cCr[idx] *= 1 + ringing * 0.55 * strength;
                }
              }
            }
          } else {
            // Basis Mosaic (mode === 4): retain only the K dominant cosine basis waves as graphic tiles!
            for (let k = 0; k < 63; k++) orderIdx[k] = k + 1;
            // Selection sort top keepK AC coefficients by energy (blazing fast for K <= 5).
            for (let k = 0; k < keepK; k++) {
              let best = k;
              let bestMag = Math.abs(cY[orderIdx[k]]);
              for (let j = k + 1; j < 63; j++) {
                const m = Math.abs(cY[orderIdx[j]]);
                if (m > bestMag) {
                  bestMag = m;
                  best = j;
                }
              }
              if (best !== k) {
                const swap = orderIdx[k];
                orderIdx[k] = orderIdx[best];
                orderIdx[best] = swap;
              }
            }

            keepMask.fill(0);
            keepMask[0] = 1;
            for (let k = 0; k < keepK; k++) keepMask[orderIdx[k]] = 1;

            const erase = Math.min(1, strength * 1.15);
            const cErase = Math.min(1, strength * 0.6 + chromaCrush * 0.72);
            const waveBoost = 1 + strength * 0.28 + ringing * 1.25 * strength;
            const chromaBoost = 1 + ringing * 0.35 * strength * (1 - chromaCrush * 0.5);
            for (let idx = 1; idx < 64; idx++) {
              if (!keepMask[idx]) {
                cY[idx] *= 1 - erase;
                cCb[idx] *= 1 - cErase;
                cCr[idx] *= 1 - cErase;
              } else {
                // Accentuate dominant basis wave geometry so each tile reads as a kinetic interference poster.
                cY[idx] *= waveBoost;
                cCb[idx] *= chromaBoost;
                cCr[idx] *= chromaBoost;
              }
            }
          }

          invDCT8x8(cY, tmp, blkY);
          invDCT8x8(cCb, tmp, blkCb);
          invDCT8x8(cCr, tmp, blkCr);
        }

        // Convert YCbCr back to sRGB bytes while preserving original RGB+alpha on transparent pixels.
        for (let ly = 0; ly < th; ly++) {
          const row = (by + ly) * procW;
          for (let lx = 0; lx < tw; lx++) {
            const p = (row + bx + lx) * 4;
            const a = src[p + 3];
            if (a === 0) continue;
            const bi = ly * 8 + lx;
            const yVal = blkY[bi] + 128;
            const cb = blkCb[bi];
            const cr = blkCr[bi];

            dst[p] = clampByteRound(yVal + 1.402 * cr);
            dst[p + 1] = clampByteRound(yVal - 0.344136 * cb - 0.714136 * cr);
            dst[p + 2] = clampByteRound(yVal + 1.772 * cb);
            dst[p + 3] = a;
          }
        }
      }
    }

    if (sf > 1) {
      // Crisp nearest-neighbor macroblock upsample preserves razor-sharp 16px/32px cosine tiles and exact source alpha.
      for (let y = 0; y < height; y++) {
        const sy = Math.min(procH - 1, Math.floor(y / sf));
        const srcRow = sy * procW;
        const dstRow = y * width;
        for (let x = 0; x < width; x++) {
          const outP = (dstRow + x) * 4;
          const a = fullSrc[outP + 3];
          if (a === 0) continue;
          const sx = Math.min(procW - 1, Math.floor(x / sf));
          const inP = (srcRow + sx) * 4;
          data[outP] = dst[inP];
          data[outP + 1] = dst[inP + 1];
          data[outP + 2] = dst[inP + 2];
          data[outP + 3] = a;
        }
      }
    }
  };
}

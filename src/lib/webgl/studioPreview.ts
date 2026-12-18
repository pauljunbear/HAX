import { rasterMask } from '../effects/maskRaster';
import type { BrushMask } from '../mask';
import {
  applyLayer,
  type LayerSpec,
  type PipelineImage,
  type PrefixRenderCache,
} from '../performance/LayerPipeline';
import { getWebGL2Renderer, type WebGL2Renderer } from './WebGL2Renderer';

// Each RGB output depends only on that channel's input byte. Every Studio
// blend has this property too, except when a tonal selection weights by luma.
const channelEffects = new Set([
  'brightness',
  'contrast',
  'exposure',
  'invert',
  'posterize',
  'toneCurve',
]);
const independent = (layer: LayerSpec) =>
  channelEffects.has(layer.effectId ?? '') && (!layer.tone || layer.tone === 'all');

const maskedTransfer = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_tex;
uniform highp sampler2D u_lut;
uniform highp sampler2D u_mask;
out vec4 outColor;

int lookup(int value, int row) {
  return int(texelFetch(u_lut, ivec2(value, row), 0).r * 255.0 + 0.5);
}

void main() {
  ivec2 pos = ivec2(gl_FragCoord.xy);
  ivec4 p = ivec4(texelFetch(u_tex, pos, 0) * 255.0 + 0.5);
  int amount = int(texelFetch(u_mask, pos, 0).r * 255.0 + 0.5);
  int row = p.a == 0 ? 1 : 0;
  ivec3 adjusted = ivec3(lookup(p.r, row), lookup(p.g, row), lookup(p.b, row));
  ivec3 mixed = (p.rgb * (255 - amount) + adjusted * amount + 127) / 255;
  outColor = vec4(mixed, p.a) / 255.0;
}`;

// Evaluate the actual CPU effects on every possible input byte. This captures
// intermediate rounding, blend and opacity. Tone Curve skips zero-alpha pixels.
function transfer(layers: LayerSpec[]) {
  const data = new Uint8ClampedArray(512 * 4);
  for (let i = 0; i < 512; i++) {
    const value = i & 255;
    data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = value;
    data[4 * i + 3] = i < 256 ? 255 : 0;
  }
  const ramp = { data, width: 256, height: 2 };
  for (const layer of layers) applyLayer(ramp, layer.mask ? { ...layer, mask: undefined } : layer);
  const lut = new Uint8ClampedArray(512);
  for (let i = 0; i < lut.length; i++) lut[i] = data[4 * i];
  return lut;
}

function applyTable(d: Uint8ClampedArray, lut: Uint8ClampedArray, coverage?: Uint8ClampedArray) {
  for (let i = 0; i < d.length; i += 4) {
    const offset = d[i + 3] ? 0 : 256;
    const amount = coverage ? coverage[i / 4] : 255;
    if (amount === 255) {
      d[i] = lut[d[i] + offset];
      d[i + 1] = lut[d[i + 1] + offset];
      d[i + 2] = lut[d[i + 2] + offset];
    } else if (amount) {
      // The divisor is odd, so rounding the weighted integer sum cannot tie.
      for (let j = i; j < i + 3; j++) d[j] = d[j] + ((lut[d[j] + offset] - d[j]) * amount) / 255;
    }
  }
}

function renderMask(
  renderer: Pick<WebGL2Renderer, 'render'>,
  frame: PipelineImage,
  lut: Uint8ClampedArray,
  coverage: Uint8ClampedArray
) {
  try {
    const output = renderer.render(frame, [{ frag: maskedTransfer, lut, coverage }]);
    return output &&
      output.width === frame.width &&
      output.height === frame.height &&
      output.data.length === frame.data.length
      ? output.data
      : null;
  } catch {
    return null;
  }
}

function passesProbe(renderer: Pick<WebGL2Renderer, 'render'>) {
  const width = 256,
    height = 256;
  const data = new Uint8ClampedArray(width * height * 4);
  const lut = Uint8ClampedArray.from({ length: 512 }, (_, i) =>
    i < 256 ? 255 - i : (3 * i) & 255
  );
  const coverage = new Uint8ClampedArray(width * height);
  for (let i = 0; i < coverage.length; i++) {
    data[4 * i] = i & 255;
    data[4 * i + 1] = 255 - (i & 255);
    data[4 * i + 2] = (i * 13) & 255;
    data[4 * i + 3] = i % 3 === 0 ? 0 : i % 3 === 1 ? 127 : 255;
    coverage[i] = i >> 8;
  }
  const out = renderMask(renderer, { width, height, data }, lut, coverage);
  if (!out) return false;
  applyTable(data, lut, coverage);
  return data.every((byte, i) => out[i] === byte);
}

// Sparse and hard-edged coverage uses cheap skips or direct table reads on
// the CPU. Estimate how often we really need RGB interpolation.
function manyPartialPixels(coverage: Uint8ClampedArray) {
  // Small motion previews cost less on the CPU than a GPU round trip.
  if (coverage.length <= 720 * 720) return false;
  const count = 1024;
  let partial = 0;
  for (let i = 0; i < count; i++) {
    // Stagger the samples to avoid always landing on one column.
    const sample = i + ((i * 0.61803398875) % 1);
    const byte = coverage[Math.floor((sample * coverage.length) / count)];
    if (byte > 0 && byte < 255) partial++;
  }
  return partial * 2 >= count;
}

export type PreviewEngine = 'LUT' | 'WebGL2';

// Owned by one uploaded image, alongside its prefix cache. Only the last
// mask plane survives. Any change to its input stack invalidates it.
export class StudioPreview {
  private selection?: { key: string; plane: Uint8ClampedArray; useGpu: boolean };
  private gpu: 'cold' | 'warming' | 'ready' | 'disabled' = 'cold';
  constructor(private readonly renderer: Pick<WebGL2Renderer, 'render'> = getWebGL2Renderer()) {}

  private resolve(frame: PipelineImage, mask: BrushMask, prefix: LayerSpec[]) {
    const key = JSON.stringify([frame.width, frame.height, prefix.map(layer => layer.sig), mask]);
    if (this.selection?.key === key) return this.selection;
    const plane = rasterMask(mask, frame.width, frame.height, frame.data);
    return (this.selection = { key, plane, useGpu: manyPartialPixels(plane) });
  }

  private draw(frame: PipelineImage, lut: Uint8ClampedArray, coverage: Uint8ClampedArray) {
    if (this.gpu === 'cold') {
      this.gpu = 'warming';
      // Let the user see their first edit before opening a GL context.
      setTimeout(() => {
        this.gpu = passesProbe(this.renderer) ? 'ready' : 'disabled';
      }, 0);
    }
    if (this.gpu !== 'ready') return false;
    const output = renderMask(this.renderer, frame, lut, coverage);
    if (!output) {
      this.gpu = 'disabled';
      return false;
    }
    frame.data.set(output);
    return true;
  }

  render(image: PipelineImage, specs: LayerSpec[], cache: PrefixRenderCache) {
    let engine: PreviewEngine | undefined;
    const passes: LayerSpec[] = [];
    let fused = 0;
    for (let index = 0; index < specs.length; ) {
      const start = index;
      const first = specs[index++];
      if (!independent(first)) {
        passes.push(first);
        continue;
      }
      const layers = [first];
      if (!first.mask) {
        while (index < specs.length && !specs[index].mask && independent(specs[index]))
          layers.push(specs[index++]);
      }
      passes.push({
        sig: layers.map(l => l.sig).join('|'),
        params: {},
        filter: frame => {
          const { mask } = first;
          const lut = transfer(layers);
          const selection = mask ? this.resolve(frame, mask, specs.slice(0, start)) : undefined;
          if (selection?.useGpu && this.draw(frame, lut, selection.plane)) engine = 'WebGL2';
          else {
            applyTable(frame.data, lut, selection?.plane);
            engine ??= 'LUT';
          }
          fused += layers.length - 1;
        },
      });
    }
    const recomputed = cache.render(image, passes) + fused;
    return { recomputed, engine };
  }
}

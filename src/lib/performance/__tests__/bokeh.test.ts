import { parseLayer } from '../../recipe';
import { renderStackInto } from '../../effects/renderStack';
import { PrefixRenderCache } from '../LayerPipeline';

test.each([1, 3, 10, 27, 100])(
  'bokeh lookup samples the original hexagon including clipped borders at radius %i',
  async radius => {
    const width = 25,
      height = 19;
    const data = Uint8ClampedArray.from(
      { length: width * height * 4 },
      (_, i) => (i * 137 + Math.floor(i / 17) * 37) % 256
    );
    const original = data.slice();
    const layer = parseLayer({
      effectId: 'unifiedBlur',
      settings: { preset: 1, radius, opacity: 1 },
    });
    await renderStackInto({ width, height, data }, [layer], new PrefixRenderCache(0));
    const expected = original.slice();
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const sum = [0, 0, 0];
        let total = 0;
        for (let ring = 0; ring <= radius; ring++)
          for (let corner = 0; corner < 6; corner++) {
            const angle = corner * ((Math.PI * 2) / 6);
            const sx = Math.round(x + ring * Math.cos(angle));
            const sy = Math.round(y + ring * Math.sin(angle));
            if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
            const j = (sy * width + sx) * 4;
            const w = 1 + 2 * ((original[j] + original[j + 1] + original[j + 2]) / 765);
            total += w;
            for (let c = 0; c < 3; c++) sum[c] += original[j + c] * w;
          }
        for (let c = 0; c < 3; c++) expected[(y * width + x) * 4 + c] = Math.round(sum[c] / total);
      }
    expect(data).toEqual(expected);
  }
);

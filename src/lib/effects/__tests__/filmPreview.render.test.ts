/**
 * Film-stock preview renderer (NOT a unit test). Guarded by RENDER=1 so it never
 * runs in the normal suite. Renders before/after contact sheets of every emulated
 * stock applied to real sample photos, so the looks can be eyeballed/approved.
 *
 *   RENDER=1 npx jest filmPreview
 *
 * Output PNGs land in RENDER_DIR or an isolated temporary directory.
 */
import { type ImageData, createCanvas, loadImage } from 'canvas';
import * as fs from 'fs';
import * as path from 'path';
import { applyFilmStock } from '../film/substrate';
import { FILM_STOCKS as STOCKS } from '../../effects';
import { previewDirectory, previewSamples } from '../test-support/preview';

const RUN = process.env.RENDER === '1';

(RUN ? describe : describe.skip)('film preview render', () => {
  it('renders contact sheets for every stock', async () => {
    const OUT = previewDirectory();
    const MAXW = 340;

    for (const rel of previewSamples('portrait', 'color', 'street')) {
      const img = await loadImage(rel);
      const scale = Math.min(1, MAXW / img.width);
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);

      const base = createCanvas(w, h);
      const bctx = base.getContext('2d');
      bctx.drawImage(img, 0, 0, w, h);
      const baseData = bctx.getImageData(0, 0, w, h);

      const cells = STOCKS.length + 1;
      const cols = 6;
      const rows = Math.ceil(cells / cols);
      const LABEL = 18;
      const PAD = 6;
      const cw = w + PAD;
      const ch = h + LABEL + PAD;
      const sheet = createCanvas(cols * cw + PAD, rows * ch + PAD);
      const sctx = sheet.getContext('2d');
      sctx.fillStyle = '#0b0b0c';
      sctx.fillRect(0, 0, sheet.width, sheet.height);
      sctx.font = '12px sans-serif';
      sctx.textBaseline = 'top';

      const draw = (i: number, label: string, data: ImageData) => {
        const cx = PAD + (i % cols) * cw;
        const cy = PAD + Math.floor(i / cols) * ch;
        const tmp = createCanvas(w, h);
        const tctx = tmp.getContext('2d');
        tctx.putImageData(data, 0, 0);
        sctx.drawImage(tmp, cx, cy);
        sctx.fillStyle = '#eceae3';
        sctx.fillText(label, cx + 2, cy + h + 2);
      };

      // original
      draw(0, 'Original', baseData);
      STOCKS.forEach((stock, idx) => {
        const copy = new Uint8ClampedArray(baseData.data);
        applyFilmStock(copy, w, h, stock, { grainSeed: 1234 });
        const out = bctx.createImageData(w, h);
        out.data.set(copy);
        draw(idx + 1, stock.displayName ?? stock.name, out);
      });

      const name = path.basename(rel, path.extname(rel));
      const file = path.join(OUT, `sheet-${name}.png`);
      fs.writeFileSync(file, sheet.toBuffer('image/png'));
      console.log('wrote', file, `(${STOCKS.length} stocks)`);
    }
    expect(STOCKS.length).toBeGreaterThan(0);
  }, 120000);
});

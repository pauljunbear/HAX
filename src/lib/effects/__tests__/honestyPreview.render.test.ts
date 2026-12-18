/**
 * Honesty-pass preview (RENDER=1 guarded). Renders the 6 rebuilt/content-aware
 * effects through the live dispatch to confirm they now respond to the image.
 *   RENDER=1 npx jest honestyPreview
 */
import { createCanvas, loadImage } from 'canvas';
import * as fs from 'fs';
import * as path from 'path';
import { effectsConfig } from '../../effects';

import { previewDirectory, previewSamples, applyPreview } from '../test-support/preview';

const RUN = process.env.RENDER === '1';

const KEYS = [
  'relight',
  'stainedGlass',
  'crystalFacet',
  'neuralDream',
  'holographicInterference',
  'liquidMetal',
];

(RUN ? describe : describe.skip)('honesty pass preview', () => {
  it('renders rebuilt effects', async () => {
    const OUT = previewDirectory();
    const img = await loadImage(previewSamples('color')[0]);
    const MAXW = 340;
    const scale = Math.min(1, MAXW / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const base = createCanvas(w, h);
    const bctx = base.getContext('2d');
    bctx.drawImage(img, 0, 0, w, h);
    const baseData = bctx.getImageData(0, 0, w, h);

    const items = ['__original', ...KEYS];
    const cols = 4;
    const rows = Math.ceil(items.length / cols);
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

    for (let idx = 0; idx < items.length; idx++) {
      const key = items[idx];
      const copy = new Uint8ClampedArray(baseData.data);
      let label = 'Original';
      if (key !== '__original') {
        label = effectsConfig[key].label;
        await applyPreview({ data: copy, width: w, height: h }, key);
      }
      const out = bctx.createImageData(w, h);
      out.data.set(copy);
      const cx = PAD + (idx % cols) * cw;
      const cy = PAD + Math.floor(idx / cols) * ch;
      const tmp = createCanvas(w, h);
      tmp.getContext('2d').putImageData(out, 0, 0);
      sctx.drawImage(tmp, cx, cy);
      sctx.fillStyle = '#eceae3';
      sctx.fillText(label, cx + 2, cy + h + 2);
    }
    fs.writeFileSync(path.join(OUT, 'honesty.png'), sheet.toBuffer('image/png'));
    console.log('wrote', path.join(OUT, 'honesty.png'));
    expect(items.length).toBe(7);
  }, 120000);
});

/**
 * Phase 5 preview renderer (RENDER=1 guarded). Renders the color-space-corrected
 * effects through the live applyEffect dispatch on a smooth grayscale gradient
 * (reveals midtone muddiness in ramps) and a real photo.
 *   RENDER=1 npx jest phase5Preview
 */
import { type ImageData, createCanvas, loadImage } from 'canvas';
import * as fs from 'fs';
import * as path from 'path';

import { previewDirectory, previewSamples, applyPreview } from '../test-support/preview';

const RUN = process.env.RENDER === '1';

const ITEMS: Array<{ label: string; key: string; over?: Record<string, number> }> = [
  { label: 'Original', key: '__original' },
  { label: 'Saturation -100 (→ gray?)', key: 'saturation', over: { value: -100 } },
  { label: 'Saturation +70', key: 'saturation', over: { value: 70 } },
  { label: 'Brightness +50', key: 'brightness', over: { value: 50 } },
  { label: 'Brightness -50', key: 'brightness', over: { value: -50 } },
  { label: 'Grayscale (BT.709)', key: 'grayscale' },
  { label: 'Duotone (OKLab)', key: 'duotone' },
  { label: 'Gradient Map (OKLab)', key: 'gradientMap' },
  { label: 'Mono Gray', key: 'unifiedMono', over: { preset: 0 } },
  { label: 'Mono Duotone', key: 'unifiedMono', over: { preset: 2 } },
  { label: 'Selective Color', key: 'selectiveColor' },
  { label: 'Cinematic LUT', key: 'cinematicLut' },
];

function gradientStrip(w: number, h: number): ImageData {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  for (let x = 0; x < w; x++) {
    const v = Math.round((x * 255) / (w - 1));
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, 0, 1, h);
  }
  return ctx.getImageData(0, 0, w, h);
}

(RUN ? describe : describe.skip)('phase 5 preview render', () => {
  it('renders color-space-corrected effects', async () => {
    const OUT = previewDirectory();
    const img = await loadImage(previewSamples('color')[0]);
    const MAXW = 320;
    const scale = Math.min(1, MAXW / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);

    const photo = createCanvas(w, h);
    const pctx = photo.getContext('2d');
    pctx.drawImage(img, 0, 0, w, h);
    const photoData = pctx.getImageData(0, 0, w, h);
    const gradH = 60;
    const grad = gradientStrip(w, gradH);

    const cols = 4;
    const rows = Math.ceil(ITEMS.length / cols);
    const LABEL = 16;
    const PAD = 6;
    const cellH = h + gradH + 4;
    const cw = w + PAD;
    const ch = cellH + LABEL + PAD;
    const sheet = createCanvas(cols * cw + PAD, rows * ch + PAD);
    const sctx = sheet.getContext('2d');
    sctx.fillStyle = '#0b0b0c';
    sctx.fillRect(0, 0, sheet.width, sheet.height);
    sctx.font = '11px sans-serif';
    sctx.textBaseline = 'top';

    for (let idx = 0; idx < ITEMS.length; idx++) {
      const item = ITEMS[idx];
      const pCopy = new Uint8ClampedArray(photoData.data);
      const gCopy = new Uint8ClampedArray(grad.data);
      if (item.key !== '__original') {
        await applyPreview({ data: pCopy, width: w, height: h }, item.key, item.over);
        await applyPreview({ data: gCopy, width: w, height: gradH }, item.key, item.over);
      }
      const cx = PAD + (idx % cols) * cw;
      const cy = PAD + Math.floor(idx / cols) * ch;
      // photo
      const pOut = pctx.createImageData(w, h);
      pOut.data.set(pCopy);
      const t1 = createCanvas(w, h);
      t1.getContext('2d').putImageData(pOut, 0, 0);
      sctx.drawImage(t1, cx, cy);
      // gradient strip below
      const gOut = pctx.createImageData(w, gradH);
      gOut.data.set(gCopy);
      const t2 = createCanvas(w, gradH);
      t2.getContext('2d').putImageData(gOut, 0, 0);
      sctx.drawImage(t2, cx, cy + h + 4);
      sctx.fillStyle = '#eceae3';
      sctx.fillText(item.label, cx + 2, cy + cellH + 2);
    }
    fs.writeFileSync(path.join(OUT, 'phase5.png'), sheet.toBuffer('image/png'));
    console.log('wrote', path.join(OUT, 'phase5.png'));
    expect(ITEMS.length).toBeGreaterThan(0);
  }, 120000);
});

import { renderFullFrame } from '@/lib/export/fullFrame';
import type { Recipe } from '@/lib/recipe';
import { download, draw, raster } from './surface';

export async function exportSvgFrame(image: HTMLImageElement, recipe: Recipe, name: string) {
  const source = raster(image, 1600);
  const activeIdx = [...recipe.layers]
    .reverse()
    .findIndex(
      l =>
        l.visible !== false &&
        (l.opacity ?? 1) > 0 &&
        ['plotterFlow', 'stippleField', 'kineticType', 'threadLoom'].includes(l.effectId)
    );
  const idx = activeIdx === -1 ? -1 : recipe.layers.length - 1 - activeIdx;
  if (idx > 0) {
    const preLayers = recipe.layers.slice(0, idx);
    await renderFullFrame(source, { ...recipe, layers: preLayers, mix: 1 });
  }
  const { exportRecipeToSvg } = await import('@/lib/export/svgExport');
  const svg = exportRecipeToSvg(source, recipe.layers, {
    optimizePlotter: true,
    mix: recipe.mix,
  });
  if (!svg)
    throw new Error('Add Plotter Flow, Stipple Field, Kinetic Type, or Thread Loom to export SVG.');
  download(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), name + '.svg');
}

export async function exportPlatesFrame(image: HTMLImageElement, recipe: Recipe, name: string) {
  const source = raster(image, 4096);
  const activeIdx = [...recipe.layers]
    .reverse()
    .findIndex(
      l =>
        l.visible !== false &&
        (l.opacity ?? 1) > 0 &&
        ['risoPrint', 'overprint', 'altDarkroom', 'turingPrint'].includes(l.effectId)
    );
  const idx = activeIdx === -1 ? -1 : recipe.layers.length - 1 - activeIdx;
  if (idx > 0) {
    const preLayers = recipe.layers.slice(0, idx);
    await renderFullFrame(source, { ...recipe, layers: preLayers, mix: 1 });
  }
  const encodePng = async (plate: { width: number; height: number; data: Uint8ClampedArray }) => {
    const canvas = document.createElement('canvas');
    try {
      const frame = new ImageData(new Uint8ClampedArray(plate.data), plate.width, plate.height);
      draw(canvas, frame);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not encode ink plate PNG.');
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      canvas.width = 0;
    }
  };
  const { buildInkPlatesZip } = await import('@/lib/export/plateExport');
  const zipBytes = await buildInkPlatesZip(source, recipe.layers, encodePng);
  if (!zipBytes) {
    throw new Error(
      'Add Risograph, Overprint, Alt Darkroom, or Turing Print to export ink plates.'
    );
  }
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  download(new Blob([copy.buffer], { type: 'application/zip' }), name + '-ink-plates.zip');
}

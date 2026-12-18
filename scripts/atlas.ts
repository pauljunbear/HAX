/** bun scripts/atlas.ts <local photo> <new private folder outside the repository> */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, type ImageData } from 'canvas';
import { effectsConfig } from '../src/lib/effects';
import { renderStackInto } from '../src/lib/effects/renderStack';
import { PrefixRenderCache } from '../src/lib/performance/LayerPipeline';
import { parseRecipe, type Recipe } from '../src/lib/recipe';
import { settingLabels } from '../src/lib/presets';
import { studies } from './atlasRecipes';

const scripts = dirname(fileURLToPath(import.meta.url));
const hash = (data: Uint8Array | Uint8ClampedArray) =>
  createHash('sha256').update(data).digest('hex');

function measure(source: Uint8ClampedArray, data: Uint8ClampedArray) {
  let changed = 0,
    alphaChanges = 0,
    total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const distance =
      Math.abs(data[i] - source[i]) +
      Math.abs(data[i + 1] - source[i + 1]) +
      Math.abs(data[i + 2] - source[i + 2]);
    total += distance;
    if (distance) changed++;
    if (source[i + 3] !== data[i + 3]) alphaChanges++;
  }
  return {
    changed,
    alphaChanges,
    meanRGBDelta: total / ((3 * data.length) / 4),
    rgbaSHA256: hash(data),
  };
}

async function generate(photo: string, output: string) {
  if (!photo || !output)
    throw new Error('Usage: bun scripts/atlas.ts <local photo> <private output folder>');
  const originalFile = realpathSync(photo);
  const input = readFileSync(originalFile);
  const sourceHash = hash(input);
  const image = await loadImage(input);
  const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.quality = ctx.patternQuality = 'best';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const jpeg = (quality: number) =>
    canvas.toBuffer('image/jpeg', { quality, chromaSubsampling: false });
  const sanitized = jpeg(0.98);
  ctx.drawImage(await loadImage(sanitized), 0, 0);
  const original = ctx.getImageData(0, 0, width, height);

  if (!existsSync(output)) mkdirSync(output, { recursive: true, mode: 0o700 });
  const folder = realpathSync(output);
  if (folder === dirname(scripts) || folder.startsWith(dirname(scripts) + sep)) {
    throw new Error('Choose a private folder outside this checkout.');
  }
  if (readdirSync(folder).length) {
    if (!existsSync(join(folder, 'matrix.json')))
      throw new Error('Choose a new empty private folder.');

    const previous = JSON.parse(readFileSync(join(folder, 'matrix.json'), 'utf8'));
    if (previous.format !== 'imhax-atlas-1' || previous.source.fileSHA256 !== sourceHash) {
      throw new Error('Choose an empty private output folder for a new photo.');
    }
  }
  const write = (file: string, data: Buffer | string) => {
    const destination = join(folder, file);
    if (destination === originalFile) throw new Error('Output conflicts with original photo.');
    const temp = destination + '.' + process.pid + '.tmp';
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    renameSync(temp, destination);
  };
  if (!existsSync(join(folder, 'matrix.json'))) {
    write(
      'matrix.json',
      JSON.stringify({
        format: 'imhax-atlas-1',
        source: { fileSHA256: sourceHash },
        status: 'rendering',
      })
    );
  }
  const thumb = createCanvas(
    Math.min(480, width),
    Math.max(1, Math.round((Math.min(480, width) * height) / width))
  );
  const thumbCtx = thumb.getContext('2d');
  thumbCtx.patternQuality = 'best';
  function saveThumb(slug: string) {
    thumbCtx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
    write(slug + '-thumb.jpg', thumb.toBuffer('image/jpeg', { quality: 0.88 }));
  }
  write('source.jpg', sanitized);
  saveThumb('source');

  async function render(recipe: Recipe) {
    const frame = ctx.createImageData(width, height);
    frame.data.set(original.data);
    const count = await renderStackInto(frame, recipe.layers, new PrefixRenderCache());
    if (count !== recipe.layers.length)
      throw new Error('A requested layer was skipped: ' + JSON.stringify(recipe.layers));
    return frame;
  }

  function save(slug: string, recipe: Recipe, frame: ImageData) {
    ctx.putImageData(frame, 0, 0);
    write(slug + '.jpg', jpeg(0.95));
    saveThumb(slug);
    write(slug + '.json', JSON.stringify(recipe, null, 2) + '\n');
  }
  const catalog = studies();
  const order = ['Mixes', 'Looks', 'Filters', 'Film', 'Presets', 'Legacy'];
  catalog.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const seen = new Map<string, string>();
  const rows = [];
  const slugs = new Set<string>();
  for (const { slug, title, group, caption, layers, tuned } of catalog) {
    if (!/^[a-z0-9-]+$/.test(slug) || slugs.has(slug))
      throw new Error('Invalid or duplicate slug: ' + slug);
    slugs.add(slug);
    const base = parseRecipe({ version: 1, layers });
    const recipe = tuned
      ? parseRecipe({ version: 1, layers: [{ ...layers[0], settings: tuned }] })
      : base;
    const before = tuned ? measure(original.data, (await render(base)).data) : undefined;
    const frame = await render(recipe);
    const result = measure(original.data, frame.data);
    const repeatable = hash((await render(recipe)).data) === result.rgbaSHA256;
    const warnings = [];
    if (!result.changed)
      warnings.push('The displayed settings did not change any RGB values on this photograph.');
    if (result.alphaChanges)
      warnings.push('This effect altered transparency. JPEG cannot preserve alpha.');
    if (!repeatable) warnings.push('A second render produced different pixels.');
    const matches = seen.get(result.rgbaSHA256);
    if (!matches) seen.set(result.rgbaSHA256, slug);
    save(slug, recipe, frame);
    const steps = [];
    for (let n = 1; n < recipe.layers.length; n++) {
      const step = { ...recipe, layers: recipe.layers.slice(0, n) };
      const id = slug + '-step-' + n;
      save(id, step, await render(step));
      steps.push(id);
    }
    steps.push(slug);
    rows.push({
      steps,
      slug,
      title,
      group,
      caption,
      recipe,
      tuned,
      defaults: before,
      result,
      repeatable,
      matches,
      warnings,
      names: recipe.layers.map(l => effectsConfig[l.effectId].label),
    });
    if (rows.length % 25 === 0) console.log(rows.length, '/', catalog.length);
  }
  const data = {
    format: 'imhax-atlas-1',
    source: {
      width,
      height,
      originalWidth: image.width,
      originalHeight: image.height,
      fileSHA256: sourceHash,
      jpegSHA256: hash(sanitized),
    },
    method:
      'imHAX CPU stack on the decoded source.jpg. Each RGB difference is the mean absolute per-channel distance in byte values before JPEG encoding. Changed counts pixels with at least one different RGB value. A match is byte-identical RGBA, including shared defaults. Repeatability compares two runs with empty caches.',
    controls: settingLabels(),
    totals: Object.fromEntries(
      order.map(group => [group, catalog.filter(row => row.group === group).length])
    ),
    rows,
  };
  const template = readFileSync(resolve(scripts, 'atlas.html'), 'utf8');
  const json = JSON.stringify(data);
  write('matrix.json', JSON.stringify(data, null, 2) + '\n');
  write(
    'index.html',
    template.replace('__ATLAS_DATA__', () => json.replace(/</g, '\\u003c'))
  );
  console.log(
    rows.length,
    'cases',
    data.totals,
    seen.size,
    'distinct outputs',
    rows.filter(r => r.warnings.length).map(r => r.slug + ' ' + r.warnings.join(' '))
  );
}

generate(process.argv[2], process.argv[3]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

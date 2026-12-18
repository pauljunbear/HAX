/**
 * Optional Chromium benchmark. Use a baseline checkout with its dependencies
 * installed. Requires Playwright (with Chromium) and esbuild on the Node path.
 *   node scripts/bench-render.mjs /path/to/baseline > render.json
 * CHROMIUM can override the browser executable. No network requests leave the page.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, loadavg } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.argv[2]) throw new Error('Expected the path to the baseline checkout');
const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');
const candidate = fileURLToPath(new URL('..', import.meta.url));
const baseline = resolve(process.argv[2]);
const sha = data => createHash('sha256').update(data).digest('hex');
const photo = readFileSync(resolve(candidate, 'public/studio-sample.jpg'));
const bundle = root =>
  buildSync({
    stdin: {
      contents: `export { buildSpecs } from './src/lib/effects/renderStack.ts';
      export { PrefixRenderCache } from './src/lib/performance/LayerPipeline.ts';`,
      loader: 'ts',
      resolveDir: root,
    },
    absWorkingDir: root,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
  }).outputFiles[0].text;
const scripts = { '/before.js': bundle(baseline), '/after.js': bundle(candidate) };
const machine = { cpu: cpus()[0].model, loadBefore: loadavg() };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    if (path === '/sample.jpg') return route.fulfill({ contentType: 'image/jpeg', body: photo });
    if (Object.hasOwn(scripts, path))
      return route.fulfill({ contentType: 'text/javascript', body: scripts[path] });
    return route.abort();
  });
  await page.goto('http://localhost/');
  const report = await page.evaluate(async () => {
    const engines = [await import('/before.js'), await import('/after.js')];
    const photo = new Image();
    photo.src = '/sample.jpg';
    await photo.decode();
    const canvas = document.createElement('canvas');
    const width = (canvas.width = 512);
    const height = (canvas.height = Math.round((512 * photo.height) / photo.width));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(photo, 0, 0, width, height);
    const src = ctx.getImageData(0, 0, width, height).data;
    const cases = [
      ['bokeh, radius 10', [['unifiedBlur', { preset: 1, radius: 10 }]]],
      ['oil painting, radius 4', [['oilPainting', { radius: 4, intensity: 1 }]]],
      ['oil painting, radius 8', [['oilPainting', { radius: 8, intensity: 1 }]]],
      ['pro-mist', [['proMist', {}]]],
      ['portra 160', [['unifiedFilm', { preset: 0, seed: 71 }]]],
      ['surface blur', [['surfaceBlur', { radius: 6 }]]],
      ['glow, radius 20', [['unifiedGlow', { preset: 0, radius: 20 }]]],
      [
        'mixed stack',
        [
          ['oilPainting', { radius: 4, intensity: 1 }],
          ['proMist', {}],
          ['contrast', { value: 8 }],
          ['unifiedFilm', { preset: 0, seed: 71 }],
        ],
      ],
      [
        'last slider, stack longer than cache',
        [
          ['exposure', { exposure: 20 }],
          ['contrast', { value: 12 }],
          ['saturation', { value: 12 }],
          ['brightness', { value: 12 }],
          ['sharpen', { value: 1 }],
          ['colorTemperature', { temperature: 15 }],
          ['toneCurve', { amount: 0.2 }],
          ['vignette', {}],
          ['splitTone', { shadowSat: 25 }],
          ['proMist', {}],
          ['blur', { radius: 1 }],
          ['sepia', {}],
          ['brightness', { value: 12 }],
        ],
        true,
      ],
    ];
    const results = [];
    for (const [name, stack, edit] of cases) {
      const samples = [[], []];
      const caches = engines.map(engine => new engine.PrefixRenderCache());
      const layers = stack.map(([effectId, settings]) => ({ effectId, settings }));
      for (let n = -2; n < 7; n++) {
        if (edit) layers[layers.length - 1].settings = { value: n * 3 + 8 };
        const outputs = [];
        for (const side of n % 2 ? [1, 0] : [0, 1]) {
          const engine = engines[side];
          const start = performance.now();
          const image = { width, height, data: src.slice() };
          const specs = await engine.buildSpecs(layers);
          const cache = edit ? caches[side] : new engine.PrefixRenderCache();
          const recomputed = cache.render(image, specs);
          const ms = performance.now() - start;
          if (specs.length !== layers.length || image.data.every((v, i) => v === src[i]))
            throw new Error(name + ' skipped work on side ' + side);
          if (n >= 0) samples[side].push({ ms, recomputed });
          outputs[side] = image.data;
        }
        const mismatch = outputs[0].findIndex((v, i) => v !== outputs[1][i]);
        if (mismatch !== -1)
          throw new Error(name + ' diverged on byte ' + mismatch + ' at pair ' + n);
      }
      const summaries = samples.map(values => {
        const times = values.map(row => row.ms).sort((a, b) => a - b);
        return { median: times[3], min: times[0], max: times[6], samples: values };
      });
      results.push({ name, before: summaries[0], after: summaries[1], byteIdentical: true });
    }
    return { width, height, warmupPairs: 2, timedPairs: 7, results };
  });
  console.log(
    JSON.stringify(
      {
        ...machine,
        loadAfter: loadavg(),
        browser: browser.version(),
        sampleSHA256: sha(photo),
        beforeSHA256: sha(scripts['/before.js']),
        afterSHA256: sha(scripts['/after.js']),
        ...report,
      },
      null,
      2
    )
  );
} finally {
  await browser.close();
}

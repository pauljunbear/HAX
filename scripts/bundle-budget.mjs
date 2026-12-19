/**
 * Automated cold-load bundle budget gate for imHAX `/`.
 *
 * Reads `<nextDir>/server/app/index.html`, extracts every `/_next/static/chunks/*.js`
 * and `/_next/static/css/*.css` asset referenced on `/` entry, measures raw/gzip/Brotli
 * sizes, scans cold JS chunks for forbidden lazy-only symbols, and enforces budget caps.
 *
 * Usage:
 *   node scripts/bundle-budget.mjs
 *   node scripts/bundle-budget.mjs --next-dir .next --max-js-br 220 --max-css-br 21
 *   node scripts/bundle-budget.mjs --next-dir /path/to/.next --report-only
 *   node scripts/bundle-budget.mjs --json
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

const FORBIDDEN_COLD_TOKENS = [
  'createGeometricAbstraction',
  'applyRisographEffect',
  'createCircuitBoardEffect',
  'createCellularAutomataEffect',
  'exportRecipeToSvg',
  'buildInkPlatesZip',
  'fingerprintImage',
  'renderMockupToCanvas',
  'renderBatchContactSheet',
];

function parseNumericFlag(value, fallback, name) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid numeric value for ${name}: ${value}`);
  }
  return num;
}

function parseArgs(argv) {
  let nextDir = '.next';
  let maxJsBrKB = 220;
  let maxCssBrKB = 21;
  let reportOnly = false;
  let jsonOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--next-dir' && argv[i + 1]) {
      nextDir = argv[++i];
    } else if (arg.startsWith('--next-dir=')) {
      nextDir = arg.slice('--next-dir='.length);
    } else if (arg === '--max-js-br' && argv[i + 1]) {
      maxJsBrKB = parseNumericFlag(argv[++i], maxJsBrKB, '--max-js-br');
    } else if (arg.startsWith('--max-js-br=')) {
      maxJsBrKB = parseNumericFlag(arg.slice('--max-js-br='.length), maxJsBrKB, '--max-js-br');
    } else if (arg === '--max-css-br' && argv[i + 1]) {
      maxCssBrKB = parseNumericFlag(argv[++i], maxCssBrKB, '--max-css-br');
    } else if (arg.startsWith('--max-css-br=')) {
      maxCssBrKB = parseNumericFlag(arg.slice('--max-css-br='.length), maxCssBrKB, '--max-css-br');
    } else if (arg === '--report-only') {
      reportOnly = true;
    } else if (arg === '--json') {
      jsonOnly = true;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { nextDir: resolve(nextDir), maxJsBrKB, maxCssBrKB, reportOnly, jsonOnly };
}

function round1(bytes) {
  return Math.round((bytes / 1024) * 10) / 10;
}

function extractAssets(html) {
  const js = [...new Set([...html.matchAll(/\/_next\/static\/chunks\/[^"'\\\s)]+?\.js/g)].map(m => m[0]))];
  const css = [...new Set([...html.matchAll(/\/_next\/static\/css\/[^"'\\\s)]+?\.css/g)].map(m => m[0]))];
  return { js, css };
}

function measureAsset(nextDir, assetUrl) {
  const relPath = assetUrl.replace(/^\/_next\//, '');
  const fullPath = join(nextDir, relPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Referenced asset not found: ${fullPath}`);
  }
  const buf = readFileSync(fullPath);
  const gz = gzipSync(buf, { level: 9 }).length;
  const br = brotliCompressSync(buf, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  return {
    url: assetUrl,
    rawBytes: buf.length,
    gzipBytes: gz,
    brotliBytes: br,
    rawKB: round1(buf.length),
    gzipKB: round1(gz),
    brotliKB: round1(br),
    content: assetUrl.endsWith('.js') ? buf.toString('utf8') : null,
  };
}

function sumAssets(items) {
  const rawBytes = items.reduce((s, a) => s + a.rawBytes, 0);
  const gzipBytes = items.reduce((s, a) => s + a.gzipBytes, 0);
  const brotliBytes = items.reduce((s, a) => s + a.brotliBytes, 0);
  return {
    count: items.length,
    rawBytes,
    gzipBytes,
    brotliBytes,
    rawKB: round1(rawBytes),
    gzipKB: round1(gzipBytes),
    brotliKB: round1(brotliBytes),
  };
}

function publicAsset({ url, rawBytes, gzipBytes, brotliBytes, rawKB, gzipKB, brotliKB }) {
  return { url, rawBytes, gzipBytes, brotliBytes, rawKB, gzipKB, brotliKB };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const htmlPath = join(opts.nextDir, 'server', 'app', 'index.html');
  if (!existsSync(htmlPath)) {
    throw new Error(`Entry HTML not found: ${htmlPath}. Run "npm run build" first or pass --next-dir.`);
  }

  const html = readFileSync(htmlPath, 'utf8');
  const { js: jsUrls, css: cssUrls } = extractAssets(html);

  const jsAssets = jsUrls.map(u => measureAsset(opts.nextDir, u));
  const cssAssets = cssUrls.map(u => measureAsset(opts.nextDir, u));
  const jsTotal = sumAssets(jsAssets);
  const cssTotal = sumAssets(cssAssets);

  const forbiddenHits = FORBIDDEN_COLD_TOKENS.map(token => ({
    token,
    chunks: jsAssets.filter(a => a.content !== null && a.content.includes(token)).map(a => a.url),
  }));

  const checks = [
    {
      name: 'jsBrotliKB',
      actual: jsTotal.brotliKB,
      limit: opts.maxJsBrKB,
      unit: 'KB',
      pass: jsTotal.brotliKB <= opts.maxJsBrKB,
      detail: `${jsTotal.brotliKB} KB <= ${opts.maxJsBrKB} KB`,
    },
    {
      name: 'cssBrotliKB',
      actual: cssTotal.brotliKB,
      limit: opts.maxCssBrKB,
      unit: 'KB',
      pass: cssTotal.brotliKB <= opts.maxCssBrKB,
      detail: `${cssTotal.brotliKB} KB <= ${opts.maxCssBrKB} KB`,
    },
    ...forbiddenHits.map(hit => ({
      name: `forbidden:${hit.token}`,
      actual: hit.chunks.length,
      limit: 0,
      unit: 'chunks',
      pass: hit.chunks.length === 0,
      detail:
        hit.chunks.length === 0
          ? 'absent from cold / JS chunks'
          : `found in ${hit.chunks.join(', ')}`,
    })),
  ];

  const allPassed = checks.every(c => c.pass);
  const result = {
    nextDir: opts.nextDir,
    entryHtml: htmlPath,
    reportOnly: opts.reportOnly,
    thresholds: {
      maxJsBrKB: opts.maxJsBrKB,
      maxCssBrKB: opts.maxCssBrKB,
      forbiddenTokens: FORBIDDEN_COLD_TOKENS,
    },
    totals: {
      js: jsTotal,
      css: cssTotal,
    },
    assets: {
      js: jsAssets.map(publicAsset),
      css: cssAssets.map(publicAsset),
    },
    forbiddenHits,
    checks,
    passed: allPassed,
  };

  if (opts.jsonOnly) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`## imHAX Bundle Budget (${opts.reportOnly ? 'report-only' : 'strict'})`);
    console.log(`- Entry: \`${htmlPath}\``);
    console.log('');
    console.log('| Asset | Raw (KB) | Gzip (KB) | Brotli (KB) |');
    console.log('| --- | ---: | ---: | ---: |');
    for (const a of jsAssets) {
      console.log(`| \`${a.url}\` | ${a.rawKB.toFixed(1)} | ${a.gzipKB.toFixed(1)} | ${a.brotliKB.toFixed(1)} |`);
    }
    console.log(
      `| **JS Total (${jsTotal.count} files)** | **${jsTotal.rawKB.toFixed(1)}** | **${jsTotal.gzipKB.toFixed(1)}** | **${jsTotal.brotliKB.toFixed(1)}** |`
    );
    for (const a of cssAssets) {
      console.log(`| \`${a.url}\` | ${a.rawKB.toFixed(1)} | ${a.gzipKB.toFixed(1)} | ${a.brotliKB.toFixed(1)} |`);
    }
    console.log(
      `| **CSS Total (${cssTotal.count} files)** | **${cssTotal.rawKB.toFixed(1)}** | **${cssTotal.gzipKB.toFixed(1)}** | **${cssTotal.brotliKB.toFixed(1)}** |`
    );
    console.log('');
    console.log('### Budget Checks');
    for (const c of checks) {
      console.log(`- ${c.pass ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`);
    }
    console.log('');
    if (opts.reportOnly) {
      console.log(`Result: REPORT ONLY (${allPassed ? 'all checks pass' : 'one or more checks over budget'})`);
    } else {
      console.log(`Result: ${allPassed ? 'PASS' : 'FAIL'}`);
    }
  }

  if (!opts.reportOnly && !allPassed) {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(`bundle-budget error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}

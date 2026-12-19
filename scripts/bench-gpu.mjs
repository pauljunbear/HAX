/**
 * Real-WebGL2 GPU stage benchmark using headless Chrome CDP (Metal ANGLE on macOS) + esbuild.
 * Zero external Playwright dependency required — uses Node 22 native WebSocket + http + Chrome.
 *
 * Usage:
 *   node scripts/bench-gpu.mjs
 *   CHROMIUM=/path/to/chrome node scripts/bench-gpu.mjs --json
 *
 * Measures true GPU execution time (calls `gl.finish()` inside the timed window)
 * on `public/studio-sample.jpg` at 1440x960 and 2400x1600, validates ALL 33 GPU
 * shaders compile cleanly with zero warnings, and compares GPU vs CPU timings.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const photo = readFileSync(resolve(root, 'public/studio-sample.jpg'));
const jsonOnly = process.argv.includes('--json');

function buildBundle() {
  const entry = `
    export { GpuStage } from './src/lib/webgl/GpuStage.ts';
    export { GPU_SHADER_EFFECTS } from './src/lib/webgl/gpuShaderLibrary.ts';
    export { buildSpecs } from './src/lib/effects/renderStack.ts';
    export { PrefixRenderCache } from './src/lib/performance/LayerPipeline.ts';
  `;
  const require = createRequire(import.meta.url);
  try {
    const { buildSync } = require('esbuild');
    return buildSync({
      stdin: { contents: entry, loader: 'ts', resolveDir: root },
      absWorkingDir: root,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      write: false,
    }).outputFiles[0].text;
  } catch {
    return execFileSync(
      'npx',
      [
        '--yes',
        'esbuild',
        '--bundle',
        '--platform=browser',
        '--format=esm',
        '--loader=ts',
        '--sourcefile=bench-entry.ts',
      ],
      { cwd: root, input: entry, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
  }
}

function findChrome() {
  const candidates = [
    process.env.CHROMIUM,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error('Chrome/Chromium binary not found. Set CHROMIUM=/path/to/chrome');
}

const bundle = buildBundle();

const server = createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  if (pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body></body></html>');
  } else if (pathname === '/sample.jpg') {
    res.writeHead(200, { 'content-type': 'image/jpeg', 'access-control-allow-origin': '*' });
    res.end(photo);
  } else if (pathname === '/bundle.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'access-control-allow-origin': '*' });
    res.end(bundle);
  } else {
    res.writeHead(404);
    res.end();
  }
});

await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const userDataDir = mkdtempSync(join(tmpdir(), 'imhax-gpu-bench-'));
const chromePath = findChrome();

const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--use-gl=angle',
    ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []),
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `http://127.0.0.1:${port}/`,
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] }
);

const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
  let stderr = '';
  const timer = setTimeout(
    () => rejectUrl(new Error('Timed out waiting for Chrome DevTools:\n' + stderr)),
    15000
  );
  chrome.stderr.on('data', chunk => {
    stderr += chunk.toString();
    const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      clearTimeout(timer);
      resolveUrl(m[1]);
    }
  });
  chrome.once('exit', code => {
    clearTimeout(timer);
    rejectUrl(new Error(`Chrome exited early (${code}):\n${stderr}`));
  });
});

const debugOrigin = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
let pageWsUrl = '';
let browserVersion = 'unknown';
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    const ver = await fetch(`${debugOrigin}/json/version`).then(r => r.json());
    browserVersion = ver.Browser || 'chrome';
    const list = await fetch(`${debugOrigin}/json/list`).then(r => r.json());
    const target = list.find(t => t.type === 'page' && t.url.includes(`127.0.0.1:${port}`));
    if (target?.webSocketDebuggerUrl) {
      pageWsUrl = target.webSocketDebuggerUrl;
      break;
    }
  } catch {
    // Retry briefly while Chrome creates the initial target
  }
  await new Promise(r => setTimeout(r, 150));
}
if (!pageWsUrl) throw new Error('Could not locate Chrome page target');

const ws = new WebSocket(pageWsUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let nextId = 1;
const pending = new Map();
const warnings = [];
ws.addEventListener('message', event => {
  const msg = JSON.parse(String(event.data));
  if (msg.method === 'Runtime.consoleAPICalled') {
    const { type, args } = msg.params;
    if (type === 'warning' || type === 'error') {
      warnings.push(args.map(a => a.value ?? a.description ?? '').join(' '));
    }
  } else if (msg.method === 'Runtime.exceptionThrown') {
    warnings.push(msg.params.exceptionDetails?.text || 'Uncaught exception');
  } else if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }
});

function cdp(method, params = {}) {
  const id = nextId++;
  return new Promise((resolveCmd, rejectCmd) => {
    pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const EVAL_BODY = `(async () => {
  const origin = 'http://127.0.0.1:${port}';
  const mod = await import(origin + '/bundle.js');
  const imgEl = new Image();
  imgEl.crossOrigin = 'anonymous';
  imgEl.src = origin + '/sample.jpg';
  await imgEl.decode();

  function sampleAt(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(imgEl, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }

  const probeCanvas = document.createElement('canvas');
  const probeGl = probeCanvas.getContext('webgl2');
  const rendererInfo = probeGl
    ? (() => {
        const ext = probeGl.getExtension('WEBGL_debug_renderer_info');
        return ext ? probeGl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : probeGl.getParameter(probeGl.RENDERER);
      })()
    : 'unavailable';

  // 1) Exhaustively compile & validate ALL registered GPU shaders at 320x213
  const compileAudit = [];
  {
    const small = sampleAt(320, 213);
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 213;
    const st = new mod.GpuStage(c);
    st.setSource(small);
    const overrideSettings = {
      advancedDithering: { algorithm: 2, palette: 4, pixelSize: 2, patternScale: 4, contrast: 1.1 },
      threadLoom: { mode: 2, palette: 0, threads: 900, weight: 42 },
      clarity: { amount: 55, radius: 40, protectTones: 50 },
      contrast: { value: 30 },
      brightness: { value: 25 },
      exposure: { exposure: 35 },
      saturation: { value: 40 },
      hue: { value: 45 },
      colorTemperature: { temperature: 30, tint: 10 },
      splitTone: { shadowHue: 220, shadowSat: 40, highlightHue: 40, highlightSat: 40 },
    };
    for (const id of Array.from(mod.GPU_SHADER_EFFECTS).sort()) {
      const settings = overrideSettings[id] || {};
      const res = await st.renderStack([{ sig: 'audit:' + id, effectId: id, settings }], { mix: 1 });
      st.finish();
      const px = st.readPixels();
      let sum = 0;
      let nonZero = false;
      if (px) {
        for (let i = 0; i < px.data.length; i += 4) {
          const lum = (px.data[i] + px.data[i + 1] + px.data[i + 2]) / 3;
          sum += lum;
          if (lum > 1) nonZero = true;
        }
      }
      const meanLuma = px ? Number((sum / (px.width * px.height)).toFixed(1)) : 0;
      compileAudit.push({
        effectId: id,
        ok: Boolean(res && nonZero && meanLuma >= 12),
        meanLuma,
        path: res?.path ?? 'fail',
      });
    }
    st.dispose();
  }

  // 2) Full GPU vs CPU benchmark at 1440x960 and 2400x1600
  const sizes = [
    [1440, 960],
    [2400, 1600],
  ];
  const cases = [
    { id: 'clarity', settings: { amount: 55, radius: 40, protectTones: 50 }, cpu: true },
    { id: 'risoPrint', settings: { palette: 4, screen: 0, dotSize: 5, misregistration: 28 }, cpu: true },
    { id: 'engraving', settings: { mode: 1, palette: 0, density: 72, angle: 22 }, cpu: true },
    { id: 'oilPainting', settings: { radius: 4, intensity: 1.0 }, cpu: true },
    { id: 'watercolor', settings: { intensity: 0.7, edges: 0.35, texture: 0.25 }, cpu: true },
    { id: 'voronoi', settings: { numPoints: 120, showLines: 1, seed: 7 }, cpu: true },
    { id: 'stainedGlass', settings: { cellSize: 22, borderThickness: 2, borderDarkness: 0.85, seed: 7 }, cpu: true },
    { id: 'linocut', settings: { threshold: 0.5, contrast: 1.2 }, cpu: true },
    { id: 'advancedDithering', settings: { algorithm: 6, palette: 8, pixelSize: 2, contrast: 1.15 }, cpu: true },
    { id: 'refractiveGlass', settings: { mode: 0, pitch: 24, refraction: 55, dispersion: 42, angle: 0, frost: 12 }, cpu: true },
    { id: 'thinFilm', settings: { mode: 0, thickness: 380, relief: 55, iridescence: 78, metallic: 60, opacity: 1 }, cpu: true },
    { id: 'blindDeboss', settings: { material: 1, depth: 65, lightAngle: 38, elevation: 42, detail: 60, paperTooth: 40 }, cpu: true },
    { id: 'turingPrint', settings: { style: 0, palette: 0, scale: 3, iterations: 60, influence: 70, seed: 42 }, cpu: true },
    { id: 'altDarkroom', settings: { process: 0, exposure: 0, contrast: 1.2, border: 35, grain: 30, seed: 42 }, cpu: true },
    { id: 'dctSculptor', settings: { mode: 0, strength: 62, freqCutoff: 6, chromaCrush: 45, ringing: 35 }, cpu: true },
    { id: 'threadLoom', settings: { mode: 2, palette: 0, threads: 900, weight: 42 }, cpu: true },
  ];

  const results = [];
  for (const [w, h] of sizes) {
    const src = sampleAt(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const stage = new mod.GpuStage(canvas);
    if (!stage.isSupported()) {
      results.push({ width: w, height: h, error: 'WebGL2 unavailable' });
      continue;
    }

    const tAtlas0 = performance.now();
    const srcOk = stage.setSource(src);
    stage.finish();
    const atlasMs = performance.now() - tAtlas0;

    const rows = [];
    for (const c of cases) {
      const layer = [{ sig: c.id + ':bench', effectId: c.id, settings: c.settings }];
      const tCold0 = performance.now();
      const cold = await stage.renderStack(layer, { mix: 1 });
      stage.finish();
      const coldMs = performance.now() - tCold0;

      // Median of 3 warm GPU runs (bypassing prefix cache via distinct _tick)
      const warmTimes = [];
      let warm = null;
      for (let rep = 1; rep <= 3; rep++) {
        const warmLayer = [{ sig: c.id + ':warm:' + rep, effectId: c.id, settings: { ...c.settings, _tick: rep } }];
        const t0 = performance.now();
        warm = await stage.renderStack(warmLayer, { mix: 1 });
        stage.finish();
        warmTimes.push(performance.now() - t0);
      }
      warmTimes.sort((a, b) => a - b);
      const warmMs = warmTimes[1];

      // Composite-only opacity drag (rawCache hit)
      const opLayer = [{ sig: c.id + ':warm:3', effectId: c.id, settings: { ...c.settings, _tick: 3 }, opacity: 0.65 }];
      const tOp0 = performance.now();
      const opRes = await stage.renderStack(opLayer, { mix: 1 });
      stage.finish();
      const opMs = performance.now() - tOp0;

      // Mix-only screen blit (prefixCache hit)
      const tMix0 = performance.now();
      const mixRes = await stage.renderStack(opLayer, { mix: 0.55, split: 0.5 });
      stage.finish();
      const mixMs = performance.now() - tMix0;

      let cpuMs = null;
      if (c.cpu && w === 1440) {
        // Apples-to-apples warm CPU median of 3 (excluding buildSpecs & cold atlas build,
        // matching warm GPU median of 3 which also excludes shader compile & atlas build).
        const specs = await mod.buildSpecs([{ effectId: c.id, settings: c.settings }]);
        const warmCache = new mod.PrefixRenderCache(0);
        // 1 warmup run to populate JIT & per-photo Analysis Atlas
        warmCache.renderUncached({ width: w, height: h, data: src.data.slice() }, specs);
        const cpuTimes = [];
        for (let rep = 0; rep < 3; rep++) {
          const img = { width: w, height: h, data: src.data.slice() };
          const tCpu0 = performance.now();
          warmCache.renderUncached(img, specs);
          cpuTimes.push(performance.now() - tCpu0);
        }
        cpuTimes.sort((a, b) => a - b);
        cpuMs = cpuTimes[1];
      }

      rows.push({
        effectId: c.id,
        ok: Boolean(cold && warm && opRes && mixRes),
        coldMs: Number(coldMs.toFixed(2)),
        warmGpuMs: Number(warmMs.toFixed(2)),
        opacityGpuMs: Number(opMs.toFixed(2)),
        mixBlitMs: Number(mixMs.toFixed(2)),
        cpuMs: cpuMs !== null ? Number(cpuMs.toFixed(2)) : null,
        speedup: cpuMs !== null && warmMs > 0 ? Number((cpuMs / warmMs).toFixed(1)) : null,
        path: warm?.path ?? 'error',
      });
    }

    stage.dispose();
    results.push({ width: w, height: h, srcOk, atlasMs: Number(atlasMs.toFixed(2)), rows });
  }

  return {
    gpuEffectCount: mod.GPU_SHADER_EFFECTS.size,
    rendererInfo,
    compileAudit,
    results,
  };
})()`;

try {
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  const loaded = new Promise(resolveLoad => {
    const onMsg = event => {
      const m = JSON.parse(String(event.data));
      if (m.method === 'Page.loadEventFired') {
        ws.removeEventListener('message', onMsg);
        resolveLoad();
      }
    };
    ws.addEventListener('message', onMsg);
  });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await loaded;
  const res = await cdp('Runtime.evaluate', {
    expression: EVAL_BODY,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(JSON.stringify(res.exceptionDetails, null, 2));
  }
  const report = res.result.value;
  const payload = {
    cpu: cpus()[0]?.model ?? 'unknown',
    load: loadavg(),
    browser: browserVersion,
    warnings,
    ...report,
  };

  if (jsonOnly) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    const failedShaders = payload.compileAudit.filter(x => !x.ok);
    console.log('### Real WebGL2 GPU Compile & Benchmark Report');
    console.log(`CPU: ${payload.cpu}`);
    console.log(`Browser: ${payload.browser}`);
    console.log(`GPU Renderer: ${payload.rendererInfo}`);
    console.log(
      `Shader Compile Audit: ${payload.compileAudit.length - failedShaders.length}/${payload.compileAudit.length} passed | Console warnings: ${warnings.length}`
    );
    if (failedShaders.length) {
      console.log('FAILED SHADERS:', failedShaders);
    }
    if (warnings.length) {
      console.log('WARNINGS:', warnings.slice(0, 10));
    }
    for (const block of payload.results) {
      if (block.error) {
        console.log(`\n**${block.width}x${block.height}**: ${block.error}`);
        continue;
      }
      console.log(`\n#### ${block.width}x${block.height} (one-time Atlas build: ${block.atlasMs} ms)`);
      console.log(
        '| Effect | Cold (ms) | Warm GPU (ms) | Opacity (ms) | Mix Blit (ms) | CPU (ms) | Speedup | OK |'
      );
      console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
      for (const r of block.rows) {
        console.log(
          `| ${r.effectId} | ${r.coldMs} | ${r.warmGpuMs} | ${r.opacityGpuMs} | ${r.mixBlitMs} | ${r.cpuMs ?? '—'} | ${r.speedup ? r.speedup + 'x' : '—'} | ${r.ok ? 'PASS' : 'FAIL'} |`
        );
      }
    }
  }
} finally {
  try {
    ws.close();
  } catch {
    // ignore
  }
  chrome.kill('SIGKILL');
  server.close();
  try {
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // ignore temp profile cleanup race
  }
}

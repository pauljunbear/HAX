/**
 * Deterministic cold-load app performance benchmark for imHAX using headless Chrome CDP
 * (Metal ANGLE WebGL2 on macOS). Zero external Playwright dependency required — uses Node 22
 * native WebSocket + Chrome DevTools Protocol.
 *
 * Usage:
 *   node scripts/bench-app.mjs --url http://127.0.0.1:4317/ --runs 5
 *   CHROMIUM=/path/to/chrome node scripts/bench-app.mjs --url http://127.0.0.1:4317/ --runs 5 --json
 *   node scripts/bench-app.mjs --url http://127.0.0.1:4317/ --runs 5 --check
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

function parseBudget(value, name) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid numeric value for ${name}: ${value}`);
  }
  return num;
}

function parseArgs(argv) {
  let url = 'http://127.0.0.1:4317/';
  let runs = 5;
  let jsonOnly = false;
  let check = false;
  let maxJsKB = 240;
  let maxCssKB = 24;
  let maxReadyMs = 300;
  let maxSwitchMs = 16;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      url = argv[++i];
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    } else if (arg === '--runs' && argv[i + 1]) {
      runs = Math.max(1, Math.min(50, Math.floor(Number(argv[++i]) || 5)));
    } else if (arg.startsWith('--runs=')) {
      runs = Math.max(1, Math.min(50, Math.floor(Number(arg.slice('--runs='.length)) || 5)));
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--max-js-kb' && argv[i + 1]) {
      maxJsKB = parseBudget(argv[++i], '--max-js-kb');
    } else if (arg.startsWith('--max-js-kb=')) {
      maxJsKB = parseBudget(arg.slice('--max-js-kb='.length), '--max-js-kb');
    } else if (arg === '--max-css-kb' && argv[i + 1]) {
      maxCssKB = parseBudget(argv[++i], '--max-css-kb');
    } else if (arg.startsWith('--max-css-kb=')) {
      maxCssKB = parseBudget(arg.slice('--max-css-kb='.length), '--max-css-kb');
    } else if (arg === '--max-ready-ms' && argv[i + 1]) {
      maxReadyMs = parseBudget(argv[++i], '--max-ready-ms');
    } else if (arg.startsWith('--max-ready-ms=')) {
      maxReadyMs = parseBudget(arg.slice('--max-ready-ms='.length), '--max-ready-ms');
    } else if (arg === '--max-switch-ms' && argv[i + 1]) {
      maxSwitchMs = parseBudget(argv[++i], '--max-switch-ms');
    } else if (arg.startsWith('--max-switch-ms=')) {
      maxSwitchMs = parseBudget(arg.slice('--max-switch-ms='.length), '--max-switch-ms');
    }
  }
  return { url, runs, jsonOnly, check, maxJsKB, maxCssKB, maxReadyMs, maxSwitchMs };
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

function stats(values) {
  const valid = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!valid.length) return { median: null, min: null, max: null, samples: [] };
  const mid = Math.floor(valid.length / 2);
  const median =
    valid.length % 2 === 1 ? valid[mid] : Math.round(((valid[mid - 1] + valid[mid]) / 2) * 10) / 10;
  return {
    median: Math.round(median * 10) / 10,
    min: Math.round(valid[0] * 10) / 10,
    max: Math.round(valid[valid.length - 1] * 10) / 10,
    samples: valid.map(v => Math.round(v * 10) / 10),
  };
}

async function runSingleColdLoad(chromePath, targetUrl) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'imhax-app-bench-'));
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
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let ws;
  try {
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
        const target = list.find(t => t.type === 'page');
        if (target?.webSocketDebuggerUrl) {
          pageWsUrl = target.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // Retry briefly while Chrome initializes its first page target.
      }
      await new Promise(r => setTimeout(r, 150));
    }
    if (!pageWsUrl) throw new Error('Could not locate Chrome page target');

    ws = new WebSocket(pageWsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    const errors = [];
    const reqMeta = new Map();
    let jsBytes = 0;
    let jsFiles = 0;
    let cssBytes = 0;
    let cssFiles = 0;

    ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === 'Network.responseReceived') {
        const { requestId, type, response } = msg.params;
        reqMeta.set(requestId, {
          type,
          url: response?.url || '',
          mimeType: response?.mimeType || '',
          status: response?.status || 0,
        });
        if (response?.status >= 400) {
          errors.push(`HTTP ${response.status} ${response.url}`);
        }
      } else if (msg.method === 'Network.loadingFinished') {
        const meta = reqMeta.get(msg.params.requestId);
        if (!meta) return;
        const size = msg.params.encodedDataLength || 0;
        const isJs =
          meta.type === 'Script' ||
          /javascript|ecmascript/i.test(meta.mimeType) ||
          /\.m?js(\?|$)/.test(meta.url);
        const isCss =
          meta.type === 'Stylesheet' || /text\/css/i.test(meta.mimeType) || /\.css(\?|$)/.test(meta.url);
        if (isJs) {
          jsBytes += size;
          jsFiles++;
        } else if (isCss) {
          cssBytes += size;
          cssFiles++;
        }
      } else if (msg.method === 'Network.loadingFailed') {
        const meta = reqMeta.get(msg.params.requestId);
        if (!msg.params.canceled) {
          errors.push(`Request failed: ${meta?.url || msg.params.requestId} (${msg.params.errorText})`);
        }
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params.type === 'error') {
          errors.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
        }
      } else if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails?.text || 'Uncaught exception');
      } else if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    });

    const cdp = (method, params = {}) => {
      const id = nextId++;
      return new Promise((resolveCmd, rejectCmd) => {
        pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp('Page.navigate', { url: targetUrl });

    const evalRes = await cdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const tNav = performance.timeOrigin;
        const deadline = performance.now() + 20000;
        const sleep = ms => new Promise(r => setTimeout(r, ms));

        let canvas = null;
        let tCanvasReadyMs = null;
        while (performance.now() < deadline) {
          canvas = document.querySelector('canvas[aria-label="Edited preview"]');
          if (canvas && canvas.width > 0 && canvas.height > 0 && canvas.getAttribute('aria-busy') === 'false') {
            tCanvasReadyMs = performance.now();
            break;
          }
          await sleep(25);
        }

        const initialRender = canvas?.getAttribute('data-render') || '';
        let tFirstGpuSwitchMs = null;
        let switchedRender = '';

        // Trigger a first look/effect switch to measure interactive GPU response time.
        const tiles = Array.from(document.querySelectorAll('.hx-tile'));
        const candidate = tiles.find(el => el.getAttribute('aria-pressed') !== 'true') || tiles[0];
        if (candidate && canvas) {
          const prevRender = canvas.getAttribute('data-render') || '';
          const tClick = performance.now();
          candidate.click();
          const switchDeadline = tClick + 15000;
          let sawBusy = false;
          while (performance.now() < switchDeadline) {
            const busy = canvas.getAttribute('aria-busy') === 'true';
            const dr = canvas.getAttribute('data-render') || '';
            if (busy) sawBusy = true;
            if (!busy && dr && (dr !== prevRender || sawBusy) && dr !== 'Original') {
              tFirstGpuSwitchMs = performance.now() - tClick;
              switchedRender = dr;
              break;
            }
            await sleep(16);
          }
        }

        // Wait briefly for trailing resource timing entries to settle.
        await sleep(150);

        const glCanvas = document.createElement('canvas');
        const gl = glCanvas.getContext('webgl2');
        let renderer = 'unavailable';
        if (gl) {
          const ext = gl.getExtension('WEBGL_debug_renderer_info');
          renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          gl.getExtension('WEBGL_lose_context')?.loseContext?.();
        }

        return {
          tNav,
          tCanvasReadyMs,
          tFirstGpuSwitchMs,
          initialRender,
          switchedRender,
          renderer,
        };
      })()`,
    });

    if (evalRes.exceptionDetails) {
      errors.push(evalRes.exceptionDetails.text || 'Evaluation failed');
    }
    const val = evalRes.result?.value || {};
    return {
      browserVersion,
      renderer: val.renderer || 'unknown',
      jsKB: Math.round((jsBytes / 1024) * 10) / 10,
      jsFiles,
      cssKB: Math.round((cssBytes / 1024) * 10) / 10,
      cssFiles,
      tCanvasReadyMs: val.tCanvasReadyMs ?? null,
      tFirstGpuSwitchMs: val.tFirstGpuSwitchMs ?? null,
      initialRender: val.initialRender || '',
      switchedRender: val.switchedRender || '',
      errors,
    };
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore close errors
    }
    chrome.kill('SIGKILL');
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

const { url, runs, jsonOnly, check, maxJsKB, maxCssKB, maxReadyMs, maxSwitchMs } = parseArgs(
  process.argv.slice(2)
);
const chromePath = findChrome();
const results = [];
for (let i = 0; i < runs; i++) {
  results.push(await runSingleColdLoad(chromePath, url));
}

const summary = {
  url,
  runs,
  cpuCores: cpus().length,
  loadAvg1m: Math.round(loadavg()[0] * 100) / 100,
  browser: results[0]?.browserVersion || 'unknown',
  gpuRenderer: results[0]?.renderer || 'unknown',
  jsKB: stats(results.map(r => r.jsKB)),
  jsFiles: stats(results.map(r => r.jsFiles)),
  cssKB: stats(results.map(r => r.cssKB)),
  tCanvasReadyMs: stats(results.map(r => r.tCanvasReadyMs)),
  tFirstGpuSwitchMs: stats(results.map(r => r.tFirstGpuSwitchMs)),
  totalErrors: results.reduce((sum, r) => sum + r.errors.length, 0),
  errors: results.flatMap((r, i) => r.errors.map(e => `run ${i + 1}: ${e}`)),
  initialRenderSample: results[0]?.initialRender || '',
  switchedRenderSample: results[0]?.switchedRender || '',
};

const budgetChecks = check
  ? [
      {
        name: 'totalErrors',
        actual: summary.totalErrors,
        limit: 0,
        unit: '',
        pass: summary.totalErrors === 0,
      },
      {
        name: 'jsKB',
        actual: summary.jsKB.median,
        limit: maxJsKB,
        unit: 'KB',
        pass: summary.jsKB.median !== null && summary.jsKB.median <= maxJsKB,
      },
      {
        name: 'cssKB',
        actual: summary.cssKB.median,
        limit: maxCssKB,
        unit: 'KB',
        pass: summary.cssKB.median !== null && summary.cssKB.median <= maxCssKB,
      },
      {
        name: 'tCanvasReadyMs',
        actual: summary.tCanvasReadyMs.median,
        limit: maxReadyMs,
        unit: 'ms',
        pass: summary.tCanvasReadyMs.median !== null && summary.tCanvasReadyMs.median <= maxReadyMs,
      },
      {
        name: 'tFirstGpuSwitchMs',
        actual: summary.tFirstGpuSwitchMs.median,
        limit: maxSwitchMs,
        unit: 'ms',
        pass:
          summary.tFirstGpuSwitchMs.median !== null &&
          summary.tFirstGpuSwitchMs.median <= maxSwitchMs,
      },
    ]
  : null;

const budgetPassed = budgetChecks ? budgetChecks.every(c => c.pass) : true;
if (budgetChecks) {
  summary.budget = {
    passed: budgetPassed,
    checks: budgetChecks,
  };
}

if (jsonOnly) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  const fmt = s =>
    s.median === null ? 'n/a' : `${s.median} (min ${s.min}, max ${s.max})`;
  console.log(`## imHAX App Perf Benchmark`);
  console.log(
    `- URL: \`${summary.url}\` | Runs: ${summary.runs} (cold, cache disabled)`
  );
  console.log(
    `- Env: ${summary.browser} | GPU: ${summary.gpuRenderer} | ${summary.cpuCores} cores | loadAvg1m=${summary.loadAvg1m}`
  );
  console.log('');
  console.log('| Metric | Median (Range) |');
  console.log('| --- | --- |');
  console.log(`| Total JS (KB) | ${fmt(summary.jsKB)} |`);
  console.log(`| JS File Count | ${fmt(summary.jsFiles)} |`);
  console.log(`| Total CSS (KB) | ${fmt(summary.cssKB)} |`);
  console.log(`| tCanvasReadyMs | ${fmt(summary.tCanvasReadyMs)} |`);
  console.log(`| tFirstGpuSwitchMs | ${fmt(summary.tFirstGpuSwitchMs)} |`);
  console.log(`| Errors | ${summary.totalErrors} |`);
  if (summary.initialRenderSample || summary.switchedRenderSample) {
    console.log('');
    console.log(
      `- Sample render labels: initial=\`${summary.initialRenderSample}\`, switched=\`${summary.switchedRenderSample}\``
    );
  }
  if (budgetChecks) {
    console.log('');
    console.log('### Budget Checks');
    for (const c of budgetChecks) {
      const actualStr = c.actual === null ? 'n/a' : `${c.actual}${c.unit ? ` ${c.unit}` : ''}`;
      const limitStr = `${c.limit}${c.unit ? ` ${c.unit}` : ''}`;
      const op = c.name === 'totalErrors' ? '===' : '<=';
      console.log(`- ${c.pass ? 'PASS' : 'FAIL'} ${c.name}: ${actualStr} ${op} ${limitStr}`);
    }
    console.log(`Result: ${budgetPassed ? 'PASS' : 'FAIL'}`);
  }
  console.log('');
  console.log('```json');
  console.log(JSON.stringify(summary, null, 2));
  console.log('```');
}

if (check && !budgetPassed) {
  process.exitCode = 1;
}

// Local-only preview. Keep personal photographs out of public/, builds and Git.
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { subjectRequest } from './local-subject.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const hostname = '127.0.0.1';
const port = 4317;
const types = { html: 'text/html; charset=utf-8', jpg: 'image/jpeg', json: 'application/json' };
const folder = process.argv[2];
if (!folder) throw new Error('Supply the path to an imHAX photo atlas.');
const dir = await realpath(folder);
const shoot = process.argv[3] ? await realpath(process.argv[3]) : null;
const matrix = JSON.parse(await readFile(join(dir, 'matrix.json'), 'utf8'));
if (matrix.format !== 'imhax-atlas-1' || !matrix.rows?.length)
  throw new Error('Choose a completed imHAX photo atlas.');
const app = next({ dev: false, dir: root, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();
createServer(async (req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (![hostname + ':' + port, 'localhost:' + port].includes(req.headers.host)) {
    res.writeHead(403).end();
    return;
  }
  if (path === '/api/local-subject') return subjectRequest(req, res);
  if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(403).end();
  try {
    if (!path.startsWith('/examples/')) return await handle(req, res);
    const name = path.slice(10) || 'index.html';
    const sample = shoot && /^shoot\/(?:0[1-9]|10)\.jpg$/.test(name);
    if (
      !sample &&
      !/^(?:index\.html|matrix\.json|source(?:-thumb)?\.jpg|(?:mix|effect|look|legacy|preset|film)-[a-z0-9-]{1,100}\.(?:jpg|json))$/.test(
        name
      )
    ) {
      res.writeHead(404).end();
      return;
    }
    if (
      req.headers['sec-fetch-site'] === 'cross-site' &&
      req.headers['sec-fetch-mode'] !== 'navigate'
    ) {
      res.writeHead(403).end();
      return;
    }
    const file = sample ? join(shoot, name.slice(6)) : join(dir, name);
    if ((await realpath(file)) !== file) {
      res.writeHead(403).end();
      return;
    }
    const bytes = await readFile(file);
    res.writeHead(200, {
      'Content-Type': types[name.split('.').pop()],
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(bytes);
  } catch (e) {
    if (!res.headersSent) res.writeHead(e.code === 'ENOENT' ? 404 : 500);
    res.end();
  }
}).listen(port, hostname, () => console.log('Local Studio at http://127.0.0.1:4317/examples/'));

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./select_subject.py', import.meta.url));
const unavailable =
  'Local subject selection needs Python, PyTorch and a cached SAM 3 model. See the Studio setup guide.';
let model;
let idle;
let pending;

function stop(child) {
  if (child !== model) return;
  model = undefined;
  clearTimeout(idle);
  if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
  pending?.finish({ error: unavailable });
}

function start() {
  const child = spawn(process.env.IMHAX_PYTHON || 'python3', ['-u', script], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      ...process.env,
      HF_HUB_OFFLINE: '1',
      PYTORCH_ENABLE_MPS_FALLBACK: '1',
      TOKENIZERS_PARALLELISM: 'false',
    },
  });
  let buffer = '';
  child.on('error', () => stop(child));
  child.on('exit', () => stop(child));
  child.stdin.on('error', () => stop(child));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (child !== model) return;
    buffer += chunk;
    if (buffer.length > 32768) return stop(child);
    if (!buffer.includes('\n')) return;
    try {
      const mask = JSON.parse(buffer);
      buffer = '';
      pending?.finish(
        mask.failed
          ? {
              error: mask.depth
                ? 'Depth needs the cached Depth Anything V2 Small model. See Studio setup.'
                : 'Could not select this subject. Check the local SAM 3 setup or try another description.',
            }
          : mask
      );
    } catch {
      stop(child);
    }
  });
  return child;
}

// One model per local process. Cancelled jobs never publish into a later request.
export function selectSubject({ label, width, height }, rgba, signal) {
  if (
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 64 ||
    /[\p{C}]/u.test(label) ||
    ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1008) ||
    rgba.byteLength !== width * height * 4
  )
    throw new Error('Invalid local subject request.');
  signal?.throwIfAborted();
  if (pending) throw new Error('Another photo is being selected. Retry in a moment.');
  clearTimeout(idle);
  const child = (model ??= start());
  return new Promise((resolve, reject) => {
    const cancel = () => stop(child);
    const timeout = setTimeout(cancel, 90000);
    signal?.addEventListener('abort', cancel, { once: true });
    pending = {
      finish(result) {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
        pending = undefined;
        if (child === model) idle = setTimeout(cancel, 90000).unref();
        if (result.error) reject(new Error(result.error));
        else resolve(result);
      },
    };
    child.stdin.write(JSON.stringify({ label: label.trim(), width, height }) + '\n');
    child.stdin.write(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  });
}

export function closeSubjectModel() {
  if (model) stop(model);
}

export async function subjectRequest(req, res) {
  const reply = (status, value) => {
    if (res.destroyed) return;
    res
      .writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(JSON.stringify(value));
  };
  if (
    req.method !== 'POST' ||
    req.headers.origin !== 'http://' + req.headers.host ||
    req.headers['content-type'] !== 'application/octet-stream' ||
    !req.headers['x-imhax-subject']
  )
    return reply(403, { error: 'Open the local editor to select a subject.' });
  const size = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 4 || size > 1008 * 1008 * 4)
    return reply(413, { error: 'Use a smaller preview.' });
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const options = JSON.parse(decodeURIComponent(req.headers['x-imhax-subject']));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const selection = await selectSubject(options, Buffer.concat(chunks), controller.signal);
    reply(200, selection);
  } catch (e) {
    reply(422, { error: e instanceof SyntaxError ? 'Invalid selection.' : e.message });
  }
}

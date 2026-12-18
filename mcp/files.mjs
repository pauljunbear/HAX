import { constants } from 'node:fs';
import { lstat, open, opendir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, parse } from 'node:path';

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png'];
export const IMAGE_LIMIT = 32 * 1024 * 1024;
export const RECIPE_LIMIT = 256 * 1024;

export async function enterWorkspace(args) {
  const [flag, root] = args;
  if (args.length !== 2 || flag !== '--root' || !isAbsolute(root) || !constants.O_NOFOLLOW) {
    throw new Error('Usage: node server.mjs --root /absolute/path/to/dedicated-folder');
  }
  const selected = await lstat(root);
  if (!selected.isDirectory()) throw new Error('Choose a real directory for --root.');

  // Pin relative I/O to this directory even if its original path is later replaced.
  process.chdir(root);
  const current = await stat('.');
  const here = process.cwd();
  if (
    selected.dev !== current.dev ||
    selected.ino !== current.ino ||
    here === parse(here).root ||
    here === homedir()
  ) {
    throw new Error('Choose a dedicated workspace folder.');
  }
}

export function checkFile(name, extensions) {
  if (
    typeof name !== 'string' ||
    name.length > 180 ||
    name.trim() !== name ||
    !/^[\p{L}\p{N} _()-][\p{L}\p{N}\p{M} ._()-]*$/u.test(name) ||
    !extensions.some(ext => name.toLowerCase().endsWith(ext))
  ) {
    throw new Error(`Use a plain filename ending in ${extensions.join(' or ')} in the workspace.`);
  }
}

export async function listWorkspace() {
  const files = [];
  let inspected = 0;
  for await (const entry of await opendir('.')) {
    if (++inspected > 500 || files.length >= 100) return { files, truncated: true };
    if (!entry.isFile()) continue;
    try {
      const { name } = entry;
      checkFile(name, [...IMAGE_EXTENSIONS, '.json']);
      const info = await lstat(name);
      const limit = name.toLowerCase().endsWith('.json') ? RECIPE_LIMIT : IMAGE_LIMIT;
      if (info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit) {
        files.push({ name, bytes: info.size });
      }
    } catch {
      // Files with unsupported names or removed during the scan are not candidates.
      continue;
    }
  }
  return { files, truncated: false };
}

export async function readLocal(name, extensions, maxBytes) {
  checkFile(name, extensions);
  let file;
  try {
    file = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > maxBytes) {
      throw new Error();
    }
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) throw new Error();
      offset += bytesRead;
    }
    return bytes;
  } catch {
    throw new Error(
      `Choose an existing non-empty file up to ${maxBytes / 1024} KiB in the workspace. Links are not allowed.`
    );
  } finally {
    await file?.close();
  }
}

export async function writeNew(name, extension, bytes) {
  checkFile(name, [extension]);
  try {
    await writeFile(name, bytes, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('That name is taken. Choose a new output filename.');
    throw new Error('Cannot save this file. Check workspace permissions and free space.');
  }
}

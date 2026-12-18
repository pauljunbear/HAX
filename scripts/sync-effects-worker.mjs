// The classic worker is served directly from public. Keep it import-free.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { format, resolveConfig } from 'prettier';
import ts from 'typescript';

const args = process.argv.slice(2);
if (args.length !== 1 || !['--check', '--write'].includes(args[0]))
  throw new Error('Usage: node scripts/sync-effects-worker.mjs --check | --write');

const src = new URL('../src/worker/effectsWorker.ts', import.meta.url);
const dest = fileURLToPath(new URL('../public/effectsWorker.js', import.meta.url));
const compiled = ts.transpileModule(await readFile(src, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 },
  reportDiagnostics: true,
});
if (compiled.diagnostics?.length)
  throw new Error(
    compiled.diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n')
  );

// Type-only exports leave an ES module marker, invalid in a classic worker.
const js = compiled.outputText.replace(/\nexport \{\};\s*$/, '\n');
new Script(js, { filename: dest });
const header =
  '// Generated from src/worker/effectsWorker.ts by node scripts/sync-effects-worker.mjs --write';
const expected = await format(header + '\n' + js, {
  ...(await resolveConfig(dest)),
  filepath: dest,
});
if (args[0] === '--write') await writeFile(dest, expected);
if ((await readFile(dest, 'utf8')) !== expected)
  throw new Error(
    'Stale public/effectsWorker.js. Run node scripts/sync-effects-worker.mjs --write'
  );
console.log('Verified public/effectsWorker.js against src/worker/effectsWorker.ts');

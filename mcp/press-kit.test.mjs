// This opt-in check needs the same reviewed source checkout as origami.test.mjs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { createCanvas, loadImage } from 'canvas';
import { require as load } from 'tsx/cjs/api';
import { parseRecipe } from './engine.mjs';

const checkout = process.env.ORIGAMI_SOURCE;
if (!checkout)
  throw new Error('Set ORIGAMI_SOURCE to origami-oss at 0a88a5f19cb017eef2fa201233d37f77322b09ae.');
const file = join(checkout, 'xplat/diamond/jscore/jscore/jsi_origami_defines.cpp');
const source = readFileSync(file, 'utf8');
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '61d4c74645feda5ebcdadb3a41096065e165652117658f3c6578e6713e7c79c8',
  'Unexpected Origami source revision'
);
const core = source.split('\n    _STRINGIFY(\n')[1].split('\n    );\n')[0];
const { pressKit } = load('../src/lib/export/pressKit.ts', import.meta.url);

function evaluate(script) {
  const harness = `
    function ImageFn() {}
    const ports = {};
    function _objc_portCommand(command, tag, value) {
      if (command === PortCommand.GET) return ports[tag];
      if (command === PortCommand.SET) { ports[tag] = value; return; }
      if (command === PortCommand.IS_DIRTY) return true;
      throw new Error('Unexpected bridge operation');
    }
    const patch = (function() { ${script} })();
    const problem = __de_verifyPatch(patch);
    if (problem) throw new Error(problem);
    const duration = patch.inputs[1].defaultValue;
    function sample(t, play, progress) {
      const values = [t, duration, play, progress];
      patch.inputs.forEach((input, i) => ports[input.tag] = values[i]);
      __de_eval(patch);
      return patch.outputs.map(port => ports[port.tag]);
    }
    JSON.stringify({
      types: patch.outputs.map(port => port.typeInfo),
      duration,
      time: Array.from({length: 241}, (_, i) => sample(i / 60, true, 0)),
      drag: Array.from({length: 23}, (_, i) => sample(0, false, (21 - i) / 20))
    });
  `;
  return JSON.parse(runInNewContext(core + '\n' + harness, {}, { timeout: 1500 }));
}

test('the Origami verifier rejects a malformed patch', () => {
  assert.throws(() => evaluate('return {};'), /valid Patch object/);
});

test('the actual Origami Position output reveals the right PNG tile and recipe at every phase', async () => {
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = createCanvas(1, 1);
      return Object.assign(canvas, {
        toBlob(done) {
          done(new Blob([canvas.toBuffer('image/png')]));
        },
      });
    },
  };
  const ctx = createCanvas(8, 5).getContext('2d');
  const recipes = Array.from({ length: 21 }, (_, i) =>
    parseRecipe({ version: 1, layers: [{ effectId: 'pressScreen', settings: { phase: i * 5 } }] })
  );
  const frames = recipes.map((_, i) => {
    ctx.fillStyle = 'rgb(' + i + ', 80, 90)';
    ctx.fillRect(0, 0, 8, 5);
    return ctx.getImageData(0, 0, 8, 5);
  });
  for (const seconds of [1, 2, 3, 4]) {
    const blob = await pressKit('zip', frames, recipes, seconds, new AbortController().signal);
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const sheet = await loadImage(Buffer.from(files['Press.png']));
    const { types, duration, time, drag } = evaluate(strFromU8(files['Press.js']));
    assert.deepEqual(types[0], [2, 1]); // Position on builtin.layer.image is Point 3D.
    assert.equal(duration, seconds);
    const check = ([{ x, y, z }, phase], i) => {
      assert.equal(z, 0);
      assert.equal(phase, i * 5);
      ctx.clearRect(0, 0, 8, 5);
      ctx.drawImage(sheet, x, y);
      assert.deepEqual(ctx.getImageData(0, 0, 8, 5).data, frames[i].data);
    };
    time.forEach((entry, i) =>
      check(entry, Math.round(20 * Math.sin((Math.PI * i) / (60 * seconds)) ** 2))
    );
    drag.forEach((entry, i) => {
      const index = Math.max(0, Math.min(20, 21 - i));
      check(entry, index);
      const path = 'Recipes/' + String(index * 5).padStart(3, '0') + '.json';
      assert.deepEqual(parseRecipe(JSON.parse(strFromU8(files[path]))), recipes[index]);
    });
  }
});

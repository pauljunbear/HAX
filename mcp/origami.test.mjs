// Optional interoperability test against a separate copy of Meta's origami-oss.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { PRESS_PHASES, maskAt, origamiArchive, origamiKit, parseRecipe } from './engine.mjs';

const checkout = process.env.ORIGAMI_SOURCE;
if (!checkout)
  throw new Error('Set ORIGAMI_SOURCE to origami-oss at 0a88a5f19cb017eef2fa201233d37f77322b09ae.');
const file = join(checkout, 'xplat/diamond/jscore/jscore/jsi_origami_defines.cpp');
const source = readFileSync(file, 'utf8');
// Run only the reviewed upstream JS identifiers and classes. A changed file needs review.
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '61d4c74645feda5ebcdadb3a41096065e165652117658f3c6578e6713e7c79c8',
  'Unexpected Origami source revision'
);
const core = source.split('\n    _STRINGIFY(\n')[1].split('\n    );\n')[0];
const recipe = parseRecipe({ version: 1, layers: [] });
const endpoint = { recipe, png: new Uint8Array() };

function evaluate(script) {
  const harness = `
  function ImageFn(){}
  const ports = {};
  function _objc_portCommand(command,tag,value){
   if(command===PortCommand.GET)return ports[tag];
   if(command===PortCommand.SET){ports[tag]=value;return}
   if(command===PortCommand.IS_DIRTY)return true;
   throw new Error('Unexpected bridge operation');
  }
  const patch=(function(){${script}})();
  const problem=__de_verifyPatch(patch);
  if(problem)throw new Error(problem);
  const get=(t,play=true,progress=0)=>{
    const inputs=[t,patch.inputs[1].defaultValue,play,progress];
    patch.inputs.forEach((input,i)=>ports[input.tag]=inputs[i]);
    __de_eval(patch);
    return Object.fromEntries(patch.outputs.map(output=>[output.name,ports[output.tag]]));
  };
  JSON.stringify({
    inputs:patch.inputs.map(i=>[i.name,i.defaultValue]),
    outputs:patch.outputs.map(i=>i.name),
    samples:Array.from({length:241},(_,i)=>get(i/60)),
    manual:[-1,...Array.from({length:21},(_,i)=>i/20),2].map(t=>get(0,false,t))
  });
 `;
  return JSON.parse(runInNewContext(core + '\n' + harness, {}, { timeout: 1500 }));
}

test('the actual Origami verifier rejects a malformed patch', () => {
  assert.throws(() => evaluate('return {};'), /valid Patch object/);
});

const motion = { x: 0.25, y: -0.1, scale: 1.2, progress: 0.5 };
const mask = {
  strokes: [],
  inverted: false,
  color: { samples: [[212, 41, 35]], tolerance: 0.32, softness: 0.4 },
  motion,
};
const selected = parseRecipe({ version: 1, layers: [{ effectId: 'invert', mask }] });
const frames = PRESS_PHASES.map(phase => maskAt(selected, 0, { ...motion, progress: phase / 100 }));

function checkTile(sample, frame) {
  assert.deepEqual(sample, {
    Position: { x: 0 - (frame % 5) * 720, y: 0 - Math.floor(frame / 5) * 480, z: 0 },
    Phase: frame * 5,
  });
}

for (const duration of [1, 2, 3, 4]) {
  test('Origami evaluates the exported ' + duration + ' s cycle', () => {
    const file = unzipSync(origamiKit(endpoint, endpoint, duration));
    const { inputs, outputs, samples, manual } = evaluate(strFromU8(file['imHAX.js']));
    assert.deepEqual(inputs, [
      ['Time', 0],
      ['Duration', duration],
      ['Play', true],
      ['Progress', 0],
    ]);
    assert.deepEqual(outputs, ['Opacity']);
    manual.forEach(({ Opacity }, i) =>
      assert.equal(Opacity, Math.max(0, Math.min(1, (i - 1) / 20)))
    );
    samples.forEach(({ Opacity }, i) =>
      assert.ok(Math.abs(Opacity - Math.sin((Math.PI * i) / (duration * 60)) ** 2) < 1e-12)
    );
  });

  test('Origami plays and scrubs the ' + duration + ' s mask animation', () => {
    const file = unzipSync(origamiArchive(new Uint8Array(), frames, 720, 480, duration, 'mask'));
    const { inputs, outputs, samples, manual } = evaluate(strFromU8(file['Press.js']));
    assert.deepEqual(inputs, [
      ['Time', 0],
      ['Duration', duration],
      ['Play', true],
      ['Progress', 0],
    ]);
    assert.deepEqual(outputs, ['Position', 'Phase']);
    manual.forEach((sample, i) => checkTile(sample, Math.max(0, Math.min(20, i - 1))));
    samples.forEach((sample, i) =>
      checkTile(sample, Math.round(20 * Math.sin((Math.PI * i) / (duration * 60)) ** 2))
    );
  });
}

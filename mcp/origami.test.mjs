// Optional interoperability test against a separate copy of Meta's origami-oss.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { origamiKit, parseRecipe } from './engine.mjs';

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
    return ports[patch.outputs[0].tag];
  };
  JSON.stringify({
    inputs:patch.inputs.map(i=>[i.name,i.defaultValue]),
    outputs:patch.outputs.map(i=>i.name),
    samples:Array.from({length:241},(_,i)=>get(i/60)),
    manual:[-1,0.25,0.5,0.75,2].map(t=>get(0,false,t))
  });
 `;
  return JSON.parse(runInNewContext(core + '\n' + harness, {}, { timeout: 1500 }));
}

test('the actual Origami verifier rejects a malformed patch', () => {
  assert.throws(() => evaluate('return {};'), /valid Patch object/);
});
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
    assert.deepEqual(manual, [0, 0.25, 0.5, 0.75, 1]);
    samples.forEach((value, i) =>
      assert.ok(Math.abs(value - Math.sin((Math.PI * i) / (duration * 60)) ** 2) < 1e-12)
    );
  });
}

import { strFromU8, unzipSync } from 'fflate';
import { origamiKit } from '@/lib/export/origami';
import { loopPhase } from './transition';
import { initial } from './document';

class Input {
  constructor(
    readonly name: string,
    readonly type: string,
    public value: number | boolean
  ) {}
}
class Output {
  value = 0;
  constructor(
    readonly name: string,
    readonly type: string
  ) {}
}
class Patch {
  inputs: Input[] = [];
  outputs: Output[] = [];
  evaluate!: () => void;
}
const endpoint = { recipe: initial().recipe, png: new Uint8Array([1, 3, 5]) };

test.each([1, 2, 3, 4])(
  'the exported %is patch agrees with the Studio loop at every GIF frame',
  seconds => {
    const files = unzipSync(origamiKit(endpoint, endpoint, seconds));
    const script = strFromU8(files['imHAX.js']);
    const create = new Function('Patch', 'PatchInput', 'PatchOutput', 'types', script);
    const patch: Patch = create(Patch, Input, Output, { NUMBER: 'number', BOOLEAN: 'boolean' });
    expect(patch.inputs.map(p => p.name)).toEqual(['Time', 'Duration', 'Play', 'Progress']);
    expect(patch.outputs[0].name).toBe('Opacity');
    for (let frame = 0; frame <= seconds * 12; frame++) {
      patch.inputs[0].value = frame / 12;
      patch.evaluate();
      expect(patch.outputs[0].value).toBeCloseTo(loopPhase(frame, seconds * 12), 10);
    }
    patch.inputs[2].value = false;
    for (const amount of [-0.2, 0, 0.32, 1, 1.25]) {
      patch.inputs[3].value = amount;
      patch.evaluate();
      expect(patch.outputs[0].value).toBe(Math.min(1, Math.max(0, amount)));
    }
  }
);
test('invalid duration cannot become patch code', () => {
  for (const invalid of [NaN, Infinity, 0, 1.4, 5])
    expect(() => origamiKit(endpoint, endpoint, invalid)).toThrow();
});

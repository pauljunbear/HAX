import { strToU8, zipSync } from 'fflate';
import { stringifyRecipe, type Recipe } from '../recipe';

type Endpoint = { png: Uint8Array; recipe: Recipe };

// Keep user-provided names and settings out of executable JavaScript.
// The only variable in the patch source is a checked duration in seconds.
export function origamiKit(start: Endpoint, end: Endpoint, seconds: number) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 4)
    throw new Error('Choose a duration from 1 to 4 seconds.');
  const script = `var patch = new Patch();
patch.inputs = [
  new PatchInput("Time", types.NUMBER, 0),
  new PatchInput("Duration", types.NUMBER, ${seconds}),
  new PatchInput("Play", types.BOOLEAN, true),
  new PatchInput("Progress", types.NUMBER, 0)
];
patch.outputs = [new PatchOutput("Opacity", types.NUMBER)];
patch.evaluate = function() {
  var duration = Math.max(0.01, patch.inputs[1].value);
  var t = (patch.inputs[0].value % duration) / duration;
  var manual = Math.max(0, Math.min(1, patch.inputs[3].value));
  patch.outputs[0].value = patch.inputs[2].value ? (1 - Math.cos(2 * Math.PI * t)) / 2 : manual;
};
return patch;
`;
  const guide = `imHAX / Origami Studio

1. Open a new composition. Add Start.png and End.png as image layers.
2. Align both at the same position and size. Place End above Start.
3. Drop imHAX.js on the patch canvas. Alternatively, insert a JavaScript patch with Option-J and replace its script with this file.
4. Add a Time patch. Connect its Time output to Time on imHAX.
5. Connect Opacity from imHAX to the End image layer's Opacity input. Leave Start fully opaque.

The round trip takes ${seconds} seconds. At 0 seconds you see Start. At ${seconds / 2} seconds you see End. Change Duration to adjust the pace.
For an interactive wipe-free dissolve, turn off Play and connect a normalized gesture to Progress. Try 0, 0.5 and 1.

To change a look, open the same source photo in imHAX, then open Start.json or End.json. Re-export to replace the PNGs.
The kit contains rendered images with transparency composited on black and two editable effect recipes. It includes no source file or location metadata.
`;
  return zipSync(
    {
      'Start.png': start.png,
      'End.png': end.png,
      'Start.json': strToU8(stringifyRecipe(start.recipe)),
      'End.json': strToU8(stringifyRecipe(end.recipe)),
      'imHAX.js': strToU8(script),
      'README.txt': strToU8(guide),
    },
    { level: 0 }
  );
}

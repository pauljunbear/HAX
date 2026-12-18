import { strToU8, zipSync } from 'fflate';
import { PRESS_PHASES, PRESS_PREVIEW_EDGE } from '../press';
import { stringifyRecipe, type Recipe } from '../recipe';

// A 5 × 5 sheet holds all 21 phases without exceeding 4096 px on either axis.
const grid = Math.ceil(Math.sqrt(PRESS_PHASES.length));
export { grid as PRESS_GRID };
const steps = PRESS_PHASES.length - 1;
const wave = '(1 - Math.cos(t * 2 * Math.PI)) / 2';

async function atlas(frames: ImageData[], width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = grid * width;
  canvas.height = grid * height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Cannot draw the motion frames.');
    frames.forEach((frame, i) =>
      ctx.putImageData(frame, (i % grid) * width, Math.floor(i / grid) * height)
    );
    const png = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
    if (!png) throw new Error('Cannot encode the motion frames.');
    return png;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

type MotionKind = 'texture' | 'mask' | 'timeline';

function checkMotion(count: number, width: number, height: number, seconds: number) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 4)
    throw new Error('Choose a duration from 1 to 4 seconds.');
  if (count !== PRESS_PHASES.length) throw new Error('Export needs all 21 frames and settings.');
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= PRESS_PREVIEW_EDGE))
    throw new Error(`Use matching frames up to ${PRESS_PREVIEW_EDGE} pixels on the long edge.`);
}

export function origamiArchive(
  png: Uint8Array,
  recipes: Recipe[],
  width: number,
  height: number,
  seconds: number,
  kind: MotionKind = 'texture'
) {
  checkMotion(recipes.length, width, height, seconds);
  const script = `var patch = new Patch();
patch.inputs = [
  new PatchInput("Time", types.NUMBER, 0),
  new PatchInput("Duration", types.NUMBER, ${seconds}),
  new PatchInput("Play", types.BOOLEAN, true),
  new PatchInput("Progress", types.NUMBER, 0)
];
patch.outputs = [
  new PatchOutput("Position", types.POINT3D),
  new PatchOutput("Phase", types.NUMBER)
];
patch.evaluate = function() {
  var duration = Math.max(0.01, patch.inputs[1].value);
  var t = (patch.inputs[0].value % duration) / duration;
  var progress = Math.max(0, Math.min(1, patch.inputs[3].value));
  var frame = Math.round((patch.inputs[2].value ? ${wave} : progress) * ${steps});
  patch.outputs[0].value = {
    x: -(frame % ${grid}) * ${width},
    y: -Math.floor(frame / ${grid}) * ${height},
    z: 0
  };
  patch.outputs[1].value = frame * ${100 / steps};
};
return patch;
`;
  const guide = `imHAX / ${kind === 'timeline' ? 'Timeline' : kind === 'mask' ? 'Mask' : 'Texture'} motion in Origami Studio

1. Add a Group. Set Size to ${width} × ${height} points. Turn Clip Content on and Layout off.
2. Drop Press.png inside this Group as an Image File layer. Set its Anchor to top left (0, 0), Size to ${grid * width} × ${grid * height} points and Fill Style to Stretch. Keep Scale at 1.
3. Drop Press.js on the patch canvas, or press Option-J and paste the file into a JavaScript patch.
4. Add a Time patch. Connect its Time output to Time on Press.
5. Connect Position on Press to Position on the Image File layer. Scale the parent Group to fit your design.

The ${kind === 'timeline' ? 'timeline' : kind === 'mask' ? 'selection' : 'texture'} moves out and back in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}. Change Duration to adjust its speed. To scrub, turn Play off and connect a gesture scaled to 0–1 to Progress. The Phase output gives the visible ${kind === 'timeline' ? 'timeline position' : kind === 'mask' ? 'path position' : 'texture setting'}, from 0 to 100.

Press.png holds 21 rendered frames in reading order. The final four cells are empty. To edit a frame, open the same photo in imHAX and load its matching recipe. For example, Progress 0.5 shows Recipes/050.json. Export again after editing to replace the rendered frames. This kit contains images of your work. The original photo file stays out of the kit.
`;
  const files: Record<string, Uint8Array> = {
    'Press.png': png,
    'Press.js': strToU8(script),
    'README.txt': strToU8(guide),
  };
  recipes.forEach((recipe, i) => {
    const phase = String(PRESS_PHASES[i]).padStart(3, '0');
    files['Recipes/' + phase + '.json'] = strToU8(stringifyRecipe(recipe));
  });
  return zipSync(files, { level: 0 });
}

function player(png: string, width: number, height: number, seconds: number, kind: MotionKind) {
  return new Blob(
    [
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>imHAX / ${kind === 'timeline' ? 'Timeline' : kind === 'mask' ? 'Mask' : 'Texture'} motion</title>
<style>
:root{color-scheme:dark;accent-color:#ff6139;background:#101010;color:#f6f3ed;font:14px system-ui,sans-serif}
*{box-sizing:border-box}
:root{display:grid;min-height:100%;grid-template-columns:minmax(0,1fr)}
body{margin:auto;width:100%;grid-template-columns:minmax(0,1fr);max-width:1200px;padding:0 clamp(16px,4vw,40px);height:100vh;height:100dvh;min-height:250px;display:grid;grid-template-rows:72px minmax(0,1fr) 88px}
header,footer{display:flex;align-items:center;gap:18px}
header{justify-content:space-between}
strong{font:italic bold 26px Georgia,serif;letter-spacing:-1.4px}
span{font-size:13px;color:#c3c0bb}
main{display:grid;place-items:center;min-height:0;container-type:size}
canvas{display:block;width:min(100cqw,100cqh * ${width} / ${height});height:auto;max-width:100%;max-height:100%;touch-action:pan-y pinch-zoom;cursor:ew-resize}
button,input{cursor:pointer;margin:0;height:44px}
button{width:84px;border:1px solid #545250;border-radius:24px;background:transparent;color:inherit;font:inherit;font-weight:600}
button:hover{background:#252322}
:focus-visible{outline:2px solid #ff6139;outline-offset:4px}
input{min-width:0;flex:1}
output,small{font:13px ui-monospace,monospace;text-align:right}
output{width:4ch;color:#ff835f}
small{color:#c3c0bb;border-left:1px solid #454442;padding-left:18px}
@media(max-height:460px){body{grid-template-rows:44px minmax(0,1fr) 56px}}
@media(max-width:660px) and (min-height:461px){body{max-height:calc(100vw * ${height} / ${width} + 160px)}}
@media(max-width:420px){footer{gap:12px}small{display:none}}
</style>
</head>
<body>
<header><strong>imHAX</strong><span>Drag across the photo</span></header>
<main><canvas width="${width}" height="${height}" role="img" aria-label="${kind === 'timeline' ? 'Interactive timeline' : kind === 'mask' ? 'Interactive mask motion' : 'Interactive print texture'}"></canvas></main>
<footer>
  <button disabled>Play</button>
  <input type="range" min="0" max="100" step="${100 / steps}" value="0" aria-label="${kind === 'timeline' ? 'Timeline progress' : kind === 'mask' ? 'Mask progress' : 'Texture phase'}" disabled>
  <output aria-live="off">0%</output>
  <small>${seconds}s loop</small>
</footer>
<script>
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const { width, height } = canvas;
const button = document.querySelector('button');
const range = document.querySelector('input');
const readout = document.querySelector('output');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const sheet = new Image();
const duration = ${seconds * 1000};
let frame = -1, request = null, start = 0, t = 0;

function draw(progress) {
  const next = Math.round(progress * ${steps});
  if (next === frame) return;
  frame = next;
  const x = (frame % ${grid}) * width;
  const y = Math.floor(frame / ${grid}) * height;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(sheet, x, y, width, height, 0, 0, width, height);
  range.value = frame * ${100 / steps};
  readout.value = range.value + '%';
}
function tick(now) {
  t = ((now - start) % duration) / duration;
  draw(${wave});
  request = requestAnimationFrame(tick);
}
function pause() {
  cancelAnimationFrame(request);
  request = null;
  button.textContent = 'Play';
}
function toggle() {
  if (request !== null) return pause();
  start = performance.now() - t * duration;
  button.textContent = 'Pause';
  request = requestAnimationFrame(tick);
}
function seek(progress) {
  pause();
  draw(progress);
  t = Math.acos(1 - 2 * progress) / (2 * Math.PI);
}
function drag(event) {
  const box = canvas.getBoundingClientRect();
  seek(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
}
sheet.onload = () => {
  range.disabled = button.disabled = false;
  draw(0);
  button.onclick = toggle;
  range.oninput = () => seek(range.valueAsNumber / 100);
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag(event);
  };
  canvas.onpointermove = event => {
    if (canvas.hasPointerCapture(event.pointerId)) drag(event);
  };
  document.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'Space' && event.target !== button) {
      event.preventDefault();
      if (!event.repeat) toggle();
    }
    if (event.target !== range && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      range.focus();
      if (event.key === 'Home') seek(0);
      if (event.key === 'End') seek(1);
      if (event.key === 'ArrowLeft') seek(Math.max(frame - 1, 0) / ${steps});
      if (event.key === 'ArrowRight') seek(Math.min(frame + 1, ${steps}) / ${steps});
    }
  };
  motion.onchange = () => { if (motion.matches) pause(); };
  if (!motion.matches) toggle();
};
sheet.onerror = () => { document.querySelector('main').textContent = 'Could not open the motion frames.'; };
sheet.src = "`,
      png,
      `";
</script>
</body>
</html>`,
    ],
    { type: 'text/html' }
  );
}

export async function pressKit(
  format: 'html' | 'zip',
  frames: ImageData[],
  recipes: Recipe[],
  seconds: number,
  signal: AbortSignal,
  kind: MotionKind = 'texture'
): Promise<Blob> {
  signal.throwIfAborted();
  if (!frames.length || frames.length !== recipes.length)
    throw new Error('Export needs matching frames and settings.');
  const { width, height } = frames[0];
  checkMotion(frames.length, width, height, seconds);
  if (frames.some(frame => frame.width !== width || frame.height !== height))
    throw new Error('Use matching frame sizes.');
  const png = await atlas(frames, width, height);
  signal.throwIfAborted();
  if (format === 'zip') {
    const data = await png.arrayBuffer();
    signal.throwIfAborted();
    const archive = origamiArchive(new Uint8Array(data), recipes, width, height, seconds, kind);
    return new Blob([archive], { type: 'application/zip' });
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(png);
  });
  signal.throwIfAborted();
  return player(url, width, height, seconds, kind);
}

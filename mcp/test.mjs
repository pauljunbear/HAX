import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createCanvas, loadImage } from 'canvas';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  effectsConfig,
  LOOKS,
  MOODS,
  MAX_LAYERS,
  MAX_KEYFRAMES,
  MAX_MASK_POINTS,
  MAX_MASK_STROKES,
  PrefixRenderCache,
  parseRecipe,
  personalCollection,
  meterPhoto,
  renderStackInto,
} from './engine.mjs';
import { RECIPE_LIMIT } from './files.mjs';

const fixture = await mkdtemp(join(import.meta.dirname, '.smoke-'));
const root = join(fixture, 'workspace');
const server = join(import.meta.dirname, 'server.mjs');
const client = new Client({ name: 'imhax-check', version: '1.0.0' });
const recipe = { version: 1, layers: [{ effectId: 'invert' }] };
const sample = { source: 'in.png', recipe, output: 'processed.png' };
const image = createCanvas(32, 24);
const ctx = image.getContext('2d');
ctx.fillStyle = '#243870';
ctx.fillRect(0, 0, image.width, image.height);
const original = image.toBuffer();

before(async () => {
  await mkdir(root);
  await writeFile(join(root, sample.source), original);
  await writeFile(join(root, 'Båy 01.jpg'), image.toBuffer('image/jpeg'));
  await writeFile(join(fixture, 'outside.png'), original);
  await symlink('../outside.png', join(root, 'link.png'));
  await link(join(fixture, 'outside.png'), join(root, 'hardlink.png'));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [server, '--root', root],
      cwd: fixture,
    })
  );
});

after(async () => {
  await client.close();
  await rm(fixture, { recursive: true });
});

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, result.content[0]?.text);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

async function fails(name, args, reason) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, name);
  assert.match(result.content[0].text, reason);
}

test('starts only with an explicit absolute workspace', () => {
  const run = spawnSync(process.execPath, [server, '--root', '.'], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--root/);
  assert.equal(run.stdout, '');
});

test('real stdio discovery covers the application catalog and eligible filenames', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools
      .filter(tool => !tool.annotations.readOnlyHint)
      .map(tool => tool.name)
      .sort(),
    [
      'export_mask_motion',
      'export_origami',
      'export_timeline',
      'render_image',
      'render_sheet',
      'save_recipe',
    ]
  );
  assert.equal(
    tools.find(tool => tool.name === 'sample_color_mask').annotations.readOnlyHint,
    true
  );
  const { files, truncated } = await call('list_workspace');
  assert.equal(truncated, false);
  assert.deepEqual(files.map(file => file.name.normalize('NFC')).sort(), ['Båy 01.jpg', 'in.png']);
  const { effects, looks, moods } = await call('list_catalog');
  assert.deepEqual(effects.map(e => e.effectId).sort(), Object.keys(effectsConfig).sort());
  assert.equal(looks.length, LOOKS.length);
  assert.equal(moods.length, Object.keys(MOODS).length);
  for (const { effectId } of effects) {
    const detail = await call('describe_effect', { effectId });
    assert.deepEqual(detail.settings, effectsConfig[effectId].settings);
    const { recipe: normalized } = await call('validate_recipe', {
      recipe: { version: 1, layers: [{ effectId }] },
    });
    assert.equal(normalized.layers[0].effectId, effectId);
  }
  for (const { lookId } of looks) {
    const look = await call('get_look', { lookId });
    assert.ok(look.recipe.layers.length > 0);
  }
});

test('seeded remixes keep a hidden, locked layer, custom values and the final mix', async () => {
  const base = {
    version: 1,
    mix: 0.55,
    layers: [
      {
        effectId: 'duotone',
        settings: { color1: 0xabc123 },
        locked: true,
        visible: false,
        opacity: 0.4,
      },
    ],
  };
  const validated = await call('validate_recipe', { recipe: base });
  for (const moodId of Object.keys(MOODS)) {
    const args = { recipe: base, moodId, seed: 'same-roll', wildness: 1 };
    const first = await call('compose_recipe', args);
    assert.deepEqual(await call('compose_recipe', args), first);
    assert.equal(first.recipe.mix, base.mix);
    assert.deepEqual(
      first.recipe.layers.filter(l => l.locked),
      validated.recipe.layers
    );
  }
});

test('texture suggestions analyze the visible grade and pass straight into a contact sheet', async () => {
  const args = { source: sample.source };
  const before = await call('list_workspace');
  const ungraded = await call('suggest_textures', args);
  assert.deepEqual(Object.keys(ungraded).sort(), ['entries', 'seed', 'suggestion']);
  assert.equal(ungraded.seed, 'PRESS');
  assert.match(ungraded.suggestion, /Engraving/);
  assert.equal(ungraded.entries[0].name, 'Engraving');
  assert.deepEqual(ungraded.entries.map(e => e.name).sort(), [
    'Contour',
    'Engraving',
    'Halftone',
    'Mezzotint',
    'Ripple',
    'Weave',
  ]);
  for (const { recipe } of ungraded.entries) {
    assert.equal(recipe.layers.length, 1);
    const [print] = recipe.layers;
    assert.equal(print.effectId, 'pressScreen');
    assert.equal(print.settings.keepColor, 1);
    assert.equal(print.settings.phase, 50);
  }
  const base = parseRecipe({ version: 1, layers: [{ effectId: 'invert', locked: true }] });
  const negative = await call('suggest_textures', { ...args, recipe: base });
  assert.equal(negative.entries[0].name, 'Ripple');
  const mixed = { ...base, mix: 0.5 };
  const custom = { ...args, recipe: mixed, seed: 'proof', phase: 60, keepColor: false };
  const reroll = await call('suggest_textures', custom);
  assert.deepEqual(await call('suggest_textures', custom), reroll);
  assert.equal(reroll.seed, 'proof');
  assert.equal(reroll.entries[0].name, 'Weave');
  for (const { recipe } of reroll.entries) {
    assert.deepEqual(recipe.layers.slice(0, -1), mixed.layers);
    assert.equal(recipe.mix, mixed.mix);
    assert.equal(recipe.layers.at(-1).settings.keepColor, 0);
    assert.equal(recipe.layers.at(-1).settings.phase, 60);
  }
  await fails('suggest_textures', { ...args, recipe: { ...base, mix: 0 } }, /mix/i);
  await fails(
    'suggest_textures',
    { ...args, recipe: { ...base, layers: Array(MAX_LAYERS).fill(base.layers[0]) } },
    /remove a layer/i
  );
  await fails('suggest_textures', { ...args, phase: 101 }, /invalid|big/i);
  await fails('suggest_textures', { ...args, output: 'untouched.png' }, /unrecognized|invalid/i);
  await fails('suggest_textures', { source: 'link.png' }, /existing/);
  assert.deepEqual(await call('list_workspace'), before);
  assert.deepEqual(await readFile(join(root, args.source)), original);
  const sheet = await call('render_sheet', {
    ...args,
    output: 'prints.png',
    entries: ungraded.entries,
  });
  assert.deepEqual(sheet.labels, ['Original', ...ungraded.entries.map(entry => entry.name)]);
});

test('edits are grouped, reversible by keeping the input, and stop on locked edits', async () => {
  const { recipe: locked } = await call('edit_recipe', {
    recipe,
    operations: [
      { op: 'append', layer: { effectId: 'contrast' } },
      { op: 'update', index: 1, opacity: 0.65, settings: { value: 32 } },
      { op: 'move', index: 1, to: 0 },
      { op: 'lock', index: 0, locked: true },
    ],
  });
  assert.equal(locked.layers[0].settings.value, 32);
  assert.equal(locked.layers[0].opacity, 0.65);
  await call('save_recipe', { recipe: locked, output: 'edit.json' });
  await fails(
    'edit_recipe',
    {
      recipe: 'edit.json',
      operations: [
        { op: 'remove', index: 1 },
        { op: 'update', index: 0, visible: false },
      ],
    },
    /unlock/i
  );
  assert.deepEqual((await call('validate_recipe', { recipe: 'edit.json' })).recipe, locked);
  const { recipe: edited } = await call('edit_recipe', {
    recipe: locked,
    operations: [
      { op: 'lock', index: 0, locked: false },
      { op: 'remove', index: 0 },
    ],
  });
  assert.deepEqual(edited.layers, [locked.layers[1]]);
  assert.equal((await call('edit_recipe', { recipe: edited, mix: 0 })).recipe.mix, 0);
});

const stroke = { mode: 'paint', radius: 0.2, softness: 0, opacity: 1, points: [[0.5, 0.5]] };
const mask = { inverted: false, strokes: [stroke] };
const fullMask = {
  inverted: false,
  strokes: Array(MAX_MASK_STROKES).fill({
    ...stroke,
    points: Array(MAX_MASK_POINTS / MAX_MASK_STROKES).fill([0.12345, 0.98765]),
  }),
};

test('brush masks follow layer locks through editing, saving and remixing', async () => {
  const update = { op: 'update', index: 0, mask };
  const { recipe: masked } = await call('edit_recipe', {
    recipe,
    operations: [
      update,
      { op: 'update', index: 0, opacity: 0.5 },
      { op: 'lock', index: 0, locked: true },
    ],
  });
  assert.deepEqual(masked.layers[0].mask, mask);
  const output = 'locked-mask.json';
  await call('save_recipe', { recipe: masked, output });
  const remix = await call('compose_recipe', { recipe: output, moodId: 'neon', seed: 'brush' });
  assert.deepEqual(
    remix.recipe.layers.filter(l => l.locked),
    masked.layers
  );
  const clear = { ...update, mask: null };
  for (const edit of [clear, update]) {
    await fails('edit_recipe', { recipe: output, operations: [edit] }, /unlock/i);
  }
  const { recipe: cleared } = await call('edit_recipe', {
    recipe: output,
    operations: [{ op: 'lock', index: 0, locked: false }, clear],
  });
  assert.equal(Object.hasOwn(cleared.layers[0], 'mask'), false);
  assert.equal(cleared.layers[0].opacity, 0.5);
  assert.deepEqual((await call('validate_recipe', { recipe: output })).recipe, masked);
});

test('brush updates and appends enforce a single recipe budget, including on disk', async () => {
  const base = {
    version: 1,
    layers: [{ effectId: 'invert', mask: fullMask }, { effectId: 'contrast' }],
  };
  const output = 'full-mask.json';
  await call('save_recipe', { recipe: base, output });
  assert.ok((await stat(join(root, output))).size <= RECIPE_LIMIT);
  const { recipe: loaded } = await call('validate_recipe', { recipe: output });
  assert.deepEqual(loaded.layers[0].mask, fullMask);
  for (const edit of [
    { op: 'update', index: 1, mask },
    { op: 'append', layer: { effectId: 'invert', mask } },
  ]) {
    await fails(
      'edit_recipe',
      { recipe: output, operations: [edit, { op: 'remove', index: 0 }] },
      /strokes/i
    );
  }
  const swapped = await call('edit_recipe', {
    recipe: output,
    operations: [
      { op: 'update', index: 0, mask: null },
      { op: 'update', index: 1, mask },
    ],
  });
  assert.deepEqual(swapped.recipe.layers[1].mask, mask);
  const invalid = { ...mask, strokes: [{ ...stroke, points: [[1.1, 0]] }] };
  await fails(
    'edit_recipe',
    { recipe, operations: [{ op: 'update', index: 0, mask: invalid }] },
    /invalid|big/i
  );
  const bad = { version: 1, layers: [{ effectId: 'invert', mask: invalid }] };
  await writeFile(join(root, 'broken-mask.json'), JSON.stringify(bad));
  await fails('validate_recipe', { recipe: 'broken-mask.json' }, /valid/i);
});

test('a full brush mask survives six inline texture variations and an editable Origami kit', async () => {
  const source = sample.source;
  const doc = { version: 1, layers: [{ effectId: 'invert', mask: fullMask }] };
  const { entries } = await call('suggest_textures', { source, recipe: doc });
  assert.equal(entries.length, 6);
  for (const { recipe } of entries) assert.deepEqual(recipe.layers[0].mask, fullMask);
  const sheet = await call('render_sheet', { source, entries, output: 'masked-sheet.png' });
  assert.deepEqual(sheet.labels, ['Original', ...entries.map(entry => entry.name)]);
  const end = entries[0].recipe;
  const { output } = await call('export_origami', { source, end, output: 'masked.zip' });
  const { unzipSync, strFromU8 } = await import('fflate');
  const file = unzipSync(await readFile(join(root, output)))['End.json'];
  assert.ok(file.byteLength <= RECIPE_LIMIT);
  assert.deepEqual(parseRecipe(JSON.parse(strFromU8(file))), end);
});

test('the brush applies the effect only inside a painted area in inspection and the saved PNG', async () => {
  const painted = { version: 1, layers: [{ effectId: 'invert', mask }] };
  const output = 'painted.json';
  await call('save_recipe', { recipe: painted, output });
  const read = async (recipe, x) =>
    (await call('inspect_pixel', { source: sample.source, recipe, x, y: 0.5 })).result;
  assert.equal(await read(output, 0.5), '#DBC78F');
  assert.equal(await read(output, 0), '#243870');
  const inverted = { ...mask, inverted: true };
  const { recipe: outside } = await call('edit_recipe', {
    recipe: output,
    operations: [{ op: 'update', index: 0, mask: inverted }],
  });
  assert.equal(await read(outside, 0.5), '#243870');
  assert.equal(await read(outside, 0), '#DBC78F');
  const rendered = await call('render_image', { ...sample, output: 'painted.png', recipe: output });
  const decoded = await loadImage(await readFile(join(root, rendered.output)));
  const c = createCanvas(32, 24).getContext('2d');
  c.drawImage(decoded, 0, 0);
  assert.deepEqual([...c.getImageData(16, 12, 1, 1).data], [219, 199, 143, 255]);
  assert.deepEqual([...c.getImageData(0, 12, 1, 1).data], [36, 56, 112, 255]);
});

async function stripedPhoto(source) {
  const photo = createCanvas(32, 24);
  const c = photo.getContext('2d');
  c.drawImage(image, 0, 0);
  c.fillStyle = '#ffffff';
  c.fillRect(8, 0, 8, 24);
  c.clearRect(0, 0, 1, 1);
  const bytes = photo.toBuffer();
  await writeFile(join(root, source), bytes);
  return bytes;
}

const travel = { x: -0.5, y: 0, scale: 1, progress: 0.5 };
const eraseAcross = {
  ...stroke,
  mode: 'erase',
  edge: 1,
  points: [
    [0.2, 0.5],
    [0.8, 0.5],
  ],
  radius: 0.4,
};
const movingMask = {
  inverted: false,
  strokes: [eraseAcross],
  color: { samples: [[36, 56, 112]], tolerance: 0, softness: 0 },
  motion: travel,
};

test('samples the input to a layer, preserving motion, strokes, order and master mix', async () => {
  const source = 'sample-strip.png';
  const bytes = await stripedPhoto(source);
  const before = await call('list_workspace');
  const target = { ...movingMask, inverted: true, color: undefined };
  const doc = {
    version: 1,
    layers: [
      { effectId: 'invert' },
      { effectId: 'invert', visible: false },
      { effectId: 'grayscale', mask: target },
      { effectId: 'invert' },
    ],
    mix: 0.25,
  };
  const args = { source, recipe: doc, index: 2, x: 1, y: 1 };
  const pick = params => call('sample_color_mask', { ...args, ...params });
  const first = await pick({});
  assert.deepEqual([first.x, first.y, first.width, first.height], [31, 23, 32, 24]);
  assert.deepEqual(first.sample, [219, 199, 143]);
  assert.deepEqual(
    first.recipe,
    parseRecipe({
      ...doc,
      layers: doc.layers.map((layer, i) =>
        i === 2
          ? {
              ...layer,
              mask: {
                ...target,
                color: { samples: [first.sample], tolerance: 0.32, softness: 0.4 },
              },
            }
          : layer
      ),
    })
  );
  const more = await pick({
    recipe: first.recipe,
    x: 0.33,
    append: true,
    tolerance: 0,
    softness: 0.75,
  });
  assert.deepEqual(more.sample, [0, 0, 0]);
  assert.deepEqual(more.recipe.layers[2].mask.color, {
    samples: [first.sample, more.sample],
    tolerance: 0,
    softness: 0.75,
  });
  const repeat = await pick({ recipe: more.recipe, append: true });
  assert.deepEqual(repeat.recipe, more.recipe);
  const replace = await pick({ recipe: more.recipe });
  assert.deepEqual(replace.recipe.layers[2].mask.color, {
    samples: [first.sample],
    tolerance: 0,
    softness: 0.75,
  });
  const fresh = await pick({ recipe, index: 0 });
  assert.deepEqual(fresh.recipe.layers[0].mask, {
    inverted: false,
    strokes: [],
    color: { samples: [[36, 56, 112]], tolerance: 0.32, softness: 0.4 },
  });
  const blank = await pick({
    recipe: { version: 1, layers: [{ effectId: 'invert', mask: { strokes: [], inverted: true } }] },
    index: 0,
  });
  assert.deepEqual(blank.recipe.layers[0].mask, fresh.recipe.layers[0].mask);
  await fails('sample_color_mask', { ...args, recipe, index: 0, x: 0, y: 0 }, /visible pixel/);
  await fails(
    'sample_color_mask',
    { ...args, index: 0, recipe: { version: 1, layers: [{ effectId: 'invert', locked: true }] } },
    /unlock/i
  );
  const full = {
    ...movingMask,
    color: { ...movingMask.color, samples: Array.from({ length: 8 }, (_, i) => [i, i, i]) },
  };
  await fails(
    'sample_color_mask',
    {
      ...args,
      index: 0,
      append: true,
      recipe: { version: 1, layers: [{ effectId: 'invert', mask: full }] },
    },
    /8 color/
  );
  await fails('sample_color_mask', { ...args, y: -0.1 }, /invalid|small/i);
  await fails('sample_color_mask', { ...args, index: 6 }, /layer at this index/);
  await fails(
    'sample_color_mask',
    { ...args, output: 'should-not-write.png' },
    /invalid|unrecognized/i
  );
  assert.deepEqual(await call('list_workspace'), before);
  assert.deepEqual(await readFile(join(root, source)), bytes);
});

test('an edge-guided erasure stops at the stripe and a saved color selection moves to the requested point', async () => {
  const source = 'guided-strip.png';
  await stripedPhoto(source);
  const { recipe: selected } = await call('sample_color_mask', {
    source,
    recipe,
    index: 0,
    x: 0.2,
    y: 0.5,
    tolerance: 0,
    softness: 0,
  });
  const { recipe: moving } = await call('edit_recipe', {
    recipe: selected,
    operations: [
      {
        op: 'update',
        index: 0,
        mask: { ...selected.layers[0].mask, strokes: [eraseAcross], motion: travel },
      },
    ],
  });
  const output = 'guided.json';
  await call('save_recipe', { recipe: moving, output });
  const validated = await call('validate_recipe', { recipe: output });
  assert.deepEqual(validated.recipe.layers[0].mask, movingMask);
  const render = await call('render_image', { source, recipe: output, output: 'guided.png' });
  const photo = await loadImage(await readFile(join(root, render.output)));
  const c = createCanvas(32, 24).getContext('2d');
  c.drawImage(photo, 0, 0);
  // At y=12 the guided eraser removed only the left band. Motion moves
  // the right band [16,32) left by eight pixels at the half-way stop.
  for (const [x, hex] of [
    [4, '#243870'],
    [12, '#000000'],
    [20, '#DBC78F'],
    [27, '#243870'],
  ]) {
    const { result } = await call('inspect_pixel', { source, recipe: output, x: x / 32, y: 0.5 });
    assert.equal(result, hex);
    assert.equal(
      '#' +
        Buffer.from(c.getImageData(x, 12, 1, 1).data.slice(0, 3))
          .toString('hex')
          .toUpperCase(),
      hex
    );
  }
  for (const invalid of [
    { ...movingMask, motion: { ...travel, x: 1.1 } },
    { ...movingMask, motion: { ...travel, scale: 0 } },
    { ...movingMask, strokes: [{ ...eraseAcross, edge: 1.5 }] },
    { ...movingMask, color: { ...movingMask.color, samples: [[1, 2, 3.1]] } },
    { ...movingMask, color: { ...movingMask.color, bogus: true } },
  ])
    await fails(
      'edit_recipe',
      { recipe, operations: [{ op: 'update', index: 0, mask: invalid }] },
      /invalid|big|small|unrecognized/i
    );
});

test('Origami mask animation exports all 21 positions with matching editable settings and pixels', async () => {
  const source = 'travel-strip.png';
  const bytes = await stripedPhoto(source);
  const doc = { version: 1, layers: [{ effectId: 'invert', mask: movingMask }] };
  const args = { source, recipe: doc, output: 'motion.zip', index: 0, seconds: 4 };
  const result = await call('export_mask_motion', args);
  assert.deepEqual([result.width, result.height, result.frames, result.seconds], [32, 24, 21, 4]);
  const { unzipSync, strFromU8 } = await import('fflate');
  const archive = await readFile(join(root, args.output));
  const files = unzipSync(archive);
  const atlas = await loadImage(Buffer.from(files['Press.png']));
  assert.deepEqual([atlas.width, atlas.height], [160, 120]);
  const ctx = createCanvas(160, 120).getContext('2d');
  ctx.drawImage(atlas, 0, 0);
  assert.match(strFromU8(files['Press.js']), /Duration", types.NUMBER, 4/);
  assert.match(strFromU8(files['README.txt']), /Mask motion/);
  assert.equal(Object.keys(files).filter(name => name.endsWith('.json')).length, 21);
  for (let i = 0; i <= 20; i++) {
    const phase = String(i * 5).padStart(3, '0');
    const frame = JSON.parse(strFromU8(files['Recipes/' + phase + '.json']));
    assert.deepEqual(frame.layers[0].mask, {
      ...movingMask,
      motion: { ...travel, progress: i / 20 },
    });
    const row = ctx.getImageData((i % 5) * 32, Math.floor(i / 5) * 24 + 12, 32, 1).data;
    for (let x = 0; x < 32; x++) {
      const moved = x + (16 * i) / 20;
      if (Math.min(Math.abs(moved - 16), Math.abs(moved - 32)) < 1) continue;
      const value = x >= 8 && x < 16 ? 255 : 36;
      assert.equal(
        row[x * 4],
        moved >= 16 && moved < 32 ? 255 - value : value,
        'phase ' + phase + ', x ' + x
      );
    }
  }
  await fails('export_mask_motion', args, /taken/);
  await fails('export_mask_motion', { ...args, recipe }, /motion/);
  await fails('export_mask_motion', { ...args, output: 'wrong.png' }, /zip/);
  await fails('export_mask_motion', { ...args, recipe: { ...doc, mix: 0 } }, /mix/i);
  const exportWith = mask => ({
    ...args,
    recipe: { version: 1, layers: [{ effectId: 'invert', mask }] },
  });
  await fails(
    'export_mask_motion',
    exportWith({ ...movingMask, motion: { x: 0, y: 0, scale: 1, progress: 1 } }),
    /position|scale/i
  );
  await fails(
    'export_mask_motion',
    exportWith({ inverted: false, strokes: [], motion: travel }),
    /select|paint/i
  );
  await fails('export_mask_motion', { ...args, maxEdge: 721 }, /invalid|big/i);
  assert.deepEqual(await readFile(join(root, source)), bytes);
  assert.deepEqual(await readFile(join(root, args.output)), archive);
});

test('a motion edit changes only the path and respects locks', async () => {
  const doc = { version: 1, layers: [{ effectId: 'invert', mask: movingMask }] };
  const change = { op: 'motion', index: 0, motion: { x: 1, y: -1, scale: 3, progress: 1 } };
  const { recipe: changed } = await call('edit_recipe', { recipe: doc, operations: [change] });
  assert.deepEqual(changed.layers[0].mask, { ...movingMask, motion: change.motion });
  const { recipe: stopped } = await call('edit_recipe', {
    recipe: changed,
    operations: [{ ...change, motion: null }],
  });
  assert.deepEqual(stopped.layers[0].mask, {
    inverted: false,
    strokes: movingMask.strokes,
    color: movingMask.color,
  });
  await fails(
    'edit_recipe',
    { recipe: doc, operations: [{ op: 'lock', index: 0, locked: true }, change] },
    /unlock/i
  );
  await fails('edit_recipe', { recipe, operations: [change] }, /mask/i);
});

test('resized sampling, still export and the middle layer of a mask animation share a raster', async () => {
  const source = 'scaled-strip.png';
  await stripedPhoto(source);
  const maxEdge = 13;
  const select = await call('sample_color_mask', {
    source,
    recipe,
    index: 0,
    x: 2.5 / 13,
    y: 0.5,
    tolerance: 0,
    softness: 0,
    maxEdge,
  });
  const selected = await call('render_image', {
    source,
    recipe: select.recipe,
    output: 'scaled-color.png',
    maxEdge,
  });
  const selectedPng = await loadImage(await readFile(join(root, selected.output)));
  const ctx = createCanvas(13, 10).getContext('2d');
  ctx.drawImage(selectedPng, 0, 0);
  assert.deepEqual(
    [...ctx.getImageData(select.x, select.y, 1, 1).data],
    [...select.sample.map(v => 255 - v), 255]
  );

  const mask = {
    ...movingMask,
    inverted: true,
    motion: { x: 0.25, y: -0.125, scale: 0.85, progress: 0 },
    color: { ...movingMask.color, samples: [[219, 199, 143]], tolerance: 0.2 },
  };
  const doc = {
    version: 1,
    mix: 0.67,
    layers: [
      { effectId: 'invert' },
      { effectId: 'invert', mask, opacity: 0.64, blend: 'screen', tone: 'highlights' },
      { effectId: 'brightness', settings: { value: -15 } },
    ],
  };
  const result = await call('export_mask_motion', {
    source,
    recipe: doc,
    index: 1,
    maxEdge,
    output: 'scaled-motion.zip',
  });
  const { unzipSync, strFromU8 } = await import('fflate');
  const files = unzipSync(await readFile(join(root, result.output)));
  const atlas = await loadImage(Buffer.from(files['Press.png']));
  const sheet = createCanvas(atlas.width, atlas.height).getContext('2d');
  sheet.drawImage(atlas, 0, 0);
  for (const i of [0, 10, 20]) {
    const phase = String(i * 5).padStart(3, '0');
    const recipe = JSON.parse(strFromU8(files['Recipes/' + phase + '.json']));
    assert.equal(recipe.layers[1].mask.motion.progress, i / 20);
    const still = await call('render_image', {
      source,
      recipe,
      output: 'scaled-' + phase + '.png',
      maxEdge,
    });
    ctx.clearRect(0, 0, 13, 10);
    ctx.drawImage(await loadImage(await readFile(join(root, still.output))), 0, 0);
    assert.deepEqual(
      sheet.getImageData((i % 5) * 13, Math.floor(i / 5) * 10, 13, 10).data,
      ctx.getImageData(0, 0, 13, 10).data
    );
  }
});

test('invalid IDs, unknown fields, invalid values and oversized recipes are rejected', async () => {
  for (const layer of [
    { effectId: 'constructor' },
    { effectId: 'invert', settings: { missing: 1 } },
    { effectId: 'unifiedFilm', settings: { preset: 1.5 } },
    { effectId: 'contrast', settings: { value: 101 } },
    { effectId: 'invert', opacity: -1 },
    { effectId: 'invert', privatePath: 'invalid' },
  ]) {
    await fails(
      'validate_recipe',
      { recipe: { version: 1, layers: [layer] } },
      /unknown|invalid|integer|between/i
    );
  }
  await fails(
    'validate_recipe',
    { recipe: { version: 1, layers: Array(MAX_LAYERS + 1).fill(recipe.layers[0]) } },
    /invalid/i
  );
  await fails('describe_effect', { effectId: '__proto__' }, /unknown/i);
  await fails('compose_recipe', { moodId: 'toString' }, /invalid/i);
});

test('a saved recipe renders exact source and transformed pixels in one PNG', async () => {
  const proof = {
    ...recipe,
    mix: 0.25,
    layers: [...recipe.layers, { effectId: 'invert', visible: false }],
  };
  await call('save_recipe', { recipe: proof, output: 'proof.json' });
  const result = await call('render_image', { ...sample, recipe: 'proof.json', compare: true });
  assert.deepEqual(result.applied, ['invert']);
  assert.deepEqual([result.width, result.height], [64, 24]);
  const bytes = await readFile(join(root, result.output));
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  const decoded = await loadImage(bytes);
  const context = createCanvas(64, 24).getContext('2d');
  context.drawImage(decoded, 0, 0);
  assert.deepEqual([...context.getImageData(1, 1, 1, 1).data], [36, 56, 112, 255]);
  assert.deepEqual([...context.getImageData(33, 1, 1, 1).data], [82, 92, 120, 255]);
  assert.deepEqual(await readFile(join(root, sample.source)), original);
  const resized = await call('render_image', {
    source: 'Båy 01.jpg',
    output: 'small.png',
    maxEdge: 16,
    recipe: (await call('get_look', { lookId: LOOKS[0].id })).recipe,
  });
  assert.deepEqual([resized.width, resized.height], [16, 12]);
});

test('a contact sheet preserves the original beside a custom recipe and a named look', async () => {
  const args = {
    source: sample.source,
    output: 'contact.png',
    entries: [{ name: 'Negative', recipe }, { lookId: LOOKS[0].id }],
  };
  const result = await call('render_sheet', args);
  assert.deepEqual(result.labels, ['Original', 'Negative', LOOKS[0].name]);
  const decoded = await loadImage(await readFile(join(root, args.output)));
  const ctx = createCanvas(decoded.width, decoded.height).getContext('2d');
  ctx.drawImage(decoded, 0, 0);
  assert.deepEqual([...ctx.getImageData(decoded.width / 4, 24, 1, 1).data], [36, 56, 112, 255]);
  assert.deepEqual(
    [...ctx.getImageData((decoded.width * 3) / 4, 24, 1, 1).data],
    [219, 199, 143, 255]
  );
  await fails('render_sheet', { ...args, entries: Array(13).fill(args.entries[0]) }, /invalid/i);
});

test('an active render can be cancelled and its worker slot reused', async () => {
  const abort = new AbortController();
  const target = 'cancelled.png';
  const busy = {
    ...sample,
    output: target,
    recipe: { version: 1, layers: Array(MAX_LAYERS).fill({ effectId: 'unifiedFilm' }) },
  };
  const result = client.callTool({ name: 'render_image', arguments: busy }, undefined, {
    signal: abort.signal,
  });
  await fails('render_image', { ...sample, output: 'competing.png' }, /in progress/);
  abort.abort('cancel the test render');
  await assert.rejects(result, /cancel/i);
  const retry = { ...sample, output: 'after-cancellation.png' };
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await client.callTool({ name: 'render_image', arguments: retry });
    if (!response.isError) break;
    assert.match(response.content[0].text, /in progress/);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await access(join(root, retry.output));
  await assert.rejects(access(join(root, target)), { code: 'ENOENT' });
});

test('rejects paths, links and malformed images without touching inputs', async () => {
  for (const name of [
    '../outside.png',
    join(fixture, 'outside.png'),
    'https://bad.example/file.png',
    'subdir/file.png',
    '.hidden.png',
  ]) {
    await fails('render_image', { ...sample, source: name }, /plain filename/);
  }
  for (const source of ['hardlink.png', 'link.png', 'missing.png']) {
    await fails('render_image', { ...sample, source }, /existing/);
  }
  await writeFile(join(root, 'wrong.png'), '<svg/>');
  await fails('render_image', { ...sample, source: 'wrong.png' }, /valid JPEG or PNG/);
  await fails('render_image', { ...sample, output: 'link.png' }, /taken/);
  await fails('render_image', { ...sample, output: sample.source }, /taken/);
  await fails('save_recipe', { recipe, output: '../escape.json' }, /plain filename/);
  assert.deepEqual(await readFile(join(fixture, 'outside.png')), original);
  assert.deepEqual(await readFile(join(root, sample.source)), original);
  await assert.rejects(access(join(fixture, 'escape.json')), { code: 'ENOENT' });
});

test('a name cannot be claimed twice, even with concurrent requests', async () => {
  const output = 'same.json';
  const attempts = await Promise.all(
    [recipe, { ...recipe, mix: 0 }].map(candidate =>
      client.callTool({ name: 'save_recipe', arguments: { output, recipe: candidate } })
    )
  );
  assert.equal(attempts.filter(attempt => attempt.isError).length, 1);
  assert.equal((await stat(join(root, output))).mode & 0o077, 0);
});

if (process.env.IMHAX_TEST_EFFECTS === '1') {
  test('all default effects match Studio CPU output over stdio', async t => {
    const output = createCanvas(48, 32);
    const context = output.getContext('2d');
    const source = context.createImageData(48, 32);
    source.data.set(
      source.data.map((_, i) => (i % 4 === 3 ? 255 : ((i * 13) ^ ((i >> 4) * 17)) % 256))
    );
    context.putImageData(source, 0, 0);
    const bytes = output.toBuffer();
    await writeFile(join(root, 'gradient.png'), bytes);
    const digest = data => createHash('sha256').update(data).digest('hex');
    const { effects } = await call('list_catalog');
    assert.ok(effects.length > 0);
    let changed = 0;
    for (const { effectId } of effects) {
      const normalized = parseRecipe({ version: 1, layers: [{ effectId }] });
      const pixels = context.createImageData(48, 32);
      pixels.data.set(source.data);
      assert.equal(
        await renderStackInto(pixels, normalized.layers, new PrefixRenderCache()),
        1,
        effectId
      );
      context.putImageData(pixels, 0, 0);
      const expected = digest(output.toBuffer());
      const result = await call('render_image', {
        recipe: normalized,
        source: 'gradient.png',
        output: effectId + '.png',
      });
      assert.equal(result.sha256, expected, effectId);
      assert.equal(digest(await readFile(join(root, result.output))), expected, effectId);
      if (expected !== digest(bytes)) changed++;
    }
    t.diagnostic(
      effects.length +
        ' matched. ' +
        changed +
        ' defaults changed this fixture. Source SHA-256 ' +
        digest(bytes)
    );
  });
}

test('changing the folder path after startup cannot redirect a save', async () => {
  const originalFolder = join(fixture, 'original');
  await rename(root, originalFolder);
  await symlink(fixture, root);
  try {
    await call('save_recipe', { recipe, output: 'pinned.json' });
    await access(join(originalFolder, 'pinned.json'));
    await assert.rejects(access(join(fixture, 'pinned.json')), { code: 'ENOENT' });
  } finally {
    await rm(root);
    await rename(originalFolder, root);
  }
});

test('Origami kit contains aligned PNGs, editable versions and a timed patch', async () => {
  const { unzipSync, strFromU8 } = await import('fflate');
  const args = { source: sample.source, end: recipe, seconds: 3, output: 'pair.zip' };
  const { width, height } = await call('export_origami', args);
  assert.deepEqual([width, height], [32, 24]);
  const files = unzipSync(await readFile(join(root, args.output)));
  assert.deepEqual(JSON.parse(strFromU8(files['End.json'])), parseRecipe(recipe));
  assert.deepEqual(JSON.parse(strFromU8(files['Start.json'])).layers, []);
  assert.match(strFromU8(files['imHAX.js']), /Duration", types.NUMBER, 3/);
  assert.match(strFromU8(files['README.txt']), /End above Start/);
  for (const [file, first] of [
    ['Start.png', 0x24],
    ['End.png', 255 - 0x24],
  ]) {
    const result = await loadImage(Buffer.from(files[file]));
    const c = createCanvas(width, height).getContext('2d');
    c.drawImage(result, 0, 0);
    assert.equal(c.getImageData(0, 0, 1, 1).data[0], first);
  }
  await fails('export_origami', args, /taken/);
  await fails('export_origami', { ...args, seconds: 0 }, /invalid|small/i);
  await fails('export_origami', { ...args, output: 'wrong.png' }, /zip/);
});

test('the read-only inspector traces visible steps and the master mix through the corner pixel', async () => {
  const args = {
    source: 'in.png',
    recipe: {
      version: 1,
      mix: 0,
      layers: [{ effectId: 'invert' }, { effectId: 'invert', visible: false }],
    },
    x: 1,
    y: 1,
  };
  const { x, y, original, layers, result } = await call('inspect_pixel', args);
  assert.deepEqual([x, y], [31, 23]);
  assert.equal(original, '#243870');
  assert.deepEqual(
    layers.map(l => l.color),
    ['#DBC78F', '#DBC78F']
  );
  assert.equal(result, original);
  await fails('inspect_pixel', { ...args, y: 2 }, /invalid|big/i);
});
test('layer blend and tonal range survive the whole path from a named look to a sampled pixel', async () => {
  const { recipe: base } = await call('get_look', { lookId: 'mix-shadow-ink' });
  assert.equal(base.layers[1].tone, 'shadows');
  assert.equal(base.layers[1].blend, 'screen');
  const read = async doc =>
    (await call('inspect_pixel', { source: 'in.png', x: 0.5, y: 0.5, recipe: doc })).result;
  const change = async (blend, tone) =>
    (await call('edit_recipe', { recipe, operations: [{ op: 'update', index: 0, blend, tone }] }))
      .recipe;
  assert.equal(await read(await change('multiply', 'highlights')), '#243870');
  const next = await change('screen', 'shadows');
  assert.notEqual(await read(next), await read(recipe));
  const normalized = await change('normal', 'all');
  assert.equal(normalized.layers[0].tone, undefined);
  assert.equal(normalized.layers[0].blend, undefined);
});

const light = {
  setting: 'value',
  keys: [
    { at: 0, value: -40 },
    { at: 1, value: 40 },
  ],
};

test('effect keys survive editing a still, moving a layer, saving and reopening', async () => {
  const animation = { at: 0.375, tracks: [light] };
  const { recipe: doc } = await call('edit_recipe', {
    recipe,
    operations: [
      { op: 'append', layer: { effectId: 'brightness', animation } },
      { op: 'move', index: 1, to: 0 },
    ],
  });
  assert.equal(doc.layers[0].settings.value, -10);
  const update = { op: 'update', index: 0, settings: { value: 25 } };
  const { recipe: changed } = await call('edit_recipe', { recipe: doc, operations: [update] });
  assert.deepEqual(changed.layers[0].animation.tracks[0].keys, [
    light.keys[0],
    { at: 0.375, value: 25 },
    light.keys[1],
  ]);
  const output = 'keyed.json';
  await call('save_recipe', { recipe: changed, output });
  const scrub = at => call('timeline_frame', { recipe: output, at });
  assert.equal((await scrub(1)).recipe.layers[0].settings.value, 40);
  assert.equal((await scrub(0)).recipe.layers[0].settings.value, -40);
  assert.deepEqual((await scrub(0.375)).recipe, changed);
  const patch = animation =>
    call('edit_recipe', {
      recipe: output,
      operations: [{ op: 'update', index: 0, animation }],
    });
  const { recipe: still } = await patch(null);
  assert.equal(still.layers[0].settings.value, 25);
  assert.equal(still.layers[0].animation, undefined);
  const { recipe: stepped } = await patch({ at: 0.75, tracks: [{ ...light, easing: 'hold' }] });
  assert.equal(stepped.layers[0].settings.value, -40);
  await fails(
    'edit_recipe',
    {
      recipe: output,
      operations: [
        { op: 'lock', index: 0, locked: true },
        { op: 'update', index: 0, animation: null },
      ],
    },
    /unlock/i
  );
  await fails(
    'edit_recipe',
    { recipe: output, operations: [{ ...update, settings: { value: 101 } }] },
    /value|range|between/i
  );
  assert.deepEqual((await call('validate_recipe', { recipe: output })).recipe, changed);
});

test('keyed edits reject invalid controls, ambiguous timing and oversized batches', async () => {
  const base = { version: 1, layers: [] };
  const append = tracks => ({
    op: 'append',
    layer: { effectId: 'brightness', animation: { at: 0, tracks } },
  });
  for (const tracks of [
    [{ ...light, setting: 'bogus' }],
    [light, light],
    [{ ...light, keys: [...light.keys].reverse() }],
    [{ ...light, keys: [light.keys[0], light.keys[0]] }],
  ]) {
    await fails(
      'edit_recipe',
      { recipe: base, operations: [append(tracks)] },
      /setting|time order/i
    );
  }
  const dense = append([
    light,
    {
      setting: '$opacity',
      keys: Array.from({ length: MAX_KEYFRAMES }, (_, i) => ({
        at: i / (MAX_KEYFRAMES - 1),
        value: 0.123456789012345,
      })),
    },
  ]);
  await fails(
    'edit_recipe',
    { recipe: base, operations: Array(MAX_LAYERS).fill(dense) },
    /timeline is full/i
  );
  await fails(
    'export_timeline',
    {
      source: sample.source,
      output: 'static.zip',
      recipe: { ...base, layers: [append([{ ...light, keys: light.keys.slice(0, 1) }]).layer] },
    },
    /key values/i
  );
  await assert.rejects(access(join(root, 'static.zip')), { code: 'ENOENT' });
});

async function verifiedTimeline(args) {
  const { unzipSync, strFromU8 } = await import('fflate');
  const result = await call('export_timeline', args);
  assert.equal(result.frames, 21);
  const files = unzipSync(await readFile(join(root, args.output)));
  assert.match(strFromU8(files['README.txt']), /Timeline motion/);
  const atlas = await loadImage(Buffer.from(files['Press.png']));
  const ctx = createCanvas(atlas.width, atlas.height).getContext('2d');
  ctx.drawImage(atlas, 0, 0);
  const frames = [];
  for (let i = 0; i <= 20; i++) {
    const at = i / 20;
    const recipe = JSON.parse(
      strFromU8(files['Recipes/' + String(i * 5).padStart(3, '0') + '.json'])
    );
    const { recipe: step } = await call('timeline_frame', { recipe: args.recipe, at });
    assert.deepEqual(recipe, step);
    const frame = image.getContext('2d').getImageData(0, 0, 32, 24);
    await renderStackInto(frame, step.layers, new PrefixRenderCache());
    const pixels = ctx.getImageData((i % 5) * 32, Math.floor(i / 5) * 24, 32, 24).data;
    assert.deepEqual(pixels, frame.data);
    frames.push({ at, recipe, pixels });
  }
  return frames;
}

test('numeric keys render identical still and timeline pixels with and without a moving mask', async () => {
  const fade = {
    setting: '$opacity',
    easing: 'smooth',
    keys: [
      { at: 0, value: 0 },
      { at: 1, value: 1 },
    ],
  };
  for (const masked of [false, true]) {
    const name = masked ? 'masked-light' : 'light';
    const recipe = {
      version: 1,
      layers: [
        {
          effectId: 'brightness',
          animation: { at: 0, tracks: [light, fade] },
          ...(masked ? { mask: { ...mask, motion: travel } } : {}),
        },
      ],
    };
    const frames = await verifiedTimeline({ source: sample.source, recipe, output: name + '.zip' });
    for (const [i, { recipe: step, at }] of frames.entries()) {
      assert.equal(step.layers[0].settings.value, i * 4 - 40);
      if (masked) assert.equal(step.layers[0].mask.motion.progress, at);
    }
    assert.notDeepEqual(frames[0].pixels, frames[15].pixels);
    const still = await call('render_image', {
      source: sample.source,
      recipe: frames[15].recipe,
      output: name + '.png',
    });
    const photo = createCanvas(32, 24).getContext('2d');
    photo.drawImage(await loadImage(await readFile(join(root, still.output))), 0, 0);
    assert.deepEqual(frames[15].pixels, photo.getImageData(0, 0, 32, 24).data);
  }
});

test('a staggered two-mask timeline exports exactly the same frames as scrubbing', async () => {
  const track = (start, end, x) => ({ ...movingMask, motion: { ...travel, start, end, x } });
  const recipe = {
    version: 1,
    layers: [
      { effectId: 'invert', mask: track(0, 0.6, -0.3) },
      { effectId: 'grayscale', mask: track(0.35, 1, 0.35) },
    ],
  };
  const args = { source: 'in.png', recipe, output: 'sequence.zip', seconds: 3 };
  for (const { recipe: step, at } of await verifiedTimeline(args)) {
    assert.equal(step.layers[0].mask.motion.progress, Math.min(1, at / 0.6));
    assert.equal(step.layers[1].mask.motion.progress, Math.max(0, (at - 0.35) / 0.65));
  }
  await fails('export_timeline', args, /taken/);
  await fails('export_timeline', { ...args, recipe: { ...recipe, mix: 0 } }, /moving path/);
  await fails('select_subject', { source: 'in.png', recipe, index: 2, label: 'sky' }, /No layer/);
  await fails(
    'select_subject',
    {
      source: 'in.png',
      recipe: { version: 1, layers: [{ effectId: 'invert', locked: true }] },
      index: 0,
      label: 'sky',
    },
    /Unlock/
  );
});

test('stopping a subject search before a missing Python executable starts keeps the server alive', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict';
    import { selectSubject } from '${new URL('../scripts/local-subject.mjs', import.meta.url).href}';
    const job = new AbortController();
    const find = signal => selectSubject({label:'sky', width:1, height:1}, Buffer.alloc(4), signal);
    const response = find(job.signal);
    job.abort();
    await assert.rejects(response, /needs Python/);
    await assert.rejects(find(), /needs Python/);
  `,
    ],
    {
      timeout: 5000,
      detached: true,
      encoding: 'utf8',
      env: { ...process.env, IMHAX_PYTHON: '/no-such-imhax-python' },
    }
  );
  assert.equal(child.status, 0, child.signal ?? child.stderr);
});

test('Print Room recipes support finishing, gradients and tonal restrictions', async () => {
  const { prints, finishes } = await call('print_recipe');
  assert.equal(prints.length, 13);
  assert.equal(finishes.length, 5);
  for (const { id } of prints) {
    const { recipe } = await call('print_recipe', { printId: id });
    assert.deepEqual((await call('validate_recipe', { recipe })).recipe, recipe);
  }
  const mask = {
    strokes: [],
    inverted: false,
    luma: { low: 0.21, high: 0.78, feather: 0.1 },
    gradient: { kind: 'band', x: 0.2, y: 0.3, radius: 0.3, angle: -28, feather: 0.7 },
  };
  const { recipe } = await call('print_recipe', {
    printId: 'flame',
    first: 5,
    second: 70,
    recipe: { version: 1, layers: [{ effectId: 'invert', mask, locked: true }] },
    finish: { effectId: 'linocut', blend: 'multiply', opacity: 0.45 },
  });
  assert.equal(recipe.layers.length, 4);
  assert.equal(recipe.layers[0].locked, true);
  assert.deepEqual(recipe.layers[0].mask, mask);
  assert.equal(recipe.layers[3].blend, 'multiply');
  await fails('print_recipe', { printId: 'unknown' }, /unknown print/i);
  await fails('print_recipe', { printId: 'violet', first: 101 }, /invalid/i);
  await fails(
    'validate_recipe',
    {
      recipe: {
        version: 1,
        layers: [
          { effectId: 'invert', mask: { ...mask, luma: { low: 0.8, high: 0.7, feather: 0 } } },
        ],
      },
    },
    /low tone/i
  );
});

test('all starter stocks open as editable film layers from the catalog', async () => {
  const { stocks } = await call('list_catalog');
  assert.equal(stocks.length, 12);
  for (const { lookId, name, description } of stocks) {
    const result = await call('get_look', { lookId });
    assert.equal(result.name, name);
    assert.equal(result.blurb, description);
    assert.ok(result.recipe.layers.some(layer => layer.effectId === 'unifiedFilm'));
    await call('validate_recipe', { recipe: result.recipe });
  }
});

test('develop_shoot meters the original and passes personal prints through to sheets and image exports', async () => {
  const sources = ['in.png', 'Båy 01.jpg'];
  const profile = 'taste.json';
  const rows = [
    { stock: 'film-iris', wins: 2, losses: 0, ties: 1 },
    { stock: 'film-linen', wins: 0, losses: 2, ties: 1 },
  ];
  const taste = { format: 'imhax-taste-1', samples: [{ rows }] };
  await writeFile(join(root, profile), JSON.stringify(taste));
  const result = await call('develop_shoot', { sources, profile });
  assert.deepEqual(result.picks, [
    { id: 'film-iris', name: 'Iris', wins: 2, losses: 0, ties: 1, finish: 'Metered' },
  ]);
  assert.deepEqual(
    result.photos.map(p => p.source),
    sources
  );
  const { reading, entries } = result.photos[0];
  assert.ok(reading.mid < 80);
  const entry = entries[0];
  const iris = await call('get_look', { lookId: 'film-iris' });
  assert.deepEqual(entry.recipe.layers.slice(0, -1), iris.recipe.layers);
  assert.equal(entry.recipe.layers.at(-1).effectId, 'darkroom');
  assert.ok(entry.recipe.layers.at(-1).settings.push > 0);
  await call('render_sheet', { source: sources[0], output: 'taste-sheet.png', entries });
  const print = await call('render_image', {
    source: sources[0],
    output: 'taste-print.png',
    recipe: entry.recipe,
  });
  const rerun = await call('develop_shoot', { sources: [sources[0]], recipe: entry.recipe });
  assert.deepEqual(rerun.photos[0].entries[0].recipe, entry.recipe);
  const replay = await call('render_image', {
    source: sources[0],
    output: 'taste-replay.png',
    recipe: rerun.photos[0].entries[0].recipe,
  });
  assert.equal(print.sha256, replay.sha256);
  assert.deepEqual(await readFile(join(root, sample.source)), original);
  await fails('develop_shoot', { sources, recipe, profile }, /either/);
  await fails('develop_shoot', { sources: [sources[0], sources[0]] }, /only once/);
  await fails('develop_shoot', { sources, profile: '../taste.json' }, /name|invalid|path|file/i);
  await writeFile(
    join(root, 'invalid-profile.json'),
    JSON.stringify({ ...taste, photos: sources })
  );
  await fails('develop_shoot', { sources, profile: 'invalid-profile.json' }, /taste|profile/i);
  const tied = rows.map(row => ({ ...row, wins: 0, losses: 0 }));
  await writeFile(join(root, 'tie.json'), JSON.stringify({ ...taste, samples: [{ rows: tied }] }));
  await fails('develop_shoot', { sources, profile: 'tie.json' }, /more wins/);
});

test('develop_shoot applies a portable print profile to a metered print without touching the base', async () => {
  const printProfile = 'print-profile.json';
  const sources = [sample.source];
  const data = { format: 'imhax-print-profile-1', scores: [3, -3, -2, 0] };
  await writeFile(join(root, printProfile), JSON.stringify(data));
  const base = (await call('get_look', { lookId: 'film-iris' })).recipe;
  const ordinary = await call('develop_shoot', { sources, recipe: base });
  const fitted = await call('develop_shoot', { sources, printProfile, recipe: base });
  assert.equal(fitted.finish, 'My print');
  const recipe = fitted.photos[0].entries[0].recipe;
  assert.deepEqual(recipe.layers.slice(0, -1), base.layers);
  const settings = recipe.layers.at(-1).settings;
  assert.equal(settings.precision, 1);
  assert.equal(
    settings.push,
    ordinary.photos[0].entries[0].recipe.layers.at(-1).settings.push - 0.5
  );
  assert(settings.paper > 0 && settings.crossover < 0);
  await fails('develop_shoot', { sources, printProfile, finish: 'Ember' }, /profile or a finish/);
  await writeFile(join(root, printProfile), JSON.stringify({ ...data, scores: [4, 0, 0, 0] }));
  await fails('develop_shoot', { sources, printProfile }, /profile/);
});

test('develop_shoot returns three Studio collection recipes per frame, with or without My print', async () => {
  const scan = createCanvas(2400, 20);
  const ink = scan.getContext('2d');
  ink.fillStyle = '#ddd';
  ink.fillRect(0, 0, scan.width, scan.height);
  ink.fillStyle = '#222';
  for (let i = 0; i < scan.width; i += 2) ink.fillRect(i, 0, 1, scan.height);
  const sources = [sample.source, 'collection.png'];
  await writeFile(join(root, sources[1]), scan.toBuffer());
  const printProfile = 'collection-profile.json';
  const profile = { format: 'imhax-print-profile-1', scores: [2, -2, 1, 3] };
  await writeFile(join(root, printProfile), JSON.stringify(profile));

  for (const personal of [false, true]) {
    const result = await call('develop_shoot', {
      sources,
      collection: true,
      ...(personal && { printProfile }),
    });
    assert.deepEqual(result.picks, []);
    assert.equal(result.finish, personal ? 'My print' : 'Metered');
    assert.deepEqual(
      result.photos.map(p => p.source),
      sources
    );
    assert.deepEqual(
      result.photos[1].reading,
      meterPhoto(ink.getImageData(0, 0, scan.width, scan.height))
    );
    for (const { reading, entries } of result.photos) {
      const stocks = personalCollection(reading, personal ? profile : undefined);
      assert.equal(entries.length, 3);
      assert.deepEqual(
        entries.map(e => e.recipe),
        stocks.map(s => s.recipe)
      );
      assert.deepEqual(
        entries.map(e => e.name),
        stocks.map((s, i) => i + 1 + ' / ' + s.name + ' / ' + result.finish)
      );
    }
    if (personal) {
      const { source, entries } = result.photos[0];
      await call('render_sheet', { source, entries, output: 'collection-sheet.png' });
      await call('render_image', {
        source,
        recipe: entries[2].recipe,
        output: 'collection-print.png',
      });
    }
  }
  for (const conflict of [
    { recipe },
    { profile: 'absent.json' },
    { finish: 'Metered' },
    { limit: 3 },
  ]) {
    await fails('develop_shoot', { sources, collection: true, ...conflict }, /collection/i);
  }
  await fails(
    'develop_shoot',
    { sources, collection: true, printProfile: '../private.json' },
    /name|invalid|path|file/i
  );
});

test('a personal paper treatment survives default development and is replaced only by an explicit finish', async () => {
  const sources = [sample.source];
  const { recipe: base } = await call('get_look', { lookId: 'film-iris' });
  const rows = [-60, 48].map((paper, i) => ({
    stock: {
      id: 'saved-' + i,
      name: 'Iris',
      description: 'My stock / Version ' + (i + 1),
      recipe: { ...base, layers: [...base.layers, { effectId: 'darkroom', settings: { paper } }] },
    },
    wins: 2,
    losses: 0,
    ties: 0,
  }));
  rows.push({ stock: 'film-iris', wins: 0, losses: 4, ties: 0 });
  const profile = 'paper.json';
  await writeFile(
    join(root, profile),
    JSON.stringify({ format: 'imhax-taste-1', samples: [{ rows }] })
  );
  const saved = await call('develop_shoot', { sources, profile });
  assert.deepEqual(
    saved.picks.map(s => s.id),
    ['saved-0', 'saved-1']
  );
  assert.deepEqual(
    saved.picks.map(s => s.name),
    ['My stock / Version 1 / Iris', 'My stock / Version 2 / Iris']
  );
  assert.deepEqual(
    saved.photos[0].entries.map(e => e.recipe.layers.at(-1).settings.paper),
    [-60, 48]
  );
  const fixed = await call('develop_shoot', { sources, profile, finish: 'Ember' });
  assert.deepEqual(
    fixed.photos[0].entries.map(e => e.recipe.layers.at(-1).settings.paper),
    [46, 46]
  );
});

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
  MAX_MASK_POINTS,
  MAX_MASK_STROKES,
  PrefixRenderCache,
  parseRecipe,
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
    ['export_origami', 'render_image', 'render_sheet', 'save_recipe']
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

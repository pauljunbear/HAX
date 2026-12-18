import { selectSubject, closeSubjectModel } from '../scripts/local-subject.mjs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  PRINT_FINISHES,
  PRINT_EDGE,
  parsePrintProfile,
  personalCollection,
  myPrint,
  parseTaste,
  recommendStocks,
  finishSettings,
  setPrint,
  PRINT_EFFECTS,
  PRINT_CATALOG,
  printRecipe,
  BLENDS,
  TONES,
  MOODS,
  MAX_LAYERS,
  addSample,
  hasSelection,
  hasTimelineMotion,
  timelineAt,
  DEFAULT_TOLERANCE,
  DEFAULT_SOFTNESS,
  PRESS_PREVIEW_EDGE,
  EFFECT_META,
  LOOKS,
  STARTER_STOCKS,
  compose,
  effectsConfig,
  getEffectCategory,
  getLook,
  hiddenLegacyEffects,
  lookToStackLayers,
  parseRecipe,
  randSeed,
  stringifyRecipe,
} from './engine.mjs';
import {
  readLocal,
  checkFile,
  enterWorkspace,
  writeNew,
  listWorkspace,
  IMAGE_EXTENSIONS,
  RECIPE_LIMIT,
} from './files.mjs';
import {
  amount,
  editRecipe,
  edits,
  filename,
  id,
  inline,
  index,
  readRecipe,
  recipeInput,
} from './recipes.mjs';

try {
  await enterWorkspace(process.argv.slice(2));
} catch (error) {
  console.error(error.code ? 'The imHAX workspace must exist and be accessible.' : error.message);
  process.exit(1);
}

const server = new McpServer({ name: 'imhax', version: '1.0.0' });
const MAX_SHEET_ENTRIES = 12;

function tool(name, description, fields, run, writes = false) {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.strictObject(fields),
      annotations: { readOnlyHint: !writes, destructiveHint: false, openWorldHint: false },
    },
    async (args, extra) => {
      try {
        const data = await run(args, extra);
        return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message.slice(0, 320) }] };
      }
    }
  );
}

tool(
  'list_workspace',
  'List up to 100 candidate image and recipe filenames in the dedicated workspace. File contents stay local.',
  {},
  listWorkspace
);

tool(
  'list_catalog',
  'List effect IDs, starter film stocks, named looks and moods. Legacy effects are hidden in Studio.',
  {},
  () => ({
    stocks: STARTER_STOCKS.map(({ id: lookId, name, description }) => ({
      lookId,
      name,
      description,
    })),
    prints: PRINT_CATALOG.map(({ id, name, controls }) => ({ id, name, controls })),
    blends: BLENDS,
    tones: TONES,
    effects: Object.entries(effectsConfig).map(([effectId, { label, category }]) => ({
      effectId,
      label,
      category: getEffectCategory(effectId) ?? category,
      legacy: hiddenLegacyEffects.has(effectId),
    })),
    looks: LOOKS.map(({ id: lookId, name, tags }) => ({ lookId, name, tags })),
    moods: Object.entries(MOODS).map(([moodId, { name }]) => ({ moodId, name })),
  })
);

tool(
  'describe_effect',
  'Read settings, ranges, defaults, preset names and automatic remix constraints.',
  { effectId: id },
  ({ effectId }) => {
    if (!Object.hasOwn(effectsConfig, effectId)) throw new Error('Unknown effect ID.');
    const meta = EFFECT_META[effectId];
    return {
      effectId,
      ...effectsConfig[effectId],
      legacy: hiddenLegacyEffects.has(effectId),
      slot: meta?.slot ?? null,
      excludes: meta?.excl ?? [],
    };
  }
);

function namedLook({ lookId }) {
  const stock = STARTER_STOCKS.find(item => item.id === lookId);
  if (stock) return { name: stock.name, blurb: stock.description, recipe: stock.recipe };
  const look = getLook(lookId);
  if (!look) throw new Error('Unknown look ID.');
  return {
    name: look.name,
    blurb: look.blurb,
    recipe: parseRecipe({ version: 1, layers: lookToStackLayers(look) }),
  };
}

tool(
  'get_look',
  'Turn a curated look or starter film stock into an editable Studio recipe.',
  { lookId: id },
  namedLook
);

tool(
  'compose_recipe',
  'Generate a seeded remix. Keep locked layers and overall mix from the optional recipe. Replace unlocked layers.',
  {
    moodId: z.enum(Object.keys(MOODS)),
    seed: id.optional(),
    wildness: amount.optional(),
    recipe: recipeInput.optional(),
  },
  async ({ moodId, seed = randSeed(), wildness = 0.5, recipe }) => {
    const base = recipe ? await readRecipe(recipe) : null;
    const locked = base?.layers.filter(layer => layer.locked) ?? [];
    const { layers } = compose(seed, moodId, locked, wildness);
    return { seed, moodId, wildness, recipe: parseRecipe({ version: 1, layers, mix: base?.mix }) };
  }
);

tool(
  'validate_recipe',
  'Load or validate a Studio recipe and fill missing settings with defaults.',
  { recipe: recipeInput },
  async ({ recipe }) => ({ recipe: await readRecipe(recipe) })
);

tool(
  'edit_recipe',
  'Edit a copy. Indices start at 0 and follow each edit. Unlock before changing a locked layer. Update mask to replace a selection or use motion for just its path. Update animation to replace effect tracks. Changing a keyed setting records its value at the current position. Set mask or animation to null to remove it.',
  { recipe: recipeInput, operations: edits.optional(), mix: amount.optional() },
  editRecipe
);

tool(
  'save_recipe',
  'Write a new Studio .json recipe without the source image. Existing files are protected.',
  { recipe: inline, output: filename },
  async ({ recipe, output }) => {
    const normalized = parseRecipe(recipe);
    await writeNew(output, '.json', stringifyRecipe(normalized) + '\n');
    return { output, layers: normalized.layers.length, mix: normalized.mix };
  },
  true
);

const disconnected = new AbortController();
process.stdin.once('end', () => {
  disconnected.abort();
  closeSubjectModel();
});
let rendering = false;
async function render({ source, output, ...job }, { signal }) {
  checkFile(source, IMAGE_EXTENSIONS);
  const extension = job.transition || job.timeline || job.maskMotion ? '.zip' : '.png';
  const readOnly = job.meter || job.point || job.press || job.pick || job.subjectFrame;
  if (!readOnly) checkFile(output, [extension]);
  if (rendering) throw new Error('A render is in progress. Retry after it finishes.');
  signal.throwIfAborted();
  const worker = new Worker(new URL('./render.mjs', import.meta.url), {
    workerData: { source, ...job },
    stdout: true,
  });
  rendering = true;
  try {
    const deadline = AbortSignal.any([signal, disconnected.signal, AbortSignal.timeout(45_000)]);
    const [{ bytes, error, ...details }] = await once(worker, 'message', { signal: deadline });
    if (error) throw new Error(error);
    deadline.throwIfAborted();
    if (readOnly) return details;
    await writeNew(output, extension, bytes);
    return {
      output,
      ...details,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    if (error.name === 'AbortError')
      throw new Error('Render cancelled or timed out. Try a smaller maxEdge.');
    throw error;
  } finally {
    await worker.terminate();
    rendering = false;
  }
}

const imageEdge = z.int().min(1).max(8192).optional();
const duration = z.int().min(1).max(4).optional();

tool(
  'select_subject',
  'Find a subject with local SAM 3, or select relative depth with Depth Anything V2 Small using the exact label Depth near, Depth middle or Depth far. Replaces only the selected layer’s subject shape, keeping strokes, colors, inversion and motion. Returns an editable recipe. Requires locally installed model weights.',
  {
    source: filename,
    recipe: recipeInput,
    index,
    label: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe('A concise subject such as face, building, sky or car.'),
  },
  async ({ source, recipe, index, label }, extra) => {
    const doc = await readRecipe(recipe);
    const layer = doc.layers[index];
    if (!layer) throw new Error('No layer at this index.');
    if (layer.locked) throw new Error('Unlock this layer before changing it.');
    const { width, height, rgba } = await render(
      { source, maxEdge: 1008, subjectFrame: true },
      extra
    );
    const subject = await selectSubject(
      { width, height, label },
      rgba,
      AbortSignal.any([extra.signal, disconnected.signal])
    );
    if (subject.empty)
      throw new Error('No matching subject in this photo. Try another description.');
    const mask = {
      inverted: false,
      strokes: [],
      ...layer.mask,
      subject: { ...subject, feather: layer.mask?.subject?.feather },
    };
    return editRecipe({ recipe: doc, operations: [{ op: 'update', index, mask }] });
  }
);

tool(
  'timeline_frame',
  'Scrub visible effect settings, layer opacity and moving masks together from 0 to 1. Returns an editable recipe for that position without writing files.',
  { recipe: recipeInput, at: amount },
  async ({ recipe, at }) => ({ recipe: timelineAt(await readRecipe(recipe), at) })
);

tool(
  'export_timeline',
  'Render visible effect keyframes and moving masks into one 21-frame Origami ZIP with editable recipes. A mask is optional.',
  {
    source: filename,
    recipe: recipeInput,
    output: filename,
    seconds: duration,
    maxEdge: z.int().min(1).max(PRESS_PREVIEW_EDGE).optional(),
  },
  async ({ recipe, source, output, seconds = 2, maxEdge = PRESS_PREVIEW_EDGE }, extra) => {
    const doc = await readRecipe(recipe);
    if (!hasTimelineMotion(doc))
      throw new Error(
        'Set a moving path or distinct key values on a visible layer and raise Mix above zero.'
      );
    return render({ recipe: doc, source, output, maxEdge, timeline: { seconds } }, extra);
  },
  true
);

tool(
  'sample_color_mask',
  'Sample the photo after earlier visible layers, before the selected layer and overall mix. Pick a zero-based layer index and normalized x, y from the left and top. Returns an RGB sample and an editable recipe for render_image. Preserves strokes, motion and inversion. Writes no files.',
  {
    source: filename,
    recipe: recipeInput,
    index,
    x: amount,
    y: amount,
    tolerance: amount
      .optional()
      .describe(
        'Width of the selected color range. Defaults to the previous tolerance or ' +
          DEFAULT_TOLERANCE +
          '.'
      ),
    softness: amount
      .optional()
      .describe('Color falloff. Defaults to the previous softness or ' + DEFAULT_SOFTNESS + '.'),
    append: z.boolean().optional().describe('Add to the color samples instead of replacing them.'),
    maxEdge: imageEdge.describe('Longest side for sampling. Defaults to 1440 pixels.'),
  },
  async (
    { source, recipe, index, x, y, tolerance, softness, append = false, maxEdge = 1440 },
    extra
  ) => {
    const doc = await readRecipe(recipe);
    const layer = doc.layers[index];
    if (!layer) throw new Error('No layer at this index.');
    if (layer.locked) throw new Error('Unlock this layer before changing it.');
    const pick = await render(
      {
        source,
        maxEdge,
        recipe: { ...doc, layers: doc.layers.slice(0, index), mix: 1 },
        pick: { x, y },
      },
      extra
    );
    const mask = addSample(layer.mask ?? { inverted: false, strokes: [] }, pick.sample, !append, {
      tolerance,
      softness,
    });
    const result = await editRecipe({
      recipe: doc,
      operations: [{ op: 'update', index, mask }],
    });
    return { ...pick, ...result };
  }
);

tool(
  'export_mask_motion',
  'Export an animated layer mask to a new Origami ZIP. Use a zero-based layer index. Set mask.motion on this layer first. Includes a PNG atlas, JavaScript patch, wiring guide and one editable recipe for each of 21 frames.',
  {
    source: filename,
    output: filename,
    recipe: recipeInput,
    index,
    seconds: duration,
    maxEdge: z
      .int()
      .min(1)
      .max(PRESS_PREVIEW_EDGE)
      .optional()
      .describe('Maximum long edge per frame. Defaults to ' + PRESS_PREVIEW_EDGE + ' pixels.'),
  },
  async ({ source, output, recipe, index, seconds = 2, maxEdge = PRESS_PREVIEW_EDGE }, extra) => {
    const doc = await readRecipe(recipe);
    const layer = doc.layers[index];
    if (!layer?.mask?.motion) throw new Error('Choose a layer with mask motion.');
    if (!hasSelection(layer.mask)) throw new Error('Select a color or paint a mask first.');
    const { x, y, scale } = layer.mask.motion;
    if (!x && !y && scale === 1) throw new Error('Change the mask end position or scale first.');
    if (!layer.visible || !layer.opacity || !doc.mix)
      throw new Error(
        'Show this layer and raise Opacity and Mix above zero before exporting motion.'
      );
    return render({ source, output, recipe: doc, maskMotion: { index, seconds }, maxEdge }, extra);
  },
  true
);

tool(
  'render_image',
  'Apply a recipe to a local PNG or JPEG, saving a new PNG. Set compare for original on the left. No image bytes are returned.',
  {
    source: filename,
    recipe: recipeInput,
    output: filename,
    maxEdge: imageEdge.describe(
      'Longest side per panel in pixels. Never enlarges. Maximum 8 MP per panel.'
    ),
    compare: z.boolean().optional(),
  },
  async ({ recipe, ...args }, extra) =>
    render({ ...args, recipe: await readRecipe(recipe) }, extra),
  true
);

tool(
  'print_recipe',
  'Build a still print as ordinary editable layers. Omit printId to list all treatments. Controls first and second run from 0 to 100 and default to 50. A supplied recipe is preserved below the new layers. Use the returned name and recipe with render_sheet.',
  {
    printId: id.optional(),
    first: z.int().min(0).max(100).optional(),
    second: z.int().min(0).max(100).optional(),
    recipe: recipeInput.optional(),
    finish: z
      .strictObject({ effectId: z.enum(PRINT_EFFECTS), blend: z.enum(BLENDS), opacity: amount })
      .optional(),
  },
  async ({ printId, recipe, ...settings }) => {
    if (!printId)
      return {
        prints: PRINT_CATALOG.map(({ id, name, description, controls }) => ({
          id,
          name,
          description,
          controls,
        })),
        finishes: PRINT_EFFECTS,
      };
    const print = PRINT_CATALOG.find(item => item.id === printId);
    if (!print) throw new Error('Unknown print.');
    return {
      name: print.name,
      recipe: printRecipe(print.id, settings, recipe ? await readRecipe(recipe) : undefined),
    };
  }
);

tool(
  'suggest_textures',
  'Read a local photo with its optional grade and rank six editable print textures. Each preserves existing layers, locks and mix. Pass the returned entries directly to render_sheet. No files are written.',
  {
    source: filename,
    recipe: recipeInput.optional(),
    seed: id.optional().describe('Seed for texture settings. Defaults to PRESS.'),
    keepColor: z.boolean().optional().describe('Preserve hue. Defaults to true.'),
    phase: z
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe('Position in the print motion. Defaults to 50.'),
  },
  async ({ source, recipe, seed = 'PRESS', keepColor = true, phase = 50 }, extra) => {
    const base = recipe ? await readRecipe(recipe) : parseRecipe({ version: 1, layers: [] });
    if (!base.mix) throw new Error('Raise Mix above zero to see a texture.');
    if (base.layers.length >= MAX_LAYERS)
      throw new Error('Remove a layer to make room for a texture.');
    return render(
      { source, maxEdge: PRESS_PREVIEW_EDGE, recipe: base, press: { seed, keepColor, phase } },
      extra
    );
  }
);

tool(
  'develop_shoot',
  'Meter up to 10 local stills. Supply an exported My taste profile filename, a recipe, or neither for the original. Returns editable recipes per photo for render_image or render_sheet, without writing files. Metered reads the source light and detail. Other finishes use fixed settings. Saved profile prints keep their own finish by default. A printProfile filename from Blind prints applies your settings to each frame instead of a fixed finish. Supply finish to replace an editable final Darkroom Print. Locked layers stay intact.',
  {
    sources: z.array(filename).min(1).max(10),
    profile: filename.optional(),
    printProfile: filename.optional(),
    collection: z
      .boolean()
      .optional()
      .describe(
        'Set true for Contact, Window and Afterlight on each photo. Use only with sources and an optional printProfile.'
      ),
    recipe: recipeInput.optional(),
    finish: z.enum(PRINT_FINISHES).optional(),
    limit: z.int().min(1).max(6).optional(),
  },
  async (
    { sources, profile, printProfile, collection, recipe, finish: requested, limit },
    extra
  ) => {
    if (collection && [profile, recipe, requested, limit].some(value => value !== undefined))
      throw new Error(
        'Use collection with sources and an optional printProfile. Omit profile, recipe, finish and limit.'
      );
    if (printProfile && requested) throw new Error('Choose a print profile or a finish.');
    const personalPrint = printProfile
      ? parsePrintProfile(
          JSON.parse((await readLocal(printProfile, ['.json'], RECIPE_LIMIT)).toString('utf8'))
        )
      : undefined;
    const finish = personalPrint ? 'My print' : (requested ?? 'Metered');
    if (profile && recipe !== undefined)
      throw new Error('Choose either a taste profile or a recipe.');
    if (new Set(sources).size !== sources.length) throw new Error('Enter each photo only once.');
    for (const source of sources) checkFile(source, IMAGE_EXTENSIONS);
    const bases = [];
    if (profile) {
      const bytes = await readLocal(profile, ['.json'], RECIPE_LIMIT);
      let input;
      try {
        input = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new Error('Cannot read this taste profile. Export it again from My taste.');
      }
      for (const { stock, wins, losses, ties } of recommendStocks(parseTaste(input), limit ?? 3)) {
        const personal = stock.id.startsWith('saved-');
        const name = personal ? stock.description + ' / ' + stock.name : stock.name;
        const preserve =
          !personalPrint &&
          !requested &&
          stock.recipe.layers.some(l => l.effectId === 'darkroom' && l.visible && l.opacity);
        bases.push({ id: stock.id, name, recipe: stock.recipe, wins, losses, ties, preserve });
      }
      if (!bases.length)
        throw new Error(
          'No stock has more wins than losses. Save more choices or supply a recipe.'
        );
    } else if (!collection) {
      bases.push({
        name: recipe ? 'Current edit' : 'Original',
        recipe: recipe ? await readRecipe(recipe) : parseRecipe({ version: 1, layers: [] }),
      });
    }
    const photos = [];
    let budget = RECIPE_LIMIT * MAX_SHEET_ENTRIES;
    for (const source of sources) {
      const { reading } = await render(
        { source, meter: true, maxEdge: collection || personalPrint ? PRINT_EDGE : 1440 },
        extra
      );
      const stocks = collection ? personalCollection(reading, personalPrint) : bases;
      const entries = stocks.map((base, index) => {
        const name = (
          index +
          1 +
          ' / ' +
          base.name.replace(/[\r\n\t]/g, ' ') +
          ' / ' +
          (base.preserve ? 'Saved' : finish)
        )
          .slice(0, 56)
          .trim();
        const developed =
          collection || base.preserve
            ? base.recipe
            : setPrint(
                base.recipe,
                personalPrint ? myPrint(reading, personalPrint) : finishSettings(finish, reading)
              );
        const size = Buffer.byteLength(JSON.stringify(developed));
        if (size > RECIPE_LIMIT || (budget -= size) < 0)
          throw new Error('Recipes are too large. Try fewer photos, stocks or layers.');
        return { name, recipe: developed };
      });
      photos.push({ source, reading, entries });
    }
    return {
      finish,
      picks: profile
        ? bases.map(({ id, name, wins, losses, ties, preserve }) => ({
            id,
            name,
            wins,
            losses,
            ties,
            finish: preserve ? 'Saved' : finish,
          }))
        : [],
      photos,
    };
  }
);

tool(
  'render_sheet',
  `Compare the original with up to ${MAX_SHEET_ENTRIES} looks or named recipes on one labeled PNG contact sheet. Entries follow row order.`,
  {
    source: filename,
    output: filename,
    maxEdge: z
      .int()
      .min(120)
      .max(1200)
      .optional()
      .describe('Longest side per photo. Defaults to 480 px.'),
    entries: z
      .array(
        z.union([
          z.strictObject({ lookId: id }),
          z.strictObject({
            name: z
              .string()
              .trim()
              .min(1)
              .max(56)
              .regex(/^[^\r\n\t]+$/),
            recipe: recipeInput,
          }),
        ])
      )
      .min(1)
      .max(MAX_SHEET_ENTRIES),
  },
  async ({ entries, maxEdge = 480, ...args }, extra) => {
    const sheet = [];
    for (const entry of entries) {
      sheet.push(
        'lookId' in entry
          ? namedLook(entry)
          : { name: entry.name, recipe: await readRecipe(entry.recipe) }
      );
    }
    return render({ ...args, maxEdge, sheet }, extra);
  },
  true
);

tool(
  'export_origami',
  'Package two versions of one photo as a new .zip for Origami Studio. Includes PNGs, editable recipes, a JavaScript patch and wiring instructions. Start defaults to the original.',
  {
    source: filename,
    output: filename,
    start: recipeInput.optional(),
    end: recipeInput,
    seconds: duration,
    maxEdge: z.int().min(120).max(2400).optional(),
  },
  async ({ start, end, seconds = 2, maxEdge = 640, ...args }, extra) =>
    render(
      {
        ...args,
        maxEdge,
        transition: {
          start: start ? await readRecipe(start) : parseRecipe({ version: 1, layers: [] }),
          end: await readRecipe(end),
          seconds,
        },
      },
      extra
    ),
  true
);

tool(
  'inspect_pixel',
  'Read the color at a photo point before editing, after every layer, and after the overall mix. x and y are fractions (0 to 1) from the left and top. Returns hex colors at preview resolution without saving any files.',
  { source: filename, recipe: recipeInput, x: amount, y: amount },
  async ({ source, recipe, x, y }, extra) =>
    render({ source, recipe: await readRecipe(recipe), point: { x, y } }, extra)
);

// A contact sheet can carry a full inline recipe per entry, plus labels and RPC metadata.
const maxBufferSize = MAX_SHEET_ENTRIES * RECIPE_LIMIT + 16 * 1024;
await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize }));

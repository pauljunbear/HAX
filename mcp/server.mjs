import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  BLENDS,
  TONES,
  MOODS,
  MAX_LAYERS,
  PRESS_PREVIEW_EDGE,
  EFFECT_META,
  LOOKS,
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
  'List effect IDs, named looks and moods. Legacy effects are hidden in Studio.',
  {},
  () => ({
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
  const look = getLook(lookId);
  if (!look) throw new Error('Unknown look ID.');
  return {
    name: look.name,
    blurb: look.blurb,
    recipe: parseRecipe({ version: 1, layers: lookToStackLayers(look) }),
  };
}

tool('get_look', 'Turn a curated look into an editable Studio recipe.', { lookId: id }, namedLook);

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
  'Apply one batch to a copy. Indices start at 0 and follow each edit. Explicitly unlock before changing a locked layer. Update with mask to replace a brush mask or mask: null to remove it.',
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
process.stdin.once('end', () => disconnected.abort());
let rendering = false;
async function render({ source, output, ...job }, { signal }) {
  checkFile(source, IMAGE_EXTENSIONS);
  const extension = job.transition ? '.zip' : '.png';
  const readOnly = job.point || job.press;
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

tool(
  'render_image',
  'Apply a recipe to a local PNG or JPEG, saving a new PNG. Set compare for original on the left. No image bytes are returned.',
  {
    source: filename,
    recipe: recipeInput,
    output: filename,
    maxEdge: z
      .int()
      .min(1)
      .max(8192)
      .optional()
      .describe('Longest side per panel in pixels. Never enlarges. Maximum 8 MP per panel.'),
    compare: z.boolean().optional(),
  },
  async ({ recipe, ...args }, extra) =>
    render({ ...args, recipe: await readRecipe(recipe) }, extra),
  true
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
    seconds: z.int().min(1).max(4).optional(),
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

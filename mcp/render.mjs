import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas, loadImage } from 'canvas';
import { imageSize } from 'image-size';
import {
  meterPhoto,
  PRESS_STYLES,
  PRESS_PHASES,
  PRESS_GRID,
  timelineAt,
  maskAt,
  mixMask,
  prepareMotionMask,
  maskPixel,
  sampleColor,
  origamiArchive,
  pressRecipe,
  suggestPress,
  traceLayers,
  pixelHex,
  traceEdge,
  origamiKit,
  buildSpecs,
  PrefixRenderCache,
  mixPixels,
} from './engine.mjs';
import { readLocal, IMAGE_EXTENSIONS, IMAGE_LIMIT } from './files.mjs';

async function decode(source) {
  const bytes = await readLocal(source, IMAGE_EXTENSIONS, IMAGE_LIMIT);
  try {
    const info = imageSize(bytes);
    if (
      !['png', 'jpg'].includes(info.type) ||
      info.width < 1 ||
      info.height < 1 ||
      info.width * info.height > 48_000_000 ||
      Math.max(info.width, info.height) > 16384
    )
      throw new Error();
    const image = await loadImage(bytes);
    if (image.width * image.height !== info.width * info.height) throw new Error();
    return image;
  } catch {
    throw new Error('Use a valid JPEG or PNG up to 48 megapixels and 16384 px per side.');
  }
}

function raster(image, width, height, compare = false) {
  const output = createCanvas(compare ? 2 * width : width, height);
  const ctx = output.getContext('2d');
  // Exact color masks depend on every path using the same resize kernel.
  ctx.patternQuality = 'best';
  ctx.drawImage(image, 0, 0, width, height);
  return { output, ctx, pixels: ctx.getImageData(0, 0, width, height) };
}

async function prepare(layers) {
  const active = layers.filter(layer => layer.visible && layer.opacity > 0);
  const specs = await buildSpecs(active);
  if (specs.length !== active.length) {
    throw new Error('An effect could not be loaded. Rendering stopped to avoid dropping a layer.');
  }
  return specs;
}

async function apply(pixels, recipe, cache) {
  const original = recipe.mix < 1 ? pixels.data.slice() : null;
  const specs = await prepare(recipe.mix === 0 ? [] : recipe.layers);
  if (cache) cache.render(pixels, specs);
  else new PrefixRenderCache().renderUncached(pixels, specs);
  if (original) mixPixels(original, pixels.data, recipe.mix);
  return specs.map(spec => spec.effectId);
}

async function renderSheet(image, width, height, sheet) {
  const cells = [{ name: 'Original' }, ...sheet];
  const columns = Math.ceil(Math.sqrt(cells.length));
  const rows = Math.ceil(cells.length / columns);
  const gap = 16;
  const caption = 32;
  const cellWidth = Math.max(160, width);
  const boardWidth = columns * (cellWidth + gap) + gap;
  const boardHeight = rows * (height + caption + gap) + gap;
  if (boardWidth * boardHeight > 8_000_000) throw new Error('Sheet too large. Try maxEdge 480.');
  const board = createCanvas(boardWidth, boardHeight);
  const ctx = board.getContext('2d');
  ctx.fillStyle = '#17181a';
  ctx.fillRect(0, 0, boardWidth, boardHeight);
  ctx.font = '14px sans-serif';
  ctx.fillStyle = '#f5f4ef';

  const { output: panel, ctx: photo, pixels: original } = raster(image, width, height);
  const pixels = photo.createImageData(width, height);
  const cache = new PrefixRenderCache(12, 16 * 1024 * 1024);
  for (const [index, { name, recipe }] of cells.entries()) {
    const x = gap + (index % columns) * (cellWidth + gap);
    const y = gap + Math.floor(index / columns) * (height + caption + gap);
    if (recipe) {
      pixels.data.set(original.data);
      await apply(pixels, recipe, cache);
      photo.putImageData(pixels, 0, 0);
    }
    ctx.drawImage(panel, x + Math.floor((cellWidth - width) / 2), y);
    ctx.fillText(name, x, y + height + 21, cellWidth);
  }
  return {
    width: boardWidth,
    height: boardHeight,
    columns,
    labels: cells.map(cell => cell.name),
    bytes: board.toBuffer('image/png'),
  };
}

async function renderTimeline(source, recipe, { seconds }) {
  const { width, height } = source;
  const atlas = createCanvas(PRESS_GRID * width, PRESS_GRID * height);
  const ctx = atlas.getContext('2d');
  const frame = ctx.createImageData(width, height);
  const pipeline = new PrefixRenderCache(12, 24 * 1024 * 1024);
  const recipes = [];
  for (const [i, phase] of PRESS_PHASES.entries()) {
    const step = timelineAt(recipe, phase / 100);
    recipes.push(step);
    frame.data.set(source.data);
    await apply(frame, step, pipeline);
    ctx.putImageData(frame, (i % PRESS_GRID) * width, Math.floor(i / PRESS_GRID) * height);
  }
  return {
    width,
    height,
    seconds,
    frames: recipes.length,
    bytes: origamiArchive(atlas.toBuffer('image/png'), recipes, width, height, seconds, 'timeline'),
  };
}

async function renderMaskMotion(source, recipe, { index, seconds }) {
  const { width, height } = source;
  const layer = recipe.layers[index];
  const { motion } = layer.mask;
  const recipes = PRESS_PHASES.map(phase =>
    maskAt(recipe, index, { ...motion, at: undefined, progress: phase / 100 })
  );
  const atlas = createCanvas(PRESS_GRID * width, PRESS_GRID * height);
  const ctx = atlas.getContext('2d');
  const frame = ctx.createImageData(width, height);
  // Only the mask and effects above it change across the sequence.
  const pipeline = new PrefixRenderCache(0);
  frame.data.set(source.data);
  pipeline.renderUncached(frame, await prepare(recipe.layers.slice(0, index)));
  const before = frame.data.slice();
  const coverage = prepareMotionMask(layer.mask, width, height, before);
  pipeline.renderUncached(frame, await prepare([{ ...layer, mask: undefined }]));
  const after = frame.data.slice();
  const suffix = await prepare(recipe.layers.slice(index + 1));
  for (const [i, step] of recipes.entries()) {
    frame.data.set(after);
    mixMask(before, frame.data, coverage(step.layers[index].mask.motion));
    pipeline.renderUncached(frame, suffix);
    mixPixels(source.data, frame.data, step.mix);
    ctx.putImageData(frame, (i % PRESS_GRID) * width, Math.floor(i / PRESS_GRID) * height);
  }
  return {
    width,
    height,
    seconds,
    frames: recipes.length,
    bytes: origamiArchive(atlas.toBuffer('image/png'), recipes, width, height, seconds, 'mask'),
  };
}

async function render({
  source,
  recipe,
  maxEdge,
  compare = false,
  sheet,
  transition,
  point,
  press,
  pick,
  maskMotion,
  subjectFrame,
  meter,
  timeline,
}) {
  const image = await decode(source);
  const longest = Math.max(image.width, image.height);
  const scale = Math.min(1, (point ? traceEdge(recipe) : (maxEdge ?? longest)) / longest);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  if (sheet) return renderSheet(image, width, height, sheet);
  if (width * height > 8_000_000 || Math.max(width, height) > 8192) {
    throw new Error('Render limit is 8 megapixels per panel. Try maxEdge 2400.');
  }
  const { output, ctx, pixels } = raster(image, width, height, compare);
  if (meter) {
    const reading = meterPhoto(pixels);
    if (!reading) throw new Error('This photo has no visible samples.');
    return { reading };
  }
  if (subjectFrame) return { width, height, rgba: pixels.data };
  if (timeline) return renderTimeline(pixels, recipe, timeline);
  if (maskMotion) return renderMaskMotion(pixels, recipe, maskMotion);
  if (pick) {
    await apply(pixels, recipe);
    const x = maskPixel(pick.x, width);
    const y = maskPixel(pick.y, height);
    if (!pixels.data[(y * width + x) * 4 + 3])
      throw new Error('Sample a visible pixel inside the photo.');
    return { x, y, width, height, sample: sampleColor(pixels.data, width, height, pick.x, pick.y) };
  }
  if (point) {
    const x = maskPixel(point.x, width);
    const y = maskPixel(point.y, height);
    const frames = await traceLayers(pixels, recipe);
    const colors = frames.map(frame => pixelHex(frame, x, y));
    return {
      x,
      y,
      width,
      height,
      original: colors[0],
      layers: recipe.layers.map(({ effectId, visible, opacity }, i) => ({
        effectId,
        visible,
        opacity,
        color: colors[i + 1],
      })),
      mix: recipe.mix,
      result: colors.at(-1),
    };
  }
  if (transition) {
    const { start, end, seconds } = transition;
    async function endpoint(recipe) {
      const frame = ctx.createImageData(width, height);
      frame.data.set(pixels.data);
      await apply(frame, recipe);
      ctx.putImageData(frame, 0, 0);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      return { png: output.toBuffer('image/png'), recipe };
    }
    return {
      width,
      height,
      seconds,
      bytes: origamiKit(await endpoint(start), await endpoint(end), seconds),
    };
  }
  const applied = await apply(pixels, recipe);
  if (press) {
    const { seed, keepColor, phase } = press;
    const { suggestion, styles } = suggestPress(pixels, seed);
    const entries = styles.map(style => ({
      name: PRESS_STYLES[style.style],
      recipe: pressRecipe(recipe, style, keepColor, phase),
    }));
    return { seed, suggestion, entries };
  }
  ctx.putImageData(pixels, compare ? width : 0, 0);
  return {
    width: output.width,
    height,
    applied,
    compare,
    mix: recipe.mix,
    bytes: output.toBuffer('image/png'),
  };
}

try {
  const result = await render(workerData);
  parentPort.postMessage(result, result.bytes ? [result.bytes.buffer] : []);
} catch (error) {
  parentPort.postMessage({ error: error.message });
}

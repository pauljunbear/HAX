import { enabled } from '@/lib/timeline';
import { exceedsMaskBudget, maskUsage } from '@/lib/mask';
import type { Recipe } from '@/lib/recipe';
import { subjectCoverage, type Subject } from '@/lib/subject';
import { layerKey } from './document';
import {
  frameLayers,
  frameOverride,
  type FitChanges,
  type FittedMask,
  type FrameMasks,
  type LayerKey,
  type Sheet,
} from './sheet';
import { withPhoto } from './sheetExport';
import { findSubject, subjectPreview } from './subjectFinder';

type Review = Map<File, { key: LayerKey; text: string; kept: boolean }>;
type Job = { file: File; number: number; targets: Map<LayerKey, string> };

export function subjectPlan(sheet: Sheet, recipe: Recipe) {
  const subjects = recipe.layers.flatMap(layer =>
    enabled(layer) && layer.mask?.subject ? [{ layer, label: layer.mask.subject.label }] : []
  );
  const jobs: Job[] = [];
  const review: Review = new Map();
  let fitted = 0;
  let small = 0;
  let protectedCount = 0;
  let unchanged = 0;
  let canUndo = false;
  for (const [i, file] of sheet.files.entries()) {
    const overrides = sheet.masks.get(file);
    const targets = new Map<LayerKey, string>();
    const included = !sheet.settings.get(file)?.excluded;
    const flags = new Set<string>();
    let kept = false;
    let first: LayerKey | undefined;
    for (const { layer, label } of subjects) {
      const key = layerKey(layer);
      const value = overrides?.get(key);
      if (
        value &&
        'fitted' in value &&
        value.fitted.label === label &&
        value === sheet.lastFit?.changes.get(file)?.added.get(key)
      )
        canUndo = true;
      if (!included) continue;
      if (frameOverride(layer, overrides) !== undefined) {
        if (value && 'fitted' in value) {
          fitted++;
          if (value.small) {
            small++;
            first ??= key;
            flags.add('Small match / ' + label);
          }
        } else protectedCount++;
        continue;
      }
      targets.set(key, label);
      const miss = sheet.lastFit?.missed.get(file)?.get(key);
      if (miss?.label === label) {
        first ??= key;
        unchanged++;
        kept = true;
        flags.add(miss.reason + ' / ' + label);
      }
    }
    if (targets.size) jobs.push({ file, number: i + 1, targets });
    if (first) review.set(file, { key: first, text: [...flags].join(', '), kept });
  }
  const labels = [...new Set(subjects.map(subject => subject.label))];
  return {
    jobs,
    review,
    fitted,
    small,
    protectedCount,
    unchanged,
    canUndo,
    labels,
    available: subjects.length > 0,
  };
}

export function excludeReview(sheet: Sheet, review: Review): Sheet {
  const settings = new Map(sheet.settings);
  for (const file of review.keys()) settings.set(file, { ...settings.get(file), excluded: true });
  return { ...sheet, settings };
}

export function undoFitting(sheet: Sheet): Sheet {
  if (!sheet.lastFit) return sheet;
  const masks = new Map(sheet.masks);
  for (const [file, { added, before }] of sheet.lastFit.changes) {
    const current = new Map(masks.get(file));
    // Manual corrections made after fitting own their entries now.
    for (const [key, entry] of added) {
      if (current.get(key) !== entry) continue;
      const prior = before?.get(key);
      if (prior === undefined) current.delete(key);
      else current.set(key, prior);
    }
    if (current.size) masks.set(file, current);
    else masks.delete(file);
  }
  return { ...sheet, masks, lastFit: undefined };
}

export type Fitting = { completed: number; total: number; frame: number; label: string };

// Review cue only. Measure the original selection before feather, inversion or strokes.
function smallMatch(shape: Subject) {
  const { width, height } = shape;
  const cutoff = width * height * 255 * 0.0025;
  let area = 0;
  for (const byte of subjectCoverage({ ...shape, feather: 0 }, width, height)) {
    area += byte;
    if (area >= cutoff) return false;
  }
  return true;
}

async function readPreview(file: File) {
  return withPhoto(file, async image => subjectPreview(image));
}

// Stage all files before publishing one undoable change. One local model processes
// requests sequentially. Repeated uses of a subject share a result on this photo.
export async function fitSubjects(
  sheet: Sheet,
  recipe: Recipe,
  signal: AbortSignal,
  progress: (status: Fitting) => void,
  read = readPreview,
  find = findSubject
): Promise<Sheet> {
  const { jobs } = subjectPlan(sheet, recipe);
  if (!jobs.length) return sheet;
  const masks = new Map(sheet.masks);
  const changes: FitChanges = new Map();
  const missed = new Map(sheet.lastFit?.missed);
  for (const [completed, { file, number, targets }] of jobs.entries()) {
    signal.throwIfAborted();
    const report = (label: string) =>
      progress({ completed, total: jobs.length, frame: number, label });
    report('');
    const pixels = await read(file).catch(() => undefined);
    const matches = new Map<string, FittedMask | undefined>();
    const local: FrameMasks = new Map();
    const misses = new Map(missed.get(file));
    for (const [key, label] of targets) {
      signal.throwIfAborted();
      misses.delete(key);
      if (pixels && !matches.has(label)) {
        report(label);
        const fitted = await find(pixels, label, signal);
        matches.set(label, fitted && { fitted, small: smallMatch(fitted) });
      }
      const match = matches.get(label);
      if (match) local.set(key, match);
      else misses.set(key, { label, reason: pixels ? 'No match' : 'Unreadable photo' });
    }
    if (local.size) {
      const overrides = new Map(masks.get(file));
      local.forEach((value, key) => overrides.set(key, value));
      if (exceedsMaskBudget(maskUsage(frameLayers(recipe.layers, overrides)))) {
        for (const key of local.keys())
          misses.set(key, { label: targets.get(key)!, reason: 'Mask limit' });
      } else {
        masks.set(file, overrides);
        changes.set(file, { added: local, before: sheet.masks.get(file) });
      }
    }
    if (misses.size) missed.set(file, misses);
    else missed.delete(file);
  }
  signal.throwIfAborted();
  return {
    ...sheet,
    masks: changes.size ? masks : sheet.masks,
    lastFit: { changes: changes.size ? changes : (sheet.lastFit?.changes ?? changes), missed },
  };
}

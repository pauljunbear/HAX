'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { xmur3 } from '@/lib/randomizer/seed';
import { parseRecipe, type Recipe } from '@/lib/recipe';

export type SavedLook = { id: string; name: string; versions: Recipe[] };
export const MAX_LOOK_NAME = 64;
export const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
const KEY = 'imhax-looks-1';

function cleanName(value: unknown) {
  const name = typeof value === 'string' ? value.normalize().trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > MAX_LOOK_NAME)
    throw new Error(`Give the look a name of 1 to ${MAX_LOOK_NAME} characters.`);
  return name;
}

function availableName(looks: SavedLook[], value: string) {
  const name = cleanName(value);
  if (looks.some(look => look.name.toLowerCase() === name.toLowerCase()))
    throw new Error('That name is in My Looks. Choose another or save a version.');
  return name;
}

function newId(name: string, recipe: Recipe, ids: Set<string>) {
  let value = xmur3(JSON.stringify([name, recipe]));
  while (ids.has('look-' + value)) value++;
  return 'look-' + value;
}

export function saveLook(looks: SavedLook[], value: string, recipe: Recipe) {
  const name = availableName(looks, value);
  const saved = parseRecipe(recipe);
  const id = newId(name, saved, new Set(looks.map(look => look.id)));
  return [{ id, name, versions: [saved] }, ...looks];
}

function find(looks: SavedLook[], id: string) {
  const look = looks.find(l => l.id === id);
  if (!look) throw new Error('This look is no longer in My Looks.');
  return look;
}

export function removeLook(looks: SavedLook[], id: string) {
  return looks.filter(look => look.id !== id);
}

export function renameLook(looks: SavedLook[], id: string, value: string) {
  const rest = removeLook(looks, id);
  return [{ ...find(looks, id), name: availableName(rest, value) }, ...rest];
}

export function reviseLook(looks: SavedLook[], id: string, recipe: Recipe) {
  const look = find(looks, id);
  const next = parseRecipe(recipe);
  if (JSON.stringify(look.versions[0]) === JSON.stringify(next))
    throw new Error('This is already the latest version.');
  return [{ ...look, versions: [next, ...look.versions] }, ...removeLook(looks, id)];
}

function checkedSize(text: string) {
  if (text.length > MAX_BACKUP_BYTES || new Blob([text]).size > MAX_BACKUP_BYTES)
    throw new Error('My Looks supports up to 4 MB of recipes.');
  return text;
}

export function backupLooks(looks: SavedLook[]) {
  return checkedSize(JSON.stringify({ format: KEY, looks }));
}

function parseBackup(text: string): SavedLook[] {
  checkedSize(text);
  const invalid = new Error('Choose a valid My Looks backup from imHAX.');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if (data?.format !== KEY || !Array.isArray(data.looks)) throw invalid;
  const names = new Set<string>();
  const ids = new Set<string>();
  return data.looks.map((item: Partial<SavedLook>) => {
    const { id, versions } = item ?? {};
    const name = cleanName(item?.name);
    if (
      typeof id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      ids.has(id) ||
      names.has(name.toLowerCase()) ||
      !Array.isArray(versions) ||
      !versions.length
    )
      throw invalid;
    names.add(name.toLowerCase());
    ids.add(id);
    return { id, name, versions: versions.map(parseRecipe) };
  });
}

export function importLooks(looks: SavedLook[], text: string) {
  const incoming = parseBackup(text);
  const reserved = new Set(incoming.map(look => look.name.toLowerCase()));
  const byName = new Map(
    looks.map(look => [look.name.toLowerCase(), JSON.stringify(look.versions)])
  );
  const ids = new Set(looks.map(look => look.id));
  const additions: SavedLook[] = [];
  for (const look of incoming) {
    let name = look.name;
    let copy = 2;
    const versions = JSON.stringify(look.versions);
    while (byName.has(name.toLowerCase()) && byName.get(name.toLowerCase()) !== versions) {
      do {
        const suffix = ' (' + copy++ + ')';
        const stem = look.name
          .slice(0, MAX_LOOK_NAME - suffix.length)
          .replace(/[\uD800-\uDBFF]$/, '');
        name = stem.trimEnd() + suffix;
      } while (reserved.has(name.toLowerCase()));
    }
    if (byName.has(name.toLowerCase())) continue;
    const id = ids.has(look.id) ? newId(name, look.versions[0], ids) : look.id;
    ids.add(id);
    byName.set(name.toLowerCase(), versions);
    additions.push({ ...look, name, id });
  }
  return [...additions, ...looks];
}

function snapshot() {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return undefined;
  }
}

function read(text: string | null | undefined): SavedLook[] {
  if (text === undefined) throw new Error('Allow site storage to use My Looks in this browser.');
  if (text === null) return [];
  try {
    return parseBackup(text);
  } catch {
    throw new Error('My Looks could not read your saved recipes. The stored copy is unchanged.');
  }
}

function subscribe(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) refresh();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(KEY, refresh);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(KEY, refresh);
  };
}

async function update(change: (latest: SavedLook[]) => SavedLook[]): Promise<SavedLook[]> {
  const write = () => {
    const before = snapshot();
    const next = change(read(before));
    const text = backupLooks(next);
    if (snapshot() !== before)
      throw new Error('My Looks changed in another tab. Please try again.');
    try {
      window.localStorage.setItem(KEY, text);
    } catch {
      throw new Error('Could not save in this browser. Check site storage or export a recipe.');
    }
    window.dispatchEvent(new Event(KEY));
    return next;
  };
  return navigator.locks ? navigator.locks.request(KEY, write) : write();
}

export function useSavedLooks() {
  const text = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => {
    try {
      return { looks: read(text), error: '', update };
    } catch (error) {
      return { looks: [], error: (error as Error).message, update };
    }
  }, [text]);
}

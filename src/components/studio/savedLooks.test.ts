import { act, renderHook } from '@testing-library/react';
import { parseRecipe } from '@/lib/recipe';
import {
  backupLooks,
  importLooks,
  MAX_BACKUP_BYTES,
  MAX_LOOK_NAME,
  removeLook,
  renameLook,
  reviseLook,
  saveLook,
  useSavedLooks,
} from './savedLooks';

function recipe(mix = 0.25) {
  return parseRecipe({
    version: 1,
    mix,
    layers: [
      {
        effectId: 'brightness',
        settings: { value: -22 },
        tone: 'shadows',
        blend: 'multiply',
        mask: {
          inverted: false,
          strokes: [
            { mode: 'paint', radius: 0.06, softness: 0.25, opacity: 1, points: [[0.75, 0.25]] },
          ],
        },
        locked: true,
        opacity: 0.4,
      },
      { effectId: 'noise', visible: false },
    ],
  });
}

test('a saved look holds a full copy of its layers, even after the original edit changes', () => {
  const edit = recipe();
  const first = saveLook([], '  Blue  hour ', edit);
  edit.layers[0].settings.value = 40;
  edit.layers[0].mask!.strokes[0].points[0][0] = 0;
  const { id } = first[0];
  expect(first[0]).toEqual({ id, name: 'Blue hour', versions: [recipe()] });
  const revised = reviseLook(first, id, recipe(0));
  const renamed = renameLook(revised, id, 'City lights');
  const restored = reviseLook(renamed, id, renamed[0].versions[1]);
  expect(restored[0]).toEqual({
    id,
    name: 'City lights',
    versions: [recipe(), recipe(0), recipe()],
  });
  expect(revised[0]).toEqual({ id, name: 'Blue hour', versions: [recipe(0), recipe()] });
  expect(() => reviseLook(restored, id, recipe())).toThrow();
  expect(removeLook(restored, id)).toEqual([]);
  expect(() => reviseLook([], id, recipe())).toThrow();
});

test('names stay unique through rename, saving a new look and repeated restore', () => {
  const first = saveLook([], 'Soft', recipe());
  const next = renameLook(first, first[0].id, 'Cloud');
  const looks = saveLook(next, 'Soft', recipe(0.9));
  expect(looks[0].id).not.toBe(looks[1].id);
  expect(() => renameLook(looks, looks[0].id, ' Cloud')).toThrow();
  for (const invalid of ['', '  ', '  SOFT  ', 'A'.repeat(MAX_LOOK_NAME + 1)])
    expect(() => saveLook(looks, invalid, recipe())).toThrow();

  const restored = importLooks(looks, backupLooks(first));
  expect(restored.map(look => look.name)).toEqual(['Soft (2)', 'Soft', 'Cloud']);
  expect(restored[0].versions).toEqual([recipe()]);
  expect(restored.slice(1)).toEqual(looks);
  expect(new Set(restored.map(look => look.id)).size).toBe(3);
  expect(importLooks(restored, backupLooks(first))).toEqual(restored);
  expect(importLooks([], backupLooks(restored))).toEqual(restored);
});

test('restoring a name collision preserves separately named copies from the same backup', () => {
  const current = saveLook([], 'Moon', recipe(0.2));
  const incoming = saveLook(saveLook([], 'Moon (2)', recipe()), 'Moon', recipe());
  const merged = importLooks(current, backupLooks(incoming));
  expect(merged.map(look => look.name)).toEqual(['Moon (3)', 'Moon (2)', 'Moon']);
  expect(importLooks(merged, backupLooks(incoming))).toEqual(merged);
});

test('a stale action on a deleted look cannot revise a different recipe using its name', () => {
  const [first] = saveLook([], 'Beach', recipe(0.3));
  const second = saveLook([], 'Beach', recipe(0.7));
  expect(() => reviseLook(second, first.id, recipe())).toThrow();
});

test('a matching name and last edit do not hide an older history on restore', () => {
  const name = 'X'.repeat(MAX_LOOK_NAME);
  const current = saveLook([], name, recipe());
  const prior = saveLook([], name, recipe(1));
  const incoming = reviseLook(prior, prior[0].id, recipe());
  const merged = importLooks(current, backupLooks(incoming));
  expect(merged[0].versions).toEqual([recipe(), recipe(1)]);
  expect(merged[0].name).toHaveLength(MAX_LOOK_NAME);
  expect(merged[1]).toEqual(current[0]);
  expect(importLooks(merged, backupLooks(incoming))).toEqual(merged);
});

test('reject a malformed backup as a unit, including invalid or missing versions', () => {
  const looks = saveLook([], 'Night', recipe());
  const valid = JSON.parse(backupLooks(looks));
  const item = valid.looks[0];
  for (const data of [
    null,
    { ...valid, format: 'imhax-looks-2' },
    { ...valid, looks: [null] },
    { ...valid, looks: [item, item] },
    { ...valid, looks: [item, { ...item, id: 'two' }] },
    { ...valid, looks: [{ ...item, name: '' }] },
    { ...valid, looks: [{ ...item, id: 42 }] },
    { ...valid, looks: [{ ...item, versions: [] }] },
    { ...valid, looks: [{ ...item, versions: [recipe(), { ...recipe(), mix: 2 }] }] },
    { ...valid, looks: [{ ...item, versions: [{ ...recipe(), photograph: 'unwanted' }] }] },
  ]) {
    expect(() => importLooks([], JSON.stringify(data))).toThrow();
  }
  expect(() => importLooks([], '{')).toThrow();
  expect(() => importLooks([], ' '.repeat(MAX_BACKUP_BYTES) + backupLooks([]))).toThrow();
});

describe('My Looks in a browser', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks');
    jest.restoreAllMocks();
    localStorage.clear();
  });

  test('survives a new session, stores recipes only and notifies other views of deletion', async () => {
    const first = renderHook(useSavedLooks);
    const edit = { ...recipe(), photo: 'private.jpg' };
    const backup = JSON.parse(backupLooks(saveLook([], 'Day', recipe())));
    backup.looks[0].photo = edit.photo;
    await act(async () => {
      await first.result.current.update(looks => importLooks(looks, JSON.stringify(backup)));
    });
    const saved = first.result.current.looks;
    expect(saved[0].versions).toEqual([recipe()]);
    expect(localStorage.getItem(localStorage.key(0)!)).not.toContain('private.jpg');
    first.unmount();
    const second = renderHook(useSavedLooks);
    expect(second.result.current.looks).toEqual(saved);
    const other = renderHook(useSavedLooks);
    await act(async () => {
      await second.result.current.update(looks => removeLook(looks, saved[0].id));
    });
    expect(other.result.current.looks).toEqual([]);
    expect(importLooks([], backupLooks(saved))).toEqual(saved);
  });

  test('simultaneous saves wait for the previous tab and build on its committed library', async () => {
    let release!: () => void;
    let queue = new Promise<void>(resolve => {
      release = resolve;
    });
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_: string, write: () => unknown) => {
          const pending = queue.then(write);
          queue = pending.then(() => {});
          return pending;
        },
      },
    });
    const first = renderHook(useSavedLooks);
    const second = renderHook(useSavedLooks);
    await act(async () => {
      const pending = Promise.all([
        first.result.current.update(looks => saveLook(looks, 'East', recipe(0.2))),
        second.result.current.update(looks => saveLook(looks, 'West', recipe(0.9))),
      ]);
      const previous = saveLook([], 'North', recipe());
      localStorage.setItem('imhax-looks-1', backupLooks(previous));
      release();
      await pending;
    });
    const reloaded = renderHook(useSavedLooks);
    expect(reloaded.result.current.looks.map(l => [l.name, l.versions[0].mix])).toEqual([
      ['West', 0.9],
      ['East', 0.2],
      ['North', 0.25],
    ]);
  });

  test('uses a fresh copy when another tab writes before the storage event arrives', async () => {
    const { result } = renderHook(useSavedLooks);
    await act(async () => {
      await result.current.update(looks => saveLook(looks, 'Earlier', recipe()));
    });
    const key = localStorage.key(0)!;
    const other = saveLook(result.current.looks, 'Morning', recipe(1));
    localStorage.setItem(key, backupLooks(other));
    await act(async () => {
      await result.current.update(looks => saveLook(looks, 'Night', recipe(0)));
    });
    expect(result.current.looks.map(l => l.name)).toEqual(['Night', 'Morning', 'Earlier']);
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    expect(result.current.looks).toEqual([]);
  });

  test('keeps the prior library intact if storage fills or a new backup is invalid', async () => {
    const { result } = renderHook(useSavedLooks);
    await act(async () => {
      await result.current.update(looks => saveLook(looks, 'Old', recipe()));
    });
    const before = result.current.looks;
    const key = localStorage.key(0)!;
    const raw = localStorage.getItem(key);
    await expect(result.current.update(looks => importLooks(looks, 'broken'))).rejects.toThrow();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    await expect(
      result.current.update(looks => saveLook(looks, 'New', recipe()))
    ).rejects.toThrow();
    expect(result.current.looks).toEqual(before);
    expect(localStorage.getItem(key)).toBe(raw);
  });

  test('does not overwrite an unreadable library, even on an explicit save', async () => {
    const first = renderHook(useSavedLooks);
    await act(async () => {
      await first.result.current.update(looks => saveLook(looks, 'Day', recipe()));
    });
    first.unmount();
    const key = localStorage.key(0)!;
    localStorage.setItem(key, 'unreadable');
    const { result } = renderHook(useSavedLooks);
    expect(result.current.error).toBeTruthy();
    await expect(
      result.current.update(looks => saveLook(looks, 'New', recipe()))
    ).rejects.toThrow();
    expect(localStorage.getItem(key)).toEqual('unreadable');
  });

  test('explains disabled storage without breaking the editor', async () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Disabled', 'SecurityError');
    });
    const { result } = renderHook(useSavedLooks);
    expect(result.current.error).toBeTruthy();
    expect(result.current.looks).toEqual([]);
    await expect(
      result.current.update(looks => saveLook(looks, 'New', recipe()))
    ).rejects.toThrow();
  });
});

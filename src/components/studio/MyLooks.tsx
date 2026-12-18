import React, { useLayoutEffect, useRef, useState } from 'react';
import { Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { type Edit, initial } from './document';
import { download } from './surface';
import {
  backupLooks,
  importLooks,
  MAX_BACKUP_BYTES,
  MAX_LOOK_NAME,
  removeLook,
  renameLook,
  reviseLook,
  saveLook,
  type SavedLook,
  type useSavedLooks,
} from './savedLooks';

type Props = {
  edit: Edit;
  library: ReturnType<typeof useSavedLooks>;
  onApply: (next: Edit) => void;
  named: (name: string) => void;
  onClose: () => void;
};

export default function MyLooks({ edit, library, onApply, onClose, named }: Props) {
  const { looks, update, error } = library;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(
    edit.recipe.layers.length ? edit.name.slice(0, MAX_LOOK_NAME) : ''
  );
  const [feedback, setFeedback] = useState('');
  const [action, setAction] = useState<{
    target: SavedLook;
    type: 'rename' | 'delete' | 'revise';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const canSave = !!edit.recipe.layers.length && !error;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    if (!input.current?.disabled) input.current?.select();
    return () => el.close();
  }, []);
  async function change(
    transform: (latest: SavedLook[]) => SavedLook[],
    success: string,
    target?: SavedLook,
    nameEdit = false
  ) {
    setBusy(true);
    try {
      const next = await update(latest => {
        if (
          target &&
          JSON.stringify(latest.find(l => l.id === target.id)) !== JSON.stringify(target)
        )
          throw new Error('This look changed in another tab. Check its latest version.');
        return transform(latest);
      });
      if (nameEdit) named(next[0].name);
      setFeedback(success);
      setAction(null);
      return true;
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : 'Could not save looks.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function readBackup(file: File) {
    if (file.size > MAX_BACKUP_BYTES) return setFeedback('This backup is too large.');
    setBusy(true);
    try {
      const text = await file.text();
      if (dialog.current?.open)
        await change(
          list => importLooks(list, text),
          'Backup restored. Identical looks were skipped.'
        );
    } catch {
      setFeedback('Could not read this backup.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog className="hx-looks" aria-label="My looks" ref={dialog} onCancel={onClose}>
      <div className="hx-row">
        <h2>My looks</h2>
        <button aria-label="Close my looks" onClick={onClose}>
          <X />
        </button>
      </div>
      <p>
        Saved in this browser. Only settings are stored. Back up your looks to use them elsewhere.
      </p>
      <form
        className="hx-row hx-look-save"
        onSubmit={async e => {
          e.preventDefault();
          if (
            canSave &&
            name.trim() &&
            (await change(
              list => saveLook(list, name, edit.recipe),
              'Saved to My looks.',
              undefined,
              true
            ))
          )
            setName('');
        }}
      >
        <input
          aria-label="Look name"
          ref={input}
          value={name}
          disabled={!canSave}
          maxLength={MAX_LOOK_NAME}
          placeholder={canSave ? 'Name this look' : 'Add a layer to save a look'}
          onChange={e => setName(e.target.value)}
        />
        <button className="hx-primary" disabled={busy || !canSave || !name.trim()}>
          <Plus /> Save look
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <div role="status">{feedback}</div>
      <div className="hx-look-list">
        {looks.map(look => (
          <div key={look.id} className="hx-saved-row">
            <div className="hx-row">
              <button
                className="hx-saved-name"
                title={'Apply ' + look.name}
                onClick={() => onApply(initial(look.versions[0], look.name))}
              >
                <span>{look.name}</span>
                <small>
                  {look.versions[0].layers.length}{' '}
                  {look.versions[0].layers.length === 1 ? 'layer' : 'layers'} /{' '}
                  {Math.round(look.versions[0].mix * 100)}%
                </small>
              </button>
              {look.versions.length > 1 && (
                <select
                  aria-label={'Load version of ' + look.name}
                  value=""
                  onChange={e => {
                    if (e.target.value !== '')
                      onApply(initial(look.versions[Number(e.target.value)], look.name));
                  }}
                >
                  <option disabled value="">
                    History ({look.versions.length})
                  </option>
                  {look.versions.map((recipe, i) => (
                    <option key={i} value={i}>
                      v{look.versions.length - i}
                      {i ? '' : ' (latest)'} / {Math.round(recipe.mix * 100)}%
                    </option>
                  ))}
                </select>
              )}
              <button
                title="Save current edit as a new version"
                disabled={!canSave}
                aria-label={'New version of ' + look.name}
                onClick={() => setAction({ target: look, type: 'revise' })}
              >
                + Version
              </button>
              <button
                aria-label={'Rename ' + look.name}
                title="Rename"
                onClick={() => setAction({ target: look, type: 'rename' })}
              >
                <Pencil />
              </button>
              <button
                aria-label={'Delete ' + look.name}
                title="Delete"
                onClick={() => setAction({ target: look, type: 'delete' })}
              >
                <Trash2 />
              </button>
            </div>
            {action?.target.id === look.id && (
              <form
                className="hx-row hx-confirm"
                onSubmit={async e => {
                  e.preventDefault();
                  if (action.type === 'rename') {
                    const value = new FormData(e.currentTarget).get('rename') as string;
                    await change(
                      list => renameLook(list, look.id, value),
                      'Renamed.',
                      action.target,
                      edit.name === look.name
                    );
                  } else if (action.type === 'delete') {
                    await change(list => removeLook(list, look.id), 'Look removed.', action.target);
                  } else if (canSave) {
                    await change(
                      list => reviseLook(list, look.id, edit.recipe),
                      'Version saved. Earlier edits are in History.',
                      action.target,
                      true
                    );
                  }
                }}
              >
                {action.type === 'rename' ? (
                  <input
                    aria-label="New look name"
                    required
                    name="rename"
                    maxLength={MAX_LOOK_NAME}
                    defaultValue={look.name}
                  />
                ) : (
                  <span>
                    {action.type === 'delete'
                      ? 'Delete “' + look.name + '” and all its versions?'
                      : 'Save the current edit as a new version of “' + look.name + '”?'}
                  </span>
                )}
                <button type="button" onClick={() => setAction(null)}>
                  Cancel
                </button>
                <button className="hx-primary" disabled={busy}>
                  {action.type === 'rename'
                    ? 'Rename'
                    : action.type === 'delete'
                      ? 'Delete'
                      : 'Save version'}
                </button>
              </form>
            )}
          </div>
        ))}
      </div>
      <div className="hx-row hx-look-files">
        <button
          disabled={!looks.length}
          onClick={() =>
            download(
              new Blob([backupLooks(looks)], { type: 'application/json' }),
              'imhax-looks.json'
            )
          }
        >
          <Download /> Back up all
        </button>
        <input
          hidden
          type="file"
          aria-label="Looks backup file"
          ref={restore}
          accept=".json"
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) void readBackup(file);
            e.target.value = '';
          }}
        />
        <button disabled={!!error || busy} onClick={() => restore.current?.click()}>
          <Upload /> Restore backup
        </button>
      </div>
    </dialog>
  );
}

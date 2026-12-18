import { useEffect, useId, useRef, useState } from 'react';
import { hasPreference, type PrintProfile } from '@/lib/printProfile';
import { profileFromPicks, readPrintProfile } from './collectionProfile';

type Props = { roll?: number; onPreview: (profile: PrintProfile) => void };

export function CollectionInput({ roll, onPreview }: Props) {
  const [message, say] = useState('');
  const panel = useRef<HTMLDetailsElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const picks = useRef<HTMLInputElement>(null);
  const readId = useRef(0);
  const id = useId();
  useEffect(
    () => () => {
      readId.current++;
    },
    [roll]
  );

  function preview(profile: PrintProfile) {
    if (!hasPreference(profile)) {
      say('No clear preference. Your preview is unchanged.');
      return;
    }
    onPreview(profile);
    if (panel.current) panel.current.open = false;
    say('Profile applied to this preview.');
  }

  async function read(input: File) {
    const key = ++readId.current;
    say('Reading profile…');
    let profile: PrintProfile;
    try {
      profile = await readPrintProfile(input);
    } catch {
      if (key === readId.current) say('Choose a print profile exported by imHAX.');
      return;
    }
    if (key === readId.current) preview(profile);
  }

  return (
    <details ref={panel} className="collection-input">
      <summary>Use existing picks</summary>
      <div className="collection-import">
        <p>Open your exported print profile for this preview. Your saved settings stay the same.</p>
        <button type="button" onClick={() => file.current?.click()}>
          Open profile
        </button>
        <input
          ref={file}
          type="file"
          accept=".json"
          aria-label="Open print profile file"
          hidden
          onChange={e => {
            const input = e.target.files?.[0];
            e.target.value = '';
            if (input) void read(input);
          }}
        />
        {roll !== undefined && (
          <form
            onSubmit={e => {
              e.preventDefault();
              readId.current++;
              let profile: PrintProfile;
              try {
                profile = profileFromPicks(picks.current?.value ?? '', roll);
              } catch (error) {
                if (error instanceof Error) say(error.message);
                return;
              }
              preview(profile);
            }}
          >
            <label htmlFor={id}>First 12 picks from roll {roll}</label>
            <p id={id + '-hint'}>
              Use the original order only. Enter A, B, T for tie or S for skip. Leave out the last
              four checks. If you restarted, open the exported profile instead.
            </p>
            <div className="collection-sequence">
              <input
                ref={picks}
                type="text"
                id={id}
                aria-describedby={id + '-hint'}
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit">Preview picks</button>
            </div>
          </form>
        )}
        <p role="status">{message}</p>
      </div>
    </details>
  );
}

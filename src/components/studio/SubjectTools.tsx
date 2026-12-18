import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Cloud,
  ScanFace,
  PersonStanding,
  TreePine,
  CarFront,
  Search,
  RotateCw,
  X,
} from 'lucide-react';
import { MAX_FEATHER, type Subject } from '@/lib/subject';
import { Range } from './Controls';
import { canFindSubjects, findSubject, subjectPreview } from './subjectFinder';
export { canFindSubjects } from './subjectFinder';

const presets = [
  ['People', 'person', PersonStanding],
  ['Faces', 'face', ScanFace],
  ['Sky', 'sky', Cloud],
  ['Buildings', 'building', Building2],
  ['Trees', 'tree', TreePine],
  ['Cars', 'car', CarFront],
] as const;

export function useSubjectPicker(image: HTMLImageElement) {
  const job = useRef<AbortController | null>(null);
  const [pending, show] = useState('');
  useEffect(() => () => job.current?.abort(), [image]);
  function cancel() {
    job.current?.abort();
    job.current = null;
    show('');
  }
  async function find(
    label: string,
    apply: (mask: Subject) => void,
    fail: (message: string) => void
  ) {
    if (job.current || !label.trim()) return;
    if (!canFindSubjects()) return fail('Open the local Studio to find subjects.');
    const controller = (job.current = new AbortController());
    show(label);
    fail('');
    try {
      const result = await findSubject(subjectPreview(image), label, controller.signal);
      if (!result) throw new Error('No match. Try a different description or paint the selection.');
      if (!controller.signal.aborted) apply(result);
    } catch (e) {
      if (!controller.signal.aborted)
        fail(e instanceof Error ? e.message : 'Unable to select this subject.');
    } finally {
      if (job.current === controller) {
        job.current = null;
        show('');
      }
    }
  }
  return { pending, find, cancel };
}

export default function SubjectTools({
  shape,
  find,
  pending,
  cancel,
  remove,
  tune,
}: {
  shape?: Subject;
  find: (label: string) => void;
  pending: string;
  cancel: () => void;
  remove: () => void;
  tune: (feather: number, continuation: boolean) => void;
}) {
  const local = canFindSubjects();
  const [query, change] = useState('');
  const drag = useRef<'idle' | 'start' | 'moving'>('idle');
  return (
    <div className="hx-subject">
      {local && (
        <>
          <div className="hx-subject-grid">
            {presets.map(([title, label, Icon]) => (
              <button
                key={label}
                disabled={!!pending}
                aria-pressed={shape?.label === label}
                onClick={() => find(label)}
              >
                <Icon />
                {title}
              </button>
            ))}
          </div>
          <div className="hx-depth" role="group" aria-label="Estimated depth">
            <span>Depth</span>
            {['Near', 'Middle', 'Far'].map(name => {
              const label = 'Depth ' + name.toLowerCase();
              return (
                <button
                  key={name}
                  type="button"
                  title={'Select the ' + name.toLowerCase() + ' distance estimated from the photo'}
                  disabled={!!pending}
                  aria-pressed={shape?.label === label}
                  onClick={() => find(label)}
                >
                  {name}
                </button>
              );
            })}
          </div>
          <form
            onSubmit={e => {
              e.preventDefault();
              find(query.trim());
            }}
          >
            <input
              aria-label="Describe a subject"
              maxLength={64}
              placeholder="Find a subject, e.g. bicycle"
              value={query}
              onChange={e => change(e.currentTarget.value)}
              disabled={!!pending}
            />
            <button aria-label="Find subject" disabled={!query.trim() || !!pending}>
              <Search />
            </button>
          </form>
        </>
      )}
      {pending ? (
        <div className="hx-subject-status">
          <span role="status">Finding {pending}…</span>
          <button onClick={cancel}>Stop</button>
        </div>
      ) : shape ? (
        <div className="hx-subject-status">
          <span title={shape.label}>{shape.label}</span>
          {local && (
            <button title="Find this subject again in this photo" onClick={() => find(shape.label)}>
              <RotateCw />
              Find again
            </button>
          )}
          <button aria-label="Remove subject" onClick={remove}>
            <X />
          </button>
        </div>
      ) : (
        <p>
          {local
            ? 'Uses this Mac. Your photo stays here.'
            : 'Open the local Studio to find a new subject.'}
        </p>
      )}
      {shape && !pending && (
        <label
          onPointerDown={() => {
            drag.current = 'start';
          }}
          onLostPointerCapture={() => {
            drag.current = 'idle';
          }}
          onPointerUp={() => {
            drag.current = 'idle';
          }}
          onPointerCancel={() => {
            drag.current = 'idle';
          }}
          onKeyDown={() => {
            drag.current = 'idle';
          }}
          onBlur={() => {
            drag.current = 'idle';
          }}
        >
          Feather<output>{shape.feather ?? 0}</output>
          <Range
            label="Subject feather"
            min={0}
            max={MAX_FEATHER}
            step={1}
            value={shape.feather ?? 0}
            change={v => {
              tune(v, drag.current === 'moving');
              if (drag.current !== 'idle') drag.current = 'moving';
            }}
          />
        </label>
      )}
    </div>
  );
}

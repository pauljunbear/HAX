import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RotateCcw } from 'lucide-react';
import { inactiveReason } from '@/lib/effects/activeControls';
import { keyValue, OPACITY, parameters, type Parameter } from '@/lib/keyframes';
import { stepFor } from './catalogChoices';
import { type Edit, layerKey, replaceLayer } from './document';

function labelFor(p: Parameter) {
  if (p.id === OPACITY) return 'Strength';
  if (p.id === 'matrixSize') return 'Matrix size';
  if (p.label === 'Strength' || p.label === 'Strength (%)') return 'Effect strength';
  return p.label;
}

function choices(p: Parameter) {
  if (p.id === 'matrixSize')
    return [2, 4, 8].map(value => ({ value, name: value + ' × ' + value }));
  const names = p.names ?? (p.min === 0 && p.max === 1 && p.step === 1 ? ['Off', 'On'] : undefined);
  return names?.map((name, value) => ({ name, value }));
}

function ParameterMenu({
  options,
  current,
  choose,
}: {
  options: Parameter[];
  current: Parameter;
  choose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    function dismiss(event: PointerEvent) {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  const label = labelFor(current);
  if (options.length === 1) return <span className="q-dial-label">{label}</span>;
  return (
    <div className="q-dial-picker">
      <button
        type="button"
        className="q-dial-label"
        ref={trigger}
        aria-haspopup="menu"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-label={'Choose adjustment, ' + label}
        title={current.description || 'Choose adjustment'}
        onMouseDown={e => {
          // Keep focus in the menu until click, so the blur handler cannot reopen it.
          if (open) e.preventDefault();
        }}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={e => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
      >
        <span>{label}</span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <div
          id={id}
          ref={menu}
          className="q-dial-menu"
          role="menu"
          aria-label="Adjustment"
          onBlur={e => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
          }}
          onKeyDown={e => {
            const items = Array.from(e.currentTarget.querySelectorAll('button'));
            const index = items.indexOf(e.target as HTMLButtonElement);
            const n = items.length;
            const targets: Record<string, number> = {
              ArrowDown: (index + 1) % n,
              ArrowUp: (index + n - 1) % n,
              Home: 0,
              End: n - 1,
            };
            if (e.key !== 'Escape' && !(e.key in targets)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') close();
            else items[targets[e.key]].focus();
          }}
        >
          {options.map(p => (
            <button
              type="button"
              key={p.id}
              role="menuitemradio"
              aria-checked={current.id === p.id}
              tabIndex={-1}
              title={p.description}
              onClick={() => {
                choose(p.id);
                close();
              }}
            >
              {labelFor(p)}
              {current.id === p.id && <Check aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function QuickDial({ edit, set }: { edit: Edit; set: (edit: Edit) => void }) {
  const layer = edit.recipe.layers[edit.active];
  const key = layerKey(layer);
  const [selection, select] = useState({ key, id: OPACITY });
  const [failure, warn] = useState<{ edit: Edit; message: string }>();
  const controls = useMemo(() => {
    // Put layer strength first. An effect may have its own opacity setting too.
    return parameters(layer.effectId).sort(
      (a, b) => Number(b.id === OPACITY) - Number(a.id === OPACITY)
    );
  }, [layer.effectId]);
  const active = useMemo(
    () => controls.filter(p => !inactiveReason(layer.effectId, p.id, layer.settings)),
    [controls, layer.effectId, layer.settings]
  );
  const current = active.find(p => selection.key === key && p.id === selection.id) ?? active[0];
  const { id, min, max, step, defaultValue } = current;
  const value = keyValue(layer, id) ?? defaultValue;
  const label = labelFor(current);
  const options = choices(current);
  const hex = current.color ? '#' + value.toString(16).padStart(6, '0') : undefined;
  const text =
    id === OPACITY ? Number((100 * value).toFixed(2)) + '%' : String(Number(value.toFixed(4)));

  function change(next: number) {
    if (value === next) return;
    const patch =
      id === OPACITY ? { opacity: next } : { settings: { ...layer.settings, [id]: next } };
    let updated: Edit;
    try {
      updated = replaceLayer(edit, edit.active, patch);
    } catch (error) {
      warn({
        edit,
        message: error instanceof Error ? error.message : 'Could not change this adjustment.',
      });
      return;
    }
    warn(undefined);
    set(updated);
  }

  return (
    <div className="q-dial">
      <ParameterMenu
        options={active}
        current={current}
        choose={id => {
          select({ key, id });
          warn(undefined);
        }}
      />
      {options ? (
        <select aria-label={label} value={value} onChange={e => change(Number(e.target.value))}>
          {options.map(option => (
            <option key={option.value} value={option.value}>
              {option.name}
            </option>
          ))}
        </select>
      ) : current.color ? (
        <label className="q-dial-color">
          {hex}
          <input
            type="color"
            aria-label={label}
            value={hex}
            onChange={e => change(parseInt(e.target.value.slice(1), 16))}
          />
        </label>
      ) : (
        <div className="q-dial-ruler">
          <span style={{ left: (100 * (value - min)) / (max - min) + '%' }} />
          <input
            aria-label={label}
            aria-valuetext={text}
            type="range"
            min={min}
            max={max}
            step={stepFor(value, min, step)}
            value={value}
            onChange={e => change(e.currentTarget.valueAsNumber)}
            onDoubleClick={() => change(defaultValue)}
          />
        </div>
      )}
      <button
        type="button"
        className="q-dial-reset"
        title={'Reset ' + label}
        aria-label={'Reset ' + label}
        disabled={value === defaultValue}
        onClick={e => {
          e.currentTarget.parentElement?.querySelector<HTMLElement>('input, select')?.focus();
          change(defaultValue);
        }}
      >
        {options || current.color ? <RotateCcw aria-hidden /> : text}
      </button>
      {failure?.edit === edit && <span role="alert">{failure.message}</span>}
    </div>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { effectsConfig } from '@/lib/effects';
import { DITHER_FIXED_PALETTES } from '@/lib/effects/dithering';
import { ENGRAVING_PALETTES } from '@/lib/effects/engraving';
import { RISO_PALETTES } from '@/lib/effects/risograph';
import { TURING_PALETTES } from '@/lib/effects/turingPrint';
import { PLOTTER_PALETTES } from '@/lib/effects/plotterFlow';
import { STIPPLE_PALETTES } from '@/lib/effects/stippleField';
import { KINETIC_PALETTES } from '@/lib/effects/kineticType';
import { THREAD_PALETTES } from '@/lib/effects/threadLoom';
import { THIN_FILM_SWATCHES } from '@/lib/effects/thinFilm';
import { BLIND_DEBOSS_SWATCHES } from '@/lib/effects/blindDeboss';
import { ALT_DARKROOM_SWATCHES } from '@/lib/effects/altDarkroom';
import { variantNames } from '@/lib/presets';
import { type Edit, layerKey, replaceLayer } from './document';

type RGB = readonly [number, number, number];
type Swatch = { colors?: readonly string[]; adaptive?: boolean };

const rgbHex = ([r, g, b]: RGB) =>
  '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');

const ASCII_SWATCHES: Record<number, readonly string[]> = {
  0: ['#161513', '#f7f4ec'],
  1: ['#f5f3ee', '#121211'],
  4: ['#52ff86', '#08140c'],
  5: ['#ffb547', '#140e06'],
};

const MONO_SWATCHES: Record<number, readonly string[]> = {
  0: ['#222222', '#e5e5e5'],
  1: ['#4b3621', '#e8d8c0'],
  2: ['#163a5f', '#d7eef7'],
  3: ['#1e2a3a', '#d8e4f0'],
  4: ['#3b2a1e', '#f4e6d2'],
};

const HEATMAP_SWATCHES: Record<number, readonly string[]> = {
  0: ['#2563eb', '#22c55e', '#ef4444'],
  1: ['#140b34', '#c43c4e', '#fcffa4'],
  2: ['#111111', '#888888', '#f5f5f5'],
  3: ['#440154', '#21918c', '#fde725'],
};

function swatchFor(effectId: string, key: string, value: number): Swatch | undefined {
  if (effectId === 'advancedDithering' && key === 'palette') {
    if (value === 6 || value === 7) return { adaptive: true };
    const pal = DITHER_FIXED_PALETTES[value];
    if (!pal) return undefined;
    const picks =
      pal.length <= 3 ? pal : [pal[0], pal[Math.floor(pal.length / 2)], pal[pal.length - 1]];
    return { colors: picks.map(rgbHex) };
  }
  if (effectId === 'risoPrint' && key === 'palette') {
    const spec = RISO_PALETTES[value];
    if (!spec) return undefined;
    return { colors: spec.inks.slice(0, 3).map(rgbHex) };
  }
  if (effectId === 'engraving' && key === 'palette') {
    const spec = ENGRAVING_PALETTES[value];
    if (!spec) return undefined;
    return { colors: [rgbHex(spec.ink), rgbHex(spec.paper)] };
  }
  if (effectId === 'asciiArt' && key === 'colorMode') {
    if (value === 2 || value === 3) return { adaptive: true };
    const colors = ASCII_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  if (effectId === 'unifiedMono' && key === 'tone') {
    const colors = MONO_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  if (effectId === 'heatmap' && key === 'gradientType') {
    const colors = HEATMAP_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  if (effectId === 'turingPrint' && key === 'palette') {
    if (value === 5) return { adaptive: true };
    const spec = TURING_PALETTES[value];
    if (!spec) return undefined;
    return {
      colors: spec.accent
        ? [rgbHex(spec.ink), rgbHex(spec.accent), rgbHex(spec.paper)]
        : [rgbHex(spec.ink), rgbHex(spec.paper)],
    };
  }
  if (effectId === 'plotterFlow' && key === 'palette') {
    if (value === 4) return { adaptive: true };
    const spec = PLOTTER_PALETTES[value];
    return spec ? { colors: [rgbHex(spec.ink), rgbHex(spec.paper)] } : undefined;
  }
  if (effectId === 'stippleField' && key === 'palette') {
    if (value === 4) return { adaptive: true };
    const spec = STIPPLE_PALETTES[value];
    return spec ? { colors: [rgbHex(spec.ink), rgbHex(spec.paper)] } : undefined;
  }
  if (effectId === 'kineticType' && key === 'palette') {
    if (value === 4 || value === 5) return { adaptive: true };
    const spec = KINETIC_PALETTES[value];
    return spec ? { colors: [rgbHex(spec.ink), rgbHex(spec.paper)] } : undefined;
  }
  if (effectId === 'threadLoom' && key === 'palette') {
    const spec = THREAD_PALETTES[value];
    if (!spec) return undefined;
    return {
      colors: spec.accent
        ? [rgbHex(spec.ink), rgbHex(spec.accent), rgbHex(spec.paper)]
        : [rgbHex(spec.ink), rgbHex(spec.paper)],
    };
  }
  if (effectId === 'thinFilm' && key === 'mode') {
    const colors = THIN_FILM_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  if (effectId === 'blindDeboss' && key === 'material') {
    const colors = BLIND_DEBOSS_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  if (effectId === 'altDarkroom' && key === 'process') {
    const colors = ALT_DARKROOM_SWATCHES[value];
    return colors ? { colors } : undefined;
  }
  return undefined;
}

function shortGroupLabel(effectId: string, key: string): string {
  const setting = effectsConfig[effectId]?.settings?.find(s => s.id === key);
  const raw = setting?.label.split(' (0=')[0] ?? key;
  if (raw === 'Algorithm') return 'Pattern';
  if (raw === 'Color Mode') return 'Color';
  if (raw === 'Ink & Paper') return 'Ink';
  if (raw === 'Ink Set') return 'Inks';
  if (raw === 'Glyph Set') return 'Glyphs';
  if (raw === 'Block Size') return 'Block';
  return raw;
}

type Group = { key: string; label: string; names: string[] };

export function QuickPills({ edit, set }: { edit: Edit; set: (edit: Edit) => void }) {
  const layer = edit.recipe.layers[edit.active];
  const lKey = layer ? layerKey(layer) : null;
  const panelId = useId();
  const groups = useMemo<Group[]>(() => {
    if (!layer || !layer.visible || layer.animation) return [];
    const variants = variantNames(layer.effectId);
    return Object.entries(variants)
      .filter(([, names]) => names.length >= 2 && names.length <= 16)
      .slice(0, 2)
      .map(([key, names]) => ({
        key,
        label: shortGroupLabel(layer.effectId, key),
        names,
      }));
  }, [layer]);

  const [choice, setChoice] = useState<{ key: object | null; group: string }>({
    key: null,
    group: '',
  });
  const activeGroup = groups.find(g => choice.key === lKey && g.key === choice.group) ?? groups[0];
  const railRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);

  const currentVal =
    layer && activeGroup
      ? Math.floor(
          layer.settings[activeGroup.key] ??
            effectsConfig[layer.effectId]?.settings?.find(s => s.id === activeGroup.key)
              ?.defaultValue ??
            0
        )
      : 0;

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const sync = () => {
      const canScroll = rail.scrollWidth > rail.clientWidth + 2;
      setOverflows(canScroll);
      if (!canScroll) {
        rail.scrollLeft = 0;
        return;
      }
      const selected = rail.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!selected) return;
      const target = selected.offsetLeft - rail.clientWidth / 2 + selected.clientWidth / 2;
      rail.scrollLeft = Math.max(0, Math.min(rail.scrollWidth - rail.clientWidth, target));
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(rail);
    return () => ro.disconnect();
  }, [activeGroup?.key, lKey, currentVal]);

  if (!layer || !activeGroup) return null;

  function pick(value: number) {
    if (value === currentVal) return;
    set(
      replaceLayer(edit, edit.active, {
        settings: { ...layer.settings, [activeGroup.key]: value },
      })
    );
  }

  return (
    <div className="q-pills-bar" role="region" aria-label={activeGroup.label + ' presets'}>
      {groups.length > 1 && (
        <div
          className="q-pills-switch"
          role="tablist"
          aria-label="Variant category"
          onKeyDown={e => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const idx = groups.findIndex(g => g.key === activeGroup.key);
            const nextIdx =
              (idx + (e.key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length;
            setChoice({ key: lKey, group: groups[nextIdx].key });
            const tabs = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
            );
            tabs[nextIdx]?.focus();
          }}
        >
          {groups.map(group => {
            const selected = group.key === activeGroup.key;
            return (
              <button
                key={group.key}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                onClick={() => setChoice({ key: lKey, group: group.key })}
              >
                {group.label}
              </button>
            );
          })}
        </div>
      )}
      <div
        id={panelId}
        ref={railRef}
        className="q-pills-rail"
        data-overflow={overflows || undefined}
        role={groups.length > 1 ? 'tabpanel' : 'group'}
        aria-label={activeGroup.label}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
          const idx = buttons.indexOf(e.target as HTMLButtonElement);
          if (idx < 0) return;
          const next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
          pick(next);
        }}
      >
        {activeGroup.names.map((name, value) => {
          const swatch = swatchFor(layer.effectId, activeGroup.key, value);
          return (
            <button
              key={name}
              type="button"
              className="q-pill"
              aria-pressed={currentVal === value}
              onClick={() => pick(value)}
            >
              {swatch?.adaptive && (
                <span className="q-swatch q-swatch-adaptive" aria-hidden="true" />
              )}
              {swatch?.colors && (
                <span className="q-swatches" aria-hidden="true">
                  {swatch.colors.map((hex, i) => (
                    <span key={i} className="q-swatch" style={{ background: hex }} />
                  ))}
                </span>
              )}
              <span>{name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

import { changes, variantNames } from '../src/lib/presets';
import { effectsConfig, getEffectCategory, hiddenLegacyEffects } from '../src/lib/effects';
import { BASE_LOOKS, type LookLayer } from '../src/lib/looks/looks';
import { MIXES } from '../src/lib/looks/mixes';

type Settings = Record<string, number>;

export type Study = {
  slug: string;
  title: string;
  group: 'Mixes' | 'Looks' | 'Filters' | 'Film' | 'Presets' | 'Legacy';
  caption: string;
  layers: LookLayer[];
  tuned?: Settings;
};

function layer(effectId: string, settings: Settings = {}): LookLayer {
  return { effectId, settings, opacity: 1 };
}

export function studies(): Study[] {
  const result: Study[] = [
    ...MIXES.map(({ id, name, blurb, layers }) => ({
      group: 'Mixes' as const,
      slug: id,
      title: name,
      caption: blurb,
      layers,
    })),
    ...BASE_LOOKS.map(({ id, name, blurb, layers }) => ({
      group: 'Looks' as const,
      slug: 'look-' + id,
      title: name,
      caption: blurb,
      layers,
    })),
  ];

  for (const [id, config] of Object.entries(effectsConfig)) {
    const group = hiddenLegacyEffects.has(id) ? 'Legacy' : 'Filters';
    const slug = id.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    const caption = getEffectCategory(id) || config.category;
    result.push({
      slug: 'effect-' + slug,
      title: config.label,
      group,
      caption,
      layers: [layer(id)],
      tuned: changes[id],
    });
    const variants = variantNames(id);
    for (const [setting, names] of Object.entries(variants)) {
      names.forEach((title, index) =>
        result.push({
          slug: 'effect-' + slug + '-' + setting.toLowerCase() + '-' + index,
          title,
          group: id === 'unifiedFilm' ? 'Film' : 'Presets',
          caption: config.label,
          layers: [layer(id, { [setting]: index })],
        })
      );
    }
  }
  return result;
}

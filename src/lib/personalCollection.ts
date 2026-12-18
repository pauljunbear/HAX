import { finishSettings, type Reading } from './development';
import { stock, type FilmStock } from './personalStocks';
import { myPrint, type PrintProfile } from './printProfile';

export function personalCollection(reading: Reading, profile?: PrintProfile): FilmStock[] {
  const { monochrome, fineDetail, mid } = reading;
  const print = profile
    ? myPrint(reading, profile)
    : { ...finishSettings('Metered', reading), precision: 1 };
  if (monochrome) {
    print.paper = 0;
    print.crossover = 0;
  }

  return [
    stock(
      'film-contact',
      'Contact',
      'Fine grain and a gentle curve that keeps the original light.',
      monochrome ? 'acros100' : 'portra160',
      { strength: monochrome ? 100 : 70, grain: fineDetail ? 35 : 70, halation: 30, seed: 160 },
      { effectId: 'darkroom', settings: print }
    ),
    stock(
      'film-window',
      'Window',
      'Open shadows and soft light around the whites.',
      monochrome ? 'hp5' : 'pro400h',
      { strength: monochrome ? 100 : 90, grain: fineDetail ? 20 : 40, seed: 400 },
      {
        effectId: 'darkroom',
        settings: {
          ...print,
          push: print.push + (mid > 159 ? 0.25 : 0.5),
          shoulder: Math.min(100, print.shoulder + 12),
          bloom: print.bloom + (fineDetail ? 4 : 12),
          silver: Math.round(print.silver * 0.6),
        },
      }
    ),
    stock(
      'film-afterlight',
      'Afterlight',
      'Deeper middle tones and a more visible grain.',
      monochrome ? 'trix400' : 'kodachrome200',
      { strength: monochrome ? 100 : 70, grain: fineDetail ? 65 : 130, seed: 200 },
      {
        effectId: 'darkroom',
        settings: {
          ...print,
          push: print.push - (mid < 78 ? 0.25 : 0.5),
          silver: Math.min(100, print.silver + (fineDetail ? 6 : 15)),
          bloom: Math.round(print.bloom * 0.65),
        },
      }
    ),
  ];
}

import { KODAK_NEGATIVE_STOCKS } from './film/stocks/kodak-negative';
import { KODAK_SLIDE_STOCKS } from './film/stocks/kodak-slide';
import { FUJI_STOCKS } from './film/stocks/fuji';
import { CINEMA_STOCKS } from './film/stocks/cinema';
import { BW_STOCKS } from './film/stocks/bw';

export const FILM_STOCKS = [
  ...KODAK_NEGATIVE_STOCKS,
  ...KODAK_SLIDE_STOCKS,
  ...FUJI_STOCKS,
  ...CINEMA_STOCKS,
  ...BW_STOCKS,
];

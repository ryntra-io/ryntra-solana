import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The words of the day's ladder over the «Predictions» shelf, in English and Ukrainian: the block's name, a coin's end
 * and the time left to it, a threshold with its chance, and the way to a long with a floor.
 */
export const LADDER = words(
  {
    title: 'Today’s ladder',
    rows: 'Price levels of the day',
    until: (time: string) => `until ${time} UTC`,
    left: (time: string) => `${time} left`,
    unitD: 'd',
    unitH: 'h',
    unitM: 'm',
    unitS: 's',
    above: (coin: string, threshold: string) => `${coin} above ${threshold}`,
    chanceOf: (chance: string) => `Yes ${chance}`,
    floor: 'Long with a floor',
    near: 'Nearest to the price',
    none: '—',
  },
  {
    title: 'Драбина дня',
    rows: 'Рівні ціни на сьогодні',
    until: (time: string) => `до ${time} UTC`,
    left: (time: string) => `лишилось ${time}`,
    unitD: 'д',
    unitH: 'г',
    unitM: 'хв',
    unitS: 'с',
    above: (coin: string, threshold: string) => `${coin} вище ${threshold}`,
    chanceOf: (chance: string) => `Так ${chance}`,
    floor: 'Лонг із підлогою',
    near: 'Найближче до ціни',
    none: '—',
  },
);

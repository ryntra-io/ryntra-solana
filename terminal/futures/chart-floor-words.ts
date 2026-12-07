import { words } from '../../city/lib/i18n/dict.ts';

/**
 * The words the futures chart says about the prediction markets on its coin: the floor's line, the position's floor and
 * the day's odds on the markets' lines. A price, a moment and a chance — never a promise. The floor pays on the price AT
 * its market's end, not on the path to it: its words say «at», never «until».
 */
export const CHART_FLOOR = words(
  {
    /** The floor's line on the chart: «Floor $72.00 at 22:00». */
    floor: (price: string, at: string) => `Floor ${price} at ${at}`,
    /** The position's floor under the chart, as the line says it. */
    held: (price: string, at: string) => `Floor ${price} at ${at}`,
    /** The same once the shelf no longer lists the market's end. */
    heldPlain: (price: string) => `Floor ${price}`,
    heldLabel: (floor: string) => `${floor}, paid on the price at the market's end: open its market`,
    /** A market's chance on its line, its own question strictly above: «35% > $74.00 · 22:00». */
    odds: (chance: string, price: string, at: string) => `${chance} > ${price} · ${at}`,
    /** The same for a market that asks «below». */
    oddsBelow: (chance: string, price: string, at: string) => `${chance} < ${price} · ${at}`,
    /** The chart's switch for the odds. */
    switch: 'Odds',
    switchLabel: "Show the day's odds on the chart",
  },
  {
    floor: (price: string, at: string) => `Підлога ${price} о ${at}`,
    held: (price: string, at: string) => `Підлога ${price} о ${at}`,
    heldPlain: (price: string) => `Підлога ${price}`,
    heldLabel: (floor: string) => `${floor}, виплата за ціною в кінці ринку: відкрити її ринок`,
    odds: (chance: string, price: string, at: string) => `${chance} > ${price} · ${at}`,
    oddsBelow: (chance: string, price: string, at: string) => `${chance} < ${price} · ${at}`,
    switch: 'Шанси',
    switchLabel: 'Показати шанси дня на графіку',
  },
);

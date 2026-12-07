import { words } from '../../../city/lib/i18n/dict.ts';
import type { Edge } from './model.ts';

/** The side of the line in words: the bet that also wins at the line itself says so. */
const SIDE_EN: Readonly<Record<Edge, string>> = { '<': 'below', '≤': 'at or below', '>': 'above', '≥': 'at or above' };
const SIDE_UK: Readonly<Record<Edge, string>> = { '<': 'нижче', '≤': 'не вище', '>': 'вище', '≥': 'не нижче' };

/**
 * The words of the payoff picture under «With a floor», on the Review and under «Cover with a bet»: the two lines'
 * names, the prices the axis names, and one plain line of what the bet does. What it pays and what it costs — never a
 * promise of a result.
 */
export const PAYOFF = words(
  {
    label: 'What the position comes to at each price when the market ends',
    perp: 'Perp',
    withFloor: 'With floor',
    withBet: 'With the bet',
    entry: 'Entry',
    floor: 'Floor',
    line: 'Line',
    stop: 'Stop',
    liquidation: 'Liquidation',
    headline: (edge: Edge, line: string, at: string, wins: string, stake: string) => `If the price is ${SIDE_EN[edge]} ${line} at ${at}, the bet pays ${wins}; it costs ${stake}`,
  },
  {
    label: 'Скільки дасть позиція за кожної ціни на кінець ринку',
    perp: 'Перп',
    withFloor: 'З підлогою',
    withBet: 'Зі ставкою',
    entry: 'Вхід',
    floor: 'Підлога',
    line: 'Поріг',
    stop: 'Стоп',
    liquidation: 'Ліквідація',
    headline: (edge: Edge, line: string, at: string, wins: string, stake: string) => `Якщо о ${at} ціна буде ${SIDE_UK[edge]} ${line} — ставка виплатить ${wins}; вона коштує ${stake}`,
  },
);

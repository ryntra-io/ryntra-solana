import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The words of the floor said or linked: the agent's card («Long SOL 5x · $50 · with a floor»), the Market's ready
 * sentence, the one quiet line when no market stands for a floor now, and the one action on a price market's page.
 */
export const SAY_FLOOR = words(
  {
    tag: 'with a floor',
    tagAt: (line: string) => `floor ${line}`,
    sentence: (coin: string) => `Long ${coin} with a floor`,
    none: 'No market for a floor right now',
    fromMarket: 'Perp with this floor',
  },
  {
    tag: 'з підлогою',
    tagAt: (line: string) => `підлога ${line}`,
    sentence: (coin: string) => `Лонг ${coin} з підлогою`,
    none: 'Ринку для підлоги зараз немає',
    fromMarket: 'Перп із цією підлогою',
  },
);

import { words } from '../../../city/lib/i18n/dict.ts';

/**
 * The words of a position in any Meteora pool put in with its own two coins, beside the Earn ticket's own
 * (`terminal/earn/words.ts`, read only): the second field, what the wallet lacks, the pool's space that does not come
 * back, a price far from the market's, and what stands behind «i». A person's words, never the program's; no promise of
 * income.
 */
export const TWO_COIN = words(
  {
    first: 'You put in',
    second: 'And',
    follows: 'The second amount follows the pool’s price: both coins go in at its proportion.',
    oneSide: 'One coin alone is fine: the range waits on its side of the price and starts earning when the price reaches it.',
    noSwap: 'Nothing swapped',
    twoCoins: 'Both coins go in as they are, from your wallet — nothing is swapped and Ryntra adds no fee.',
    short: (symbol: string) => `Not enough ${symbol} in the wallet.`,
    shortSol: 'Keep some SOL aside for the position’s deposit and the network.',
    get: (symbol: string) => `Get ${symbol}`,
    kept: 'Pool space',
    keptBack: 'does not come back',
    partial: 'Part of it does not fit the pool’s proportion and stays in your wallet.',
    far: 'The pool’s price stands away from the market’s',
    farWhy: 'Arbitrage brings it back, and part of the difference comes out of a new deposit. A smaller amount, or a deeper pool of the pair, keeps it small.',
    curve: 'The whole price curve',
    closed: 'New deposits here are switched off now — taking fees and leaving stay open.',
    exitWhy: 'Take the fees, leave or close the position in Earn → My positions, whenever you want.',
    noRead: 'This pool could not be read right now.',
    units: 'This pool’s coins read in other units on the chain right now — nothing was sent. Try again in a moment.',
    again: 'Try again',
    limitHere: 'A limit order in this pool earns its fees — in any coin of the pool.',
  },
  {
    first: 'Вносиш',
    second: 'І',
    follows: 'Друга сума йде за ціною пулу: обидві монети лягають у його пропорції.',
    oneSide: 'Можна й одну монету: діапазон чекає на своєму боці ціни й заробляє, щойно ціна до нього дійде.',
    noSwap: 'Без обміну',
    twoCoins: 'Обидві монети лягають як є, з твого гаманця — нічого не обмінюється, і Ryntra не бере комісії.',
    short: (symbol: string) => `Бракує ${symbol} у гаманці.`,
    shortSol: 'Залиш трохи SOL на депозит позиції й мережу.',
    get: (symbol: string) => `Отримати ${symbol}`,
    kept: 'Місце в пулі',
    keptBack: 'не повертається',
    partial: 'Частина не вкладається в пропорцію пулу й лишається в гаманці.',
    far: 'Ціна пулу стоїть осторонь ринкової',
    farWhy: 'Арбітраж повертає її, і частина різниці виходить із нового внеску. Менша сума чи глибший пул тієї ж пари тримають її малою.',
    curve: 'Уся крива ціни',
    closed: 'Нові внески тут зараз вимкнено — забрати комісії й вийти можна завжди.',
    exitWhy: 'Забрати комісії, вийти чи закрити позицію — у «Заробіток» → «Мої позиції», коли захочеш.',
    noRead: 'Пул зараз не прочитався.',
    units: 'Монети цього пулу зараз читаються в мережі в інших одиницях — нічого не надіслано. Спробуй за хвилину.',
    again: 'Ще раз',
    limitHere: 'Лімітка в цьому пулі заробляє його комісії — у будь-якій монеті пулу.',
  },
);

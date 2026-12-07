import type { Flight, Quick } from '../../city/lib/exchange/store.ts';

/**
 * An exit in one tap from its own row (the device's key signs it): the row's name in the store, what the row says while
 * its exit is on its way, and the one line the table says of what it came to. Pure: the words and the figures' writing
 * are handed in.
 */

/** A row's name among the exits on their way: a position's actions share one, each order has its own. */
export const exitKey = {
  position: (rowKey: string): string => `pos:${rowKey}`,
  order: (rowKey: string): string => `ord:${rowKey}`,
} as const;

/** Which table a line belongs under. */
export const exitScope = (key: string): 'pos' | 'ord' | null => (key.startsWith('pos:') ? 'pos' : key.startsWith('ord:') ? 'ord' : null);

type FlightWords = Readonly<{ closingNow: string; cancellingNow: string; settingNow: string; sentNow: string }>;

/** What a row says in place of its actions while its exit is built, signed and on its way. */
export function flightWord(flight: Pick<Flight, 'intent' | 'stage'>, fw: FlightWords): string {
  if (flight.stage === 'sent') return fw.sentNow;
  return flight.intent.kind === 'close' ? fw.closingNow : flight.intent.kind === 'protect' ? fw.settingNow : fw.cancellingNow;
}

export type QuickSay = Readonly<{
  words: Readonly<{
    closedAt: (size: string, price: string) => string;
    closedPnl: (size: string, price: string, pnl: string) => string;
    closedSize: (size: string) => string;
    confirmedWait: string;
    confirmedLate: string;
    sentUnsure: string;
    priceMoved: string;
    outFailed: string;
    onlyFee: string;
    nothingFilled: string;
    outCancelled: string;
    outSet: string;
    broken: string;
  }>;
  /** The engine's refusal in a person's words (`city/lib/exchange/refusals.ts`). */
  refusal: (code: string) => string;
  size: (units: number, symbol: string) => string;
  price: (usd: number | null, symbol: string) => string;
  money: (usd: number) => string;
}>;

export type QuickLine = Readonly<{ text: string; tone: 'ok' | 'warn' | 'error'; signature: string | null; settled: boolean }>;

/**
 * The one line of a one-tap exit: what filled and at what price with its result, that a cancel or a stop went through,
 * that the chain confirmed it and the fill is still being read — or, in a person's words, why nothing was sent.
 * `settled` — the line will not change any more.
 */
export function quickLine(quick: Quick, say: QuickSay): QuickLine {
  const w = say.words;
  if (!quick.ok) {
    if (quick.code === 'PRICE_MOVED') return { text: w.priceMoved, tone: 'warn', signature: null, settled: true };
    if (quick.code === 'LOST') return { text: w.sentUnsure, tone: 'warn', signature: null, settled: true };
    if (quick.code === 'BROKEN') return { text: w.broken, tone: 'error', signature: null, settled: true };
    return { text: say.refusal(quick.code), tone: 'error', signature: null, settled: true };
  }
  const { review, receipt } = quick;
  const signature = receipt.signature;
  switch (receipt.outcome) {
    case 'failed':
      return { text: `${w.outFailed} · ${w.onlyFee}`, tone: 'error', signature, settled: true };
    case 'pending':
      if (quick.reading) return { text: w.confirmedWait, tone: 'ok', signature, settled: false };
      return quick.landed ? { text: w.confirmedLate, tone: 'ok', signature, settled: true } : { text: w.sentUnsure, tone: 'warn', signature, settled: true };
    case 'set':
      return { text: w.outSet, tone: 'ok', signature, settled: true };
    case 'cancelled':
      return review.kind === 'reduce' ? { text: w.nothingFilled, tone: 'warn', signature, settled: true } : { text: w.outCancelled, tone: 'ok', signature, settled: true };
    default: {
      const fills = receipt.fills;
      if (!fills) return { text: w.closedSize(say.size(Number(review.sizeUnits), review.symbol)), tone: 'ok', signature, settled: true };
      const size = say.size(fills.sizeUnits, review.symbol);
      const price = say.price(fills.averageUsd, review.symbol);
      return { text: fills.realizedPnlUsd === null ? w.closedAt(size, price) : w.closedPnl(size, price, say.money(fills.realizedPnlUsd)), tone: 'ok', signature, settled: true };
    }
  }
}

import { FUTURES_PATH } from './path.ts';

/** The market a perpetual opens on: Solana's own, as the Exchange always did. */
export const DEFAULT_MARKET = 'SOL';

/** A market's symbol as an address carries it: letters and digits only, Phoenix's own spelling kept. */
const SYMBOL = /^[A-Za-z0-9]{1,20}$/;

/** The market named by an address part, or null for none or anything that is no market's symbol. */
export function symbolOf(part: string | null | undefined): string | null {
  if (typeof part !== 'string') return null;
  let text: string;
  try {
    text = decodeURIComponent(part).trim();
  } catch {
    // A broken escape is no market's symbol: the page answers 404, never 500.
    return null;
  }
  return SYMBOL.test(text) ? text.toUpperCase() : null;
}

/** A market's own address: `/futures/SOL`. */
export const futuresHref = (symbol: string): string => `${FUTURES_PATH}/${encodeURIComponent(symbol.toUpperCase())}`;

/**
 * The perpetuals whose asset is a coin of Solana with its own logo in the engine's catalogue (Jupiter's picture through
 * `/api/spot/icon`, SOL through `/api/icon`): only those named the same here and there. Every other market shows its
 * first letter — a logo is never borrowed from a coin it is not.
 */
const LOGO_MINTS: Readonly<Record<string, string>> = {
  SOL: 'So11111111111111111111111111111111111111112',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  TRUMP: '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN',
  PENGU: '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv',
  MET: 'METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL',
};

export function marketLogo(symbol: string): string | null {
  const mint = LOGO_MINTS[symbol.toUpperCase()];
  if (!mint) return null;
  return symbol.toUpperCase() === 'SOL' ? `/api/icon/${mint}` : `/api/spot/icon?mint=${encodeURIComponent(mint)}`;
}

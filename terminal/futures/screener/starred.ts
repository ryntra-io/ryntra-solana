import { create } from 'zustand';

/**
 * «Starred» on the futures screener: the markets a person starred, kept in this browser by their Phoenix symbol, as
 * many as they like. Nothing here leaves the browser.
 */

/** Where this browser keeps the list. */
export const STARRED_KEY = 'ryntra.terminal.futures.starred.v1';

/** A market's symbol as Phoenix spells it, letters and digits; kept upper-case. */
const SYMBOL = /^[A-Za-z0-9]{1,20}$/;

export const starKey = (symbol: string): string | null => (SYMBOL.test(symbol) ? symbol.toUpperCase() : null);

/** A kept list as it is read back: symbols only, each once, in the order starred. */
export function parseStarred(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const key = typeof item === 'string' ? starKey(item) : null;
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** The list after a tap on a market's star: the market leaves it, or joins it last. */
export function toggledStar(list: readonly string[], symbol: string): string[] {
  const key = starKey(symbol);
  if (!key) return [...list];
  return list.includes(key) ? list.filter((kept) => kept !== key) : [...list, key];
}

type StarredState = { symbols: readonly string[]; read: boolean };

export const useStarred = create<StarredState>(() => ({ symbols: [], read: false }));

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Reads the kept list once the page is in a browser; another tab's star is followed as it is written. */
export function startStarred(): () => void {
  const read = () => useStarred.setState({ symbols: parseStarred(storage()?.getItem(STARRED_KEY)), read: true });
  read();
  const onStorage = (event: StorageEvent) => {
    if (event.key === STARRED_KEY) read();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/** A tap on a market's star. */
export function toggleStar(symbol: string): void {
  const symbols = toggledStar(useStarred.getState().symbols, symbol);
  useStarred.setState({ symbols, read: true });
  try {
    storage()?.setItem(STARRED_KEY, JSON.stringify(symbols));
  } catch {
    // Without storage the star lives while this page is open.
  }
}

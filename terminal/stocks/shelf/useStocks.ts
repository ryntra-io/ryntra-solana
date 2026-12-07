'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { keptStocks, STOCKS_AGAIN_MS, STOCKS_KEPT_KEY, STOCKS_READ, stocksOf, type ShelfStock } from './model';

export type StocksRead = Readonly<{
  status: 'reading' | 'ready' | 'failed';
  /** The last rows read; null until the first answer. A failed read again keeps the rows it had. */
  stocks: ShelfStock[] | null;
  /** The clock the rows' exchange states were judged at. */
  at: number;
  again: () => void;
}>;

/** The last answer this page read: the shelf opened again from «Trade» stands at once. */
let lastRead: Readonly<{ at: number; rows: unknown }> | null = null;

/** The rows the browser kept from the last read — this page's, else the stored ones — or null. */
function kept(nowMs: number): ShelfStock[] | null {
  if (lastRead) return keptStocks(lastRead, nowMs);
  try {
    return keptStocks(JSON.parse(window.localStorage.getItem(STOCKS_KEPT_KEY) ?? 'null'), nowMs);
  } catch {
    return null;
  }
}

/** Keeps the answer for the next open; a browser that keeps nothing simply reads again. */
function keep(rows: unknown, at: number) {
  lastRead = { at, rows };
  try {
    window.localStorage.setItem(STOCKS_KEPT_KEY, JSON.stringify(lastRead));
  } catch {
    // Storage full or shut: the next open reads as the first did.
  }
}

/**
 * The engine's universe of stocks, read when the shelf opens, again every minute while the page is in view and when it
 * comes back to it, and on «Try again». The exchange's state of every row is judged again on each read. The first frame
 * does not wait for the read: the rows kept from the last one (within the hour) stand until the fresh ones answer.
 */
export function useStocks(): StocksRead {
  const [state, setState] = useState<Omit<StocksRead, 'again'>>({ status: 'reading', stocks: null, at: 0 });
  const flight = useRef<AbortController | null>(null);

  const read = useCallback(() => {
    flight.current?.abort();
    const control = new AbortController();
    flight.current = control;
    setState((was) => (was.stocks ? was : { ...was, status: 'reading' }));
    fetch(STOCKS_READ, { headers: { accept: 'application/json' }, signal: control.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const now = Date.now();
        const body = (await response.json()) as unknown;
        const stocks = stocksOf(body, now);
        if (!stocks) throw new Error('shape');
        if (stocks.length > 0) keep((body as { rows: unknown }).rows, now);
        setState({ status: 'ready', stocks, at: now });
      })
      .catch(() => {
        if (control.signal.aborted) return;
        setState((was) => ({ ...was, status: 'failed' }));
      });
  }, []);

  useEffect(() => {
    const now = Date.now();
    const last = kept(now);
    if (last) setState((was) => (was.stocks ? was : { status: 'reading', stocks: last, at: now }));
    read();
    const again = () => {
      if (document.visibilityState === 'visible') read();
    };
    const timer = window.setInterval(again, STOCKS_AGAIN_MS);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
      flight.current?.abort();
    };
  }, [read]);

  return { ...state, again: read };
}

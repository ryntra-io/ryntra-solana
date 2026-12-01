'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { STOCKS_AGAIN_MS, STOCKS_READ, stocksOf, type ShelfStock } from './model';

export type StocksRead = Readonly<{
  status: 'reading' | 'ready' | 'failed';
  /** The last rows read; null until the first answer. A failed read again keeps the rows it had. */
  stocks: ShelfStock[] | null;
  /** The clock the rows' exchange states were judged at. */
  at: number;
  again: () => void;
}>;

/**
 * The engine's universe of stocks, read when the shelf opens, again every minute while the page is in view and when it
 * comes back to it, and on «Try again». The exchange's state of every row is judged again on each read.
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
        const stocks = stocksOf(await response.json(), now);
        if (!stocks) throw new Error('shape');
        setState({ status: 'ready', stocks, at: now });
      })
      .catch(() => {
        if (control.signal.aborted) return;
        setState((was) => ({ ...was, status: 'failed' }));
      });
  }, []);

  useEffect(() => {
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

'use client';

import { useCallback } from 'react';
import { useExchange } from '@/city/lib/exchange/store';
import { symbolKey, tickUsd } from '@/lib/phoenix/market-data';
import { lotPlaces } from './figures';

export type Units = Readonly<{ tick: number | null; places: number }>;

/**
 * A market's units for the eye, by its symbol: the tick its prices are written at and the decimals its sizes are counted
 * in — so a Review, an outcome and the history write a price and a size as the market itself does.
 */
export function useUnits(): (symbol: string) => Units {
  const markets = useExchange((st) => st.markets.value?.markets);
  return useCallback(
    (symbol: string) => {
      const market = markets?.find((entry) => symbolKey(entry.symbol) === symbolKey(symbol)) ?? null;
      return { tick: market ? tickUsd(market) : null, places: lotPlaces(market?.baseLotsDecimals) };
    },
    [markets],
  );
}

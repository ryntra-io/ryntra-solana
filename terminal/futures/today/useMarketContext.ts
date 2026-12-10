'use client';

import { useEffect, useState } from 'react';
import type { BriefContext, MarketContext } from '@/lib/futures-brief/context';
import { contextHref, isContext } from './market-context';

type Kept = Readonly<{ status: 'reading' | 'ready' | 'none'; value: BriefContext | null }>;

/* One read per set of markets of a round, shared by the desk's card and the phone's. */
const kept = new Map<string, Kept>();
const flying = new Map<string, Promise<Kept>>();

async function readContext(key: string, symbols: readonly string[]): Promise<Kept> {
  try {
    const response = await fetch(contextHref(symbols), { headers: { accept: 'application/json' } });
    const body: unknown = response.ok ? await response.json().catch(() => null) : null;
    return isContext(body) ? { status: 'ready', value: body } : { status: 'none', value: null };
  } catch {
    return { status: 'none', value: null };
  } finally {
    flying.delete(key);
  }
}

/**
 * The market around the round's plans, by CoinGecko (`/api/solana/futures/brief/context`): read once a round, after the
 * brief and apart from it, so the plan is on screen whatever CoinGecko does. `none` — nothing came: the card shows the
 * plan alone, no error.
 */
export function useMarketContext(round: number | null, symbols: readonly string[]): Readonly<{ status: Kept['status'] | 'idle'; of: (symbol: string) => MarketContext | null }> {
  const key = round === null || symbols.length === 0 ? null : `${round}:${symbols.join(',')}`;
  const [state, setState] = useState<Kept | null>(() => (key ? (kept.get(key) ?? null) : null));
  useEffect(() => {
    if (!key) {
      setState(null);
      return;
    }
    const had = kept.get(key);
    if (had) {
      setState(had);
      return;
    }
    setState({ status: 'reading', value: null });
    let live = true;
    const pending = flying.get(key) ?? readContext(key, symbols);
    flying.set(key, pending);
    void pending.then((got) => {
      kept.set(key, got);
      while (kept.size > 8) kept.delete(kept.keys().next().value as string);
      if (live) setState(got);
    });
    return () => {
      live = false;
    };
    // `symbols` is named by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const value = state?.value ?? null;
  return { status: state?.status ?? 'idle', of: (symbol) => value?.markets.find((market) => market.symbol === symbol) ?? null };
}

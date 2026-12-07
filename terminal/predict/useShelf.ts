'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MineRow, Numbers, PoolView, ShelfPage, ShelfPosition, ShelfSummary } from '../../lib/predictions/shelf/types.ts';
import type { NumbersSummary } from '../../lib/predictions/numbers/summary.ts';
import { RYNTRA_NUMBERS_API, SHELF_API, staleOf } from './model.ts';

/**
 * The shelf's reads: the live markets, one market's page, a wallet's positions — each read when its screen
 * opens, again on a timer while the page is in view, and on «Try again». A failed read keeps what was read before, and
 * says so: `stale` — what is shown is from an earlier read, and the last one did not come.
 */

export type Read<T> = Readonly<{ status: 'reading' | 'ready' | 'failed'; value: T | null; stale: boolean; again: () => void }>;

const AGAIN_MS = 30_000;

/** `everyMs` null — read once when the screen opens, never again by itself (`again` still reads on demand). */
export function useRead<T>(url: string | null, parse: (body: unknown) => T | null, everyMs: number | null = AGAIN_MS): Read<T> {
  const [state, setState] = useState<Readonly<{ url: string | null; status: 'reading' | 'ready' | 'failed'; value: T | null }>>({ url, status: 'reading', value: null });
  const flight = useRef<AbortController | null>(null);
  const parseRef = useRef(parse);
  parseRef.current = parse;

  const read = useCallback(() => {
    if (!url) return;
    flight.current?.abort();
    const control = new AbortController();
    flight.current = control;
    setState((was) => (was.url === url && was.value ? was : { url, status: 'reading', value: null }));
    fetch(url, { headers: { accept: 'application/json' }, signal: control.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const value = parseRef.current(await response.json());
        if (value === null) throw new Error('shape');
        setState({ url, status: 'ready', value });
      })
      .catch(() => {
        if (control.signal.aborted) return;
        setState((was) => ({ url, status: 'failed', value: was.url === url ? was.value : null }));
      });
  }, [url]);

  useEffect(() => {
    if (!url) return;
    read();
    if (everyMs === null) return () => flight.current?.abort();
    const again = () => {
      if (document.visibilityState === 'visible') read();
    };
    const timer = window.setInterval(again, everyMs);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', again);
      flight.current?.abort();
    };
  }, [url, read, everyMs]);

  const current = state.url === url ? state : { status: 'reading' as const, value: null };
  const status = url ? current.status : 'ready';
  const value = url ? current.value : null;
  return { status, value, stale: staleOf(status, value), again: read };
}

export type MarketsRead = Readonly<{ providers: readonly Readonly<{ id: string; label: string; trading: boolean | null }>[]; markets: readonly ShelfSummary[]; down: readonly string[] }>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The live markets matching `q`; `q` null — none read. `everyMs` as `useRead` takes it. */
export function useMarkets(q: string | null, everyMs: number | null = AGAIN_MS): Read<MarketsRead> {
  const params = new URLSearchParams(q?.trim() ? { q: q.trim() } : {});
  return useRead(q === null ? null : `${SHELF_API}/markets?${params}`, (body) => (isObject(body) && Array.isArray(body.markets) ? (body as MarketsRead) : null), everyMs);
}

export function usePage(provider: string, event: string): Read<ShelfPage> {
  const params = new URLSearchParams({ provider, id: event });
  return useRead(`${SHELF_API}/market?${params}`, (body) => (isObject(body) && isObject(body.event) ? (body as ShelfPage) : null), 15_000);
}

export type PositionsRead = Readonly<{ positions: readonly ShelfPosition[]; down: readonly string[] }>;

export function usePositions(owner: string | null): Read<PositionsRead> {
  return useRead(owner ? `${SHELF_API}/positions?${new URLSearchParams({ owner })}` : null, (body) => (isObject(body) && Array.isArray(body.positions) ? (body as PositionsRead) : null));
}

/** A market's pool with the wallet's own liquidity, tokens and what it can do there; read only for a connected wallet. */
export function usePool(market: string | null, owner: string | null): Read<PoolView> {
  return useRead(market && owner ? `${SHELF_API}/pool?${new URLSearchParams({ market, owner })}` : null, (body) => (isObject(body) && isObject(body.can) && typeof body.market === 'string' ? (body as PoolView) : null), 15_000);
}

export type MineRead = Readonly<{ markets: readonly MineRow[] }>;

/** The markets a wallet created and the ones it holds liquidity in. */
export function useMine(owner: string | null): Read<MineRead> {
  return useRead(owner ? `${SHELF_API}/mine?${new URLSearchParams({ owner })}` : null, (body) => (isObject(body) && Array.isArray(body.markets) ? (body as MineRead) : null));
}

/** The program's numbers, as its accounts give them; the server holds them for a minute. */
export function useNumbers(): Read<Numbers> {
  return useRead(`${SHELF_API}/numbers`, (body) => (isObject(body) && isObject(body.markets) && Array.isArray(body.collateral) ? (body as Numbers) : null), 60_000);
}

/** pm-AMM through Ryntra, as the chain holds it: the week and all time; the server and the edge hold it for a minute. */
export function useRyntraNumbers(): Read<NumbersSummary> {
  return useRead(RYNTRA_NUMBERS_API, (body) => (isObject(body) && isObject(body.week) && isObject(body.all) && Array.isArray(body.recent) ? (body as NumbersSummary) : null), 60_000);
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PARI_API, viewOf, type PariView } from '../pari/model';
import { CALLS_API, CANDLES_API, detailOf, listOf, scoreOf, type CallDetail, type CallsList, type CallsScore } from './model';

/**
 * The reads of the agent's calls: the list, one call by its number, the score, and the bars of the call's market for
 * its chart. Each is read when its screen opens, again on a timer while the page is in view, and on «Try again». A
 * failed refresh keeps what was read before and says so (`stale`); a failed first read is a failed read, never a zero.
 */

export type Status = 'reading' | 'ready' | 'failed';
export type Read<T> = Readonly<{ status: Status; value: T | null; stale: boolean; again: () => void }>;

async function readJson<T>(url: string, parse: (body: unknown) => T | null, signal: AbortSignal): Promise<T | 'gone'> {
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal, cache: 'no-store' });
  if (response.status === 404) return 'gone';
  if (!response.ok) throw new Error(String(response.status));
  const value = parse(await response.json());
  if (value === null) throw new Error('shape');
  return value;
}

function useRead<T>(url: string | null, parse: (body: unknown) => T | null, everyMs: number): Read<T | 'gone'> {
  const [state, setState] = useState<Readonly<{ url: string | null; status: Status; value: T | 'gone' | null }>>({ url, status: 'reading', value: null });
  const flight = useRef<AbortController | null>(null);
  const parseRef = useRef(parse);
  parseRef.current = parse;

  const read = useCallback(() => {
    if (!url) return;
    flight.current?.abort();
    const control = new AbortController();
    flight.current = control;
    setState((was) => (was.url === url && was.value !== null ? was : { url, status: 'reading', value: null }));
    readJson(url, (body) => parseRef.current(body), control.signal)
      .then((value) => setState({ url, status: 'ready', value }))
      .catch(() => {
        if (control.signal.aborted) return;
        setState((was) => ({ url, status: 'failed', value: was.url === url ? was.value : null }));
      });
  }, [url]);

  useEffect(() => {
    if (!url) return;
    read();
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
  return { status, value, stale: status === 'failed' && value !== null, again: read };
}

/** The calls, the newest first. */
export function useCallsList(): Read<CallsList | 'gone'> {
  return useRead<CallsList>(CALLS_API, listOf, 30_000);
}

/** One call with its rule and the figures it was read from; null number — none is asked. */
export function useCall(n: number | null): Read<CallDetail | 'gone'> {
  return useRead<CallDetail>(n === null ? null : `${CALLS_API}/${n}`, detailOf, 15_000);
}

/** The agent's score. */
export function useScore(): Read<CallsScore | 'gone'> {
  return useRead<CallsScore>(`${CALLS_API}/score`, scoreOf, 60_000);
}

/** A bar of the market's mark price: its close and when it closed (ms). */
export type Bar = Readonly<{ t: number; c: number }>;

function barsOf(value: unknown): readonly Bar[] | null {
  const mark = (value as { mark?: unknown } | null)?.mark;
  const last = (value as { last?: unknown } | null)?.last;
  const rows = Array.isArray(mark) && mark.length > 0 ? mark : Array.isArray(last) ? last : null;
  if (!rows) return null;
  return rows
    .map((row) => row as { t?: unknown; c?: unknown })
    .filter((row): row is { t: number; c: number } => typeof row.t === 'number' && typeof row.c === 'number' && Number.isFinite(row.c) && row.c > 0)
    .map((row) => ({ t: row.t, c: row.c }))
    .sort((a, b) => a.t - b.t);
}

/**
 * The market's mark price, the last day in quarter-hours, as Perps read it — the same price the call's rule reads. Up
 * to the deciding minute once it has passed, so a decided call's chart ends where its result was read.
 */
export function useBars(asset: string | null, until: number | null): Read<readonly Bar[] | 'gone'> {
  const query = asset ? new URLSearchParams({ symbol: asset, tf: '15m', ...(until !== null && until * 1000 < Date.now() ? { to: String(until * 1000 + 60_000) } : {}) }) : null;
  return useRead<readonly Bar[]>(query ? `${CANDLES_API}?${query}` : null, barsOf, 30_000);
}

/** A call's pari as the bets read it, with the wallet's own stake and moves; null vault — none is asked. */
export function usePariOf(vault: string | null, wallet: string | null): Read<PariView | 'gone'> {
  const url = vault ? `${PARI_API}/${encodeURIComponent(vault)}${wallet ? `?${new URLSearchParams({ wallet })}` : ''}` : null;
  return useRead<PariView>(url, viewOf, 10_000);
}

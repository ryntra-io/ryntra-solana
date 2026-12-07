'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PARI_API, judgeOn, pageOf, viewOf, type PariPage, type PariView } from './model';

/**
 * The reads of bets: a page of the list and the pages after it, one bet, and whether Ryntra's judge is set
 * up. Each is read when its screen opens, again on a timer while the page is in view, and on «Try again». A failed
 * refresh keeps what was read before and says so (`stale`); a failed first read is a failed read, never a zero.
 */

export type Status = 'reading' | 'ready' | 'failed';
export type Read<T> = Readonly<{ status: Status; value: T | null; stale: boolean; again: () => void }>;

/** A server answer read: the value, `'gone'` for a bet that is not there, or null for a failed read. */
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

const LIST_EVERY_MS = 30_000;
const ONE_EVERY_MS = 10_000;

/**
 * The list of bets, the pages after the first one appended on «Show more». With `wallet`, each with that wallet's stake
 * and what it can do; with `mine`, only that wallet's own, read by the wallet — not read without one.
 */
export function usePariList(wallet: string | null, mine = false): Read<PariPage> & Readonly<{ more: (() => void) | null; moreBusy: boolean }> {
  const url = mine && !wallet ? null : `${PARI_API}${wallet ? `?${new URLSearchParams(mine ? { wallet, mine: '1' } : { wallet })}` : ''}`;
  const first = useRead<PariPage>(url, pageOf, LIST_EVERY_MS);
  const [after, setAfter] = useState<Readonly<{ url: string | null; pari: readonly PariView[]; next: string | null }>>({ url, pari: [], next: null });
  const [moreBusy, setMoreBusy] = useState(false);
  const head = first.value === 'gone' ? null : first.value;
  const extra = after.url === url ? after : { url, pari: [], next: null };
  const next = extra.pari.length ? extra.next : (head?.next ?? null);
  const more = useCallback(() => {
    if (!next || moreBusy || !url) return;
    setMoreBusy(true);
    const join = url.includes('?') ? '&' : '?';
    readJson(`${url}${join}${new URLSearchParams({ after: next })}`, pageOf, new AbortController().signal)
      .then((page) => {
        if (page === 'gone') return;
        setAfter((was) => ({ url, pari: [...(was.url === url ? was.pari : []), ...page.pari], next: page.next }));
      })
      .catch(() => {})
      .finally(() => setMoreBusy(false));
  }, [next, moreBusy, url]);
  // A bet that moved between two pages stands once.
  const seen = new Set<string>();
  const pari = head ? [...head.pari, ...extra.pari].filter((p) => (seen.has(p.vault) ? false : (seen.add(p.vault), true))) : [];
  return { status: first.status, value: head ? { pari, next } : null, stale: first.stale, again: first.again, more: next ? more : null, moreBusy };
}

/** One bet, with the wallet's own stake and moves when a wallet is connected. */
export function usePari(vault: string, wallet: string | null): Read<PariView | 'gone'> {
  const url = `${PARI_API}/${encodeURIComponent(vault)}${wallet ? `?${new URLSearchParams({ wallet })}` : ''}`;
  return useRead<PariView>(url, viewOf, ONE_EVERY_MS);
}

/** Whether Ryntra's judge is set up now; null while not known — then the choice is not offered. */
export function useJudge(): boolean | null {
  const read = useRead<boolean>(`${PARI_API}/judge`, (body) => judgeOn(body), 120_000);
  return read.value === true || read.value === false ? read.value : null;
}

/** The clock in seconds, ticking every second while `on`: the countdowns' time. */
export function useNow(on = true): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

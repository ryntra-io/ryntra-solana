'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EMPTY_HISTORY, JOURNAL_PAGE_SIZE, covers, readJournal, type JournalHistory, type JournalKind, type PageAnswer, type PageRead } from '@/lib/futures-journal/read';
import { tripsFrom, type Trips } from '@/lib/futures-journal/trips';

/**
 * The journal of one wallet on Phoenix: its history read page by page through Ryntra's history route (Phoenix's public
 * reads by the address alone — no key, no signature), and the trades built from it. Kept for the visit, so the screen
 * opens again at once.
 *
 * The read follows the period on screen: it goes on by itself, a few pages a go, until the history is whole from the
 * period's start — the screen shows how far back it has come after every go — and stops when the person leaves. A very
 * long history stops at a bound of goes first: the screen then says from when it is whole, and «older» reads on.
 */

export type JournalState =
  | Readonly<{ status: 'reading' }>
  | Readonly<{ status: 'failed'; limited: boolean }>
  | Readonly<{ status: 'ready'; history: JournalHistory; trips: Trips; older: 'idle' | 'reading' | 'failed' }>;

const KEPT = new Map<string, JournalHistory>();

/** One go: five pages of fills — the screen shows what is read after each. */
const GO_PAGES = 5;
/** The goes one run makes by itself before it stops and says how far it came: thirty thousand fills. */
const GOES = 6;
const DAY_MS = 86_400_000;

async function page(wallet: string, kind: JournalKind, cursor: string | null): Promise<PageAnswer<unknown>> {
  const query = new URLSearchParams({ wallet, kind, limit: String(JOURNAL_PAGE_SIZE) });
  if (cursor) query.set('cursor', cursor);
  try {
    const answer = await fetch(`/api/solana/futures/history?${query}`, { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!answer.ok) return { ok: false, limited: answer.status === 429 };
    const body = (await answer.json()) as { trades?: unknown[]; events?: unknown[]; orders?: unknown[]; next?: unknown };
    const rows = kind === 'trades' ? body.trades : kind === 'funding' ? body.events : body.orders;
    return { ok: true, rows: Array.isArray(rows) ? rows : [], next: typeof body.next === 'string' ? body.next : null };
  } catch {
    return { ok: false, limited: false };
  }
}

const pagesOf = (wallet: string): PageRead => ((kind: JournalKind, cursor: string | null) => page(wallet, kind, cursor)) as PageRead;

const built = (history: JournalHistory): Trips => tripsFrom(history.trades, history.funding, { orders: history.orders, from: history.ordersFrom, complete: history.cursors.orders === null }, history.fundingFrom);

type Read = Readonly<{ wallet: string; history: JournalHistory | null; failed: false | { limited: boolean }; older: 'idle' | 'reading' | 'failed' }>;

/** `days` — the period on screen, counted back from now; null — the whole history. */
export function useJournal(wallet: string | null, days: number | null): Readonly<{ state: JournalState | null; reread: () => void; older: () => void }> {
  const [read, setRead] = useState<Read | null>(null);
  const [turn, setTurn] = useState(0);
  const period = useRef(days);
  /* The one run of reads alive for the wallet on screen; leaving the screen or the wallet marks it dead. */
  const run = useRef<{ dead: boolean } | null>(null);

  const start = useCallback((owner: string, forced: boolean) => {
    if (run.current && !run.current.dead) return;
    const me = { dead: false };
    run.current = me;
    const since = () => (period.current === null ? null : Date.now() - period.current * DAY_MS);
    const mine = (now: Read | null): now is Read => now !== null && now.wallet === owner;
    void (async () => {
      let history = KEPT.get(owner) ?? null;
      let force = forced;
      for (let go = 0; go < GOES; go += 1) {
        if (history && !(history.more && (force || !covers(history, since())))) break;
        if (history) setRead((now) => (mine(now) ? { ...now, older: 'reading' } : now));
        const outcome = await readJournal(pagesOf(owner), history ?? EMPTY_HISTORY, GO_PAGES, { until: force ? null : since(), alive: () => !me.dead });
        if (me.dead) return;
        if (!outcome.ok) {
          const first = history === null;
          run.current = null;
          setRead((now) => (!mine(now) ? now : first ? { wallet: owner, history: null, failed: { limited: outcome.limited }, older: 'idle' } : { ...now, older: 'failed' }));
          return;
        }
        force = false;
        history = outcome.history;
        KEPT.set(owner, history);
        const shown = history;
        setRead((now) => (mine(now) ? { wallet: owner, history: shown, failed: false, older: 'reading' } : now));
      }
      if (run.current === me) run.current = null;
      setRead((now) => (mine(now) && now.older === 'reading' ? { ...now, older: 'idle' } : now));
    })();
  }, []);

  useEffect(() => {
    if (!wallet) return;
    setRead({ wallet, history: KEPT.get(wallet) ?? null, failed: false, older: 'idle' });
    start(wallet, false);
    return () => {
      if (run.current) run.current.dead = true;
      run.current = null;
    };
  }, [wallet, turn, start]);

  /* A longer period chosen: the read goes on to its start (a run already alive sees the new period by itself). */
  useEffect(() => {
    period.current = days;
    if (wallet) start(wallet, false);
  }, [days, wallet, start]);

  const older = useCallback(() => {
    if (wallet) start(wallet, true);
  }, [wallet, start]);

  const reread = useCallback(() => {
    if (wallet) KEPT.delete(wallet);
    setTurn((n) => n + 1);
  }, [wallet]);

  const history = read && read.wallet === wallet ? read.history : null;
  const trips = useMemo(() => (history ? built(history) : null), [history]);
  const state: JournalState | null = !wallet || !read || read.wallet !== wallet ? (wallet ? { status: 'reading' } : null) : read.failed ? { status: 'failed', limited: read.failed.limited } : history && trips ? { status: 'ready', history, trips, older: read.older } : { status: 'reading' };
  return { state, reread, older };
}

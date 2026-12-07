'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { RISK_KEY, riskOf } from '../today/state';
import { NOTHING_READ, RISK_DEFAULT_USD, answered, asking, briefHref, type BriefRead } from './answer';
import { startRefresh } from './refresh';

/**
 * The shelf's one read of the brief (`GET /api/solana/futures/brief`), shared by every view that shows it: the day's
 * analysis and the screener hold the same answer, and one request serves both — an ask for the risk already being asked
 * joins it. Only the fetch and its state live here. A view that keeps itself fresh (`auto`) is asked again by
 * `refresh.ts`'s rule — once an interval, only while the page is seen; a view that reads on a press asks with
 * `readBrief`. A read that fails keeps the last answer in the store.
 */
export const useBriefRead = create<BriefRead>(() => NOTHING_READ);

let inflight: Readonly<{ riskUsd: number; done: Promise<void> }> | null = null;
let turn = 0;
let askedAt: number | null = null;

/** The risk this device keeps — the one the person named on «Today» — else the brief's own. */
export function deviceRisk(): number {
  try {
    const kept = window.localStorage.getItem(RISK_KEY);
    return (kept ? riskOf(kept) : null) ?? RISK_DEFAULT_USD;
  } catch {
    return RISK_DEFAULT_USD;
  }
}

/** Reads the brief now for a risk — the device's own when none is given. One read at a time: the same ask is joined, a newer one replaces it. */
export function readBrief(riskUsd: number = deviceRisk()): Promise<void> {
  if (inflight && inflight.riskUsd === riskUsd) return inflight.done;
  const id = (turn += 1);
  askedAt = Date.now();
  useBriefRead.setState(asking);
  const done = (async () => {
    try {
      const response = await fetch(briefHref(riskUsd), { cache: 'no-store', headers: { accept: 'application/json' } });
      // Too little read comes as a brief with its verdict; anything else that is no brief is a failed read.
      const body: unknown = await response.json().catch(() => null);
      if (id !== turn) return;
      useBriefRead.setState((was) => answered(was, body, riskUsd, Date.now(), { date: response.headers.get('date'), age: response.headers.get('age') }));
    } catch {
      if (id === turn) useBriefRead.setState((was) => answered(was, null, riskUsd, Date.now(), { date: null, age: null }));
    } finally {
      if (id === turn) inflight = null;
    }
  })();
  inflight = { riskUsd, done };
  return done;
}

/** The read on screen. `auto` — kept fresh while the page is seen; without it nothing is asked until `readBrief` is. */
export function useBrief({ auto = false }: { auto?: boolean } = {}): BriefRead {
  const read = useBriefRead();
  useEffect(() => {
    if (!auto) return;
    return startRefresh({
      now: Date.now,
      visible: () => document.visibilityState === 'visible',
      onVisibility: (changed) => {
        document.addEventListener('visibilitychange', changed);
        return () => document.removeEventListener('visibilitychange', changed);
      },
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (timer) => window.clearTimeout(timer as number),
      askedAt: () => askedAt,
      ask: () => void readBrief(),
    });
  }, [auto]);
  return read;
}

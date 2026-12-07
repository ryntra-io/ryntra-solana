'use client';

import { create } from 'zustand';
import { useExchange, type Quick, type Result } from '@/city/lib/exchange/store';
import { deviceStorage } from '../journal/notes';
import { DAY_KEY, dayOf, readDayList } from '../today/day-list';
import { takeOrigin } from '../prefill';
import { entryFrom, type ReviewPart } from './before-view';
import { keepEntry } from './kept';

/**
 * What the line before an entry holds while the ticket builds its order: the person's reason and the risk they named,
 * for the market on the ticket. It outlives the ticket's form — the form steps aside while the order is reviewed and
 * signed — and is let go once the entry is recorded, or the market changes.
 */
type BeforeState = Readonly<{
  symbol: string | null;
  why: string;
  /** The risk as typed, the field's own text; empty — the risk is counted from the size instead. */
  risk: string;
  /** The size this line set from the risk: a size typed by hand afterwards lets the risk go. */
  sized: string | null;
  setWhy: (why: string) => void;
  setRisk: (risk: string, sized: string | null) => void;
  forSymbol: (symbol: string | null) => void;
  clear: () => void;
}>;

export const useBefore = create<BeforeState>((set, get) => ({
  symbol: null,
  why: '',
  risk: '',
  sized: null,
  setWhy: (why) => set({ why }),
  setRisk: (risk, sized) => set({ risk, sized }),
  forSymbol: (symbol) => {
    if (get().symbol !== symbol) set({ symbol, why: '', risk: '', sized: null });
  },
  clear: () => set({ why: '', risk: '', sized: null }),
}));

/** An answer that says the entry went: on the chain, filled or resting. */
const WENT = new Set(['accepted', 'partial', 'filled']);

type Sent = Readonly<{ owner: string; review: ReviewPart }>;

/** The entry an answer of the ticket reports as gone, once: an open order on the chain; null for anything else. */
export function sentOpen(result: Result | null, quick: Quick | null, was: Readonly<{ result: Result | null; quick: Quick | null }>): Sent | null {
  if (result !== was.result && result?.kind === 'order' && result.intent.kind === 'open' && WENT.has(result.receipt.outcome)) {
    return { owner: result.owner, review: result.review };
  }
  if (quick !== was.quick && quick?.ok && quick.intent.kind === 'open' && WENT.has(quick.receipt.outcome)) {
    return { owner: quick.owner, review: quick.review };
  }
  return null;
}

let listening = false;

/**
 * Keeps a record of every entry the ticket sends, on this device: the journal tells the trades from the list for the
 * day apart by it. Started once by the line; it reads the ticket's answers and changes nothing of them.
 */
export function recordEntries(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const seen = new WeakSet<object>();
  useExchange.subscribe((now, was) => {
    const sent = sentOpen(now.result, now.quick, was);
    if (!sent || seen.has(sent.review)) return;
    seen.add(sent.review);
    const at = Date.now();
    const storage = deviceStorage();
    let list: readonly string[] = [];
    try {
      list = readDayList(storage?.getItem(DAY_KEY) ?? null, dayOf(at)).symbols;
    } catch {
      list = [];
    }
    // A ticket filled from one of the agent's calls marks its entry «from call №N» (`noteOrigin` in the prefill).
    const call = takeOrigin(sent.review.symbol, sent.review.side, at);
    keepEntry(storage, sent.owner, entryFrom(sent.review, at, list, useBefore.getState().why, call), at);
    useBefore.getState().clear();
  });
}

/**
 * The journal's reads: a wallet's whole history on Phoenix, page by page, newest first — the fills, then the funding and
 * the orders back to the oldest fill read. Phoenix's public reads only; no key, no signature.
 *
 * A very busy wallet has tens of thousands of fills: one go reads up to `pages` pages of a thousand and keeps the
 * cursors, so the next go carries on from where it stopped. Nothing is cut silently: `from` is the moment the journal is
 * whole from — every fill since, and the funding of every trade since — and `more` says there is older history, of the
 * fills or of the funding behind them. A period is covered only when `from` reaches back to its start.
 *
 * Pure: the page read is given (`PageRead`) — the browser's goes through Ryntra's history route, the server's straight
 * to Phoenix.
 */

import { HISTORY_PAGE_MAX, type FuturesFundingEvent, type FuturesOrderRecord, type FuturesTrade } from "../phoenix/history.ts";

export type JournalKind = "trades" | "funding" | "orders";

export type PageAnswer<T> = Readonly<{ ok: true; rows: readonly T[]; next: string | null }> | Readonly<{ ok: false; limited: boolean }>;

export type PageRead = {
  (kind: "trades", cursor: string | null): Promise<PageAnswer<FuturesTrade>>;
  (kind: "funding", cursor: string | null): Promise<PageAnswer<FuturesFundingEvent>>;
  (kind: "orders", cursor: string | null): Promise<PageAnswer<FuturesOrderRecord>>;
};

export type JournalHistory = Readonly<{
  trades: readonly FuturesTrade[];
  funding: readonly FuturesFundingEvent[];
  orders: readonly FuturesOrderRecord[];
  /** Where each history stopped: the cursor of its next older page, null when read to its start. */
  cursors: Readonly<Record<JournalKind, string | null>>;
  /** The oldest moment the order history was read back to; null when it held nothing. */
  ordersFrom: number | null;
  /** The oldest fill read; null with none. */
  oldestAt: number | null;
  /**
   * How far back the funding is whole: −∞ when read to its start, else its oldest settlement read (+∞ with none read
   * and more behind). A trade that opened before it has funding not read yet.
   */
  fundingFrom: number;
  /**
   * The moment the journal is whole from: every fill since is read, and the funding of every trade since. −∞ when the
   * whole history is read; +∞ when nothing is yet.
   */
  from: number;
  /** Older history remains to read: older fills, or funding that has not yet reached back to the oldest fill. */
  more: boolean;
}>;

export const EMPTY_HISTORY: JournalHistory = {
  trades: [],
  funding: [],
  orders: [],
  cursors: { trades: null, funding: null, orders: null },
  ordersFrom: null,
  oldestAt: null,
  fundingFrom: Number.NEGATIVE_INFINITY,
  from: Number.NEGATIVE_INFINITY,
  more: false,
};

/** How many pages of fills one go reads when nothing else is said: ten thousand fills. */
export const JOURNAL_PAGES = 10;
/** The funding and the orders follow the fills back; a ceiling on their pages keeps one go bounded — the next go carries on. */
const FOLLOW_PAGES = 20;

export type ReadOutcome = Readonly<{ ok: true; history: JournalHistory }> | Readonly<{ ok: false; limited: boolean; history: JournalHistory }>;

export type ReadAsk = Readonly<{
  /** Read fills only until they reach back to this moment (a period's start); null — as far as the pages go. */
  until?: number | null;
  /** Asked before every page: false — the person left, nothing more is read. */
  alive?: () => boolean;
}>;

const timeOf = (kind: JournalKind, row: unknown): number | null => {
  if (kind === "orders") {
    const order = row as FuturesOrderRecord;
    return order.placedAt ?? order.endedAt;
  }
  return (row as { at: number }).at;
};

/** The oldest of the rows' moments, by a plain walk: a spread of two hundred thousand arguments is more than a call holds. */
function oldestOf(kind: JournalKind, rows: readonly unknown[], start: number = Number.POSITIVE_INFINITY): number {
  let oldest = start;
  for (const row of rows) {
    const at = timeOf(kind, row);
    if (at !== null && at < oldest) oldest = at;
  }
  return oldest;
}

/** Whether the history is whole from `since` on (null — from its very start). */
export function covers(history: JournalHistory, since: number | null): boolean {
  if (!history.more) return true;
  return since !== null && history.from <= since;
}

/**
 * Read on from `from` (the start, or a history already read): up to `pages` pages of fills — fewer once they reach back
 * to `until` — then the funding and the orders until each reaches back past the oldest fill read (or its own start, or
 * its ceiling of pages: the next go carries on from its cursor, and `more` stays true until the funding has caught up).
 */
export async function readJournal(read: PageRead, from: JournalHistory = EMPTY_HISTORY, pages: number = JOURNAL_PAGES, ask: ReadAsk = {}): Promise<ReadOutcome> {
  const first = from === EMPTY_HISTORY;
  const until = ask.until ?? null;
  const alive = ask.alive ?? (() => true);
  const left: ReadOutcome = { ok: false, limited: false, history: from };
  let trades = [...from.trades];
  let cursor: string | null = first ? null : from.cursors.trades;
  let oldestFill = oldestOf("trades", trades);
  if (first || cursor) {
    for (let page = 0; page < pages; page += 1) {
      /* The fills already reach the period's start: no older page is asked for. */
      if (until !== null && oldestFill <= until && !first) break;
      if (!alive()) return left;
      const answer = await read("trades", cursor);
      if (!answer.ok) return { ok: false, limited: answer.limited, history: from };
      trades = trades.concat(answer.rows);
      oldestFill = oldestOf("trades", answer.rows, oldestFill);
      cursor = answer.next;
      if (!cursor) break;
      if (until !== null && oldestFill <= until) break;
    }
  }
  /* With no fill read, nothing bounds the funding and the orders but their own start. */
  const oldest = Number.isFinite(oldestFill) ? oldestFill : Number.NEGATIVE_INFINITY;

  const follow = async <T>(kind: "funding" | "orders", rows: readonly T[], start: string | null, fresh: boolean): Promise<Readonly<{ ok: true; rows: T[]; next: string | null }> | Readonly<{ ok: false; limited: boolean }>> => {
    let all = [...rows];
    let next = fresh ? null : start;
    if (!fresh && !next) return { ok: true, rows: all, next: null };
    /* Already back past the oldest fill: what is older belongs to trades not read yet. */
    if (!fresh && oldestOf(kind, all) < oldest) return { ok: true, rows: all, next };
    for (let page = 0; page < FOLLOW_PAGES; page += 1) {
      if (!alive()) return { ok: false, limited: false };
      const answer = (await (read as (kind: JournalKind, cursor: string | null) => Promise<PageAnswer<T>>)(kind, next)) as PageAnswer<T>;
      if (!answer.ok) return answer;
      all = all.concat(answer.rows);
      next = answer.next;
      if (!next) break;
      if (oldestOf(kind, answer.rows) < oldest) break;
    }
    return { ok: true, rows: all, next };
  };

  const [funding, orders] = await Promise.all([follow("funding", from.funding, from.cursors.funding, first), follow("orders", from.orders, from.cursors.orders, first)]);
  if (!funding.ok) return { ok: false, limited: funding.limited, history: from };
  if (!orders.ok) return { ok: false, limited: orders.limited, history: from };
  const fundingRows = dedupe(funding.rows, (event) => `${event.at}:${event.symbol}:${event.subaccount ?? ""}:${event.amountUsd}`);
  const orderOldest = oldestOf("orders", orders.rows);
  const fundingOldest = oldestOf("funding", fundingRows);
  /* The funding stopped at its ceiling of pages before it reached the oldest fill: the trades older than it wait for it. */
  const fundingBehind = funding.next !== null && fundingOldest > oldest;
  const more = cursor !== null || fundingBehind;
  return {
    ok: true,
    history: {
      trades: dedupe(trades, (trade) => trade.id),
      funding: fundingRows,
      orders: dedupe(orders.rows, (order) => order.id),
      cursors: { trades: cursor, funding: funding.next, orders: orders.next },
      /* With the order history read to its start, it reaches back to any trade; else as far as it was read. */
      ordersFrom: orders.next === null ? Number.NEGATIVE_INFINITY : Number.isFinite(orderOldest) ? orderOldest : null,
      oldestAt: Number.isFinite(oldestFill) ? oldestFill : null,
      fundingFrom: funding.next === null ? Number.NEGATIVE_INFINITY : fundingOldest,
      from: more ? Math.max(cursor !== null ? oldestFill : Number.NEGATIVE_INFINITY, fundingBehind ? fundingOldest : Number.NEGATIVE_INFINITY) : Number.NEGATIVE_INFINITY,
      more,
    },
  };
}

function dedupe<T>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** The page size every journal read asks for: Phoenix's whole page. */
export const JOURNAL_PAGE_SIZE = HISTORY_PAGE_MAX;

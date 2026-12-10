/**
 * Where the DLMM Pro pools' tape lives: the database, not a process's memory.
 *
 * A pool's day was counted by every instance of the deployment on its own — each read the node for itself and kept
 * what it read while it lived. Several instances answered several numbers: the day's volume went back to an older
 * count, the pools' table and the pool's own page disagreed, the first visitor waited for a count. Here is one place
 * for all of them:
 *
 * - **A transaction** of a pool is one row: listed by the node (`unread`), read and decoded once (`read`, its
 *   `TapeTxRecords` kept), or not given by the node (`lost`, with how many times). A read row never changes.
 * - **A pool's state** is one row: the day counted (`PoolSummary` — the depth and the numbers `statsOf` gives), where
 *   the node's list of its signatures was read to (`PoolCursor`), and how many times in a row the node did not list it.
 * - **One indexer at a time** per network: a lease taken and freed in the same table (`./indexer.server.ts`).
 *
 * The routes only read: the pools' table and a pool's page answer from the same row, so they say one number.
 *
 * This module is the contract (`ProStore`), the day counted from stored rows (`summaryOf`) and a store in memory with
 * the database's own rules — what the tests run on. The database itself is `./supabase-store.ts` over the functions of
 * `supabase/migrations/20261120150000_pro_pools_store_v1.sql` and, once applied, `20261123120000_pro_pools_flags_v2.sql`
 * (the day counted where the rows are: `summaryOfCount` over the store's `DayCount`). Pure and client-safe.
 */

import type { ProPoolNetwork } from "./model.ts";
import { STATS_HOURS, fillOf, statsOfTally, tallyOf, type DayTally, type ProCollect, type ProPoolStats, type TapeDepth, type TapePool, type TapeTxRecords } from "./tape.ts";

/** The database did not answer, or answered what is not its own shape: the caller goes on without it. */
export class ProStoreUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProStoreUnavailable";
  }
}

/** A transaction as the indexer writes it: listed, read (with its records) or not given by the node `misses` times. */
export type StoredTx = Readonly<{
  pool: string;
  signature: string;
  slot: number;
  /** Unix seconds; null where the node gave no time. */
  blockTime: number | null;
  state: "unread" | "read" | "lost";
  misses: number;
  records: TapeTxRecords | null;
}>;

/** A transaction still to read. */
export type PendingTx = Readonly<{
  pool: string;
  signature: string;
  slot: number;
  blockTime: number | null;
  state: "unread" | "lost";
  misses: number;
  /** When the node last did not give it, ms; null — never asked. */
  lostAt: number | null;
}>;

/**
 * The day of a pool as counted: when, from how deep, and the numbers. `newest` — when the pool's newest known
 * transaction landed, unix seconds (null — none known): what the indexer paces its lists of the pool by. Absent in a
 * summary counted before the field was there.
 */
export type PoolSummary = Readonly<{ at: string; depth: TapeDepth; stats: ProPoolStats; newest?: number | null }>;

/**
 * Where the node's list of a pool's signatures was read to: `head` — the newest signature listed (the next list asks
 * for what landed after it); `tail` — the oldest listed, with its time (an older page is asked before it while the day
 * is still open); `end` — the node gives nothing older.
 */
export type PoolCursor = Readonly<{ head: string | null; tail: string | null; tailTime: number | null; end: boolean }>;

export type PoolState = Readonly<{
  pool: string;
  summary: PoolSummary | null;
  cursor: PoolCursor;
  /** When the node last listed the pool, ms. */
  checkedAt: number | null;
  /** Times in a row the node did not list it, and when the last one was. */
  fails: number;
  failedAt: number | null;
  /** How long ago the indexer last wrote the row, ms on the store's own clock. */
  writtenAgo: number;
}>;

/** What the indexer writes of a pool after a step; a null summary keeps the one counted before. */
export type PoolStateWrite = Omit<PoolState, "writtenAgo">;

export type StoreStates = Readonly<{
  pools: ReadonlyMap<string, PoolState>;
  /** The indexer: whether a step runs now, and how long ago the last one began and ended (ms; null — never). */
  step: Readonly<{ running: boolean; startedAgo: number | null; endedAgo: number | null }>;
}>;

/** Which read transactions: all, those with a trade, those with an order placed or collected. */
export type TxKind = "any" | "trades" | "orders";

export type RecentQuery = Readonly<{
  kind: TxKind;
  /** Unix seconds: only what landed since (a transaction with no time counts); null — whatever its age. */
  since: number | null;
  limit: number;
  /** Misses after which a transaction counts as refused by the node. */
  tries: number;
}>;

/**
 * Read transactions of a pool, newest first, and how many of the span are still not read (`refused` of them by the
 * node). `pendingTxs` — for `any`, where the store gives them (v8): the pool's rows of the span still to read, newest
 * first, at most `limit`.
 */
export type RecentTxs = Readonly<{ txs: readonly TapeTxRecords[]; pending: number; refused: number; pendingTxs?: readonly PendingTx[] }>;

export type DayQuery = Readonly<{
  /** Unix seconds: the day's start — what landed since counts (a transaction with no time counts too). */
  since: number;
  tries: number;
  /** The pool's fee coin: the side of a collected order whose placing is not kept is told by its payout. */
  collectedIn: TapePool["collectedIn"];
}>;

/**
 * A pool's day counted where its rows are: how many read transactions of the span, whether one created the pool, the
 * oldest and newest time among them (unix seconds; null — none with a time), how many of the span are not read yet
 * (`refused` of them by the node), and the tally of their trades, orders and prices. `truncated` — the count stopped
 * short of the span's transactions.
 *
 * `hourly` — counted from the pool's hourly sums: the day is its hours from `from` (unix seconds, the
 * hour the span's start falls in — 24 to 25 hours), exact whatever the pool's pace — never cut by the rows kept; where
 * the broom let go of a transaction of the span unread (or v7's cap did, before v8), `truncated`.
 */
export type DayCount = Readonly<{
  transactions: number;
  created: boolean;
  oldest: number | null;
  newest: number | null;
  pending: number;
  refused: number;
  truncated: boolean;
  tally: DayTally;
  hourly?: boolean;
  from?: number | null;
}>;

export type FillsQuery = Readonly<{ collectedIn: TapePool["collectedIn"]; limit: number }>;

/** The newest transactions holding an order collected with a part filled, and the sides of the orders collected in them. */
export type FillsTxs = Readonly<{ txs: readonly TapeTxRecords[]; sides: ReadonlyMap<string, "ask" | "bid"> }>;

export type ProStore = Readonly<{
  /** Takes the network's lease for `ttlS` seconds unless another holds it or a step began less than `gapS` seconds ago. */
  take(network: ProPoolNetwork, holder: string, ttlS: number, gapS: number): Promise<boolean>;
  free(network: ProPoolNetwork, holder: string): Promise<void>;
  /** Every pool's state and the indexer's, in one read. */
  states(network: ProPoolNetwork): Promise<StoreStates>;
  /**
   * Writes transactions, the pools of `reset` emptied first. A listed one is kept unless known; a read or lost one
   * replaces what is not read yet; a read row never changes. False — the lease is not the holder's, nothing written.
   */
  putTxs(network: ProPoolNetwork, holder: string, txs: readonly StoredTx[], reset: readonly string[]): Promise<boolean>;
  putStates(network: ProPoolNetwork, holder: string, states: readonly PoolStateWrite[]): Promise<boolean>;
  recent(network: ProPoolNetwork, pool: string, query: RecentQuery): Promise<RecentTxs>;
  /**
   * A pool's day counted by the store itself, the records left where they are. Null — the store cannot count yet (its
   * function is not there): the caller counts from `recent`, as before.
   */
  day?(network: ProPoolNetwork, pool: string, query: DayQuery): Promise<DayCount | null>;
  /** A pool's filled orders as the store picks them. Null — it cannot yet: the caller reads `recent` orders, as before. */
  fills?(network: ProPoolNetwork, pool: string, query: FillsQuery): Promise<FillsTxs | null>;
  /** Transactions not read yet across the network's pools, newest first. */
  unread(network: ProPoolNetwork, limit: number): Promise<readonly PendingTx[]>;
  /** Lets go of transactions older than `days` (the newest `keep` of each pool stay) and of pools no longer written. */
  purge(network: ProPoolNetwork, holder: string, days: number, keep: number): Promise<number>;
  /** Optional v6 database size and backlog read (`pro_pool_health`); null when the migration is not applied yet. */
  health?(network: ProPoolNetwork): Promise<StoreHealth | null>;
  /**
   * An alarm's state stored where every instance sees it (`pro_pool_alarm`, v8): whether it changed — raised or fallen —
   * since it was last stored. Null — the store cannot keep it yet: the caller keeps it in its own memory.
   */
  alarm?(network: ProPoolNetwork, name: string, on: boolean): Promise<AlarmState | null>;
}>;

export type AlarmState = Readonly<{ changed: boolean; on: boolean; since: number | null }>;

export type StoreHealth = Readonly<{
  /** Every table of the pools' store together (v8: the raw rows, the hours, the keys counted, the orders' sides). */
  tableBytes: number;
  dbBytes: number;
  liveRows: number;
  deadRows: number;
  unreadRows: number;
  oldestSec: number | null;
  /** Each table's size, where the store gives it (v8). */
  tables?: Readonly<Record<string, number>>;
}>;

/* ── the day from stored rows ────────────────────────────────────────────────────────────────────────────────────── */

/**
 * A pool's newest rows the database keeps at most, whatever their age (`public.pro_pool_purge` v7, its `v_cap`): a pool
 * busier than that has its day counted as a floor. 06.12 six order-bot pools ran 60–90 thousand transactions a day each;
 * kept whole, the table headed for a gigabyte of a small database.
 */
export const PRO_POOL_ROW_CAP = 10_000;

export const dayStartOf = (now: number): number => Math.floor(now / 1000) - STATS_HOURS * 3600;

const inDay = (blockTime: number | null, dayStart: number): boolean => blockTime === null || blockTime >= dayStart;

/** The sides of the orders whose placing is among the transactions. */
export function sidesIn(txs: readonly TapeTxRecords[], into: Map<string, "ask" | "bid"> = new Map()): Map<string, "ask" | "bid"> {
  for (const tx of txs) for (const order of tx.placed) into.set(order.order, order.side);
  return into;
}

/**
 * A pool's day counted from its stored rows.
 *
 * Every read transaction of the day counts, wherever it stands among those not read yet: what traded in a transaction
 * read did trade inside the day, so the count is a true floor — and it only grows as more is read, since a read row
 * never changes. It falls only as old trades leave the day (or a coin's dollar price moves). The day is `whole` once
 * the node's list reaches back past its start (or the pool's creation is read) and nothing of it is left unread.
 *
 * Unlike a tape read in one run (`depthOf`), `depth.from` here is the oldest transaction counted, and transactions not
 * read yet may lie after it — `whole` is false then, and `stop` says why: `budget` — still to read, `node` — the node
 * refused what is left, or its list ends before the day's start.
 *
 * Null where nothing of an open day is read while some of it is still to read or to list: a pool not counted is never
 * a day of zeros.
 */
export function summaryOf(
  pool: TapePool,
  input: Readonly<{
    txs: readonly TapeTxRecords[];
    sides: ReadonlyMap<string, "ask" | "bid">;
    pending: number;
    refused: number;
    truncated: boolean;
    cursor: PoolCursor;
    checkedAt: number | null;
    /** When the newest transaction known otherwise landed — listed and not read yet, or older than the day. */
    newest?: number | null;
  }>,
  now: number,
): PoolSummary | null {
  const dayStart = dayStartOf(now);
  const txs = input.txs.filter((tx) => inDay(tx.moment.blockTime, dayStart));
  const created = input.txs.some((tx) => tx.created);
  return summaryOfCount(pool, { ...countOf(txs, input.sides, pool), created, pending: input.pending, refused: input.refused, truncated: input.truncated }, input, now);
}

/** The span's read transactions counted the way the database counts its rows (`public.pro_pool_day`). */
export function countOf(txs: readonly TapeTxRecords[], sides: ReadonlyMap<string, "ask" | "bid">, pool: Pick<TapePool, "coin" | "collectedIn">): Omit<DayCount, "pending" | "refused" | "truncated"> {
  let oldest: number | null = null;
  let newest: number | null = null;
  for (const tx of txs) {
    const at = tx.moment.blockTime;
    if (at === null) continue;
    if (oldest === null || at < oldest) oldest = at;
    if (newest === null || at > newest) newest = at;
  }
  return { transactions: txs.length, created: txs.some((tx) => tx.created), oldest, newest, tally: tallyOf(txs, sides, pool) };
}

/** A pool's day from its span counted — by the store (`ProStore.day`) or from its records (`summaryOf`). The rules of `summaryOf`. */
export function summaryOfCount(
  pool: TapePool,
  count: DayCount,
  input: Readonly<{ cursor: PoolCursor; checkedAt: number | null; newest?: number | null }>,
  now: number,
): PoolSummary | null {
  const dayStart = dayStartOf(now);
  const reached = input.cursor.tailTime !== null && input.cursor.tailTime < dayStart;
  /*
   * Whole: the list walked back past the day's start, or to the pool's own beginning — the row that made the pool is not
   * enough alone: a list that started over after a pause keeps that row with a gap after it, until its older pages walk
   * back through the gap to the list's end.
   */
  const whole = (reached || (count.created && input.cursor.end)) && count.pending === 0 && !count.truncated;
  /* Not counted only while something is still to read or to list; a list that ended with nothing landed in the day is an empty day. */
  if (count.transactions === 0 && !whole && (count.pending > 0 || !input.cursor.end)) return null;
  const stop: TapeDepth["stop"] = whole
    ? reached
      ? "window"
      : "start"
    : count.pending > 0
      ? count.refused >= count.pending
        ? "node"
        : "budget"
      : count.truncated || !input.cursor.end
        ? "budget"
        : "node";
  const known = input.newest ?? null;
  const newest = count.newest === null ? known : known === null || count.newest > known ? count.newest : known;
  const depth: TapeDepth = {
    from: count.oldest === null ? null : new Date(count.oldest * 1000).toISOString(),
    checked: input.checkedAt === null ? null : new Date(input.checkedAt).toISOString(),
    transactions: count.transactions,
    whole,
    stop,
  };
  /* A day of hourly sums starts at the hour its start falls in: the span says so. */
  return { at: new Date(now).toISOString(), depth, stats: statsOfTally(pool, depth, count.tally, now, count.hourly ? (count.from ?? undefined) : undefined), newest };
}

/* ── the day in hours ────────────────────────────────────────────────────────────────────────────────────────────── */

/** The UTC hour (unix seconds of its start) a moment in unix seconds falls in. */
export const hourOf = (seconds: number): number => Math.floor(seconds / 3600) * 3600;

/**
 * The hour a span's start falls in: a day of hourly sums is its hours from there (v8) — that hour whole, so 24 to 25
 * hours, never short of the day (the raw rows of its first hour are let go: an hour cannot be cut).
 */
export const hoursFromOf = (since: number): number => hourOf(since);

/** How long the hours, the keys counted and the orders' sides are kept, ms: the day and two hours to spare (v8). */
export const HOURS_KEEP_MS = 26 * 3_600_000;

type Two = { x: bigint; y: bigint };
type Mark = { slot: number; signature: string; at: number; price: number };
const FEE_NAMES = ["total", "lp", "orders", "protocol", "referral", "partner"] as const;

/** One pool's hour as the database sums it (`private.pro_pool_hours`). */
type Hour = {
  transactions: number;
  created: boolean;
  oldest: number | null;
  newest: number | null;
  trades: number;
  buys: number;
  sells: number;
  filling: number;
  wallets: Set<string>;
  coin: bigint;
  quote: bigint;
  fees: Record<(typeof FEE_NAMES)[number], Two>;
  placed: number;
  filled: number;
  partial: number;
  unfilled: number;
  unknown: number;
  bonus: Two;
  referral: Two;
  first: Mark | null;
  last: Mark | null;
  dropped: number;
};

const newHour = (): Hour => ({
  transactions: 0,
  created: false,
  oldest: null,
  newest: null,
  trades: 0,
  buys: 0,
  sells: 0,
  filling: 0,
  wallets: new Set(),
  coin: 0n,
  quote: 0n,
  fees: { total: { x: 0n, y: 0n }, lp: { x: 0n, y: 0n }, orders: { x: 0n, y: 0n }, protocol: { x: 0n, y: 0n }, referral: { x: 0n, y: 0n }, partner: { x: 0n, y: 0n } },
  placed: 0,
  filled: 0,
  partial: 0,
  unfilled: 0,
  unknown: 0,
  bonus: { x: 0n, y: 0n },
  referral: { x: 0n, y: 0n },
  first: null,
  last: null,
  dropped: 0,
});

/** The order of two trades' places: slot, then signature (code points, as the database's `collate "C"`), then place. */
const markOrder = (a: Pick<Mark, "slot" | "signature" | "at">, b: Pick<Mark, "slot" | "signature" | "at">): number =>
  a.slot - b.slot || (a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0) || a.at - b.at;

const two = (value: Two) => ({ xRaw: value.x.toString(), yRaw: value.y.toString() });

/* ── a store in memory ───────────────────────────────────────────────────────────────────────────────────────────── */

type Row = { pool: string; signature: string; slot: number; blockTime: number | null; state: StoredTx["state"]; misses: number; lostAt: number | null; records: TapeTxRecords | null; seenAt: number };
type Lease = { holder: string | null; until: number | null; startedAt: number | null; endedAt: number | null };
type Loose = { network: string; pool: string; hour: number; order: string; collect: ProCollect; at: number };

/** The side of each order placed among a pool's rows: its oldest placing's, as the database picks it. */
function sidesOf(rows: readonly Row[]): Map<string, "ask" | "bid"> {
  const sides = new Map<string, "ask" | "bid">();
  for (const row of [...rows].sort(newestFirst).reverse()) for (const order of row.records?.placed ?? []) if (!sides.has(order.order)) sides.set(order.order, order.side);
  return sides;
}

const kindOf = (records: TapeTxRecords, kind: TxKind): boolean => (kind === "any" ? true : kind === "trades" ? records.trades.length > 0 : records.placed.length > 0 || records.collects.length > 0);
const newestFirst = (a: Pick<Row, "slot" | "signature">, b: Pick<Row, "slot" | "signature">): number => b.slot - a.slot || (a.signature < b.signature ? 1 : a.signature > b.signature ? -1 : 0);
const hasTrade = (row: Row): boolean => (row.records?.trades.length ?? 0) > 0;
const hasOrder = (row: Row): boolean => (row.records?.placed.length ?? 0) > 0 || (row.records?.collects.length ?? 0) > 0;

/** What of a pool's filled orders counts: a collect that filled whole or a part. */
const fillsAny = (records: TapeTxRecords, sides: ReadonlyMap<string, "ask" | "bid">, pool: Pick<TapePool, "coin" | "collectedIn">): boolean =>
  records.collects.some((collect) => {
    const state = fillOf(collect, pool, sides.get(collect.order)).state;
    return state === "filled" || state === "partial";
  });

/** A fill's state by its side alone — the pool's fee coin is not needed where the side is known. */
const stateBySide = (collect: ProCollect, side: "ask" | "bid") => fillOf(collect, { coin: "x", collectedIn: "tokenY" }, side).state;

/**
 * The store in memory, by the database's own rules — the functions of the migrations, statement for statement: by
 * default those of v8 (the day summed in hours as transactions are read the first time, the raw rows kept for a pool's
 * page and what is still to read). One process only: the tests' store, never a deployment's. `{ v7: true }` — the
 * store before v8: the day counted from the raw rows of 26 hours, capped at `rowCap` (v7). `{ v1: true }` — the store
 * before `pro_pool_day` and `pro_pool_fills` were there: it answers them with null, and the callers count from the raw
 * rows, the old way. `rowCap` — the broom's cap on a pool's rows (v7).
 */
export function createMemoryProStore(clock: () => number = Date.now, options: Readonly<{ v1?: boolean; v7?: boolean; rowCap?: number }> = {}): ProStore {
  const rowCap = options.rowCap ?? PRO_POOL_ROW_CAP;
  const hourly = !options.v1 && !options.v7;
  /** The transactions of each pool, by network and pool, then by signature. */
  const txs = new Map<string, Map<string, Row>>();
  const rowsOf = (network: string, pool: string): Map<string, Row> => {
    const at = `${network}:${pool}`;
    let own = txs.get(at);
    if (!own) txs.set(at, (own = new Map()));
    return own;
  };
  const everyRow = (network: string): Row[] => [...txs.entries()].filter(([at]) => at.startsWith(`${network}:`)).flatMap(([, own]) => [...own.values()]);
  const states = new Map<string, PoolStateWrite & { writtenAt: number }>();
  const leases = new Map<string, Lease>();
  /* v8: each pool's hours, the transactions counted, the orders' sides, the orders collected before their placing. */
  const hours = new Map<string, Map<number, Hour>>();
  const seen = new Map<string, number>();
  const orders = new Map<string, { side: "ask" | "bid"; at: number }>();
  let loose: Loose[] = [];
  const alarms = new Map<string, { on: boolean; since: number }>();
  const key = (network: string, pool: string, signature = "") => `${network}:${pool}:${signature}`;
  const held = (network: string, holder: string): boolean => {
    const lease = leases.get(network);
    return !!lease && lease.holder === holder && lease.until !== null && lease.until > clock();
  };
  const copy = <T,>(value: T): T => (value === null ? value : (JSON.parse(JSON.stringify(value)) as T));
  const hourAt = (network: string, pool: string, hour: number): Hour => {
    const at = `${network}:${pool}`;
    let own = hours.get(at);
    if (!own) hours.set(at, (own = new Map()));
    let row = own.get(hour);
    if (!row) own.set(hour, (row = newHour()));
    return row;
  };
  const countState = (hour: Hour, state: ReturnType<typeof stateBySide>): void => {
    if (state === null) hour.unknown += 1;
    else hour[state] += 1;
  };

  /** `private.pro_pool_fold`: transactions read the first time, added to their hours. */
  function fold(network: string, rows: readonly (StoredTx & { records: TapeTxRecords })[], now: number): void {
    /* 1. The orders placed: each one's side, its oldest placing's where two are read together. */
    const placed = new Set<string>();
    for (const tx of [...rows].sort((a, b) => markOrder({ ...a, at: 0 }, { ...b, at: 0 }))) {
      for (const order of tx.records.placed) {
        const at = key(network, tx.pool, order.order);
        placed.add(at);
        if (!orders.has(at) && (order.side === "ask" || order.side === "bid")) orders.set(at, { side: order.side, at: now });
      }
    }
    /* 2. Orders collected before their placing was read: now counted with the placing's side. */
    loose = loose.filter((one) => {
      const at = key(one.network, one.pool, one.order);
      const order = orders.get(at);
      if (one.network !== network || !placed.has(at) || !order) return true;
      countState(hourAt(network, one.pool, one.hour), stateBySide(one.collect, order.side));
      return false;
    });
    /* 3. The hours' sums. */
    for (const tx of rows) {
      const { records } = tx;
      const hour = hourOf(tx.blockTime ?? Math.floor(now / 1000));
      const h = hourAt(network, tx.pool, hour);
      h.transactions += 1;
      h.created ||= records.created;
      if (tx.blockTime !== null) {
        h.oldest = h.oldest === null ? tx.blockTime : Math.min(h.oldest, tx.blockTime);
        h.newest = h.newest === null ? tx.blockTime : Math.max(h.newest, tx.blockTime);
      }
      h.placed += records.placed.length;
      records.trades.forEach((trade, index) => {
        h.trades += 1;
        if (trade.side === "buy") h.buys += 1;
        if (trade.side === "sell") h.sells += 1;
        if (trade.filled !== null) h.filling += 1;
        if (trade.wallet !== null) h.wallets.add(trade.wallet);
        h.coin += BigInt(trade.coinRaw);
        h.quote += BigInt(trade.quoteRaw);
        for (const name of FEE_NAMES) h.fees[name][trade.fee.token] += BigInt(trade.fee[`${name}Raw` as const]);
        if (trade.poolPrice !== null) {
          const mark = { slot: tx.slot, signature: tx.signature, at: index + 1, price: trade.poolPrice };
          if (h.first === null || markOrder(mark, h.first) < 0) h.first = mark;
          if (h.last === null || markOrder(mark, h.last) > 0) h.last = mark;
        }
      });
      for (const collect of records.collects) {
        const order = orders.get(key(network, tx.pool, collect.order));
        if (order) countState(h, stateBySide(collect, order.side));
        else loose.push({ network, pool: tx.pool, hour, order: collect.order, collect: copy(collect), at: now });
        h.bonus.x += BigInt(collect.bonusXRaw);
        h.bonus.y += BigInt(collect.bonusYRaw);
        if (collect.referralToken) h.referral[collect.referralToken] += BigInt(collect.referralRaw);
      }
    }
  }

  return {
    async take(network, holder, ttlS, gapS) {
      const now = clock();
      const lease = leases.get(network) ?? { holder: null, until: null, startedAt: null, endedAt: null };
      leases.set(network, lease);
      if (lease.until !== null && lease.until > now) return false;
      if (lease.startedAt !== null && lease.startedAt > now - gapS * 1000) return false;
      lease.holder = holder;
      lease.until = now + ttlS * 1000;
      lease.startedAt = now;
      return true;
    },

    async free(network, holder) {
      const lease = leases.get(network);
      if (!lease || lease.holder !== holder) return;
      lease.holder = null;
      lease.until = clock();
      lease.endedAt = clock();
    },

    async states(network) {
      const now = clock();
      const lease = leases.get(network);
      const pools = new Map<string, PoolState>();
      for (const [at, state] of states) {
        if (!at.startsWith(`${network}:`)) continue;
        const { writtenAt, ...rest } = state;
        pools.set(state.pool, { ...copy(rest), writtenAgo: now - writtenAt });
      }
      return {
        pools,
        step: {
          running: !!lease && lease.until !== null && lease.until > now,
          startedAgo: lease?.startedAt == null ? null : now - lease.startedAt,
          endedAgo: lease?.endedAt == null ? null : now - lease.endedAt,
        },
      };
    },

    async putTxs(network, holder, rows, reset) {
      if (!held(network, holder)) return false;
      const now = clock();
      for (const pool of reset) rowsOf(network, pool).clear();
      /* One row a transaction, the read one first (v8: the database's `distinct on`). */
      const rank = (tx: StoredTx) => (tx.state === "read" ? 0 : tx.state === "lost" ? 1 : 2);
      const one = new Map<string, StoredTx>();
      for (const tx of rows) {
        const was = one.get(key(network, tx.pool, tx.signature));
        if (!was || (hourly && rank(tx) < rank(was))) one.set(key(network, tx.pool, tx.signature), tx);
      }
      const batch = hourly ? [...one.values()] : rows;
      /* v8: a transaction read the first time is remembered and added to its hour; one counted is not written again. */
      const fresh = new Set<string>();
      if (hourly) {
        for (const tx of batch) {
          const at = key(network, tx.pool, tx.signature);
          if (tx.state === "read" && !seen.has(at)) {
            seen.set(at, now);
            fresh.add(at);
          }
        }
        const empty = (tx: StoredTx): TapeTxRecords => ({ moment: { signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime }, trades: [], placed: [], collects: [], created: false });
        fold(network, batch.filter((tx) => fresh.has(key(network, tx.pool, tx.signature))).map((tx) => ({ ...copy(tx), records: copy(tx.records) ?? empty(tx) })), now);
      }
      for (const tx of batch) {
        const at = key(network, tx.pool, tx.signature);
        if (hourly && (tx.state === "read" ? !fresh.has(at) : seen.has(at))) continue;
        const own = rowsOf(network, tx.pool);
        const was = own.get(tx.signature);
        if (was) {
          if (was.state === "read" || tx.state === "unread") continue;
          was.state = tx.state;
          was.misses = tx.misses;
          was.lostAt = tx.state === "lost" ? now : null;
          was.records = tx.state === "read" ? copy(tx.records) : null;
          continue;
        }
        own.set(tx.signature, { pool: tx.pool, signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime, state: tx.state, misses: tx.misses, lostAt: tx.state === "lost" ? now : null, records: tx.state === "read" ? copy(tx.records) : null, seenAt: now });
      }
      return true;
    },

    async putStates(network, holder, rows) {
      if (!held(network, holder)) return false;
      for (const row of rows) {
        const was = states.get(key(network, row.pool));
        states.set(key(network, row.pool), { ...copy(row), summary: copy(row.summary) ?? was?.summary ?? null, writtenAt: clock() });
      }
      return true;
    },

    async recent(network, pool, query) {
      const span = [...rowsOf(network, pool).values()].filter((row) => query.since === null || row.blockTime === null || row.blockTime >= query.since);
      const read = span.filter((row) => row.state === "read" && row.records !== null && kindOf(row.records, query.kind)).sort(newestFirst).slice(0, query.limit);
      const pending = span.filter((row) => row.state !== "read");
      const answer = { txs: read.map((row) => copy(row.records!)), pending: pending.length, refused: pending.filter((row) => row.misses >= query.tries).length };
      if (!hourly || query.kind !== "any") return answer;
      const pendingTxs = [...pending].sort(newestFirst).slice(0, query.limit).map((row): PendingTx => ({ pool: row.pool, signature: row.signature, slot: row.slot, blockTime: row.blockTime, state: row.state as "unread" | "lost", misses: row.misses, lostAt: row.lostAt }));
      return { ...answer, pendingTxs };
    },

    async day(network, pool, query) {
      if (options.v1) return null;
      if (!hourly) {
        /* v2..v7: the day counted from the raw rows of the span. */
        const own = [...rowsOf(network, pool).values()];
        const span = own.filter((row) => row.blockTime === null || row.blockTime >= query.since);
        const read = span.filter((row) => row.state === "read" && row.records !== null).sort(newestFirst).map((row) => copy(row.records!));
        const pending = span.filter((row) => row.state !== "read");
        return { ...countOf(read, sidesOf(own), { coin: "x", collectedIn: query.collectedIn }), pending: pending.length, refused: pending.filter((row) => row.misses >= query.tries).length, truncated: false };
      }
      const from = hoursFromOf(query.since);
      const own = [...(hours.get(`${network}:${pool}`) ?? new Map<number, Hour>()).entries()].filter(([hour]) => hour >= from).map(([, h]) => h);
      const sum = newHour();
      for (const h of own) {
        sum.transactions += h.transactions;
        sum.created ||= h.created;
        if (h.oldest !== null) sum.oldest = sum.oldest === null ? h.oldest : Math.min(sum.oldest, h.oldest);
        if (h.newest !== null) sum.newest = sum.newest === null ? h.newest : Math.max(sum.newest, h.newest);
        for (const name of ["trades", "buys", "sells", "filling", "placed", "filled", "partial", "unfilled", "unknown", "dropped"] as const) sum[name] += h[name];
        h.wallets.forEach((wallet) => sum.wallets.add(wallet));
        sum.coin += h.coin;
        sum.quote += h.quote;
        for (const name of FEE_NAMES) for (const side of ["x", "y"] as const) sum.fees[name][side] += h.fees[name][side];
        for (const side of ["x", "y"] as const) {
          sum.bonus[side] += h.bonus[side];
          sum.referral[side] += h.referral[side];
        }
        if (h.first && (sum.first === null || markOrder(h.first, sum.first) < 0)) sum.first = h.first;
        if (h.last && (sum.last === null || markOrder(h.last, sum.last) > 0)) sum.last = h.last;
      }
      /* Orders collected whose placing is not read: what the payout tells. */
      for (const one of loose) {
        if (one.network !== network || one.pool !== pool || one.hour < from) continue;
        countState(sum, fillOf(one.collect, { coin: "x", collectedIn: query.collectedIn }).state);
      }
      const span = [...rowsOf(network, pool).values()].filter((row) => row.blockTime === null || row.blockTime >= query.since);
      const pending = span.filter((row) => row.state !== "read");
      const tally: DayTally = {
        trades: sum.trades,
        buys: sum.buys,
        sells: sum.sells,
        wallets: sum.wallets.size,
        filling: sum.filling,
        coinRaw: sum.coin.toString(),
        quoteRaw: sum.quote.toString(),
        fees: { total: two(sum.fees.total), lp: two(sum.fees.lp), orders: two(sum.fees.orders), protocol: two(sum.fees.protocol), referral: two(sum.fees.referral), partner: two(sum.fees.partner) },
        placed: sum.placed,
        filled: sum.filled,
        partial: sum.partial,
        unfilled: sum.unfilled,
        unknown: sum.unknown,
        bonusPaid: two(sum.bonus),
        referralPaid: two(sum.referral),
        priceFirst: sum.first?.price ?? null,
        priceLast: sum.last?.price ?? null,
      };
      return {
        transactions: sum.transactions,
        created: sum.created,
        oldest: sum.oldest,
        newest: sum.newest,
        pending: pending.length,
        refused: pending.filter((row) => row.misses >= query.tries).length,
        truncated: sum.dropped > 0,
        tally,
        hourly: true,
        from,
      };
    },

    async fills(network, pool, query) {
      if (options.v1) return null;
      const own = [...rowsOf(network, pool).values()];
      /* v8: the sides of the orders placed in 26 hours, not of the rows kept. */
      const sides = hourly ? new Map<string, "ask" | "bid">() : sidesOf(own);
      if (hourly) for (const [at, order] of orders) if (at.startsWith(key(network, pool))) sides.set(at.slice(key(network, pool).length), order.side);
      const coin = { coin: "x" as const, collectedIn: query.collectedIn };
      const txs = own
        .filter((row) => row.state === "read" && row.records !== null && fillsAny(row.records, sides, coin))
        .sort(newestFirst)
        .slice(0, query.limit)
        .map((row) => copy(row.records!));
      const collected = new Set(txs.flatMap((tx) => tx.collects.map((collect) => collect.order)));
      return { txs, sides: new Map([...sides].filter(([order]) => collected.has(order))) };
    },

    async unread(network, limit) {
      return everyRow(network)
        .filter((row) => row.state !== "read")
        .sort(newestFirst)
        .slice(0, limit)
        .map((row) => ({ pool: row.pool, signature: row.signature, slot: row.slot, blockTime: row.blockTime, state: row.state as "unread" | "lost", misses: row.misses, lostAt: row.lostAt }));
    },

    async purge(network, holder, days, keep) {
      if (!held(network, holder)) return 0;
      const now = clock();
      /* The database's own rule (v6): a day asked is 26 hours — the day counted and two to spare; more days are days. */
      const before = now - (days <= 1 ? HOURS_KEEP_MS : days * 86_400_000);
      let gone = 0;
      /* v8 `private.pro_pool_has_fill`: an order collected filled, whole or a part — by its placing's side where known, else by its payout in either fee coin. */
      const hasFill = (row: Row): boolean =>
        (row.records?.collects ?? []).some((collect) => {
          const side = orders.get(key(network, row.pool, collect.order))?.side;
          const told = side ? [stateBySide(collect, side)] : (["tokenY", "output"] as const).map((collectedIn) => fillOf(collect, { coin: "x", collectedIn }).state);
          return told.some((state) => state === "filled" || state === "partial");
        });
      for (const [at, own] of txs) {
        if (!at.startsWith(`${network}:`)) continue;
        const pool = at.slice(network.length + 1);
        const stated = states.has(key(network, pool));
        const newest = [...own.values()].sort(newestFirst);
        const edge = keep > 0 ? newest[keep - 1]?.slot : undefined;
        /* v7: past a pool's newest `rowCap`, whatever their age. */
        const cap = newest[rowCap - 1]?.slot;
        /* v8: a pool's page — its newest with a trade, with an order three times as many, and with an order filled (its fills). */
        const tradeEdge = keep > 0 ? newest.filter(hasTrade)[keep - 1]?.slot : undefined;
        const orderEdge = keep > 0 ? newest.filter(hasOrder)[3 * keep - 1]?.slot : undefined;
        const fillEdge = hourly && keep > 0 ? newest.filter(hasFill)[keep - 1]?.slot : undefined;
        for (const row of newest) {
          const time = row.blockTime === null ? row.seenAt : row.blockTime * 1000;
          const old = time < before && (keep === 0 || (hourly && !stated) || (edge !== undefined && row.slot < edge));
          const paged =
            hourly &&
            row.state === "read" &&
            (!stated || keep === 0 || (edge !== undefined && row.slot < edge)) &&
            !(hasTrade(row) && stated && keep > 0 && (tradeEdge === undefined || row.slot >= tradeEdge)) &&
            !(hasOrder(row) && stated && keep > 0 && (orderEdge === undefined || row.slot >= orderEdge)) &&
            !(stated && keep > 0 && (fillEdge === undefined || row.slot >= fillEdge) && hasFill(row));
          const capped = cap !== undefined && row.slot < cap;
          /* v8: a read row of the day goes only once it is counted in its hour — its key among those counted. */
          const counted = !hourly || old || row.state !== "read" || seen.has(key(network, pool, row.signature));
          if (!((old || paged || capped) && counted)) continue;
          own.delete(row.signature);
          gone += 1;
          /* v8: what of the last 26 hours goes unread makes its hour's day a floor. */
          if (hourly && row.state !== "read" && time >= now - HOURS_KEEP_MS) hourAt(network, pool, hourOf(Math.floor(time / 1000))).dropped += 1;
        }
      }
      if (hourly) {
        for (const [at, when] of seen) if (when < now - HOURS_KEEP_MS) seen.delete(at);
        for (const [at, order] of orders) if (order.at < now - HOURS_KEEP_MS) orders.delete(at);
        const edgeHour = (now - HOURS_KEEP_MS - 3_600_000) / 1000;
        loose = loose.filter((one) => one.network !== network || one.hour >= edgeHour);
        for (const [at, own] of hours) if (at.startsWith(`${network}:`)) for (const hour of own.keys()) if (hour < edgeHour) own.delete(hour);
      }
      for (const [at, state] of states) if (at.startsWith(`${network}:`) && state.writtenAt < before) states.delete(at);
      return gone;
    },

    ...(hourly
      ? {
          async alarm(network: ProPoolNetwork, name: string, on: boolean): Promise<AlarmState> {
            const at = `${network}:${name}`;
            const was = alarms.get(at);
            if (!was) {
              alarms.set(at, { on, since: clock() });
              return { changed: on, on, since: clock() };
            }
            if (was.on === on) return { changed: false, on, since: was.since };
            alarms.set(at, { on, since: clock() });
            return { changed: true, on, since: clock() };
          },
        }
      : {}),
  };
}

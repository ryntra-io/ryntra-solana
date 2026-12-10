/**
 * The indexer of the DLMM Pro pools' tape: the one reader of the node, writing what it reads into the database
 * (`./store.ts`) for every instance to answer from.
 *
 * One step, safe to run again at any point (every write is an upsert, a read row never changes):
 *
 * 1. **The lease.** Taken in the database for the network; while it is held — or where a step began less than `gapS`
 *    seconds ago — the step does nothing. So one indexer runs at a time whoever starts it (the cron every minute, or
 *    an answer that saw the count grow old), and steps begin at least `gapS` apart. A step reads at most
 *    `readsPerStep` — twice `TAPE_LIMITS.readsPerMinute` — at `concurrency` calls at once, and stops at the node's
 *    first burst of refusals. What is read is what landed: the cap moves only how fast a backlog after a pause is read
 *    (a day of the pools is some fifty thousand transactions), not how many are read.
 * 2. **The lists.** For each listed pool, deepest first, the node's list of its signatures from where the last step
 *    stopped (`PoolCursor`): what landed since, and an older page while the day counted is still open. A pool listed
 *    for the first time keeps its last `tapeMin` transactions too, so a quiet pool's page still shows its last trades.
 *    A node that does not list a pool is counted in the pool's row (`fails`) and does not stop the step.
 *    **Sparingly** (`listDue`): the node's key is the whole site's, and most pools are quiet. A pool that traded within
 *    the hour is listed every step; a quieter one every `quietEvery`; one with nothing in a day every `idleEvery`. A
 *    new pool, one that started over, and one whose day is still open are listed at once. The pace is read from the
 *    pool's own row — when it was last listed and when its newest transaction landed (`PoolSummary.newest`).
 * 3. **The reads.** What is listed and not read, within the budget, the day counted before anything older: first the
 *    newest `freshShare` of every pool, then the rest — the deepest pool's whole backlog, then the next one's. Each
 *    transaction through the venue's decoder and `recordsOf`, as ever. One the node does not give is counted in its
 *    row (`misses`) and asked again later. Ahead of all of it go the day's newest `firstShare` of every pool **not
 *    counted yet**, straight from its own list — so a pool is «counting» for a step or two, never while other pools'
 *    backlogs are read; and where the node refuses its transactions `tries` steps in a row, it is «unknown».
 * 4. **The counts.** The day of every pool that changed (or whose count grew old) is counted again — by the database
 *    itself where it can (`ProStore.day`, then `summaryOfCount`): from v8 the sum of the pool's 24 hourly rows, each
 *    transaction added to its hour once, as it is read, so the day is exact whatever the pool's pace; before
 *    v8 from its rows of the last twenty-four hours — else from the records it gives (`summaryOf`) — and written to the
 *    pool's row.
 * 5. **The broom.** Transactions older than `keepDays` are let go (the newest `tapeKeep` of each pool stay); from v8 the
 *    rows already in their hours too, past the pool's page.
 *
 * Reads only: nothing here signs or sends, and no key is held.
 */

import type { EarnProNetwork } from "../earn-pro/gate.ts";
import type { ProPoolRow } from "./model.ts";
import { dayStartOf, PRO_POOL_ROW_CAP, ProStoreUnavailable, sidesIn, summaryOf, summaryOfCount, type PendingTx, type PoolCursor, type PoolState, type PoolStateWrite, type PoolSummary, type ProStore, type StoredTx } from "./store.ts";
import { recordsOf, tapePoolOf, type TapePool } from "./tape.ts";
import { TAPE_LIMITS, withTimeout, type TapeListing, type TapeSource } from "./tape.server.ts";

export type IndexerLimits = Readonly<{
  /** Pools indexed, the deepest first — as many as the pools' table shows the day of. */
  pools: number;
  /** Signatures in one call of the list (the node's most is 1 000). */
  page: number;
  /** Pages asked at most to join what landed since the last step with what is known; past that the pool starts over. */
  bridgePages: number;
  /** Older pages asked in one step while a pool's day is still open. */
  olderPages: number;
  /** A pool whose newest transaction landed within this many seconds is listed every step. */
  activeS: number;
  /** How often a pool quieter than that is listed, ms; and one with no transaction in a day. */
  quietEvery: number;
  idleEvery: number;
  /** The newest transactions of a pool kept whatever their age. */
  tapeMin: number;
  /** Of a pool's unread, how many are read before any pool's backlog. */
  freshShare: number;
  /** Of a pool not counted yet, how many of the day's newest are read before anything else. */
  firstShare: number;
  /**
   * Transactions one step reads from the node at most. The node's own refusals cut it short (`readBackoff`): a step
   * reads as fast as the node answers, never past its first burst of refusals.
   */
  readsPerStep: number;
  /** Of a batch of reads, the share the node refused after which the step reads no more. */
  readBackoff: number;
  /** Pools whose open day is small caught up in one step from their own list, the smallest first; and how small. */
  catchUpPools: number;
  catchUpDay: number;
  /** Of one pool caught up, the reads in one step. */
  catchUpShare: number;
  /** Calls to the node at once. */
  concurrency: number;
  /** Misses after which a transaction is the node's refusal: asked again only after a while, longer each time. */
  tries: number;
  lostRetry: number;
  /** How long one call to the node may take, ms. */
  timeout: number;
  /** How long a step may take, ms, and how much of it is left for counting. */
  time: number;
  countTime: number;
  /** The lease: how long it holds if the step dies, and the least time between two steps' beginnings, seconds. */
  leaseS: number;
  gapS: number;
  /** Unread transactions looked at in one step. */
  pending: number;
  /** Transactions of one pool's day counted at most where the server counts them itself; past that the day is a floor. */
  kept: number;
  /** A pool that did not change is counted again after this long, ms: old trades leave the day, prices move. */
  recount: number;
  /**
   * A pool that changed is counted again no sooner than this, ms, and at most `countConcurrency` days are counted at
   * once: a day is counted in the database over all of its rows, and a busy pool counted every minute, six at a time,
   * was what took a small database's memory and disk on 28.11 — every other call of the site waited behind it.
   */
  countEvery: number;
  countConcurrency: number;
  /**
   * Days a transaction is kept; 1 is the database's 26 hours — the day counted (24 hours) and two to spare. Nothing
   * a person reads looks past it: a pool's day is its last 24 hours, and an order collected in the day was placed
   * inside it (06.12: none of 72 thousand collects). Two days on a market three times busier stood the table at
   * 900 MB of a small database.
   */
  keepDays: number;
  /** The newest transactions of a pool the broom never lets go, whatever their age: a quiet pool's page keeps its tape (`TAPE_PAGE_MAX`). */
  tapeKeep: number;
  /**
   * A pool's newest rows the database keeps at most (`PRO_POOL_ROW_CAP`, the broom's v7): before v8, a pool counted at
   * that many rows or more has lost its day's oldest to the cap, and its day is a floor («≥»), never whole. A day summed
   * in hours (v8) is not cut by the rows kept: the database says itself where the cap let go of one unread.
   */
  dayCap: number;
  /** Rows in one write. */
  batch: number;
  /** Listed rows in one write: a write of the lists after a long pause stays well inside the database's time. */
  listBatch: number;
}>;

export const INDEXER_LIMITS: IndexerLimits = Object.freeze({
  pools: 64,
  page: 1_000,
  bridgePages: 10,
  olderPages: 2,
  activeS: 3_600,
  quietEvery: 10 * 60_000,
  idleEvery: 30 * 60_000,
  tapeMin: 30,
  freshShare: 20,
  firstShare: 3,
  readsPerStep: TAPE_LIMITS.readsPerMinute * 2,
  readBackoff: 0.5,
  catchUpPools: 8,
  catchUpDay: 500,
  catchUpShare: 40,
  concurrency: 6,
  tries: 3,
  lostRetry: 120_000,
  timeout: 10_000,
  time: 45_000,
  countTime: 12_000,
  leaseS: 90,
  gapS: 50,
  pending: 5_000,
  kept: 5_000,
  recount: 10 * 60_000,
  countEvery: 5 * 60_000,
  countConcurrency: 2,
  keepDays: 1,
  tapeKeep: 100,
  dayCap: PRO_POOL_ROW_CAP,
  batch: 60,
  listBatch: 100,
});

export type StepReport = Readonly<{
  /** Whether the step ran; where not, why: the lease is another's, the store or the pools' list did not answer. */
  ran: boolean;
  reason?: "lease" | "store" | "pools";
  /** The lease was taken: this step was the one indexer of its moment. */
  leased: boolean;
  pools: number;
  /** Calls of the node's list of signatures, and the pools it did not list. */
  lists: number;
  unlisted: number;
  /** Transactions the lists brought. */
  listed: number;
  read: number;
  lost: number;
  counted: number;
  purged: number;
  /** The pools whose day the database did not count this step: each keeps the day counted before. */
  uncounted?: number;
  /** The pools whose lists the step's time did not let it write: listed again, from where they stood, next step. */
  unwritten?: number;
  /** Where the store did not answer: the function's name and the kind of refusal, for the log. */
  failed?: string;
  /** How long the lists took, ms. */
  listMs?: number;
  ms: number;
}>;

/**
 * A step in one line of the function's log — that the indexer runs, how long, and what it asked of the node: lists of
 * signatures (`lists`) and transactions (`reads`). Counts only: no address, no signature, nothing of the environment.
 */
export function stepLine(network: string, report: StepReport): string {
  const said = report.ran ? "ran" : `skipped:${report.reason ?? "unknown"}`;
  const tail = `${report.listMs !== undefined ? ` listMs=${report.listMs}` : ""}${report.unwritten ? ` unwritten=${report.unwritten}` : ""}${report.uncounted ? ` uncounted=${report.uncounted}` : ""}${report.failed ? ` failed=${report.failed}` : ""}`;
  return `pro-pools step ${said} network=${network} lease=${report.leased ? "taken" : "no"} ms=${report.ms} pools=${report.pools} lists=${report.lists} unlisted=${report.unlisted} listed=${report.listed} reads=${report.read + report.lost} lost=${report.lost} counted=${report.counted} purged=${report.purged}${tail}`;
}

/** The lease went to another indexer mid-step: this one stops writing. */
class LeaseLost extends Error {}

type Work = {
  row: ProPoolRow;
  pool: TapePool;
  cursor: PoolCursor;
  checkedAt: number | null;
  fails: number;
  failedAt: number | null;
  listed: Map<string, StoredTx>;
  reset: boolean;
  changed: boolean;
  /** Where the pool's list stood before this step: kept again where the step's time does not let its rows be written. */
  from: Readonly<{ cursor: PoolCursor; checkedAt: number | null }>;
  was: PoolSummary | null;
  summary: PoolSummary | null;
  /** When the pool's newest known transaction landed, unix seconds. */
  newest: number | null;
  /** In this step: the node listed the pool; it did not; it did not give a transaction of the pool. */
  listedNow: boolean;
  /** Its rows did not all go in this step: its day is not counted from a part of them — it keeps the day before. */
  unwritten: boolean;
  listFailed: boolean;
  refused: boolean;
};

const DAY_S = 86_400;

/**
 * Whether a pool's list is asked of the node in a step that begins at `now` — the node's key is spent on the pools that
 * trade, not on the many that do not:
 *
 * - at once: a pool with no row, one not listed or not counted yet (until the node has refused it `tries` times in a
 *   row), one whose day is still open (older pages, a backlog — a pool that started over is such), and one counted
 *   before `newest` was kept;
 * - every step: a pool whose newest transaction landed within `activeS`;
 * - every `quietEvery`: a quieter pool, and one the node keeps refusing to list;
 * - every `idleEvery`: a pool with no transaction in a day.
 *
 * The interval runs from the last time the node was asked for the pool, answered or not.
 */
export function listDue(state: Pick<PoolState, "summary" | "cursor" | "checkedAt" | "fails" | "failedAt"> | undefined, now: number, limits: Pick<IndexerLimits, "activeS" | "quietEvery" | "idleEvery" | "tries">): boolean {
  if (!state) return true;
  const asked = Math.max(state.checkedAt ?? -Infinity, state.failedAt ?? -Infinity);
  const { summary } = state;
  if (!summary || state.cursor.head === null) return state.fails < limits.tries || now - asked >= limits.quietEvery;
  /* A day open for want of lists or reads; one open because the node refuses what is left gains nothing from a list. */
  if ((!summary.depth.whole && summary.depth.stop !== "node") || summary.newest === undefined) return true;
  const quiet = summary.newest === null ? Infinity : now / 1000 - summary.newest;
  if (quiet < limits.activeS) return true;
  return now - asked >= (quiet < DAY_S ? limits.quietEvery : limits.idleEvery);
}

const landed = (listing: TapeListing): boolean => listing.err === null;
const unreadOf = (pool: string, listing: TapeListing): StoredTx => ({ pool, signature: listing.signature, slot: listing.slot, blockTime: listing.blockTime ?? null, state: "unread", misses: 0, records: null });

/** Runs `job` over the items, a few at a time, in their order. */
async function pooled<T>(items: readonly T[], concurrency: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await job(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

/** Whether a transaction not read may be asked of the node now: never refused for good, only waited with longer each time. */
export function readable(tx: PendingTx, now: number, limits: Pick<IndexerLimits, "tries" | "lostRetry">): boolean {
  if (tx.misses < limits.tries) return true;
  const wait = Math.min(limits.lostRetry * 2 ** (tx.misses - limits.tries), 3_600_000);
  return tx.lostAt === null || now - tx.lostAt >= wait;
}

/**
 * The order of a step's reads, at most `most` in all: the newest `share` of every pool first, in the pools' order;
 * then what is left — the first pool's whole backlog, then the next one's. All of it for what landed since `dayStart`
 * (unix seconds) before any of it for what is older. `pending` is newest first.
 */
export function planReads(pending: readonly PendingTx[], order: readonly string[], share: number, most: number, dayStart: number): readonly PendingTx[] {
  const plan = (txs: readonly PendingTx[]): PendingTx[] => {
    const byPool = new Map<string, PendingTx[]>();
    for (const tx of txs) byPool.set(tx.pool, [...(byPool.get(tx.pool) ?? []), tx]);
    const fresh: PendingTx[] = [];
    const deep: PendingTx[] = [];
    for (const pool of order) {
      const own = byPool.get(pool) ?? [];
      fresh.push(...own.slice(0, share));
      deep.push(...own.slice(share));
    }
    return [...fresh, ...deep];
  };
  const today = (tx: PendingTx): boolean => tx.blockTime === null || tx.blockTime >= dayStart;
  return [...plan(pending.filter(today)), ...plan(pending.filter((tx) => !today(tx)))].slice(0, most);
}

export type IndexerDeps = Readonly<{
  network: EarnProNetwork;
  store: ProStore;
  source: TapeSource;
  /** The network's pools, deepest first; throws where the chain did not answer. */
  pools: () => Promise<readonly ProPoolRow[]>;
  limits?: IndexerLimits;
  clock?: () => number;
  holder?: string;
}>;

/**
 * The store's function that did not answer and the kind of refusal, for the log — never the database's own words: the
 * database's own time for a statement (`timeout`), our wait for the answer or the network (`wait`), a function it does
 * not know (`missing`), a row it refused (`refused`), anything else (`other`).
 */
export function failedIn(error: unknown): string {
  if (!(error instanceof ProStoreUnavailable)) return "error";
  const name = /^(pro_pool_[a-z_]+)/.exec(error.message)?.[1] ?? "store";
  const said = error.message.slice(name.length);
  const kind = /statement timeout|canceling statement/i.test(said)
    ? "timeout"
    : /temporarily unavailable|not configured|timed? ?out|abort/i.test(said)
      ? "wait"
      : /could not find the function|does not exist|PGRST202/i.test(said)
        ? "missing"
        : /violates|invalid input|bad_request/i.test(said)
          ? "refused"
          : "other";
  return `${name}:${kind}`;
}

const holderId = (): string => `idx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** One step of the indexer (the module's header). Never throws: what went wrong is in the report. */
export async function indexerStep(deps: IndexerDeps): Promise<StepReport> {
  const { network, store, source } = deps;
  const limits = deps.limits ?? INDEXER_LIMITS;
  const clock = deps.clock ?? Date.now;
  const holder = deps.holder ?? holderId();
  const start = clock();
  const deadline = start + limits.time;
  const report = { ran: false as boolean, reason: undefined as StepReport["reason"], leased: false as boolean, pools: 0, lists: 0, unlisted: 0, listed: 0, read: 0, lost: 0, counted: 0, purged: 0, unwritten: 0, uncounted: 0, failed: undefined as string | undefined, listMs: undefined as number | undefined };
  const done = (): StepReport => ({ ...report, ms: clock() - start });
  /** Reads the node failed in this step — errors and no answer in time, not a transaction it does not give. */
  let busy = 0;

  try {
    if (!(await store.take(network, holder, limits.leaseS, limits.gapS))) return { ...done(), reason: "lease" };
  } catch (error) {
    report.failed = failedIn(error);
    return { ...done(), reason: "store" };
  }
  report.leased = true;

  try {
    let rows: readonly ProPoolRow[];
    try {
      rows = (await deps.pools()).slice(0, limits.pools);
    } catch {
      return { ...done(), reason: "pools" };
    }
    const states = await store.states(network);
    const works = rows.map((row) => workOf(row, states.pools.get(row.address)));
    const byAddress = new Map(works.map((work) => [work.pool.address, work]));
    report.pools = works.length;

    /* 2. The lists — of the pools whose list is due. */
    const due = works.filter((work) => listDue(states.pools.get(work.pool.address), start, limits));
    await pooled(due, limits.concurrency, async (work) => {
      if (clock() >= deadline) return;
      await listPool(work);
    });
    const listed = works.flatMap((work) => [...work.listed.values()]);
    report.listed = listed.length;
    /* From the step's start: the lease, the pools and their rows, then the lists. */
    report.listMs = clock() - start;
    report.unlisted = works.filter((work) => work.listFailed).length;
    /*
     * The lists, a hundred rows a write. A pool that starts over keeps the rows it had: letting go of a busy pool's days
     * of rows in one statement ran past the database's time every step, and no day moved. Its new run is joined to them
     * by the older pages the open day lists anyway; a row listed twice is the same row.
     */
    await writeLists(works);
    /*
     * Where each list now stands is kept at once, the day counted before untouched: a step that dies after this lists
     * from here next time — a failure is never a backlog listed again, larger, every minute.
     */
    if (due.length > 0) await putStates(works.map((work) => stateOf(work, null)));

    /*
     * 3. The reads. A pool not counted yet goes first, straight from its own list: the store gives what is unread
     * newest first across every pool, so a pool whose only transactions are the day's oldest would wait behind every
     * other pool's backlog — and stand «counting» all that while.
     */
    const dayStart = dayStartOf(start);
    const everyUnread = await store.unread(network, limits.pending);
    const unread = everyUnread.filter((tx) => byAddress.has(tx.pool));
    const known = new Map(unread.map((tx) => [`${tx.pool}:${tx.signature}`, tx]));
    /* Where the store gave all that is unread, a listed transaction not among it is read already. */
    const cut = everyUnread.length >= limits.pending;
    const first: PendingTx[] = works
      .filter((work) => work.was === null)
      .flatMap((work) =>
        [...work.listed.values()]
          .filter((tx) => (tx.blockTime === null || tx.blockTime >= dayStart) && (cut || known.has(`${tx.pool}:${tx.signature}`)))
          .slice(0, limits.firstShare)
          .map((tx): PendingTx => known.get(`${tx.pool}:${tx.signature}`) ?? { pool: tx.pool, signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime, state: "unread", misses: 0, lostAt: null }),
      );
    const readUntil = deadline - limits.countTime;
    /*
     * A small pool whose day stays open behind the others' backlog: the store gives the newest unread across every
     * pool, so a quiet pool's few unread rows of the morning wait until every busier pool's day is read — hours after a
     * pause. Its own list and its read rows say what is left; that goes first.
     */
    /* The rows caught up that the store itself gave as still to read (v8), with their misses. */
    const stored = new Set<string>();
    const caught = await catchUp(works, dayStart, readUntil - limits.timeout, new Set(first.map((tx) => `${tx.pool}:${tx.signature}`)), known, stored);
    /* A row caught up that is not among the unread the store gave may be stored already with its misses: a read of it the node refuses is not written, so its misses and its wait stay as they are. */
    const blind = new Set(caught.filter((tx) => !known.has(`${tx.pool}:${tx.signature}`) && !stored.has(`${tx.pool}:${tx.signature}`)).map((tx) => `${tx.pool}:${tx.signature}`));
    const ahead = [...first, ...caught];
    const taken = new Set(ahead.map((tx) => `${tx.pool}:${tx.signature}`));
    const pending = unread.filter((tx) => !taken.has(`${tx.pool}:${tx.signature}`) && readable(tx, start, limits));
    const plan = [...ahead, ...planReads(pending, works.map((work) => work.pool.address), limits.freshShare, limits.readsPerStep, dayStart)].slice(0, limits.readsPerStep);
    for (let at = 0; at < plan.length && clock() < readUntil; at += limits.batch) {
      const results: StoredTx[] = [];
      const busyBefore = busy;
      const batch = plan.slice(at, at + limits.batch);
      await pooled(batch, limits.concurrency, async (tx) => {
        if (clock() >= readUntil) return;
        const row = await readTx(tx, byAddress.get(tx.pool)!);
        if (row.state === "read" || !blind.has(`${tx.pool}:${tx.signature}`)) results.push(row);
      });
      await write(results, []);
      /* The node fails a good part of a batch (errors, no answer in time): it is busy — the step reads no more. */
      if (busy - busyBefore >= Math.max(1, batch.length * limits.readBackoff)) break;
    }

    /* 4. The counts: the pools that changed first, then those whose count grew old. */
    /* A pool whose lists did not all go in is not counted: a day from a part of them would read as whole and new. */
    const age = (work: Work): number => (work.was === null ? Number.POSITIVE_INFINITY : start - Date.parse(work.was.at));
    const stale = works.filter((work) => !work.unwritten && (work.was === null || (work.changed && age(work) >= limits.countEvery) || age(work) >= limits.recount)).sort((a, b) => Number(b.changed) - Number(a.changed));
    await pooled(stale, limits.countConcurrency, (work) => (clock() < deadline ? count(work) : Promise.resolve()));
    works.forEach(settle);
    await putStates(works.map((work) => stateOf(work, work.summary)));

    /* 5. The broom — run up to three bounded passes while old rows remain and budget allows. */
    const PURGE_PASS_CEILING = 2_000;
    const MAX_PURGE_PASSES = 3;
    let totalPurged = 0;
    for (let pass = 0; pass < MAX_PURGE_PASSES && clock() < deadline + limits.countTime; pass += 1) {
      try {
        const deleted = await store.purge(network, holder, limits.keepDays, limits.tapeKeep);
        totalPurged += deleted;
        if (deleted < PURGE_PASS_CEILING) break;
      } catch (error) {
        /* The days are written; a broom the database cut short is the next step's to try. */
        if (!(error instanceof ProStoreUnavailable)) throw error;
        report.failed ??= failedIn(error);
        break;
      }
    }
    report.purged = totalPurged;
    report.ran = true;
    return done();
  } catch (error) {
    /* What was written stands and the next step goes on from it. */
    if (!(error instanceof LeaseLost)) report.failed = failedIn(error);
    return { ...done(), reason: error instanceof LeaseLost ? "lease" : "store" };
  } finally {
    await store.free(network, holder).catch(() => undefined);
  }

  function workOf(row: ProPoolRow, state: PoolState | undefined): Work {
    return {
      row,
      pool: tapePoolOf(row),
      cursor: state?.cursor ?? { head: null, tail: null, tailTime: null, end: false },
      checkedAt: state?.checkedAt ?? null,
      fails: state?.fails ?? 0,
      failedAt: state?.failedAt ?? null,
      listed: new Map(),
      reset: false,
      changed: false,
      from: { cursor: state?.cursor ?? { head: null, tail: null, tailTime: null, end: false }, checkedAt: state?.checkedAt ?? null },
      was: state?.summary ?? null,
      summary: null,
      newest: state?.summary?.newest ?? null,
      listedNow: false,
      unwritten: false,
      listFailed: false,
      refused: false,
    };
  }

  /**
   * The node's refusals in a row, after the step: a list it did not give; or, for a pool never counted, transactions
   * it did not give — so that such a pool ends «unknown» after `tries` steps and never stands «counting» for good. A
   * pool listed and counted starts again from none; a pool the step's own budget or time did not reach keeps its count.
   */
  function settle(work: Work): void {
    const counted = work.summary !== null || work.was !== null;
    if (work.listFailed || (!counted && work.refused)) {
      work.fails += 1;
      work.failedAt = start;
    } else if (work.listedNow && counted) work.fails = 0;
  }

  /** A pool's row as written: `summary` null keeps the day counted before. */
  function stateOf(work: Work, summary: PoolSummary | null): PoolStateWrite {
    return { pool: work.pool.address, summary, cursor: work.cursor, checkedAt: work.checkedAt, fails: work.fails, failedAt: work.failedAt };
  }

  async function putStates(writes: readonly PoolStateWrite[]): Promise<void> {
    if (!(await store.putStates(network, holder, writes))) throw new LeaseLost();
  }

  /**
   * The lists' rows, pool after pool, a few hundred rows a write, within the first half of the step's time — and the
   * first pool whatever the time, so every step moves on: a pool whose rows did not all go in keeps where its list
   * stood and its day, and is listed from there next step. A long pause is written over a few steps, and no step runs
   * far past its time writing it.
   */
  async function writeLists(works: readonly Work[]): Promise<void> {
    const until = start + limits.time / 2;
    const written = new Set<Work>();
    let batch: StoredTx[] = [];
    let ready: Work[] = [];
    let stopped = false;
    /* A write the store refuses stops the writes: the pools written before it keep where their lists now stand. */
    const flush = async (): Promise<boolean> => {
      try {
        if (batch.length > 0) await write(batch, []);
      } catch (error) {
        if (!(error instanceof ProStoreUnavailable)) throw error;
        report.failed ??= failedIn(error);
        return false;
      }
      batch = [];
      for (const work of ready) written.add(work);
      ready = [];
      return true;
    };
    for (const work of works) {
      if (stopped) break;
      // Only a pool with rows to write counts as written: the first such pool goes in whatever the time.
      if (work.listed.size === 0) continue;
      for (const tx of work.listed.values()) {
        batch.push(tx);
        if (batch.length < limits.listBatch) continue;
        if ((clock() >= until && written.size > 0) || !(await flush())) {
          stopped = true;
          break;
        }
      }
      // Its last rows went in with the write just made: it is written; else with the next one.
      if (!stopped) {
        if (batch.length === 0) written.add(work);
        else ready.push(work);
      }
    }
    if (!stopped) await flush();
    for (const work of works) {
      if (written.has(work) || work.listed.size === 0) continue;
      work.cursor = work.from.cursor;
      work.checkedAt = work.from.checkedAt;
      work.listed.clear();
      work.listedNow = false;
      work.changed = false;
      work.unwritten = true;
      report.unwritten += 1;
    }
  }

  /**
   * What is left of the open day of the smallest pools behind, from their own list against their read rows: at most
   * `catchUpPools` pools whose day was counted with no more than `catchUpDay` transactions and is not whole, and only
   * where the list holds the pool's whole day. A pool the store or the node does not answer for is left to the backlog.
   * From v8 the store gives the pool's rows still to read itself (`pendingTxs`): those are read, and the node is not
   * asked for the list — its read rows past the page are no longer kept to tell what is read.
   */
  async function catchUp(works: readonly Work[], dayStart: number, until: number, taken: ReadonlySet<string>, known: ReadonlyMap<string, PendingTx>, stored: Set<string>): Promise<PendingTx[]> {
    const behind = works
      .filter((work) => !work.unwritten && work.was !== null && !work.was.depth.whole && work.was.depth.transactions <= limits.catchUpDay)
      .sort((a, b) => a.was!.depth.transactions - b.was!.depth.transactions)
      .slice(0, limits.catchUpPools);
    const out: PendingTx[] = [];
    await pooled(behind, limits.concurrency, async (work) => {
      if (clock() >= until) return;
      const address = work.pool.address;
      try {
        const day = await store.recent(network, address, { kind: "any", since: dayStart, limit: limits.catchUpDay, tries: limits.tries });
        if (day.pending === 0) return;
        if (day.pendingTxs) {
          let share = limits.catchUpShare;
          for (const tx of day.pendingTxs) {
            if (share <= 0) break;
            const key = `${address}:${tx.signature}`;
            if (taken.has(key) || !readable(known.get(key) ?? tx, start, limits)) continue;
            out.push(known.get(key) ?? tx);
            stored.add(key);
            share -= 1;
          }
          return;
        }
        /* More read than the answer holds — the pool is not small, and what it holds would not say what is read. */
        if (day.txs.length >= limits.catchUpDay) return;
        report.lists += 1;
        const head = await withTimeout(source.list(address, { limit: limits.page }), limits.timeout);
        const inDay = head.filter((listing) => listing.blockTime === null || listing.blockTime >= dayStart);
        /* A list that is all of the day and full may not hold the whole day: the pool is not small. */
        if (head.length >= limits.page && inDay.length === head.length) return;
        const read = new Set(day.txs.map((tx) => tx.moment.signature));
        let share = limits.catchUpShare;
        for (const listing of inDay) {
          if (share <= 0) break;
          const key = `${address}:${listing.signature}`;
          if (!landed(listing) || read.has(listing.signature) || taken.has(key)) continue;
          /*
           * A row among the unread the store gave keeps its misses and its wait. One outside them may be stored with
           * misses the step cannot see: asking it again is bounded by the share, and a refusal of it is not written.
           */
          const was = known.get(key);
          if (was && !readable(was, start, limits)) continue;
          out.push(was ?? { pool: address, signature: listing.signature, slot: listing.slot, blockTime: listing.blockTime ?? null, state: "unread", misses: 0, lostAt: null });
          share -= 1;
        }
      } catch (error) {
        if (error instanceof LeaseLost) throw error;
        if (error instanceof ProStoreUnavailable) report.failed ??= failedIn(error);
      }
    });
    return out;
  }

  async function write(txs: readonly StoredTx[], reset: readonly string[]): Promise<void> {
    if (txs.length === 0 && reset.length === 0) return;
    if (!(await store.putTxs(network, holder, txs, reset))) throw new LeaseLost();
  }

  /** The node's list of a pool from its cursor on; a node that does not answer is counted in the pool's row. */
  async function listPool(work: Work): Promise<void> {
    const address = work.pool.address;
    const dayStart = dayStartOf(start);
    const list = (options: Readonly<{ before?: string; until?: string }>) => {
      report.lists += 1;
      return withTimeout(source.list(address, { limit: limits.page, ...options }), limits.timeout);
    };
    const keep = (listing: TapeListing) => {
      if (!landed(listing)) return;
      work.listed.set(listing.signature, unreadOf(address, listing));
      if (listing.blockTime !== null && (work.newest === null || listing.blockTime > work.newest)) work.newest = listing.blockTime;
    };
    const inDay = (listing: TapeListing) => listing.blockTime === null || listing.blockTime >= dayStart;
    /** A run listed from now back, joined to nothing known: the day's part of it, and its newest `tapeMin`. */
    const begin = (run: readonly TapeListing[], end: boolean) => {
      const last = run.at(-1)!;
      work.cursor = { head: run[0]!.signature, tail: last.signature, tailTime: last.blockTime ?? null, end };
      run.filter(landed).forEach((listing, index) => {
        if (index < limits.tapeMin || inDay(listing)) keep(listing);
      });
    };
    try {
      /* A pool never listed — and one listed but not counted yet, whose newest transactions are then read at once. */
      if (work.cursor.head === null || (work.was === null && work.fails < limits.tries)) {
        const head = await list({});
        if (head.length === 0) throw new Error("The node lists nothing of the pool.");
        begin(head, head.length < limits.page);
      } else {
        const run = [...(await list({ until: work.cursor.head }))];
        let joined = run.length < limits.page;
        let pages = 1;
        for (; !joined && pages < limits.bridgePages && clock() < deadline; pages += 1) {
          const more = await list({ before: run.at(-1)!.signature, until: work.cursor.head });
          run.push(...more);
          joined = more.length < limits.page;
        }
        if (run.length > 0 && joined) {
          work.cursor = { ...work.cursor, head: run[0]!.signature };
          run.forEach(keep);
        } else if (run.length > 0 && pages >= limits.bridgePages) {
          /*
           * More landed than a step may join to what is known: the pool's list starts over from now, and its older pages
           * walk back through the day to what is known — its stored rows stay, and its day is open until then.
           */
          work.reset = true;
          begin(run, false);
        }
        /* Out of the step's time before it joined: nothing is kept, and the next step lists from the same place. */
      }
      /* An older page while the day is still open. */
      for (let page = 0; page < limits.olderPages && clock() < deadline; page += 1) {
        const { tail, tailTime, end } = work.cursor;
        if (end || tail === null || (tailTime !== null && tailTime < dayStart)) break;
        const older = await list({ before: tail });
        const last = older.at(-1);
        work.cursor = { ...work.cursor, ...(last ? { tail: last.signature, tailTime: last.blockTime ?? null } : {}), end: older.length < limits.page };
        older.filter(inDay).forEach(keep);
      }
      work.checkedAt = start;
      work.listedNow = true;
    } catch {
      work.listFailed = true;
    }
    if (work.listed.size > 0 || work.reset) work.changed = true;
  }

  /** One transaction read from the node and decoded; one the node does not give is a miss, counted. */
  async function readTx(tx: PendingTx, work: Work): Promise<StoredTx> {
    work.changed = true;
    const moment = { signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime };
    try {
      const events = await withTimeout(source.events(tx.signature), limits.timeout);
      if (events !== null) {
        report.read += 1;
        return { pool: tx.pool, ...moment, state: "read", misses: tx.misses, records: recordsOf(moment, events, work.pool) };
      }
    } catch {
      /* The node failed, not the transaction: what the step's back-off counts. Counted below too. */
      busy += 1;
    }
    report.lost += 1;
    work.refused = true;
    return { pool: tx.pool, ...moment, state: "lost", misses: tx.misses + 1, records: null };
  }

  /**
   * A pool's day counted from the database's rows of the last twenty-four hours: by the database itself
   * (`ProStore.day`), the records left where they are; where it cannot count yet, from the records it gives, as before.
   */
  async function count(work: Work): Promise<void> {
    try {
      await countDay(work);
    } catch (error) {
      /*
       * The database did not count this pool's day in its time (the busiest pool's can take the longest): the pool keeps
       * the day counted before and the step goes on — one slow pool once failed every step, and no pool's day moved.
       */
      if (!(error instanceof ProStoreUnavailable)) throw error;
      work.summary = null;
      report.uncounted += 1;
      report.failed ??= failedIn(error);
    }
  }

  async function countDay(work: Work): Promise<void> {
    const now = clock();
    const address = work.pool.address;
    const since = dayStartOf(now);
    const counted = store.day ? await store.day(network, address, { since, tries: limits.tries, collectedIn: work.pool.collectedIn }) : null;
    if (counted) {
      /*
       * Before v8 a pool at the cap kept only its newest rows: its day is a floor, not whole. Hours are not cut by the cap:
       * what it let go of — unread, or before v8 (the migration marks the hour of a capped pool's oldest row kept) — the
       * database says itself (`truncated`).
       */
      const capped = !counted.hourly && counted.transactions + counted.pending >= limits.dayCap;
      work.summary = summaryOfCount(work.pool, capped ? { ...counted, truncated: true } : counted, { cursor: work.cursor, checkedAt: work.checkedAt, newest: work.newest }, now);
    } else {
      const day = await store.recent(network, address, { kind: "any", since, limit: limits.kept, tries: limits.tries });
      const sides = sidesIn(day.txs);
      /* The side of an order collected today may be in its placing, days ago. */
      if (day.txs.some((tx) => tx.collects.some((collect) => !sides.has(collect.order)))) {
        const orders = await store.recent(network, address, { kind: "orders", since: null, limit: limits.kept, tries: limits.tries });
        const older = sidesIn(orders.txs);
        for (const [order, side] of older) if (!sides.has(order)) sides.set(order, side);
      }
      work.summary = summaryOf(work.pool, { txs: day.txs, sides, pending: day.pending, refused: day.refused, truncated: day.txs.length >= limits.kept, cursor: work.cursor, checkedAt: work.checkedAt, newest: work.newest }, now);
    }
    if (work.summary) report.counted += 1;
  }
}

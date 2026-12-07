/**
 * The brief's deep reads, kept warm for every instance: a step reads the markets due at the pace `warm.ts` states and
 * puts each market's read where every instance finds it; a person's ask then reads nothing of them.
 *
 * **Where the reads live.** In the Guard store — the store every instance shares — under `futuresBriefWarm`: one row
 * a market (`deep:<symbol>`, the read cut to what the parsers use, gzipped: some 10 KB) and one row of state (`state`:
 * whose turn it is, Phoenix's rest, and when each market was read). A value in the store's one table; no table of its
 * own. Next's data cache was the other choice and was not taken: it keeps whole answers of a URL, the candles' URLs
 * change with the clock, and it has no step that only one caller wins — the turn below needs one.
 *
 * **A step.** One caller at a time, by the state's version: a step takes the turn (`leaseUntil`), reads one after
 * another `READ_GAP_MS` apart, and stops at Phoenix's first 429, leaving `restUntil` — Phoenix's own `Retry-After` —
 * before which no step starts. A market cut short by the 429 or by the step's time is not kept half read. The turn
 * lasts as long as the step's reads are worth, so steps from two places never add up past the pace.
 *
 * **An instance.** Its own memory first: `loadWarm` asks the store only for the markets read since the instance last
 * looked. A store that fails or is slow never fails a brief — the instance answers with what it holds and asks the
 * store again after a rest. No key, no signature, no money moves here.
 */

import { gunzipSync, gzipSync } from "node:zlib";

import { createMemoryGuardStore, type GuardStore } from "../guard/store.ts";
import { marketsFrom, symbolKey } from "../phoenix/market-data.ts";
import { getJson, type PhoenixRead } from "../phoenix/read.server.ts";
import { briefCandlesQuery, type RawDeep } from "./assemble.ts";
import { BARS_1H, BARS_5M, MIN_DEEP_COVERAGE, deepListOf } from "./brief.ts";
import { catalogFrom } from "./classes.ts";
import {
  CORE_READS,
  DEEP_MAX_AGE_MS,
  FORGET_MS,
  READ_GAP_MS,
  ROW_MAX_CHARS,
  ROW_VERSION,
  STEP_READS,
  STEP_TURN_MS,
  TURN_PER_READ_MS,
  packDeep,
  restAfter,
  rowFrom,
  stateFrom,
  stepQueue,
  unpackDeep,
  usableAt,
  type WarmRow,
  type WarmState,
  type WarmTimes,
} from "./warm.ts";

export const WARM_COLLECTION = "futuresBriefWarm" as const;
const STATE_KEY = "state";
const DEEP_PREFIX = "deep:";

export const MARKETS_PATH = "/v1/view/exchange/markets";
export const STATS_PATH = "/v1/markets/stats/latest";

/** No read of the schedule's step starts after this long; one under way ends by Phoenix's 8 s deadline, inside the turn. */
export const STEP_BUDGET_MS = 36_000;
/** The store is waited for this long by an ask; after a failure it is not asked for `STORE_REST_MS`, after a slow answer for less. */
const STORE_TIMEOUT_MS = 4_000;
const STORE_REST_MS = 30_000;
const STORE_SLOW_REST_MS = 10_000;
/** Rows asked of the store at once: its pool is four connections. */
const STORE_READS_AT_ONCE = 3;
/** Rows of markets no longer read deep that one step removes at most. */
const FORGET_PER_STEP = 4;

export type WarmDeps = Readonly<{
  /** The store of the warm reads; null — none to share: the instance's own memory plays its part. Defaults to the Guard runtime's. */
  store?: GuardStore | null;
  /** The wait between two reads; the tests' clock. */
  sleep?: (ms: number) => Promise<void>;
}>;

type Kept = Readonly<{ symbol: string; at: number; fundingAt: number; raw: RawDeep }>;

/* What this instance holds: the markets' reads, its own store when there is none to share, and the store's rest. */
const kept = new Map<string, Kept>();
let own: GuardStore | null = null;
let storeRestUntil = 0;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function storeOf(deps: WarmDeps): Promise<GuardStore> {
  if (deps.store) return deps.store;
  if (deps.store === null) return (own ??= createMemoryGuardStore());
  const { getGuardRuntime } = await import("../guard/runtime.ts");
  return getGuardRuntime().store;
}

function zip(raw: RawDeep): string {
  return gzipSync(JSON.stringify(packDeep(raw))).toString("base64");
}

/** A stored row into this instance's memory, when it is newer than what the instance holds. */
function keep(row: WarmRow): void {
  const key = symbolKey(row.symbol);
  const have = kept.get(key);
  if (have && have.at >= row.at) return;
  try {
    const packed = JSON.parse(gunzipSync(Buffer.from(row.z, "base64")).toString("utf8")) as unknown;
    kept.set(key, { symbol: row.symbol, at: row.at, fundingAt: row.fundingAt, raw: unpackDeep(packed, row.at, row.fundingAt) });
  } catch {
    /* A row that cannot be read is a market not read. */
  }
}

/* ------------------------------------------------------------ an instance's look */

/** What the store said of the warm-up: `ok` false — it did not answer, and `state` is unknown. */
export type WarmSeen = Readonly<{ ok: boolean; state: WarmState | null }>;

const TIMED_OUT = Symbol("timed out");

/**
 * The shared reads of `symbols` into this instance's memory: the state, then only the rows read since the instance
 * last held them. Never throws and never waits past `STORE_TIMEOUT_MS`; rows that come later still land.
 */
export async function loadWarm(symbols: readonly string[], at: number, deps: WarmDeps = {}): Promise<WarmSeen> {
  if (at < storeRestUntil) return { ok: false, state: null };
  const work = (async () => {
    const store = await storeOf(deps);
    const state = stateFrom(await store.collection<unknown>(WARM_COLLECTION).get(STATE_KEY));
    if (!state) return null;
    const due = symbols.map(symbolKey).filter((key) => {
      const times = state.times[key];
      return usableAt(times, at) && times![0] > (kept.get(key)?.at ?? 0);
    });
    const rows = store.collection<unknown>(WARM_COLLECTION);
    const next = async (): Promise<void> => {
      for (let key = due.shift(); key !== undefined; key = due.shift()) {
        const row = rowFrom(await rows.get(DEEP_PREFIX + key));
        if (row) keep(row);
      }
    };
    await Promise.all(Array.from({ length: STORE_READS_AT_ONCE }, next));
    return state;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), STORE_TIMEOUT_MS);
  });
  try {
    const state = await Promise.race([work, late]);
    if (state === TIMED_OUT) {
      work.catch(() => undefined);
      storeRestUntil = at + STORE_SLOW_REST_MS;
      return { ok: false, state: null };
    }
    return { ok: true, state };
  } catch {
    storeRestUntil = at + STORE_REST_MS;
    return { ok: false, state: null };
  } finally {
    clearTimeout(timer);
  }
}

/** The reads this instance holds of `symbols` that a brief may use at `at`: none older than `DEEP_MAX_AGE_MS`. */
export function warmDeep(symbols: readonly string[], at: number): Record<string, RawDeep> {
  const deep: Record<string, RawDeep> = {};
  for (const symbol of symbols) {
    const entry = kept.get(symbolKey(symbol));
    if (entry && at - entry.at <= DEEP_MAX_AGE_MS) deep[entry.symbol] = entry.raw;
  }
  for (const [key, entry] of kept) if (at - entry.at > DEEP_MAX_AGE_MS) kept.delete(key);
  return deep;
}

/* ------------------------------------------------------------------- a step */

export type StepAsk = Readonly<{
  now: () => number;
  /** No read starts after this long from the step's start, ms. */
  budgetMs: number;
  /** The most reads of Phoenix the step makes. */
  maxReads: number;
  /** True for the schedule's step. */
  scheduled: boolean;
  /** The markets and their stats when the caller has just read them: the step reads neither again. */
  markets?: Readonly<{ config: unknown; stats: unknown }>;
}>;

export type StepAnswer = Readonly<{
  ran: boolean;
  /** Why it did not run: another step holds the turn, or Phoenix's rest is not over. */
  skipped: "turn" | "rest" | null;
  /** Reads of Phoenix made. */
  reads: number;
  /** Markets the brief reads deep now. */
  asked: number;
  /** Markets whose candles and book were read in this step, and how many of those rows the store took. */
  read: number;
  stored: number;
  /** Funding reads among `reads`. */
  funding: number;
  /** Markets with a usable read after the step. */
  usable: number;
  rateLimited: boolean;
  /** Phoenix's `Retry-After` on the 429, seconds; null without one. */
  retryAfterSeconds: number | null;
  outOfTime: boolean;
  /** No step starts before either. */
  restUntil: number;
  leaseUntil: number;
}>;

const mergeTimes = (a: Readonly<Record<string, WarmTimes>>, b: Readonly<Record<string, WarmTimes>>): Record<string, WarmTimes> => {
  const out: Record<string, WarmTimes> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const have = out[key];
    out[key] = have ? [Math.max(have[0], value[0]), Math.max(have[1], value[1]), Math.max(have[2], value[2])] : value;
  }
  return out;
};

/**
 * One step of the warm-up: take the turn, read the markets due — the unread first, then the stalest — at the pace, and
 * put each where every instance finds it. A step that finds the turn taken or Phoenix resting reads nothing. A store
 * that fails throws: the schedule's route reports it, an ask goes on with what its instance holds.
 */
export async function warmStep(ask: StepAsk, deps: WarmDeps = {}): Promise<StepAnswer> {
  const { now } = ask;
  const sleep = deps.sleep ?? pause;
  const start = now();
  const store = await storeOf(deps);
  const states = store.versioned<WarmState>(WARM_COLLECTION);
  const rows = store.collection<unknown>(WARM_COLLECTION);
  const found = await states.get(STATE_KEY);
  const before = stateFrom(found);
  /* A record that is no state would hold the turn for good: it goes. */
  if (found !== undefined && !before) await states.delete(STATE_KEY);
  const idle = { ran: false, reads: 0, asked: 0, read: 0, stored: 0, funding: 0, usable: 0, retryAfterSeconds: null, outOfTime: false, restUntil: before?.restUntil ?? 0, leaseUntil: before?.leaseUntil ?? 0 };
  if (before && start < before.restUntil) return { ...idle, skipped: "rest", rateLimited: true };
  if (before && start < before.leaseUntil) return { ...idle, skipped: "turn", rateLimited: false };
  const taken: WarmState = {
    version: before ? before.version + 1 : 0,
    leaseUntil: start + STEP_TURN_MS,
    restUntil: before?.restUntil ?? 0,
    steppedAt: start,
    scheduledAt: ask.scheduled ? start : (before?.scheduledAt ?? 0),
    times: before?.times ?? {},
  };
  if (!(await states.compareAndSet(STATE_KEY, before ? before.version : null, taken))) return { ...idle, skipped: "turn", rateLimited: false };

  let reads = 0;
  let lastStart = Number.NEGATIVE_INFINITY;
  let rateLimited = false;
  let retryAfterSeconds: number | null = null;
  let outOfTime = false;
  /** One read at the pace; null when the step may read no more. */
  const read = async (path: string): Promise<PhoenixRead<unknown> | null> => {
    if (rateLimited || outOfTime) return null;
    const wait = Math.max(0, lastStart + READ_GAP_MS - now());
    if (now() + wait - start >= ask.budgetMs) {
      outOfTime = true;
      return null;
    }
    if (wait > 0) await sleep(wait);
    lastStart = now();
    reads += 1;
    const answer = await getJson(path);
    if (!answer.ok && answer.code === "RATE_LIMITED") {
      rateLimited = true;
      retryAfterSeconds = answer.retryAfterSeconds ?? null;
    }
    return answer;
  };

  let config: unknown = ask.markets?.config;
  let stats: unknown = ask.markets?.stats ?? null;
  if (!ask.markets) {
    const markets = await read(MARKETS_PATH);
    config = markets?.ok ? markets.value : undefined;
    const latest = config === undefined ? null : await read(STATS_PATH);
    stats = latest?.ok ? latest.value : null;
  }

  const times: Record<string, WarmTimes> = { ...taken.times };
  let symbols: string[] = [];
  let core = 0;
  let stored = 0;
  let funding = 0;
  if (config !== undefined) {
    const at = now();
    symbols = deepListOf(marketsFrom(config, stats, at).markets, catalogFrom(config), at);
    for (const task of stepQueue(symbols, times, at, Math.ceil(MIN_DEEP_COVERAGE * symbols.length))) {
      const cost = CORE_READS + (task.funding ? 1 : 0);
      if (rateLimited || outOfTime || reads + cost > ask.maxReads) break;
      /* A market is begun only when the step's time holds all its reads at the pace. */
      if (Math.max(now(), lastStart + READ_GAP_MS) + (cost - 1) * READ_GAP_MS - start >= ask.budgetMs) {
        outOfTime = true;
        break;
      }
      const key = symbolKey(task.symbol);
      const s = encodeURIComponent(task.symbol);
      const t = now();
      const answers: unknown[] = [];
      for (const path of [`/v1/candles_v2/${s}?${briefCandlesQuery("5m", BARS_5M, t)}`, `/v1/candles_v2/${s}?${briefCandlesQuery("1h", BARS_1H, t)}`, `/v1/view/orderbook/${s}?bypassExecutionBand=true`]) {
        const answer = await read(path);
        if (answer === null || (!answer.ok && answer.code === "RATE_LIMITED")) break;
        answers.push(answer.ok ? answer.value : undefined);
      }
      /* Cut short by Phoenix's 429 or the step's time: a market half read is not kept. */
      if (answers.length < CORE_READS) break;
      const prior = times[key] ?? ([0, 0, 0] as const);
      const [candles5m, candles1h, book] = answers;
      if (candles5m === undefined && candles1h === undefined && book === undefined) {
        times[key] = [prior[0], prior[1], t];
        continue;
      }
      let rates: unknown;
      let ratesAt = 0;
      if (task.funding) {
        const answer = await read(`/v1/funding/${s}/rates?limit=24`);
        if (answer !== null) funding += 1;
        if (answer?.ok) {
          rates = answer.value;
          ratesAt = t;
        }
      } else {
        /* The rates read earlier stay with the market: this instance's, else the stored row's. */
        if (!kept.has(key) && prior[0] > 0) {
          const row = rowFrom(await rows.get(DEEP_PREFIX + key));
          if (row) keep(row);
        }
        const have = kept.get(key);
        if (have && have.fundingAt > 0 && have.raw.funding !== undefined) {
          rates = have.raw.funding;
          ratesAt = have.fundingAt;
        }
      }
      const raw: RawDeep = { at: t, candles5m, candles1h, book, ...(ratesAt > 0 ? { funding: rates, fundingAt: ratesAt } : {}) };
      const packed = packDeep(raw);
      /* The instance holds what the store holds: a read is the same whichever instance answers from it. */
      kept.set(key, { symbol: task.symbol, at: t, fundingAt: ratesAt, raw: unpackDeep(packed, t, ratesAt) });
      core += 1;
      const z = zip(raw);
      if (z.length > ROW_MAX_CHARS) {
        /* Too large to share: this instance alone holds it, and the market is tried again in its turn. */
        times[key] = [prior[0], prior[1], t];
        continue;
      }
      const row: WarmRow = { v: ROW_VERSION, symbol: task.symbol, at: t, fundingAt: ratesAt, z };
      await rows.set(DEEP_PREFIX + key, row);
      stored += 1;
      /* The funding's time is when it was last asked for, answered or not: a market without rates is not asked each time. */
      times[key] = [t, task.funding ? t : prior[1], t];
    }
    /* Markets no longer read deep leave the store, a few a step. */
    const wanted = new Set(symbols.map(symbolKey));
    let forgotten = 0;
    for (const [key, value] of Object.entries(times)) {
      if (forgotten >= FORGET_PER_STEP) break;
      if (symbols.length === 0 || wanted.has(key) || at - Math.max(value[0], value[2]) <= FORGET_MS) continue;
      await rows.delete(DEEP_PREFIX + key);
      delete times[key];
      forgotten += 1;
    }
  }

  const end = now();
  const restUntil = rateLimited ? end + restAfter(retryAfterSeconds) : taken.restUntil;
  /* The turn ends when the reads made are paid for at the pace — the caller's own two of the markets among them. */
  const leaseUntil = Math.max(end, start + Math.ceil((reads + (ask.markets ? 2 : 0)) * TURN_PER_READ_MS));
  const done: WarmState = { ...taken, version: taken.version + 1, leaseUntil, restUntil, times };
  if (!(await states.compareAndSet(STATE_KEY, taken.version, done))) {
    /* The step ran past its turn and another began: what this one read is still told, and Phoenix's rest kept. */
    const current = stateFrom(await states.get(STATE_KEY));
    if (current) await states.compareAndSet(STATE_KEY, current.version, { ...current, version: current.version + 1, restUntil: Math.max(current.restUntil, restUntil), times: mergeTimes(current.times, times) });
  }
  return {
    ran: true,
    skipped: null,
    reads,
    asked: symbols.length,
    read: core,
    stored,
    funding,
    usable: symbols.filter((symbol) => usableAt(times[symbolKey(symbol)], end)).length,
    rateLimited,
    retryAfterSeconds,
    outOfTime,
    restUntil,
    leaseUntil,
  };
}

/** The schedule's step: a whole step's reads within the step's time. */
export function warmFuturesBrief(now: () => number = Date.now, deps: WarmDeps = {}): Promise<StepAnswer> {
  return warmStep({ now, budgetMs: STEP_BUDGET_MS, maxReads: STEP_READS, scheduled: true }, deps);
}

/** Test seam: forget what this instance holds — a cold instance. A store given by the caller is the caller's. */
export function resetWarm(): void {
  kept.clear();
  own = null;
  storeRestUntil = 0;
}

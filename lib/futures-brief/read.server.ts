/**
 * The brief's reads of Phoenix: the markets and their stats once a minute — one read shared by everyone who asks within
 * it — and the deep reads (5m and 1h candles, the book, the funding rates) of the markets `deepListOf` names, which an
 * ask does not make: they are kept warm on a schedule and shared by every instance (`warm.server.ts`), and an ask takes
 * them from its instance's memory and the shared store. The math on a read is the same for all and costs nothing, so a
 * person's own risk and size only re-run the arithmetic.
 *
 * A round with too little for a brief (`coverage.enough` false: the stats failed, or under `MIN_DEEP_COVERAGE` of the
 * deep reads are there and fresh — the first minutes of a new store, or Phoenix resting the warm-up) is answered as
 * `NOT_ENOUGH_READ` with the seconds until enough is expected, and is held for `REST_MS`: every asker within it gets
 * that same answer and nothing is read. A deep read older than `DEEP_MAX_AGE_MS` is never used.
 *
 * Where the schedule has not stepped for `SCHEDULE_ABSENT_MS` (a stand without it, or it failed), an ask takes one
 * short step of the warm-up itself — the same turn and pace, inside the round's budget. No key, no signature, no money
 * moves here.
 */

import { getJson, type PhoenixRead } from "../phoenix/read.server.ts";
import { marketsFrom, symbolKey } from "../phoenix/market-data.ts";
import { inputFrom, type RawDeep } from "./assemble.ts";
import { MIN_DEEP_COVERAGE, deepListOf, briefFrom } from "./brief.ts";
import { catalogFrom } from "./classes.ts";
import type { Brief, Coverage, CrossVenue, OpenInterestSnapshot } from "./types.ts";
import { CORE_PER_STEP, STEP_PERIOD_MS, STEP_READS } from "./warm.ts";
import { MARKETS_PATH, STATS_PATH, loadWarm, resetWarm, warmDeep, warmStep, type StepAnswer, type WarmDeps } from "./warm.server.ts";

/** A read of the markets is shared this long. */
const ROUND_TTL_MS = 60_000;
/**
 * No read of a round starts after this long from the round's start — the markets' two reads, and the step an ask takes
 * where the schedule is absent. A read under way ends by Phoenix's own deadline (`lib/phoenix/read.server.ts`, 8 s),
 * so a round ends within `ROUND_WORST_MS`.
 */
export const ROUND_BUDGET_MS = 12_000;
const READ_DEADLINE_MS = 8_000;
/** The longest a round can take: the route's `maxDuration` stands above it. */
export const ROUND_WORST_MS = ROUND_BUDGET_MS + READ_DEADLINE_MS;
/**
 * A round that had too little for a brief is held this long: many people asking at once get the one answer, and
 * neither Phoenix nor the store is read again within it.
 */
export const REST_MS = 20_000;
/** The schedule steps every minute; none for this long, and an ask takes a step itself. */
export const SCHEDULE_ABSENT_MS = 150_000;
/** The longest wait an answer names: past it the person is better told to look again. */
const WAIT_MAX_MS = 10 * 60_000;
/** Open interest kept per market, for its change: a day and a little. */
const OI_KEEP_MS = 26 * 3_600_000;
/** The earlier open interest is at least this old. */
const OI_MIN_SPAN_MS = 3_600_000;

type Round = Readonly<{
  at: number;
  config: unknown;
  stats: unknown;
  deep: Readonly<Record<string, RawDeep>>;
  /**
   * The round's deep reads: asked for, made by this ask itself (none where the schedule runs), usable, whether Phoenix
   * asked the warm-up to slow down (429) or the ask's own step ran out of time, and when the warm-up last stepped —
   * null when the store did not say.
   */
  round: Readonly<{ asked: number; fresh: number; kept: number; rateLimited: boolean; outOfTime: boolean; steppedAt: number | null }>;
  /** For the wait an answer names: whether the schedule runs, Phoenix's rest and the turn's end. */
  warm: Readonly<{ scheduled: boolean; restUntil: number; leaseUntil: number }>;
}>;

const openInterest = new Map<string, OpenInterestSnapshot[]>();
/** The shared round; `restUntil` — it had too little, and is answered from, unread again, until then; `retryAt` — when enough is expected. */
let round: { value: Promise<PhoenixRead<Round>>; at: number; restUntil?: number; retryAt?: number } | null = null;

function rememberOpenInterest(markets: ReturnType<typeof marketsFrom>["markets"], at: number): void {
  for (const market of markets) {
    if (market.openInterestUnits == null || !(market.openInterestUnits > 0)) continue;
    const key = symbolKey(market.symbol);
    const list = (openInterest.get(key) ?? []).filter((snapshot) => at - snapshot.at <= OI_KEEP_MS);
    /* Every asker of the same round brings the same read: it is kept once. */
    if (list.length && list[list.length - 1]!.at >= at) continue;
    list.push({ units: market.openInterestUnits, at });
    openInterest.set(key, list);
  }
}

/** The oldest open interest kept for each market, at least an hour old: what the change is measured from. */
function openInterestBefore(now: number): Map<string, OpenInterestSnapshot> {
  const out = new Map<string, OpenInterestSnapshot>();
  for (const [key, list] of openInterest) {
    const before = list.find((snapshot) => now - snapshot.at >= OI_MIN_SPAN_MS);
    if (before) out.set(key, before);
  }
  return out;
}

async function readRound(now: () => number, deps: WarmDeps): Promise<PhoenixRead<Round>> {
  const at = now();
  const [config, stats] = await Promise.all([getJson(MARKETS_PATH), getJson(STATS_PATH)]);
  if (!config.ok) return config;
  const statsValue = stats.ok ? stats.value : null;
  const { markets } = marketsFrom(config.value, statsValue, at);
  const symbols = deepListOf(markets, catalogFrom(config.value), at);
  const seen = await loadWarm(symbols, at, deps);
  const scheduled = seen.ok && at - (seen.state?.scheduledAt ?? 0) <= SCHEDULE_ABSENT_MS;
  let step: StepAnswer | null = null;
  /* The store answered and the schedule has not stepped lately: this ask takes a short step itself. A store that
     did not answer is no reason to read Phoenix from every instance at once. */
  if (seen.ok && !scheduled && symbols.length > 0) {
    step = await warmStep({ now, budgetMs: ROUND_BUDGET_MS - (now() - at), maxReads: STEP_READS - 2, scheduled: false, markets: { config: config.value, stats: statsValue } }, deps).catch(() => null);
  }
  const deep = warmDeep(symbols, at);
  const restUntil = step?.restUntil ?? seen.state?.restUntil ?? 0;
  return {
    ok: true,
    value: {
      at,
      config: config.value,
      stats: statsValue,
      deep,
      round: {
        asked: symbols.length,
        fresh: step?.read ?? 0,
        kept: Object.keys(deep).length,
        rateLimited: step?.rateLimited === true || restUntil > at,
        outOfTime: step?.outOfTime ?? false,
        steppedAt: step?.ran ? at : (seen.state?.steppedAt || null),
      },
      warm: { scheduled, restUntil, leaseUntil: step?.leaseUntil ?? seen.state?.leaseUntil ?? 0 },
    },
  };
}

/**
 * How long until enough is expected, ms, for a round that had too little. No price read — the stats failed: the rest,
 * and the next ask reads them again. Else the steps the missing markets take: a minute each on the schedule,
 * `CORE_PER_STEP` markets a step; without the schedule the next ask is the next step, once this one's turn is over.
 * Never sooner than Phoenix's own rest.
 */
function waitFor(coverage: Coverage, warm: Round["warm"], at: number): number {
  if (coverage.priced === 0) return REST_MS;
  const missing = Math.max(1, Math.ceil(MIN_DEEP_COVERAGE * coverage.wanted) - coverage.read);
  const steps = warm.scheduled ? Math.ceil(missing / CORE_PER_STEP) * STEP_PERIOD_MS : warm.leaseUntil - at;
  return Math.min(WAIT_MAX_MS, Math.max(REST_MS, steps, warm.restUntil - at));
}

/**
 * The round of reads for everyone asking within the minute; a failed round is not kept. One that read too little is
 * kept only for its rest (`readFuturesBrief` sets it): the first ask past `restUntil` reads anew.
 */
function sharedRound(now: () => number, deps: WarmDeps): Promise<PhoenixRead<Round>> {
  const at = now();
  if (round && (round.restUntil === undefined ? at - round.at < ROUND_TTL_MS : at < round.restUntil)) return round.value;
  const value = readRound(now, deps);
  round = { value, at };
  value.then(
    (read) => {
      if (round?.value !== value) return;
      if (!read.ok) round = null;
      /* The span starts when the round is there, so a slow round does not leave the next asker to read again. */
      else round = { value, at: now() };
    },
    () => {
      if (round?.value === value) round = null;
    },
  );
  return value;
}

/**
 * The brief with its round's reads. `retryAfterSeconds` — null for a brief; for `NOT_ENOUGH_READ`, the seconds until
 * enough is expected to be read: the warm-up's next steps, or Phoenix's rest.
 */
export type FuturesBriefRead = Brief & Readonly<{ round: Round["round"]; retryAfterSeconds: number | null }>;

export type FuturesBriefAsk = Readonly<{
  sizeUsd: number;
  riskUsd: number;
  crossVenue?: () => Promise<CrossVenue | null>;
  /** Ryntra's builder fee on Phoenix, bps: 0 — orders carry none; null — not read. Without the reader the fee is not stated. */
  builderBps?: () => Promise<number | null>;
}>;

/**
 * The brief for a size and a risk: the shared round — Phoenix's markets and the warm deep reads — the other venues
 * when a source is given (without one — Phoenix alone), Ryntra's builder fee when a reader is given, and the
 * arithmetic. A brief with `coverage.enough` false starts the rest: its round answers every asker, unread again, until
 * the rest is over.
 */
export async function readFuturesBrief(ask: FuturesBriefAsk, now: () => number = Date.now, deps: WarmDeps = {}): Promise<PhoenixRead<FuturesBriefRead>> {
  const pending = sharedRound(now, deps);
  const [read, crossVenue, bps] = await Promise.all([pending, ask.crossVenue ? ask.crossVenue().catch(() => null) : Promise.resolve(null), ask.builderBps ? ask.builderBps().catch(() => null) : Promise.resolve(null)]);
  if (!read.ok) return read;
  const { round: reads, warm, ...raw } = read.value;
  const before = openInterestBefore(raw.at);
  rememberOpenInterest(marketsFrom(raw.config, raw.stats, raw.at).markets, raw.at);
  const builderBps = bps !== null && Number.isFinite(bps) && bps >= 0 ? { bps, at: now() } : null;
  const brief = briefFrom(inputFrom(raw, { sizeUsd: ask.sizeUsd, riskUsd: ask.riskUsd, crossVenue, builderBps, openInterestBefore: before }));
  if (brief.coverage.enough) return { ok: true, value: { ...brief, round: reads, retryAfterSeconds: null } };
  const at = now();
  /* The first asker to see the short round starts the rest; everyone after is told what is left of the wait. */
  if (round?.value === pending && round.restUntil === undefined) round = { ...round, restUntil: at + REST_MS, retryAt: at + waitFor(brief.coverage, warm, at) };
  const until = round?.value === pending && round.retryAt !== undefined ? round.retryAt : at + waitFor(brief.coverage, warm, at);
  return { ok: true, value: { ...brief, round: reads, retryAfterSeconds: Math.max(1, Math.ceil((until - at) / 1000)) } };
}

/** Test seam: forget every kept read — a cold instance. */
export function resetFuturesBriefCaches(): void {
  resetWarm();
  openInterest.clear();
  round = null;
}

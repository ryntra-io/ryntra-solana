/**
 * The paid CoinGecko key's calls, counted once for every instance.
 *
 * `budget.ts` counts in one instance's memory; behind several instances each would allow the whole minute and the whole
 * plan. Here the same call is counted in the Guard store — the store every instance shares — the way the private
 * relay counts its own ceilings (`lib/privacy/relay-budget.server.ts`): one atomic step a window (`countStep`), which
 * refuses at the ceiling, so calls in parallel on any number of instances never pass it.
 *
 * Three counts, each one row whose key never changes (`paid:minute`, `paid:day`, `paid:month` in `coingeckoCalls`); a
 * row names the window it counts and starts again when the window turns, so no row is added and nothing is swept:
 *  - **the minute** — this deployment's half of the plan's 500 calls in the calendar minute (250);
 *  - **the day** — the plan's total spread over its days (`dailyShare`), so the plan lasts to its last day;
 *  - **the month** — this deployment's total, half of the plan's 500 000 calls.
 * The same priorities as in memory (`roomOf`): a chart may take a whole ceiling, a shared read stops at four fifths,
 * the collector at three fifths. A call a later window refuses is taken back from the windows that took it.
 *
 * **The store never blocks a read.** Where the store is not shared between instances (one instance, memory or a
 * file), or it fails or does not answer within `timeoutMs`, the answer is «not counted here» and the instance's own
 * count — already taken — stands alone. After a failure the store is not asked again for `restMs`; after an answer
 * that only came late — a cold connection — for `slowRestMs`, a few seconds (its steps still land, late). A ceiling
 * the store does refuse sends the read the keyless way, as a spent budget in memory does. Never throws.
 */

import { storeSupportsConcurrentInstances, type GuardStore } from "../guard/store.ts";
import { COINGECKO_PER_MINUTE, COINGECKO_RESERVE, COINGECKO_TOTAL_CALLS, dailyShare, reserveOf, roomOf, type CallPriority } from "./budget.ts";

export const COINGECKO_CALLS_COLLECTION = "coingeckoCalls" as const;

export type SharedWindow = "minute" | "day" | "month";
export const SHARED_WINDOWS: readonly SharedWindow[] = Object.freeze(["minute", "day", "month"]);

/** A count's key: one row a window, for good. */
export function sharedCallKey(window: SharedWindow): string {
  return `paid:${window}`;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** The window a moment falls in: the calendar minute, the UTC day, the UTC month. */
export function sharedWindowOf(window: SharedWindow, now: number): Readonly<{ start: number; end: number }> {
  if (window === "minute") {
    const start = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    return { start, end: start + MINUTE_MS };
  }
  if (window === "day") {
    const start = Math.floor(now / DAY_MS) * DAY_MS;
    return { start, end: start + DAY_MS };
  }
  const at = new Date(now);
  return { start: Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1), end: Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1) };
}

export type SharedTake = Readonly<{
  /** 0 — the call may go out; else how long until the refusing window turns, ms. */
  wait: number;
  /** True when the store counted (or refused) the call; false — the instance's own count stands alone. */
  counted: boolean;
  /** The window that refused. */
  spent?: SharedWindow;
}>;

export type SharedCallBudget = Readonly<{
  /** Count one call for `priority` in every window. Never throws, never waits longer than twice `timeoutMs`. */
  take: (priority: CallPriority, now?: number) => Promise<SharedTake>;
  /** What every instance together has spent in each window; null where the store is not shared or does not answer. */
  state: (now?: number) => Promise<Readonly<Record<SharedWindow, number>> | null>;
  reset: () => void;
}>;

export type SharedCallBudgetOptions = Readonly<{
  perMinute?: number;
  perDay?: number;
  perMonth?: number;
  reserve?: number;
  /** The longest the store is waited for, ms. */
  timeoutMs?: number;
  /** After the store failed, it is not asked for this long, ms. */
  restMs?: number;
  /** After the store did not answer in time, it is not asked for this long, ms. */
  slowRestMs?: number;
}>;

export const SHARED_TIMEOUT_MS = 750;
export const SHARED_REST_MS = 30_000;
export const SHARED_SLOW_REST_MS = 5_000;

type Count = Readonly<{ version: number; windowStartMs: number; used: number }>;

const NOT_COUNTED: SharedTake = Object.freeze({ wait: 0, counted: false });
const TIMED_OUT = Symbol("timed out");

function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * The shared count over `resolveStore`'s store. The store is resolved on each take — a resolver that throws, or
 * answers null, is a store that is not there.
 */
export function createSharedCallBudget(resolveStore: () => GuardStore | null | Promise<GuardStore | null>, options: SharedCallBudgetOptions = {}): SharedCallBudget {
  const reserve = reserveOf(options.reserve ?? COINGECKO_RESERVE);
  const ceilings: Readonly<Record<SharedWindow, number>> = {
    minute: options.perMinute ?? COINGECKO_PER_MINUTE,
    day: options.perDay ?? dailyShare(),
    month: options.perMonth ?? COINGECKO_TOTAL_CALLS,
  };
  const timeoutMs = options.timeoutMs ?? SHARED_TIMEOUT_MS;
  const restMs = options.restMs ?? SHARED_REST_MS;
  const slowRestMs = options.slowRestMs ?? SHARED_SLOW_REST_MS;
  let restingUntil = 0;

  /** The shared store's counts; null where there is no store every instance shares. */
  const counts = async () => {
    const store = await resolveStore();
    return store && storeSupportsConcurrentInstances(store) ? store.versioned<Count>(COINGECKO_CALLS_COLLECTION) : null;
  };

  return {
    async take(priority, now = Date.now()) {
      if (now < restingUntil) return NOT_COUNTED;
      try {
        const rows = await within(counts(), timeoutMs);
        if (rows === TIMED_OUT) {
          restingUntil = now + slowRestMs;
          return NOT_COUNTED;
        }
        if (!rows) return NOT_COUNTED;
        const steps = SHARED_WINDOWS.map((window) => ({ window, ...sharedWindowOf(window, now), limit: roomOf(ceilings[window], priority, reserve) }));
        const taken = await within(
          Promise.all(
            steps.map((step) =>
              rows.countStep(sharedCallKey(step.window), { by: 1, windowStartMs: step.start, limit: step.limit }).then(
                (used) => ({ step, used, failed: false }),
                () => ({ step, used: null, failed: true }),
              ),
            ),
          ),
          timeoutMs,
        );
        if (taken === TIMED_OUT) {
          restingUntil = now + slowRestMs;
          return NOT_COUNTED;
        }
        const refused = taken.find((one) => !one.failed && one.used === null);
        if (!refused) {
          if (taken.some((one) => one.failed)) {
            restingUntil = now + restMs;
            return NOT_COUNTED;
          }
          return { wait: 0, counted: true };
        }
        /* The call does not go out: the windows that did count it give it back. */
        await within(
          Promise.all(taken.filter((one) => one.used !== null).map((one) => rows.countStep(sharedCallKey(one.step.window), { by: -1, windowStartMs: one.step.start }).catch(() => null))),
          timeoutMs,
        );
        return { wait: Math.max(250, refused.step.end - now), counted: true, spent: refused.step.window };
      } catch {
        restingUntil = now + restMs;
        return NOT_COUNTED;
      }
    },
    async state(now = Date.now()) {
      if (now < restingUntil) return null;
      try {
        const rows = await within(counts(), timeoutMs);
        if (rows === TIMED_OUT || !rows) return null;
        const read = await within(Promise.all(SHARED_WINDOWS.map((window) => rows.get(sharedCallKey(window)))), timeoutMs);
        if (read === TIMED_OUT) return null;
        const out = {} as Record<SharedWindow, number>;
        SHARED_WINDOWS.forEach((window, index) => {
          const record = read[index];
          out[window] = record && record.windowStartMs === sharedWindowOf(window, now).start ? record.used : 0;
        });
        return out;
      } catch {
        return null;
      }
    },
    reset() {
      restingUntil = 0;
    },
  };
}

/**
 * The deployment's one shared count, over the Guard runtime's store. The runtime is loaded on the first take, so a
 * read that never goes the paid way never builds a store adapter.
 */
export const coingeckoSharedBudget: SharedCallBudget = createSharedCallBudget(async () => {
  const { getGuardRuntime } = await import("../guard/runtime.ts");
  return getGuardRuntime().store;
});

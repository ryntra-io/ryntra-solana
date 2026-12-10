/**
 * One call budget for the paid CoinGecko key.
 *
 * The key's plan allows 500 calls a minute and 500 000 calls until 31.12.2026. The same key also serves another app of
 * the same owner, so this deployment takes half of the plan: 250 calls a minute and 250 000 calls, about 8 000 a day. The deployment spends
 * its half as one: every paid read (on-chain charts, derivatives, movers, news, RWA, the hourly snapshot) takes a call
 * from this budget before it goes out, and a read that finds none left takes the keyless way instead or answers with
 * the last good value — never a hole in a chart.
 *
 * - **The minute:** a sliding window of `perMinute` calls.
 * - **The day:** the total spread evenly over the days left of the plan (`perDay`), so the plan lasts to its last day.
 * - **Who waits first:** a person's chart (`chart`) may take every call; shared reads (`read`) stop while the minute's
 *   or the day's last `reserve` share is left; the cron's collection (`collect`) stops at twice that, so the hourly
 *   snapshot never takes a chart down.
 *
 * **Two counts.** The counts of this file are one instance's, in its memory — the fast first check, and the whole
 * budget where the deployment is one instance. Behind several instances the same call is then counted once for all of
 * them in the Guard store (`shared-budget.server.ts`: the minute, the day and the month, each one atomic step), so
 * neither the minute's ceiling nor the plan's total is multiplied by the number of instances. Where that store is not
 * shared, or does not answer, this instance's count stands alone. Reads are shared too, not per person: each question
 * is read once into the platform's data cache (`lib/stocks/shared-read.ts`) and every instance answers from it, and a
 * refusal for rate pauses every read until the provider's own `Retry-After`.
 */

export type CallPriority = "chart" | "read" | "collect";

/** The plan's minute, for every app on the key (Analyst, until 31.12.2026). */
export const COINGECKO_PLAN_PER_MINUTE = 500;
/** The whole plan's calls, for every app on the key. */
export const COINGECKO_PLAN_CALLS = 500_000;
/** The part of the plan this deployment takes; the rest is left to the other app on the same key. */
export const COINGECKO_OUR_SHARE = 0.5;
/**
 * The calls a minute this deployment may spend: its share of the plan's minute, as the total is its share of the
 * plan's — so the other app on the key keeps its half of the minute too.
 */
export const COINGECKO_PER_MINUTE = Math.floor(COINGECKO_PLAN_PER_MINUTE * COINGECKO_OUR_SHARE);
/** The calls this deployment may spend until the plan ends. */
export const COINGECKO_TOTAL_CALLS = Math.floor(COINGECKO_PLAN_CALLS * COINGECKO_OUR_SHARE);
export const COINGECKO_PLAN_FROM = Date.UTC(2026, 11, 1);
export const COINGECKO_PLAN_UNTIL = Date.UTC(2027, 0, 1);
/** The share of the minute and the day kept for people's charts. */
export const COINGECKO_RESERVE = 0.2;

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The calls a day may take so the total lasts the plan: total over the plan's days, whole. */
export function dailyShare(total: number = COINGECKO_TOTAL_CALLS, from: number = COINGECKO_PLAN_FROM, until: number = COINGECKO_PLAN_UNTIL): number {
  const days = Math.max(1, Math.ceil((until - from) / DAY_MS));
  return Math.floor(total / days);
}

export type CallBudgetOptions = Readonly<{
  perMinute?: number;
  perDay?: number;
  reserve?: number;
}>;

export type BudgetState = Readonly<{ minute: number; day: number; perMinute: number; perDay: number }>;

export type CallBudget = Readonly<{
  /** Take one call for `priority`: 0 when taken, else how long until one is free, ms. */
  take: (priority: CallPriority, now?: number) => number;
  /** What this instance has spent in the minute and the UTC day. */
  state: (now?: number) => BudgetState;
  reset: () => void;
}>;

/** The reserve as a share the budget can keep: between nothing and nine tenths. */
export function reserveOf(reserve: number = COINGECKO_RESERVE): number {
  return Math.min(0.9, Math.max(0, reserve));
}

/**
 * How many calls of a ceiling `priority` may take: a chart all of it, a shared read all but the reserve, the
 * collector all but twice the reserve. One rule for this instance's count and for the shared one.
 */
export function roomOf(ceiling: number, priority: CallPriority, reserve: number = COINGECKO_RESERVE): number {
  const share = reserveOf(reserve);
  const kept = priority === "chart" ? 0 : priority === "read" ? share : Math.min(0.95, share * 2);
  return Math.max(0, Math.floor(ceiling * (1 - kept)));
}

export function createCallBudget(options: CallBudgetOptions = {}): CallBudget {
  const perMinute = options.perMinute ?? COINGECKO_PER_MINUTE;
  const perDay = options.perDay ?? dailyShare();
  const reserve = reserveOf(options.reserve);
  const minute: number[] = [];
  let day = Math.floor(Date.now() / DAY_MS);
  let dayCount = 0;

  const roll = (now: number) => {
    while (minute.length > 0 && now - minute[0]! >= MINUTE_MS) minute.shift();
    const today = Math.floor(now / DAY_MS);
    if (today !== day) {
      day = today;
      dayCount = 0;
    }
  };

  const room = (ceiling: number, priority: CallPriority) => roomOf(ceiling, priority, reserve);

  return {
    take(priority, now = Date.now()) {
      roll(now);
      if (dayCount >= room(perDay, priority)) return (day + 1) * DAY_MS - now;
      const roomMinute = room(perMinute, priority);
      if (minute.length >= roomMinute) {
        const oldest = minute[minute.length - roomMinute] ?? minute[0] ?? now;
        return Math.max(250, MINUTE_MS - (now - oldest));
      }
      minute.push(now);
      dayCount += 1;
      return 0;
    },
    state(now = Date.now()) {
      roll(now);
      return { minute: minute.length, day: dayCount, perMinute, perDay };
    },
    reset() {
      minute.length = 0;
      dayCount = 0;
      day = Math.floor(Date.now() / DAY_MS);
    },
  };
}

/** The paid budget as this instance counts it (the shared count is `coingeckoSharedBudget`; see above). */
export const coingeckoBudget: CallBudget = createCallBudget();

/**
 * The keyless way's own budget: the public API refuses after a handful of calls a minute from a shared address, so it
 * is asked rarely — the narrowing the keyless way promises (fewer points, longer memories).
 */
export const COINGECKO_PUBLIC_PER_MINUTE = 8;
export const coingeckoPublicBudget: CallBudget = createCallBudget({ perMinute: COINGECKO_PUBLIC_PER_MINUTE, perDay: COINGECKO_PUBLIC_PER_MINUTE * 1_440, reserve: 0.25 });

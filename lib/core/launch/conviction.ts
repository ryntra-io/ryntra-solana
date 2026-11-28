/**
 * «Conviction Pool» — the terms and the arithmetic, with no network: a holder's coins as a ladder in the
 * coin's DLMM Pro pool from ×X of the price now upward, under a vesting lock that releases nothing before its cliff and
 * then equal monthly parts.
 *
 * The terms were settled on 27.11.2026 («вирішуй сам», the lead's word on the operator's behalf):
 *
 * - **X** — ×1.25, ×2 or ×5 of the pool's price now (for a coin just off its curve, the price of its DAMM v2 pool);
 *   ×1.25 by default. The ladder's lowest range starts on the first tick of the pool's spacing at or above ×X, so
 *   nothing of it sells below X;
 * - **the top** — ×4 of X by default; the shape is Bid-Ask (least near X, more and more upward), in at most 45 ranges;
 * - **the lock** — 3, 6 or 12 months: a cliff, then equal parts every 30 days. 3 months — a cliff of 30 days and two
 *   parts; 6 months (the default) — 90 days and three parts; 12 months — 180 days and six. Basis points that do not
 *   divide evenly into the parts are released at the cliff (one basis point for three parts, four for six): the program
 *   takes equal periodic shares only, and every share adds up to exactly 10 000;
 * - **no cap on the amount** — only what the wallet holds.
 *
 * Every schedule here passes the program's own checks (`../venues/meteora-dlmm-pro/vesting.ts`) before anything is
 * built. The price and the ticks are the program's: a raw price is 1.0001^tick, token Y atoms per token X atom.
 */

import { MAX_POSITION_RANGES, MAX_TICK_ID, MAX_TICK_SPACING, MIN_TICK_ID, alignTickDown } from "../venues/meteora-dlmm-pro/ticks.ts";
import { VestingRefusal, vestingTermsOf, type VestingRequest } from "../venues/meteora-dlmm-pro/vesting.ts";

export const DAY_SECONDS = 86_400;

export const CONVICTION_X = [1.25, 2, 5] as const;
export type ConvictionX = (typeof CONVICTION_X)[number];
export const CONVICTION_LOCK_MONTHS = [3, 6, 12] as const;
export type ConvictionLockMonths = (typeof CONVICTION_LOCK_MONTHS)[number];

export const CONVICTION_TERMS = Object.freeze({
  /** The multiples of the price now the ladder may start at. */
  x: CONVICTION_X,
  defaultX: 1.25 as ConvictionX,
  /** The lock's lengths, months, and how each is cut: a cliff, then `parts` equal parts every `periodDays`. */
  lockMonths: CONVICTION_LOCK_MONTHS,
  defaultLockMonths: 6 as ConvictionLockMonths,
  lock: Object.freeze({
    3: Object.freeze({ cliffDays: 30, parts: 2 }),
    6: Object.freeze({ cliffDays: 90, parts: 3 }),
    12: Object.freeze({ cliffDays: 180, parts: 6 }),
  }) as Readonly<Record<ConvictionLockMonths, Readonly<{ cliffDays: number; parts: number }>>>,
  periodDays: 30,
  /** The top of the ladder, as a multiple of X. */
  topMultiple: 4,
  /** The shape: least near X, more upward. */
  strategy: "bidAsk" as const,
  /**
   * How many ranges the ladder is held in: every range is rent the position keeps until it is closed after the lock —
   * 20 by default, up to the program's 45 a position.
   */
  defaultRanges: 20,
  maxRanges: MAX_POSITION_RANGES,
});

/** Why a plan was refused: `code` a stable word, `message` a person's words. */
export class ConvictionRefusal extends Error {
  readonly code: "BAD_TERMS" | "BAD_PRICE" | "NO_COINS";
  constructor(code: ConvictionRefusal["code"], message: string) {
    super(message);
    this.name = "ConvictionRefusal";
    this.code = code;
  }
}

export type ConvictionSchedule = Readonly<{
  lockMonths: ConvictionLockMonths;
  cliffSeconds: number;
  /** The equal parts after the cliff. */
  periods: number;
  periodSeconds: number;
  /** What the cliff itself releases: the remainder the parts do not divide, basis points. */
  cliffUnlockBps: number;
  bpsPerPeriod: number;
  /** From the lock to the last part. */
  totalSeconds: number;
}>;

export function isConvictionX(value: unknown): value is ConvictionX {
  return typeof value === "number" && (CONVICTION_X as readonly number[]).includes(value);
}
export function isConvictionLockMonths(value: unknown): value is ConvictionLockMonths {
  return typeof value === "number" && (CONVICTION_LOCK_MONTHS as readonly number[]).includes(value);
}

/** The schedule of a lock of so many months. */
export function convictionSchedule(lockMonths: number): ConvictionSchedule {
  if (!isConvictionLockMonths(lockMonths)) throw new ConvictionRefusal("BAD_TERMS", "The lock is 3, 6 or 12 months.");
  const { cliffDays, parts } = CONVICTION_TERMS.lock[lockMonths];
  const bpsPerPeriod = Math.floor(10_000 / parts);
  const periodSeconds = CONVICTION_TERMS.periodDays * DAY_SECONDS;
  const cliffSeconds = cliffDays * DAY_SECONDS;
  return { lockMonths, cliffSeconds, periods: parts, periodSeconds, cliffUnlockBps: 10_000 - bpsPerPeriod * parts, bpsPerPeriod, totalSeconds: cliffSeconds + parts * periodSeconds };
}

/** The schedule as the venue's vesting request, its cliff at `lockAt` (unix seconds) plus the cliff's days. */
export function convictionVestingRequest(schedule: ConvictionSchedule, lockAt: number): VestingRequest {
  return { cliffPoint: lockAt + schedule.cliffSeconds, cliffUnlockBps: schedule.cliffUnlockBps, bpsPerPeriod: schedule.bpsPerPeriod, periodFrequency: schedule.periodSeconds, numberOfPeriod: schedule.periods };
}

/** A raw price (Y atoms per X atom) of a tick. */
export const rawPriceOfTick = (tickId: number): number => Math.pow(1.0001, tickId);
/** The tick a raw price stands on — the program's own floor. */
export function tickOfRawPrice(raw: number): number {
  const tick = Math.floor(Math.log(raw) / Math.log(1.0001) + 1e-9);
  return tick;
}

export type ConvictionPlanInput = Readonly<{
  /** The pool's price now: whole pair tokens per whole coin (for a dollar pair, dollars). */
  priceNow: number;
  x: number;
  lockMonths: number;
  /** The coins to put in the ladder, atoms. */
  amountRaw: string | bigint;
  /** The coin's decimals. */
  decimals: number;
  /** The pool's spacing in ticks — a tick is one basis point of the price, so this is the step of the price in basis points (1.0001^spacing). */
  binStepBps: number;
  /** The pair coin's decimals; absent — 6, as USDC's. */
  pairDecimals?: number;
  /** How many ranges the ladder is held in; absent — `CONVICTION_TERMS.defaultRanges`. */
  ranges?: number;
  /** The top as a multiple of X; absent — `CONVICTION_TERMS.topMultiple`. */
  topMultiple?: number;
  /** The moment of the lock, unix seconds, for the schedule's own check; absent — the schedule is checked from zero. */
  lockAt?: number;
}>;

export type ConvictionPlan = Readonly<{
  x: ConvictionX;
  lockMonths: ConvictionLockMonths;
  priceNow: number;
  /** The tick the price now stands on, and the ladder's first and last tick (its last range reaches one spacing above). */
  currentTickId: number;
  minTickId: number;
  maxTickId: number;
  tickSpacing: number;
  /** The price of the ladder's lowest tick — nothing sells below it — and of its top, whole pair tokens per coin. */
  floorPrice: number;
  topPrice: number;
  /** Columns of the pool's spacing between the two, and the most ranges they are merged into. */
  columns: number;
  maxRanges: number;
  strategy: "bidAsk";
  amountRaw: string;
  schedule: ConvictionSchedule;
}>;

const price = (tickId: number, decimals: number, pairDecimals: number) => rawPriceOfTick(tickId) * 10 ** (decimals - pairDecimals);

/** The ladder and the lock for one holder's coins — or a refusal in a person's words. */
export function convictionPlan(input: ConvictionPlanInput): ConvictionPlan {
  if (!isConvictionX(input.x)) throw new ConvictionRefusal("BAD_TERMS", "The ladder starts at ×1.25, ×2 or ×5 of the price now.");
  const schedule = convictionSchedule(input.lockMonths);
  const pairDecimals = input.pairDecimals ?? 6;
  for (const [what, value] of [["The coin's decimals", input.decimals], ["The pair's decimals", pairDecimals]] as const) {
    if (!Number.isInteger(value) || value < 0 || value > 18) throw new ConvictionRefusal("BAD_TERMS", `${what} are a whole number from 0 to 18.`);
  }
  const spacing = input.binStepBps;
  if (!Number.isInteger(spacing) || spacing < 1 || spacing > MAX_TICK_SPACING) throw new ConvictionRefusal("BAD_TERMS", `The pool's step is 1 to ${MAX_TICK_SPACING} ticks.`);
  const maxRanges = input.ranges ?? CONVICTION_TERMS.defaultRanges;
  if (!Number.isInteger(maxRanges) || maxRanges < 1 || maxRanges > CONVICTION_TERMS.maxRanges) throw new ConvictionRefusal("BAD_TERMS", `A ladder is held in 1 to ${CONVICTION_TERMS.maxRanges} ranges.`);
  const top = input.topMultiple ?? CONVICTION_TERMS.topMultiple;
  if (typeof top !== "number" || !Number.isFinite(top) || top <= 1 || top > 1_000) throw new ConvictionRefusal("BAD_TERMS", "The top of the ladder is above X.");
  if (typeof input.priceNow !== "number" || !Number.isFinite(input.priceNow) || input.priceNow <= 0) throw new ConvictionRefusal("BAD_PRICE", "The pool's price now was not read.");
  let amount: bigint;
  try {
    amount = typeof input.amountRaw === "bigint" ? input.amountRaw : BigInt(input.amountRaw);
  } catch {
    throw new ConvictionRefusal("BAD_TERMS", "The amount is a whole number of the coin's smallest units.");
  }
  if (amount <= 0n) throw new ConvictionRefusal("NO_COINS", "There are no coins to put in the ladder.");
  if (amount >= 1n << 64n) throw new ConvictionRefusal("BAD_TERMS", "The amount is more than the program takes.");

  const raw = input.priceNow * 10 ** (pairDecimals - input.decimals);
  const currentTickId = tickOfRawPrice(raw);
  /* The first tick of the spacing strictly above ×X's own tick: its range's floor is at or above X. */
  const minTickId = alignTickDown(tickOfRawPrice(raw * input.x), spacing) + spacing;
  const maxTickId = Math.max(minTickId, alignTickDown(tickOfRawPrice(raw * input.x * top), spacing));
  if (minTickId <= currentTickId || minTickId < MIN_TICK_ID || maxTickId + spacing > MAX_TICK_ID) throw new ConvictionRefusal("BAD_PRICE", "The pool's price is outside what a ladder above it can stand on.");

  /* The program's own checks of the schedule, here: a lock it would refuse is never offered. */
  const lockAt = input.lockAt ?? 0;
  try {
    vestingTermsOf(convictionVestingRequest(schedule, lockAt), { unit: "timestamp", now: BigInt(lockAt) });
  } catch (error) {
    if (error instanceof VestingRefusal) throw new ConvictionRefusal("BAD_TERMS", error.message);
    throw error;
  }
  return {
    x: input.x,
    lockMonths: schedule.lockMonths,
    priceNow: input.priceNow,
    currentTickId,
    minTickId,
    maxTickId,
    tickSpacing: spacing,
    floorPrice: price(minTickId, input.decimals, pairDecimals),
    topPrice: price(maxTickId + spacing, input.decimals, pairDecimals),
    columns: (maxTickId - minTickId) / spacing + 1,
    maxRanges,
    strategy: CONVICTION_TERMS.strategy,
    amountRaw: amount.toString(),
    schedule,
  };
}

/** A price to read — four significant figures, a plain decimal, a dollar sign for a dollar pair. */
export function convictionPriceWords(value: number, dollar: boolean): string {
  if (!Number.isFinite(value) || value <= 0) return dollar ? "$0" : "0";
  const digits = Math.max(0, 3 - Math.floor(Math.log10(value)));
  const text = value.toFixed(Math.min(20, digits));
  return dollar ? `$${text}` : text;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A date to read: «18 Jun 2027», in UTC. */
export function convictionDateWords(at: Date): string {
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** SOL to read: up to four decimals, never «0» for a cost above nothing. */
export function convictionSolWords(lamports: number): string {
  const sol = lamports / 1e9;
  const text = sol >= 0.0001 ? sol.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") : sol.toFixed(6);
  return `${text} SOL`;
}

/**
 * The one line a person reads before the signature: where the ladder sells from, until when it is locked, and what the
 * rent and the network take — the rent comes back once the position is closed after the lock.
 */
export function convictionLine(input: Readonly<{ floorPrice: number; dollar: boolean; endsAt: Date; rentLamports: number; feeLamports: number; /** Of the rent, a new pool's — it stays with the pool for ever. */ poolRentLamports?: number }>): string {
  const pool = input.poolRentLamports ?? 0;
  const back = pool > 0 ? `${convictionSolWords(Math.max(0, input.rentLamports - pool))} back when the ladder closes` : "back when closed";
  return `Sells only above ${convictionPriceWords(input.floorPrice, input.dollar)} · locked until ${convictionDateWords(input.endsAt)} · rent ${convictionSolWords(input.rentLamports)} (${back}) + network ${convictionSolWords(input.feeLamports)}`;
}

/**
 * A position's vesting lock on DLMM Pro — the program's schedule as numbers, with no network: what a lock
 * may ask for before anyone signs, how much of a slot the schedule has released at a moment, and what to tell of it.
 *
 * The program's rules (Meteora's `core-products/dlmm-pro/positions.mdx`, «Vesting Schedule», and the SDK 0.1.3's
 * `validateLockVesting`):
 *
 * - a schedule is a cliff point, `cliff_unlock_bps` released at the cliff, then `bps_per_period` every
 *   `period_frequency` after it for `number_of_period` periods; the shares add up to exactly 10 000;
 * - the three period values are all set or all zero; with none set the cliff releases everything;
 * - points are in the pool's own time: seconds on a timestamp pool, slots on a slot pool; the cliff is now or later,
 *   and from now to the last release is at most 10 years — 315 360 000 seconds or 1 261 440 000 slots;
 * - a separate `bps`, 1 to 10 000, is the share of each slot's unlocked liquidity that enters the schedule;
 * - a position has one schedule in its lifetime: a second lock fails with `PositionAlreadyHadVesting` (6042), even
 *   after the first has released everything;
 * - released at a moment `t` is `⌊(cliff_unlock_bps + completed_periods × bps_per_period) × total / 10 000⌋`, where
 *   `total` is the slot's vesting plus already released liquidity and `completed_periods` is capped at
 *   `number_of_period`; nothing before the cliff. It moves from vesting to unlocked only when the slot is refreshed,
 *   deposited into, withdrawn from or locked — so a slot may hold liquidity that is due but still counted as vesting.
 */

/** The longest a schedule may run from the lock to its last release, in the pool's own time. */
export const MAX_VESTING_SPAN = Object.freeze({ timestamp: 86_400n * 365n * 10n, slot: (86_400n * 365n * 10n * 1_000n) / 250n });
/** The program's error a second schedule on one position fails with. */
export const POSITION_ALREADY_HAD_VESTING = 6042;

const U16 = 0xffff;
const U64 = (1n << 64n) - 1n;

/** Seconds on a timestamp pool, slots on a slot pool: the time a schedule's points are in. */
export type VestingUnit = "timestamp" | "slot";

/** A schedule as a caller asks for it. Points and lengths are in the pool's own time (`VestingUnit`). */
export type VestingRequest = Readonly<{
  /** When the cliff falls; absent or null — at the moment the lock lands. */
  cliffPoint?: number | null;
  /** The share released at the cliff, basis points. */
  cliffUnlockBps: number;
  /** The share released at the end of each period after the cliff, basis points; 0 with no periods. */
  bpsPerPeriod: number;
  /** The length of a period; 0 with no periods. */
  periodFrequency: number;
  /** How many periods follow the cliff; 0 with no periods. */
  numberOfPeriod: number;
  /** The share of each slot's unlocked liquidity that enters the schedule, basis points; absent — all of it. */
  bps?: number;
}>;

/** A schedule that passed every check: the program's own parameters, as plain numbers. */
export type VestingTerms = Readonly<{
  cliffPoint: bigint | null;
  cliffUnlockBps: number;
  bpsPerPeriod: number;
  periodFrequency: bigint;
  numberOfPeriod: number;
  bps: number;
}>;

/** A schedule as the position's own account holds it. */
export type VestingSchedule = Readonly<{ cliffPoint: bigint; cliffUnlockBps: number; bpsPerPeriod: number; periodFrequency: bigint; numberOfPeriod: number }>;

/** Why a schedule was refused; `program` is the program's own error number where the chain would say the same. */
export class VestingRefusal extends Error {
  readonly program: number | null;
  constructor(message: string, program: number | null = null) {
    super(message);
    this.name = "VestingRefusal";
    this.program = program;
  }
}

const whole = (value: unknown, what: string, max: number) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw new VestingRefusal(`${what} is a whole number from 0 to ${max.toLocaleString("en-US")}.`);
  return value;
};
const point = (value: unknown, what: string) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || BigInt(value) > U64) throw new VestingRefusal(`${what} is a whole number of the pool's own time.`);
  return BigInt(value);
};

/**
 * How far ahead of the build a named cliff must fall: the program checks «now or later» at the moment the lock lands,
 * which is after the build by the node's lag, the wallet's signing and the network — up to a blockhash's life. Two
 * minutes, or 300 slots; a cliff sooner is asked for as «at landing» (no cliff point).
 */
export const CLIFF_MARGIN = Object.freeze({ timestamp: 120n, slot: 300n });

/**
 * The checks the program makes, here, before anything is signed — so a schedule it would refuse is never built.
 * `now` is the pool's own time when the lock is built. The chain judges at the later moment of landing: that only
 * shortens the span it measures, and a cliff at least `CLIFF_MARGIN` ahead of the build is still ahead of the landing.
 */
export function vestingTermsOf(request: VestingRequest, context: Readonly<{ unit: VestingUnit; now: bigint }>): VestingTerms {
  if (!request || typeof request !== "object") throw new VestingRefusal("A lock with a schedule names its cliff and its shares.");
  const cliffUnlockBps = whole(request.cliffUnlockBps, "The share released at the cliff", 10_000);
  const bpsPerPeriod = whole(request.bpsPerPeriod, "The share released each period", 10_000);
  const numberOfPeriod = whole(request.numberOfPeriod, "The number of periods", U16);
  const periodFrequency = point(request.periodFrequency, "The length of a period");
  const bps = request.bps === undefined ? 10_000 : whole(request.bps, "The share of the position that is locked", 10_000);
  if (bps < 1) throw new VestingRefusal("Lock at least one basis point of the position.");
  const periodic = [periodFrequency > 0n, bpsPerPeriod > 0, numberOfPeriod > 0];
  if (periodic.some(Boolean) !== periodic.every(Boolean)) throw new VestingRefusal("A schedule with periods gives all three — their length, their number and the share each releases; one without gives none.");
  /* In whole numbers: a sum the program would overflow on (6000) is here simply one that is not 10 000. */
  if (cliffUnlockBps + bpsPerPeriod * numberOfPeriod !== 10_000) throw new VestingRefusal("The share at the cliff and the shares of all the periods add up to exactly 100%.");
  const cliffPoint = request.cliffPoint === undefined || request.cliffPoint === null ? null : point(request.cliffPoint, "The cliff");
  if (cliffPoint !== null && cliffPoint < context.now) throw new VestingRefusal("The cliff is in the past: it falls now or later.");
  if (cliffPoint !== null && cliffPoint < context.now + CLIFF_MARGIN[context.unit]) throw new VestingRefusal("The cliff falls too soon to be named: leave it out for «at the moment the lock lands», or name one at least two minutes ahead.");
  const toCliff = cliffPoint === null ? 0n : cliffPoint - context.now;
  const span = toCliff + periodFrequency * BigInt(numberOfPeriod);
  if (span > MAX_VESTING_SPAN[context.unit]) throw new VestingRefusal("A lock runs at most 10 years from now to its last release.");
  return { cliffPoint, cliffUnlockBps, bpsPerPeriod, periodFrequency, numberOfPeriod, bps };
}

/** The share of the schedule released by the moment `at`, basis points: nothing before the cliff. */
export function releasedBpsAt(schedule: VestingSchedule, at: bigint): number {
  if (at < schedule.cliffPoint) return 0;
  const completed = schedule.periodFrequency === 0n ? 0n : (at - schedule.cliffPoint) / schedule.periodFrequency;
  const periods = completed > BigInt(schedule.numberOfPeriod) ? schedule.numberOfPeriod : Number(completed);
  return Math.min(10_000, schedule.cliffUnlockBps + periods * schedule.bpsPerPeriod);
}

/**
 * What of one slot the schedule has released by `at` and the slot still counts as vesting — what the program moves to
 * unlocked the next time it touches the slot. `vesting` and `released` are the slot's own two numbers.
 */
export function releasableAt(schedule: VestingSchedule | null, slot: Readonly<{ vesting: bigint; released: bigint }>, at: bigint): bigint {
  if (!schedule || slot.vesting === 0n) return 0n;
  const total = slot.vesting + slot.released;
  const due = (BigInt(releasedBpsAt(schedule, at)) * total) / 10_000n;
  const fresh = due - slot.released;
  if (fresh <= 0n) return 0n;
  return fresh > slot.vesting ? slot.vesting : fresh;
}

/** The moments the schedule releases something, in order: the cliff (when it releases a share), then each period's end. */
function releasePoints(schedule: VestingSchedule): bigint[] {
  const points = schedule.cliffUnlockBps > 0 ? [schedule.cliffPoint] : [];
  for (let period = 1; period <= schedule.numberOfPeriod; period += 1) points.push(schedule.cliffPoint + schedule.periodFrequency * BigInt(period));
  return points;
}

/** The next moment after `at` the schedule releases a share; null once it has released everything. */
export function nextReleaseAt(schedule: VestingSchedule, at: bigint): bigint | null {
  if (at < schedule.cliffPoint) return releasePoints(schedule)[0] ?? null;
  if (schedule.periodFrequency === 0n) return null;
  const completed = (at - schedule.cliffPoint) / schedule.periodFrequency;
  if (completed >= BigInt(schedule.numberOfPeriod)) return null;
  return schedule.cliffPoint + schedule.periodFrequency * (completed + 1n);
}

/** The moment of the last release: the cliff, plus every period. */
export function vestingEndOf(schedule: VestingSchedule): bigint {
  return schedule.cliffPoint + schedule.periodFrequency * BigInt(schedule.numberOfPeriod);
}

/** A schedule as a position's account holds it — or null where the position never had one. */
export function scheduleOfAccount(vesting: Readonly<{ cliffPoint: { toString(): string }; periodFrequency: { toString(): string }; cliffUnlockBps: number; bpsPerPeriod: number; numberOfPeriod: number; initialize: number }> | null | undefined): VestingSchedule | null {
  if (!vesting || !vesting.initialize) return null;
  return { cliffPoint: BigInt(vesting.cliffPoint.toString()), periodFrequency: BigInt(vesting.periodFrequency.toString()), cliffUnlockBps: vesting.cliffUnlockBps, bpsPerPeriod: vesting.bpsPerPeriod, numberOfPeriod: vesting.numberOfPeriod };
}

/**
 * What a program error of a vesting lock means, in a person's words; null for a number this does not speak of. The
 * caller of a build that landed and failed reads the number off the chain's answer. Only for a transaction whose failed
 * step is the vesting lock (`LOCK_VESTING`, or `lockVesting` alone): the numbers are the program's general ones.
 */
export function vestingFailureWords(code: number): string | null {
  switch (code) {
    case POSITION_ALREADY_HAD_VESTING:
      return "This position already has its lock schedule — a position gets one, ever. To lock on other terms, open a new position.";
    case 6037:
      /* The program's general «Invalid parameters»: these words are for a failed lock only. */
      return "The lock was refused as asked: its cliff had passed by the time it landed, or its terms were not ones the program takes. Build it again.";
    case 6023:
      return "There is nothing unlocked in the position to put under the lock.";
    default:
      return null;
  }
}

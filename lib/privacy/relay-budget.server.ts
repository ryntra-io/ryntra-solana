/**
 * The relay's ceiling for the whole network: how many proofs and how many other Helius calls every person
 * together may spend through Ryntra's key in a day and in a billing cycle.
 *
 * Why. The limits of `relay-limit.server.ts` are per caller — an address, a wallet, a link. A proven wallet and a link's
 * key cost nothing to make, and addresses are cheap, so callers enough could each stay inside their own minute and still
 * spend the month's plan in a day: a proof is 1,000 Helius credits, a read 10 (`helius-truth`, §10). The ceiling is the
 * one count no caller can multiply.
 *
 * How. Counts in the Guard store, beside the callers' minutes (`privacyRelayQuotas`, the one collection rate counts live
 * in). Three kinds, each for the UTC day and for the billing cycle:
 * - `proofs` — the prover's work;
 * - `reads` — every other call of a proven wallet's session;
 * - `linkReads` — every call of a private link's own session (`relay-link.ts`), counted apart: a link's key needs no
 *   sign-in at all, so links never spend the reads a wallet needs to bring its money back.
 * A count's key never changes — `<network>:budget:<day|cycle>:<kind>` — and its record names the window it counts, so the
 * store's own step (`countStep`) starts it again when the day or the cycle turns: no row is added and nothing is swept.
 *
 * **No one address takes the day.** Before the network's counts, a call is counted against its
 * caller's own share of the day — `ADDRESS_SHARE` of the day's ceiling for its kind, by the address the relay counts by
 * (an IPv6 one by its /64). One caller in a loop then stops at its share and leaves the rest of the day to everyone
 * else. These rows are per address and day (`<network>:budget:addr:<day>:…`, the address as its sha256) and go with the
 * days that are over (`sweepAddressShares`, the daily check).
 *
 * **A fifth of every ceiling is kept for callers who have used little today.** A caller past the
 * first tenth of its own share stops at four fifths of the network's ceiling (`RESERVE`); one within it — a person who
 * comes to bring their money back, to read a balance, to take a link — passes up to the ceiling itself. So one heavy
 * caller, or a busy day, does not close the relay to everyone else's few calls.
 *
 * **A guaranteed exit reserve for proven wallets.** A proven wallet returning its own money («Return»,
 * taking its own link back, opening its balance to return) must never be locked out because busy or unverified traffic
 * spent the shared day or cycle ceiling, or because another caller behind the same IP spent the address's share. When a
 * proven wallet's exit call (`exit: true` with `wallet`) finds the regular ceiling spent, it rolls back any regular
 * counts taken and draws from a dedicated exit reserve (`EXIT_RESERVE_DEFAULT`):
 * - per proven wallet per UTC day (`walletDay`: 4 proofs, 120 reads — independent of IP address share);
 * - per IP address per UTC day (`exitAddressShare`, at least `walletDay`, so one IP spinning up fake wallets cannot
 *   drain the reserve);
 * - network-wide exit reserve for the day and cycle (`day`: 100 proofs, 3,000 reads; `cycle`: 1,000 proofs, 30,000 reads),
 *   sized so regular + exit reserve + site RPC still fit inside the 10 M credit Developer plan (5.8 M + 1.3 M + 2.3 M = 9.4 M).
 * Unverified / link sessions (`linkReads`) and non-exit calls (deposits, new sends) never draw from the exit reserve.
 *
 * **The way back is slowed, never stopped.** Past any of those exit ceilings — the wallet's own
 * day, its address's, the network's day or cycle — a proven wallet's exit is not refused for the day: it takes the paced
 * lane (`EXIT_PACE_DEFAULT`), one proof and a few dozen reads per wallet in each short window (5 minutes; 30 once the
 * network's exit reserve itself is spent), and twice that per address, so one address spinning up wallets is held to the
 * same pace. A person bringing their money back waits minutes at most; someone burning Ryntra's credits gets a trickle.
 * Past the pace the relay answers `RELAY_PACE` with the seconds to the next window, and the page says so in one line.
 *
 * A call is counted after its caller's own minute let it through and before Helius; one a later count refuses is taken
 * back from the counts that did take it, and the handler takes it back from its caller's minutes.
 *
 * Past a ceiling the relay answers 429 with `RELAY_REFUSAL_HEADER: RELAY_BUDGET` and the page says so in one line
 * (`relay-refusal.ts`): nothing was sent, nothing moved, the money is where it was. A signal goes out when a network
 * count (regular or exit reserve) reaches 70 % and 90 % of its ceiling and when it is spent (`BudgetSignal`) — a line of
 * counts in the server's log.
 *
 * The ceilings are settings with defaults, never «none»: an unset or unreadable variable keeps the default. The cycle
 * turns on the day Helius bills (26th, `helius-truth` §0). Devnet is not counted: its relay is the open one, as before.
 */

import { createHash } from 'node:crypto';

import { storeSupportsConcurrentInstances, type GuardStore } from '../guard/store.ts';
import type { PrivateNetwork } from './network.ts';
import { RELAY_COLLECTION } from './relay-limit.server.ts';

export type BudgetKind = 'proofs' | 'reads' | 'linkReads';
export type ExitBudgetKind = 'proofs' | 'reads';
export type BudgetWindow = 'day' | 'cycle';

export const BUDGET_KINDS: readonly BudgetKind[] = Object.freeze(['proofs', 'reads', 'linkReads']);
export const EXIT_BUDGET_KINDS: readonly ExitBudgetKind[] = Object.freeze(['proofs', 'reads']);

export type ExitReserve = Readonly<{
  day: Readonly<Record<ExitBudgetKind, number>>;
  cycle: Readonly<Record<ExitBudgetKind, number>>;
  /** Guaranteed daily exit allowance per proven wallet, independent of its IP's regular share. */
  walletDay: Readonly<Record<ExitBudgetKind, number>>;
}>;

export type RelayBudget = Readonly<{
  day: Readonly<Record<BudgetKind, number>>;
  cycle: Readonly<Record<BudgetKind, number>>;
  cycleDay: number;
  exit?: ExitReserve;
  pace?: ExitPace;
}>;

export const EXIT_RESERVE_DEFAULT: ExitReserve = Object.freeze({
  day: Object.freeze({ proofs: 100, reads: 3_000 }),
  cycle: Object.freeze({ proofs: 1_000, reads: 30_000 }),
  walletDay: Object.freeze({ proofs: 4, reads: 120 }),
});

/**
 * The paced lane of a proven wallet's exit, past every exit ceiling: per wallet and per window, and `address`× that per
 * address. `everyMs` while the network's exit reserve lasts, `slowEveryMs` once it is spent.
 */
export type ExitPace = Readonly<{ everyMs: number; slowEveryMs: number; wallet: Readonly<Record<ExitBudgetKind, number>>; address: number }>;

export const EXIT_PACE_DEFAULT: ExitPace = Object.freeze({
  everyMs: 5 * 60_000,
  slowEveryMs: 30 * 60_000,
  wallet: Object.freeze({ proofs: 1, reads: 40 }),
  address: 2,
});

export const RELAY_BUDGET_DEFAULT: RelayBudget = Object.freeze({
  day: Object.freeze({ proofs: 400, reads: 15_000, linkReads: 3_000 }),
  cycle: Object.freeze({ proofs: 4_000, reads: 150_000, linkReads: 30_000 }),
  cycleDay: 26,
  exit: EXIT_RESERVE_DEFAULT,
  pace: EXIT_PACE_DEFAULT,
});

/** The part of a day's ceiling one caller's address may take: a fifth. */
export const ADDRESS_SHARE = 0.2;
/** The part of every network ceiling kept for callers who have used little of their own share today. */
export const RESERVE = 0.2;
/** «Little»: within this part of the caller's own share of the day. */
export const LIGHT_SHARE = 0.1;

export const RELAY_BUDGET_ENV = Object.freeze({
  dayProofs: 'RYNTRA_PRIVATE_RELAY_PROOFS_DAY',
  dayReads: 'RYNTRA_PRIVATE_RELAY_READS_DAY',
  dayLinkReads: 'RYNTRA_PRIVATE_RELAY_LINK_READS_DAY',
  cycleProofs: 'RYNTRA_PRIVATE_RELAY_PROOFS_CYCLE',
  cycleReads: 'RYNTRA_PRIVATE_RELAY_READS_CYCLE',
  cycleLinkReads: 'RYNTRA_PRIVATE_RELAY_LINK_READS_CYCLE',
  cycleDay: 'RYNTRA_PRIVATE_RELAY_CYCLE_DAY',
  exitDayProofs: 'RYNTRA_PRIVATE_RELAY_EXIT_PROOFS_DAY',
  exitDayReads: 'RYNTRA_PRIVATE_RELAY_EXIT_READS_DAY',
  exitCycleProofs: 'RYNTRA_PRIVATE_RELAY_EXIT_PROOFS_CYCLE',
  exitCycleReads: 'RYNTRA_PRIVATE_RELAY_EXIT_READS_CYCLE',
  exitWalletProofs: 'RYNTRA_PRIVATE_RELAY_EXIT_WALLET_PROOFS_DAY',
  exitWalletReads: 'RYNTRA_PRIVATE_RELAY_EXIT_WALLET_READS_DAY',
});

/** The most a ceiling may be set to: a count the store steps one at a time stays a whole number far below this. */
const MOST = 100_000_000;

function whole(text: string | undefined, fallback: number, most: number): number {
  const clean = text?.trim().replace(/[\s_]/g, '') ?? '';
  if (!/^\d{1,9}$/.test(clean)) return fallback;
  const value = Number(clean);
  return value >= 1 && value <= most ? value : fallback;
}

/** The ceilings as the server's settings name them; anything unset or unreadable keeps its default — never no ceiling. */
export function relayBudget(env: Readonly<Record<string, string | undefined>> = process.env): RelayBudget {
  const d = RELAY_BUDGET_DEFAULT;
  const x = EXIT_RESERVE_DEFAULT;
  const e = RELAY_BUDGET_ENV;
  return {
    day: { proofs: whole(env[e.dayProofs], d.day.proofs, MOST), reads: whole(env[e.dayReads], d.day.reads, MOST), linkReads: whole(env[e.dayLinkReads], d.day.linkReads, MOST) },
    cycle: { proofs: whole(env[e.cycleProofs], d.cycle.proofs, MOST), reads: whole(env[e.cycleReads], d.cycle.reads, MOST), linkReads: whole(env[e.cycleLinkReads], d.cycle.linkReads, MOST) },
    cycleDay: whole(env[e.cycleDay], d.cycleDay, 28),
    exit: {
      day: { proofs: whole(env[e.exitDayProofs], x.day.proofs, MOST), reads: whole(env[e.exitDayReads], x.day.reads, MOST) },
      cycle: { proofs: whole(env[e.exitCycleProofs], x.cycle.proofs, MOST), reads: whole(env[e.exitCycleReads], x.cycle.reads, MOST) },
      walletDay: { proofs: whole(env[e.exitWalletProofs], x.walletDay.proofs, MOST), reads: whole(env[e.exitWalletReads], x.walletDay.reads, MOST) },
    },
    pace: EXIT_PACE_DEFAULT,
  };
}

const DAY_MS = 24 * 60 * 60_000;

/** The UTC day a moment falls in. */
export function dayStart(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS) * DAY_MS;
}

/** The start of the billing cycle a moment falls in: the latest `cycleDay` of a month, 00:00 UTC, at or before it. */
export function cycleStart(nowMs: number, cycleDay: number): number {
  const at = new Date(nowMs);
  const here = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), cycleDay);
  return here <= nowMs ? here : Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, cycleDay);
}

/** When the cycle that began at `start` ends. */
function cycleEnd(start: number, cycleDay: number): number {
  const at = new Date(start);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, cycleDay);
}

/** A count's key: it shares no prefix with a minute's rows (`<network>:<digits>:`) nor with the ledger of minutes. */
export function budgetKey(network: PrivateNetwork, window: BudgetWindow, kind: BudgetKind): string {
  return `${network}:budget:${window}:${kind}`;
}

/** The network's exit-reserve key for a window and kind. */
export function exitBudgetKey(network: PrivateNetwork, window: BudgetWindow, kind: ExitBudgetKind): string {
  return `${network}:budget:exit:${window}:${kind}`;
}

/** The prefix of every caller's share of one day. */
export function addressSharePrefix(network: PrivateNetwork, day: number): string {
  return `${network}:budget:addr:${day}:`;
}

/** One caller's share of one day for one kind: the address as its sha256, never in the clear. */
export function addressShareKey(network: PrivateNetwork, day: number, kind: BudgetKind, address: string): string {
  return `${addressSharePrefix(network, day)}${kind}:${createHash('sha256').update(`ryntra/privacy-relay/share/v1:${address}`).digest('hex')}`;
}

/** The prefix of every proven wallet's daily exit-reserve rows. */
export function exitWalletPrefix(network: PrivateNetwork, day: number): string {
  return `${network}:budget:exit-wallet:${day}:`;
}

/** One proven wallet's exit-reserve count for a day: the wallet as its sha256, never in the clear. */
export function exitWalletKey(network: PrivateNetwork, day: number, kind: ExitBudgetKind, wallet: string): string {
  return `${exitWalletPrefix(network, day)}${kind}:${createHash('sha256').update(`ryntra/privacy-relay/exit-wallet/v1:${wallet}`).digest('hex')}`;
}

/** The prefix of every address's daily exit-reserve share rows. */
export function exitAddressPrefix(network: PrivateNetwork, day: number): string {
  return `${network}:budget:exit-addr:${day}:`;
}

/** One address's exit-reserve count for a day: the address as its sha256, never in the clear. */
export function exitAddressKey(network: PrivateNetwork, day: number, kind: ExitBudgetKind, address: string): string {
  return `${exitAddressPrefix(network, day)}${kind}:${createHash('sha256').update(`ryntra/privacy-relay/exit-addr/v1:${address}`).digest('hex')}`;
}

/** The prefix of every paced exit row of a day: swept with the day, like the shares. */
export function exitPacePrefix(network: PrivateNetwork, day: number): string {
  return `${network}:budget:exit-pace:${day}:`;
}

/** One wallet's or one address's paced exit count: the subject as its sha256, never in the clear; its window rides in the record. */
export function exitPaceKey(network: PrivateNetwork, day: number, kind: ExitBudgetKind, who: 'wallet' | 'address', subject: string): string {
  return `${exitPacePrefix(network, day)}${who}:${kind}:${createHash('sha256').update(`ryntra/privacy-relay/exit-pace/v1:${who}:${subject}`).digest('hex')}`;
}

/** How many calls of a kind one address may make in a day: its share of the day's ceiling, one at least. */
export function addressShare(budget: RelayBudget, kind: BudgetKind): number {
  return Math.max(1, Math.floor(budget.day[kind] * ADDRESS_SHARE));
}

/** How many exit-reserve calls one address may make in a day: at least one wallet's full exit allowance, never above the network day reserve. */
export function exitAddressShare(exit: ExitReserve, kind: ExitBudgetKind): number {
  return Math.min(exit.day[kind], Math.max(exit.walletDay[kind], Math.floor(exit.day[kind] * ADDRESS_SHARE)));
}

/** How far into its day a caller still counts as having used little: a tenth of its share, one call at least. */
export function lightFloor(budget: RelayBudget, kind: BudgetKind): number {
  return Math.max(1, Math.floor(addressShare(budget, kind) * LIGHT_SHARE));
}

/** Where a network ceiling stops a caller that has used more than a little today: the reserve stays for the others. */
export function openCeiling(limit: number): number {
  return Math.max(1, Math.floor(limit * (1 - RESERVE)));
}

/** A count crossed 70 % or 90 % of its ceiling, or is spent (`share: 100`). Counts only — never a caller. */
export type BudgetSignal = Readonly<{
  network: PrivateNetwork;
  window: BudgetWindow;
  kind: BudgetKind;
  used: number;
  limit: number;
  share: 70 | 90 | 100;
  /** Set when the signal is for the dedicated proven-wallet exit reserve. */
  reserve?: 'exit';
}>;

/** One line of the server's log for a signal. */
export function budgetLine(signal: BudgetSignal): string {
  const pool = signal.reserve ? ` reserve=${signal.reserve}` : '';
  return `privacy relay budget: ${signal.share}% network=${signal.network} window=${signal.window} kind=${signal.kind}${pool} used=${signal.used} limit=${signal.limit}`;
}

/** A signal in the server's log — the relay's route hands it over as it is; the line holds counts only. */
export function logBudget(signal: BudgetSignal): void {
  console.warn(budgetLine(signal));
}

/** The share a count has just reached, when this very step crossed it. */
function crossed(used: number, limit: number): 70 | 90 | null {
  if (used === Math.ceil(limit * 0.9)) return 90;
  if (used === Math.ceil(limit * 0.7)) return 70;
  return null;
}

export type BudgetAnswer =
  | Readonly<{ kind: 'counted'; reserve?: 'exit' }>
  /** Devnet: nothing is counted. */
  | Readonly<{ kind: 'local' }>
  /** A proven wallet's exit, past every exit ceiling, passed on the paced lane. */
  | Readonly<{ kind: 'counted'; reserve: 'pace' }>
  /** A ceiling is spent — the network's for `window`, or this caller's own share of the day (`address` or `wallet`); it opens again in `retryAfterSeconds`. */
  | Readonly<{ kind: 'spent'; window: BudgetWindow | 'address' | 'wallet'; retryAfterSeconds: number }>
  /** A proven wallet's exit waits for the next window of the paced lane — minutes, never the day. */
  | Readonly<{ kind: 'spent'; window: 'pace'; retryAfterSeconds: number }>
  /** The store did not answer, or is not shared: the call is refused, never let through uncounted. */
  | Readonly<{ kind: 'refused' }>;

export type BudgetInput = Readonly<{
  network: PrivateNetwork;
  kind: BudgetKind;
  nowMs: number;
  budget?: RelayBudget;
  /** The caller's address as the relay counts it; with it, the call is held to that address's share of the day. */
  address?: string;
  /** The session's proven wallet, when there is one; required to draw from the exit reserve. */
  wallet?: string | null;
  /** True only for a proven wallet's exit path («Return», stop, taking one's own link back); unlocks the guaranteed exit reserve when the regular ceiling is spent. */
  exit?: boolean;
  signal?: (signal: BudgetSignal) => void;
}>;

/* The window each spent ceiling was last said for, per store, in this instance: «spent» is said once a window, not on every refused call. */
const saidSpent = new WeakMap<GuardStore, Map<string, number>>();

function say(store: GuardStore, input: BudgetInput, signal: BudgetSignal): void {
  if (signal.share === 100) {
    let said = saidSpent.get(store);
    if (!said) {
      said = new Map();
      saidSpent.set(store, said);
    }
    const key = signal.reserve === 'exit' && signal.kind !== 'linkReads' ? exitBudgetKey(signal.network, signal.window, signal.kind) : budgetKey(signal.network, signal.window, signal.kind);
    const window = signal.window === 'day' ? dayStart(input.nowMs) : cycleStart(input.nowMs, (input.budget ?? RELAY_BUDGET_DEFAULT).cycleDay);
    if (said.get(key) === window) return;
    said.set(key, window);
  }
  try {
    input.signal?.(signal);
  } catch {
    /* a signal never fails a call */
  }
}

type Count = Readonly<{ version: number; windowStartMs: number; used: number }>;
type Step = Readonly<{ key: string; window: BudgetWindow | 'address' | 'wallet'; start: number; end: number; limit: number }>;

/**
 * Fallback for a proven wallet's exit call when the regular ceiling (address share, day, or cycle) is spent: draws from
 * the dedicated exit reserve so normal or unverified traffic never blocks «Return». Still bounded per wallet, per
 * address, and network-wide for the day and billing cycle.
 */
async function consumeExitReserve(
  store: GuardStore,
  counts: ReturnType<GuardStore['versioned']>,
  input: BudgetInput,
  kind: ExitBudgetKind,
  wallet: string,
  budget: RelayBudget,
  day: number,
  cycle: number,
): Promise<BudgetAnswer> {
  const { network } = input;
  const exit = budget.exit ?? EXIT_RESERVE_DEFAULT;
  const steps: Step[] = [
    { key: exitWalletKey(network, day, kind, wallet), window: 'wallet', start: day, end: day + DAY_MS, limit: exit.walletDay[kind] },
    ...(input.address ? [{ key: exitAddressKey(network, day, kind, input.address), window: 'address' as const, start: day, end: day + DAY_MS, limit: exitAddressShare(exit, kind) }] : []),
    { key: exitBudgetKey(network, 'day', kind), window: 'day', start: day, end: day + DAY_MS, limit: exit.day[kind] },
    { key: exitBudgetKey(network, 'cycle', kind), window: 'cycle', start: cycle, end: cycleEnd(cycle, budget.cycleDay), limit: exit.cycle[kind] },
  ];
  const taken: Step[] = [];
  const takeBack = async () => {
    for (const back of taken) await counts.countStep(back.key, { by: -1, windowStartMs: back.start }).catch(() => null);
  };
  try {
    for (const one of steps) {
      const used = await counts.countStep(one.key, { by: 1, windowStartMs: one.start, limit: one.limit });
      if (used === null) {
        await takeBack();
        if (one.window === 'day' || one.window === 'cycle') say(store, input, { network, window: one.window, kind, used: one.limit, limit: one.limit, share: 100, reserve: 'exit' });
        // Past an exit ceiling the way back is slowed, never shut: the paced lane.
        return await consumeExitPace(counts, input, kind, wallet, budget, day, one.window === 'day' || one.window === 'cycle');
      }
      taken.push(one);
      if (one.window === 'day' || one.window === 'cycle') {
        const share = crossed(used, one.limit);
        if (share) say(store, input, { network, window: one.window, kind, used, limit: one.limit, share, reserve: 'exit' });
      }
    }
    return { kind: 'counted', reserve: 'exit' };
  } catch {
    await takeBack();
    return { kind: 'refused' };
  }
}

/**
 * The paced lane of a proven wallet's exit: one window at a time — `everyMs`, or `slowEveryMs` once the
 * network's exit reserve is spent — the wallet's own count and its address's, each an atomic step that refuses past its
 * pace. Refused, the call waits for the next window: seconds to minutes, never the day. Never throws.
 */
async function consumeExitPace(
  counts: ReturnType<GuardStore['versioned']>,
  input: BudgetInput,
  kind: ExitBudgetKind,
  wallet: string,
  budget: RelayBudget,
  day: number,
  networkSpent: boolean,
): Promise<BudgetAnswer> {
  const { network, nowMs } = input;
  const pace = budget.pace ?? EXIT_PACE_DEFAULT;
  const every = networkSpent ? pace.slowEveryMs : pace.everyMs;
  const start = Math.floor(nowMs / every) * every;
  const end = start + every;
  const steps = [
    { key: exitPaceKey(network, day, kind, 'wallet', wallet), limit: pace.wallet[kind] },
    ...(input.address ? [{ key: exitPaceKey(network, day, kind, 'address', input.address), limit: pace.wallet[kind] * pace.address }] : []),
  ];
  const taken: string[] = [];
  const takeBack = async () => {
    for (const key of taken) await counts.countStep(key, { by: -1, windowStartMs: start }).catch(() => null);
  };
  try {
    for (const one of steps) {
      const used = await counts.countStep(one.key, { by: 1, windowStartMs: start, limit: one.limit });
      if (used === null) {
        await takeBack();
        return { kind: 'spent', window: 'pace', retryAfterSeconds: Math.max(1, Math.ceil((end - nowMs) / 1_000)) };
      }
      taken.push(one.key);
    }
    return { kind: 'counted', reserve: 'pace' };
  } catch {
    await takeBack();
    return { kind: 'refused' };
  }
}

/**
 * Counts one call — against its caller's share of the day when `address` is given, then against the network's day and
 * its cycle — each one atomic step that refuses past its ceiling, so calls in parallel never pass it. A call a later
 * count refuses is taken back from the earlier ones. When `exit` is true for a proven wallet (`wallet`) and the regular
 * ceiling is spent, the call falls back to the dedicated exit reserve (`consumeExitReserve`). Never throws.
 */
export async function consumeRelayBudget(store: GuardStore, input: BudgetInput): Promise<BudgetAnswer> {
  const { network, kind, nowMs } = input;
  if (network === 'devnet') return { kind: 'local' };
  if (!storeSupportsConcurrentInstances(store)) return { kind: 'refused' };
  const budget = input.budget ?? RELAY_BUDGET_DEFAULT;
  const counts = store.versioned<Count>(RELAY_COLLECTION);
  const day = dayStart(nowMs);
  const cycle = cycleStart(nowMs, budget.cycleDay);
  const steps: Step[] = [
    ...(input.address ? [{ key: addressShareKey(network, day, kind, input.address), window: 'address' as const, start: day, end: day + DAY_MS, limit: addressShare(budget, kind) }] : []),
    { key: budgetKey(network, 'day', kind), window: 'day', start: day, end: day + DAY_MS, limit: budget.day[kind] },
    { key: budgetKey(network, 'cycle', kind), window: 'cycle', start: cycle, end: cycleEnd(cycle, budget.cycleDay), limit: budget.cycle[kind] },
  ];
  /* Whether this caller has used little today: told by its own share's count; a call that names no address is not held to the reserve. */
  let light = input.address === undefined;
  const taken: Step[] = [];
  const takeBack = async () => {
    for (const back of taken) await counts.countStep(back.key, { by: -1, windowStartMs: back.start }).catch(() => null);
  };
  try {
    for (const one of steps) {
      const limit = one.window === 'address' || light ? one.limit : openCeiling(one.limit);
      const used = await counts.countStep(one.key, { by: 1, windowStartMs: one.start, limit });
      if (used === null) {
        await takeBack();
        if (one.window === 'day' || one.window === 'cycle') say(store, input, { network, window: one.window, kind, used: limit, limit: one.limit, share: 100 });
        if (input.exit === true && typeof input.wallet === 'string' && input.wallet.length > 0 && kind !== 'linkReads') {
          return await consumeExitReserve(store, counts, input, kind, input.wallet, budget, day, cycle);
        }
        return { kind: 'spent', window: one.window, retryAfterSeconds: Math.max(1, Math.ceil((one.end - nowMs) / 1_000)) };
      }
      taken.push(one);
      if (one.window === 'address') light = used <= lightFloor(budget, kind);
      const share = one.window === 'address' ? null : crossed(used, one.limit);
      if (share && (one.window === 'day' || one.window === 'cycle')) say(store, input, { network, window: one.window, kind, used, limit: one.limit, share });
    }
    return { kind: 'counted' };
  } catch {
    await takeBack();
    return { kind: 'refused' };
  }
}

/** What the network has spent of each ceiling now — for the daily check's line. Counts only. */
export type BudgetUse = Readonly<{ window: BudgetWindow; kind: BudgetKind; used: number; limit: number }>;

export async function readRelayBudget(store: GuardStore, input: Readonly<{ network: PrivateNetwork; nowMs: number; budget?: RelayBudget }>): Promise<readonly BudgetUse[]> {
  const budget = input.budget ?? RELAY_BUDGET_DEFAULT;
  const counts = store.versioned<Count>(RELAY_COLLECTION);
  const starts: Readonly<Record<BudgetWindow, number>> = { day: dayStart(input.nowMs), cycle: cycleStart(input.nowMs, budget.cycleDay) };
  const out: BudgetUse[] = [];
  for (const window of ['day', 'cycle'] as const) {
    for (const kind of BUDGET_KINDS) {
      const record = await counts.get(budgetKey(input.network, window, kind));
      out.push({ window, kind, used: record && record.windowStartMs === starts[window] ? record.used : 0, limit: budget[window][kind] });
    }
  }
  return out;
}

/** What the network has spent of the proven-wallet exit reserve now. Counts only. */
export async function readExitReserve(store: GuardStore, input: Readonly<{ network: PrivateNetwork; nowMs: number; budget?: RelayBudget }>): Promise<readonly BudgetUse[]> {
  const budget = input.budget ?? RELAY_BUDGET_DEFAULT;
  const exit = budget.exit ?? EXIT_RESERVE_DEFAULT;
  const counts = store.versioned<Count>(RELAY_COLLECTION);
  const starts: Readonly<Record<BudgetWindow, number>> = { day: dayStart(input.nowMs), cycle: cycleStart(input.nowMs, budget.cycleDay) };
  const out: BudgetUse[] = [];
  for (const window of ['day', 'cycle'] as const) {
    for (const kind of EXIT_BUDGET_KINDS) {
      const record = await counts.get(exitBudgetKey(input.network, window, kind));
      out.push({ window, kind, used: record && record.windowStartMs === starts[window] ? record.used : 0, limit: exit[window][kind] });
    }
  }
  return out;
}

/** How many days back the daily check removes callers' shares of: a missed day or two is caught up. */
export const ADDRESS_SHARE_SWEEP_DAYS = 7;

/**
 * Removes the callers' shares (regular and exit-reserve wallet/address rows) of the days that are over — each day whole,
 * by its prefix, never the day that runs. The daily check calls it (`/api/cron/privacy-ofac`); rows of a day nobody swept
 * wait for the next one. Returns how many went.
 */
export async function sweepAddressShares(store: GuardStore, input: Readonly<{ network: PrivateNetwork; nowMs: number; days?: number }>): Promise<number> {
  const counts = store.versioned<Count>(RELAY_COLLECTION);
  const today = dayStart(input.nowMs);
  let removed = 0;
  for (let back = 1; back <= (input.days ?? ADDRESS_SHARE_SWEEP_DAYS); back += 1) {
    const past = today - back * DAY_MS;
    removed += await counts.deleteWithPrefix(addressSharePrefix(input.network, past));
    removed += await counts.deleteWithPrefix(exitWalletPrefix(input.network, past));
    removed += await counts.deleteWithPrefix(exitAddressPrefix(input.network, past));
    removed += await counts.deleteWithPrefix(exitPacePrefix(input.network, past));
  }
  return removed;
}

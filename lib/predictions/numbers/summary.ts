/**
 * pm-AMM's numbers through Ryntra, for a week and for all time, from the events the chain holds (`events.ts`).
 *
 * - People are the wallets that acted through Ryntra, each counted once. Ryntra's own wallets — the agent's fund that
 *   opens calls and stakes on both sides, the judge, Ryntra's creator wallet — are counted apart (`own`) and never as
 *   people.
 * - Volume is what people put through: their trades' collateral leg and their stakes. Fees are the program's 2 % of
 *   their trades' leg. Liquidity added and USDC paid out are said beside, not in the volume.
 * - The protocol is every wallet and every transaction of the program, Ryntra's included: Ryntra's share is ours over it.
 * Nothing is estimated: a figure the chain does not hold is not here. Zero is zero.
 */

import type { NumbersEvent, NumbersKind } from "./events.ts";

export const WEEK_SECONDS = 7 * 24 * 60 * 60;
/** How many of the newest actions through Ryntra the answer names, each with its signature. */
export const RECENT_COUNT = 8;

export type NumbersOwn = Readonly<{ actions: number; traded: string; staked: string }>;
export type NumbersProtocol = Readonly<{ people: number; actions: number; trades: number; volume: string; fees: string }>;

export type NumbersWindow = Readonly<{
  people: number;
  actions: number;
  trades: number;
  /** Raw USDC, decimal strings. */
  volume: string;
  traded: string;
  staked: string;
  fees: string;
  added: string;
  paid: string;
  /** Markets created through Ryntra, by anyone; pari opened by people with Ryntra's judge; the agent's calls. */
  markets: number;
  paris: number;
  calls: number;
  own: NumbersOwn;
  protocol: NumbersProtocol;
}>;

export type NumbersRecent = Readonly<{ signature: string; kind: NumbersKind; at: number; usdc: string }>;

export type NumbersSummary = Readonly<{
  cluster: "mainnet";
  /** Unix seconds the numbers were made at. */
  observedAt: number;
  /** The block time of the newest transaction read; null — none yet. */
  newestAt: number | null;
  /** Whether every transaction of the program was read; false — a part is still to read, the figures are a floor. */
  complete: boolean;
  week: NumbersWindow;
  all: NumbersWindow;
  /** The newest actions of people through Ryntra, newest first. */
  recent: readonly NumbersRecent[];
}>;

/** The USDC one event moved for its wallet: a trade's leg, a stake, a deposit, a payout. */
export function amountOf(e: NumbersEvent): bigint {
  return BigInt(e.traded) + BigInt(e.staked) + BigInt(e.added) + BigInt(e.paid);
}

function windowOf(events: readonly NumbersEvent[], own: ReadonlySet<string>): NumbersWindow {
  const people = new Set<string>();
  const everyone = new Set<string>();
  let actions = 0;
  let trades = 0;
  let traded = 0n;
  let staked = 0n;
  let fees = 0n;
  let added = 0n;
  let paid = 0n;
  let markets = 0;
  let paris = 0;
  let calls = 0;
  let ownActions = 0;
  let ownTraded = 0n;
  let ownStaked = 0n;
  let protocolTrades = 0;
  let protocolVolume = 0n;
  let protocolFees = 0n;
  for (const e of events) {
    everyone.add(e.wallet);
    protocolTrades += e.trades;
    protocolVolume += BigInt(e.traded) + BigInt(e.staked);
    protocolFees += BigInt(e.fee);
    if (e.via === null) continue;
    if (e.kind === "create") markets += 1;
    if (e.kind === "pari-open" && e.via === "call") calls += 1;
    if (own.has(e.wallet)) {
      ownActions += 1;
      ownTraded += BigInt(e.traded);
      ownStaked += BigInt(e.staked);
      continue;
    }
    if (e.kind === "pari-open") paris += 1;
    people.add(e.wallet);
    actions += 1;
    trades += e.trades;
    traded += BigInt(e.traded);
    staked += BigInt(e.staked);
    fees += BigInt(e.fee);
    added += BigInt(e.added);
    paid += BigInt(e.paid);
  }
  return {
    people: people.size,
    actions,
    trades,
    volume: String(traded + staked),
    traded: String(traded),
    staked: String(staked),
    fees: String(fees),
    added: String(added),
    paid: String(paid),
    markets,
    paris,
    calls,
    own: { actions: ownActions, traded: String(ownTraded), staked: String(ownStaked) },
    protocol: { people: everyone.size, actions: events.length, trades: protocolTrades, volume: String(protocolVolume), fees: String(protocolFees) },
  };
}

/**
 * The numbers of `events` at `now`: the last seven days and all time. `own` — Ryntra's own wallets, apart from people;
 * `complete` — whether `events` is the program's whole history.
 */
export function summarize(events: readonly NumbersEvent[], options: Readonly<{ now: number; own: ReadonlySet<string>; complete: boolean }>): NumbersSummary {
  const from = options.now - WEEK_SECONDS;
  const ordered = [...events].sort((a, b) => b.slot - a.slot || (a.signature < b.signature ? -1 : 1));
  const recent = ordered
    .filter((e) => e.via !== null && !options.own.has(e.wallet))
    .slice(0, RECENT_COUNT)
    .map((e) => ({ signature: e.signature, kind: e.kind, at: e.at, usdc: String(amountOf(e)) }));
  return {
    cluster: "mainnet",
    observedAt: options.now,
    newestAt: ordered[0]?.at ?? null,
    complete: options.complete,
    week: windowOf(
      ordered.filter((e) => e.at >= from),
      options.own,
    ),
    all: windowOf(ordered, options.own),
    recent,
  };
}

/** Ryntra's share of the protocol, basis points; null when the protocol has none of it. */
export function shareBps(ours: string, protocol: string): number | null {
  const whole = BigInt(protocol);
  if (whole === 0n) return null;
  return Number((BigInt(ours) * 10_000n) / whole);
}

/**
 * The markets Ryntra creates on pm-AMM — their question, end, rule and source, fixed here before a market exists.
 *
 * pm-AMM has no oracle: the market's creator names the result. So the rule a Ryntra market is resolved by is written
 * down before the market is created, in three places that must agree: this record (in git, public), the market's own
 * address (derived from `marketId`, so the record names its market before it exists), and a memo in the creation
 * transaction itself (on chain for good). The creation tool builds only from a record here, and the byte check refuses
 * a creation whose name, end or memo differ from it. The person reads the rule and the source under «i».
 *
 * Sources are public and checkable after the fact by anyone: Pyth price feeds (the same price on chain and in Pyth's
 * benchmarks archive) and official statements.
 */

import { MAX_NAME_BYTES } from "./constants.ts";
import { ladderRecordOf, type LadderSpec } from "./ladder.ts";
import { marketAddress, type MarketState } from "./market.ts";
import { PYTH_JUP_USD, PYTH_MET_USD, PYTH_SOL_USD, PYTH_SOURCE, pythRule } from "./pyth-rule.ts";

export { PYTH_JUP_USD, PYTH_MET_USD, PYTH_SOL_USD } from "./pyth-rule.ts";

export type RyntraMarketRecord = Readonly<{
  /** The program's market id; the market's address derives from it. */
  marketId: bigint;
  /** The question, as the market's on-chain name: 1…64 bytes. */
  question: string;
  /** When trading stops and the result can be named, ISO-8601 UTC. */
  endsAt: string;
  /** How the result is decided, in full. */
  rule: string;
  /** Where the result is read. */
  source: string;
  /** The opening price of «Yes» the tool offers, basis points (the creator may set another at creation). */
  openingBps: number;
  /** A market of the day's ladder: its record is derived from its question and end (`ladder.ts`), not written here. */
  ladder?: LadderSpec;
}>;


/*
 * A record whose market exists on chain stays here for good: the shelf knows Ryntra's market by it. A record never
 * created may be replaced — the first four (levels set at SOL ≈ $70–80) were never created and went stale by 06.12, so
 * these stand near the prices of that day, each with its opening chance near a fair one.
 */
export const RYNTRA_MARKETS: readonly RyntraMarketRecord[] = [
  {
    marketId: 187442587604630n,
    question: "SOL above $60 at 18:00 UTC on 8 Dec 2026?",
    endsAt: "2026-12-08T18:00:00Z",
    rule: pythRule("SOL/USD", PYTH_SOL_USD, "2026-12-08 18:00:00 UTC", "$60.00"),
    source: PYTH_SOURCE,
    openingBps: 5_000,
  },
  {
    marketId: 192520307377784n,
    question: "SOL above $55 at 00:00 UTC on 15 Dec 2026?",
    endsAt: "2026-12-15T00:00:00Z",
    rule: pythRule("SOL/USD", PYTH_SOL_USD, "2026-12-15 00:00:00 UTC", "$55.00"),
    source: PYTH_SOURCE,
    openingBps: 7_500,
  },
  {
    marketId: 165192992728338n,
    question: "JUP above $0.20 at 00:00 UTC on 15 Dec 2026?",
    endsAt: "2026-12-15T00:00:00Z",
    rule: pythRule("JUP/USD", PYTH_JUP_USD, "2026-12-15 00:00:00 UTC", "$0.2000"),
    source: PYTH_SOURCE,
    openingBps: 5_500,
  },
  {
    marketId: 149611769239540n,
    question: "MET above $0.16 at 00:00 UTC on 15 Dec 2026?",
    endsAt: "2026-12-15T00:00:00Z",
    rule: pythRule("MET/USD", PYTH_MET_USD, "2026-12-15 00:00:00 UTC", "$0.1600"),
    source: PYTH_SOURCE,
    openingBps: 5_000,
  },
  {
    marketId: 256283046423845n,
    question: "SOL above $65 at 00:00 UTC on 1 Jan 2027?",
    endsAt: "2027-01-01T00:00:00Z",
    rule: pythRule("SOL/USD", PYTH_SOL_USD, "2027-01-01 00:00:00 UTC", "$65.00"),
    source: PYTH_SOURCE,
    openingBps: 3_000,
  },
];

/** The memo a creation carries: the rule and the source, as recorded. */
export function ruleMemo(record: RyntraMarketRecord): string {
  return `Rule: ${record.rule} Source: ${record.source}`;
}

export const endSeconds = (record: RyntraMarketRecord): number => Math.floor(Date.parse(record.endsAt) / 1000);

/**
 * A record by its market's address: one written here, or — given the market's on-chain name and end — one of the day's
 * ladder, whose id is the hash of exactly those words and its rule (`ladder.ts`).
 */
export function recordOf(address: string, chain?: Pick<MarketState, "name" | "endTs">): RyntraMarketRecord | null {
  const written = RYNTRA_MARKETS.find((record) => marketAddress(record.marketId) === address);
  if (written) return written;
  const ladder = chain ? ladderRecordOf(chain.name, chain.endTs) : null;
  return ladder && marketAddress(ladder.marketId) === address ? ladder : null;
}

/**
 * The record of a market Ryntra created, or null. A record's address is public before the market exists, and the
 * program lets any wallet create a market there first; such a market is someone else's — its creator names its result
 * and takes the creator's half of the fee — so it carries none of Ryntra's words: the record applies only when the
 * market's authority is Ryntra's creator wallet and its on-chain question and end are the record's own.
 */
export function ryntraRecordOf(state: Pick<MarketState, "address" | "authority" | "name" | "endTs">, creator: string | null): RyntraMarketRecord | null {
  if (!creator || state.authority !== creator) return null;
  const record = recordOf(state.address, state);
  if (!record || state.name !== record.question || state.endTs !== endSeconds(record)) return null;
  return record;
}

export function recordById(marketId: bigint): RyntraMarketRecord | null {
  return RYNTRA_MARKETS.find((record) => record.marketId === marketId) ?? null;
}

/** What is wrong with a record, if anything: the program's bounds and the memo's room in one transaction. */
export function recordProblems(record: RyntraMarketRecord): readonly string[] {
  const problems: string[] = [];
  const name = new TextEncoder().encode(record.question).length;
  if (name === 0 || name > MAX_NAME_BYTES) problems.push("question must be 1…64 bytes");
  if (!Number.isFinite(Date.parse(record.endsAt))) problems.push("endsAt is not a date");
  if (new TextEncoder().encode(ruleMemo(record)).length > 420) problems.push("rule and source are too long for the creation's memo");
  if (record.marketId <= 0n || record.marketId >= 1n << 64n) problems.push("marketId out of range");
  if (record.openingBps < 100 || record.openingBps > 9_900) problems.push("openingBps must be 100…9900");
  return problems;
}

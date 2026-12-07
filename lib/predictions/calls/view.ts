/**
 * The agent's calls as the screens read them (`GET /api/predictions/calls`, `/calls/[n]`, `/calls/score` — the contract
 * the screens read by). Pure: a call's row and its pari as the chain holds it in, the screen's figures out.
 *
 * - `outcome` — `pending` until the rule's minute is decided; `yes` or `no` — the side the judge named, or for a call
 *   whose pari never started, the side its rule names by the same two sources; `void` — no result by the rule.
 * - `hit` — the agent's chance was on the side that won (a chance of exactly half is on neither: null).
 * - The score: hits, misses and voids; the Brier score of the chances over the decided calls; and the fund's own
 *   figures — what it staked and what came back — over the calls whose money is settled.
 */

import { payoutBasis } from "../pm-amm/bet/math.ts";
import { pariState, winningOf, type PariState } from "../pm-amm/bet/state.ts";
import type { BetVaultState } from "../pm-amm/bet/vault.ts";
import type { CallRecord } from "./record.server.ts";

export type CallOutcome = "pending" | "yes" | "no" | "void";

export type CallView = Readonly<{
  n: number;
  title: Readonly<{ en: string; uk: string }>;
  why: Readonly<{ en: string; uk: string }>;
  asset: string;
  kind: "price_above" | "price_below";
  threshold: string;
  /** The rule's minute, unix seconds. */
  at: number;
  chanceBps: number;
  vault: string;
  /** The pari's state on chain; `opening` — the call is numbered and its opening not on chain yet. */
  state: PariState | "opening";
  commitEndTs: number;
  marketEndTs: number;
  /** The fund's opening stakes and the pari's totals now, USDC raw units (6 decimals), as strings. */
  fund: Readonly<{ yes: string; no: string }>;
  totals: Readonly<{ yes: string; no: string }>;
  outcome: CallOutcome;
  hit: boolean | null;
  /** The figures the result stands on; null until there is one. */
  decided: Readonly<{ price: string | null; check: string | null; reason: string | null }> | null;
  openSignature: string | null;
  resultSignature: string | null;
}>;

export type CallDetail = CallView &
  Readonly<{
    rule: CallRecord["rule"];
    ruleHash: string;
    inputs: CallRecord["inputs"];
    wordsBy: "model" | "template";
  }>;

export type CallsScore = Readonly<{
  calls: number;
  decided: number;
  hits: number;
  misses: number;
  voided: number;
  /** Mean of (chance − outcome)² over the decided calls; null without one. Lower is better; 0.25 is a coin. */
  brier: number | null;
  fund: Readonly<{ staked: string; back: string; pnl: string; settled: number }>;
}>;

/** What the chain holds of a call's pari: the vault and its market's word, or null when the pari is not on chain. */
export type CallChain = Readonly<{ vault: BetVaultState; market: Readonly<{ resolved: boolean; winningSide: 0 | 1 | 2; endTs: number }> | null }> | null;

export function outcomeOf(call: CallRecord, chain: CallChain): CallOutcome {
  if (chain) {
    if (chain.vault.voided) return "void";
    const won = winningOf(chain.vault, chain.market);
    if (won) return won;
    if (chain.vault.launched) return "pending";
  }
  const verdict = call.verdict;
  if (!verdict || verdict.kind === "wait") return "pending";
  return verdict.kind === "result" ? verdict.side : "void";
}

export function hitOf(chanceBps: number, outcome: CallOutcome): boolean | null {
  if (outcome !== "yes" && outcome !== "no") return null;
  if (chanceBps === 5000) return null;
  return (chanceBps > 5000) === (outcome === "yes");
}

export function callView(call: CallRecord, chain: CallChain, now: number): CallView {
  const outcome = outcomeOf(call, chain);
  const verdict = call.verdict;
  const decided =
    verdict && verdict.kind !== "wait"
      ? {
          price: "price" in verdict ? (verdict.price ?? null) : null,
          check: "check" in verdict ? (verdict.check ?? null) : null,
          reason: verdict.kind === "none" ? verdict.reason : null,
        }
      : null;
  return {
    n: call.n,
    title: { en: call.words.en.title, uk: call.words.uk.title },
    why: { en: call.words.en.why, uk: call.words.uk.why },
    asset: call.rule.asset,
    kind: call.rule.kind,
    threshold: call.rule.threshold,
    at: call.rule.at,
    chanceBps: call.chanceBps,
    vault: call.vault,
    state: chain ? pariState(chain.vault, chain.market, now) : "opening",
    commitEndTs: chain?.vault.commitEndTs ?? Math.floor(Date.parse(call.createdAt) / 1000) + call.commitSeconds,
    marketEndTs: chain?.vault.marketEndTs ?? Math.floor(Date.parse(call.createdAt) / 1000) + call.commitSeconds + call.marketSeconds,
    fund: { yes: call.stakes.yes, no: call.stakes.no },
    totals: { yes: (chain?.vault.yesTotal ?? 0n).toString(), no: (chain?.vault.noTotal ?? 0n).toString() },
    outcome,
    hit: hitOf(call.chanceBps, outcome),
    decided,
    openSignature: call.opened?.signature ?? null,
    resultSignature: call.result?.signature ?? null,
  };
}

export const callDetail = (call: CallRecord, chain: CallChain, now: number): CallDetail => ({ ...callView(call, chain, now), rule: call.rule, ruleHash: call.ruleHash, inputs: call.inputs, wordsBy: call.words.by });

/**
 * What the fund's stakes are worth back from a call whose money is settled; null — not settled yet (or not opened).
 * The fund's share of the pool, `pool × stake / basis` floored — the same whether its claim came first, last or not
 * yet (the vault's running claim figures move with every claim; the last claimant's sweep of dust is not counted).
 */
export function fundBack(call: CallRecord, chain: CallChain, now: number): bigint | null {
  if (!chain) return null;
  const position = { yesAmount: BigInt(call.stakes.yes), noAmount: BigInt(call.stakes.no) };
  const state = pariState(chain.vault, chain.market, now);
  if (state === "settled" || state === "voided") {
    const { stake, basis } = payoutBasis(chain.vault, position);
    return basis === 0n ? 0n : (chain.vault.payoutPool * stake) / basis;
  }
  if (state === "stuck") return position.yesAmount + position.noAmount;
  return null;
}

export function callsScore(calls: readonly Readonly<{ call: CallRecord; chain: CallChain }>[], now: number): CallsScore {
  let hits = 0;
  let misses = 0;
  let voided = 0;
  let brierSum = 0;
  let decided = 0;
  let staked = 0n;
  let back = 0n;
  let settled = 0;
  for (const { call, chain } of calls) {
    const outcome = outcomeOf(call, chain);
    if (outcome === "void") voided += 1;
    if (outcome === "yes" || outcome === "no") {
      decided += 1;
      const p = call.chanceBps / 10_000;
      brierSum += (p - (outcome === "yes" ? 1 : 0)) ** 2;
      const hit = hitOf(call.chanceBps, outcome);
      if (hit === true) hits += 1;
      if (hit === false) misses += 1;
    }
    const returned = fundBack(call, chain, now);
    if (returned !== null) {
      settled += 1;
      staked += BigInt(call.stakes.yes) + BigInt(call.stakes.no);
      back += returned;
    }
  }
  return {
    calls: calls.length,
    decided,
    hits,
    misses,
    voided,
    brier: decided ? Math.round((brierSum / decided) * 10_000) / 10_000 : null,
    fund: { staked: staked.toString(), back: back.toString(), pnl: (back - staked).toString(), settled },
  };
}

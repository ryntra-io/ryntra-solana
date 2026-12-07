/**
 * A pari as a screen reads it — the contract of `GET /api/predictions/pari` and `GET /api/predictions/pari/[vault]`.
 * Raw amounts and ids are decimal strings; moments are unix seconds.
 *
 * Beyond the contract as first written: `mine.can` may hold `"resolve"` — the resolver of a pari on its own event
 * names the result from the page (`state.ts`); `decidesAt` — a price pari's deciding minute; `launchRent` says what the
 * launch's rent is for now and how much of it Ryntra's judge holds; `judge` is `"ryntra"` only for a pari whose creation
 * wrote a rule Ryntra's judge reads.
 */

import { judgeReads, type Rule } from "../../rule/rule.ts";
import { shownText } from "../ix.ts";
import type { MarketState } from "../market.ts";
import { rawPriceBps, voidAtOf } from "./math.ts";
import { pariCan, pariState, payoutOf, winningOf, type PariAction, type PariState } from "./state.ts";
import type { BetPositionState, BetVaultState } from "./vault.ts";

export type PariJudge = "ryntra" | "creator" | "other";

export type PariCollateral = Readonly<{ mint: string; symbol: string; decimals: number }>;

export type PariView = Readonly<{
  vault: string;
  vaultId: string;
  name: string;
  authority: string;
  resolver: string;
  judge: PariJudge;
  collateral: PariCollateral;
  commitEnd: number;
  marketEnd: number;
  voidAt: number;
  yesTotal: string;
  noTotal: string;
  commitCount: number;
  minTotal: string;
  /** Null — stakes on one side only (or none). */
  chanceBps: number | null;
  state: PariState;
  market: string | null;
  winning: "yes" | "no" | null;
  /** Null — a pari on the creator's own event, or a creation that wrote no rule Ryntra reads. */
  rule: Rule | null;
  ruleHash: string | null;
  /** The minute whose bar decides a price pari — its rule's `at` (its market ends before it); null — no rule. */
  decidesAt: number | null;
  /** What the creator put aside for Ryntra's judge to launch the market; null — the creator launches it. */
  launchRent: PariLaunchRent | null;
  mine: Readonly<{ yes: string; no: string; payout: string | null; can: PariAction[] }> | null;
}>;

/**
 * The launch's rent the creator put aside for Ryntra's judge, and where it stands:
 * - `due: "launch"` — the pari can still start and the judge holds it for the launch;
 * - `due: "back"` — it is the creator's again: the pari started (the judge's launch spent `spent` of it, or the creator
 *   launched it), or it can never start;
 * - `withJudge` — what of it the judge holds: all of it unless the judge launched, then what the launch left; null — the
 *   launch cannot be read yet.
 */
export type PariLaunchRent = Readonly<{ paidBy: string; lamports: string; due: "launch" | "back"; spent: string | null; withJudge: string | null }>;

/** Who launched a vault's market and what the launch cost them (`chain.server.ts`). */
export type PariLaunch = Readonly<{ by: string; spentLamports: bigint }>;

/** What a vault's creation wrote down, read once from its transaction (`chain.server.ts`). */
export type PariOrigin = Readonly<{ rule: Rule | null; ruleHash: string | null; launchRent: Readonly<{ paidBy: string; lamports: bigint }> | null }>;

export const NO_ORIGIN: PariOrigin = { rule: null, ruleHash: null, launchRent: null };

export type PariViewInput = Readonly<{
  vault: BetVaultState;
  market: MarketState | null;
  collateral: PariCollateral;
  origin: PariOrigin;
  /** Who launched the market; null — not launched, or not read (a vault without a launch rent needs no read). */
  launch?: PariLaunch | null;
  /** Ryntra's judge, by its public address; null when none is set up. */
  judge: string | null;
  /** The wallet the page is read for, with its position (null — none yet). Null — no wallet. */
  wallet: Readonly<{ address: string; position: BetPositionState | null }> | null;
  now: number;
}>;

/**
 * Who judges a pari: `"ryntra"` — Ryntra's judge, and the creation wrote a price rule it reads (the memo's hash over the
 * rule the name stands for) whose minute comes after the market's end; naming the judge's address alone is not enough.
 */
export function judgeOf(vault: Pick<BetVaultState, "authority" | "resolver" | "marketEndTs">, judge: string | null, origin: Pick<PariOrigin, "rule" | "ruleHash">): PariJudge {
  const reads = origin.rule !== null && origin.ruleHash !== null && judgeReads(origin.rule, vault.marketEndTs);
  if (judge !== null && vault.resolver === judge && reads) return "ryntra";
  return vault.resolver === vault.authority ? "creator" : "other";
}

/** Where the launch's rent stands (`PariLaunchRent`). */
export function launchRentOf(vault: BetVaultState, origin: PariOrigin, launch: PariLaunch | null, state: PariState): PariLaunchRent | null {
  const rent = origin.launchRent;
  if (!rent) return null;
  const base = { paidBy: rent.paidBy, lamports: rent.lamports.toString() };
  if (!vault.launched) return { ...base, due: state === "collecting" || state === "ready" ? "launch" : "back", spent: null, withJudge: base.lamports };
  if (!launch) return { ...base, due: "back", spent: null, withJudge: null };
  if (launch.by !== vault.resolver) return { ...base, due: "back", spent: null, withJudge: base.lamports };
  const left = rent.lamports > launch.spentLamports ? rent.lamports - launch.spentLamports : 0n;
  return { ...base, due: "back", spent: launch.spentLamports.toString(), withJudge: left.toString() };
}

export function pariView(input: PariViewInput): PariView {
  const { vault, market, wallet, now } = input;
  const bothSides = vault.yesTotal > 0n && vault.noTotal > 0n;
  const payout = wallet ? payoutOf(vault, wallet.position, now) : null;
  const state = pariState(vault, market, now);
  return {
    vault: vault.address,
    vaultId: vault.vaultId.toString(),
    name: shownText(vault.name),
    authority: vault.authority,
    resolver: vault.resolver,
    judge: judgeOf(vault, input.judge, input.origin),
    collateral: input.collateral,
    commitEnd: vault.commitEndTs,
    marketEnd: vault.marketEndTs,
    voidAt: voidAtOf(vault),
    yesTotal: vault.yesTotal.toString(),
    noTotal: vault.noTotal.toString(),
    commitCount: vault.commitCount,
    minTotal: vault.minTotal.toString(),
    chanceBps: bothSides ? (vault.launched ? vault.priceBps : rawPriceBps(vault.yesTotal, vault.noTotal)) : null,
    state,
    market: vault.market,
    winning: winningOf(vault, market),
    rule: input.origin.rule,
    ruleHash: input.origin.ruleHash,
    decidesAt: input.origin.rule ? input.origin.rule.at : null,
    launchRent: launchRentOf(vault, input.origin, input.launch ?? null, state),
    mine: wallet
      ? {
          yes: (wallet.position?.yesAmount ?? 0n).toString(),
          no: (wallet.position?.noAmount ?? 0n).toString(),
          payout: payout === null ? null : payout.toString(),
          can: pariCan(vault, market, wallet.position, wallet.address, now),
        }
      : null,
  };
}

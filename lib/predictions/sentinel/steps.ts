/**
 * A step's instructions, from the pari's own address and the step alone — the same builders the bounds rebuild them
 * with (`../signer/bounds.ts`), so the bytes a key is asked to sign are the bytes its bounds expect. Pure.
 */

import type { TransactionInstruction } from "@solana/web3.js";

import { launchIxs, ownExitIxs, rentBackIxs, resultIxs, settleIxs, voidIxs } from "../judge/bytes.ts";
import type { Verdict } from "../judge/read.ts";
import { memoIx } from "../pm-amm/ix.ts";
import { betCommitIx, initializeBetVaultIx } from "../pm-amm/bet/ix.ts";
import { betPositionAddress, vaultCollateralAddress, type BetVaultState } from "../pm-amm/bet/vault.ts";
import { ata } from "../pm-amm/market.ts";
import { USDC_MINT } from "../pm-amm/constants.ts";
import { callMemo, ruleName } from "../rule/rule.ts";
import type { CallRecord } from "../calls/record.server.ts";
import type { Step } from "./plan.ts";

/** The opening of a call: the pari with Ryntra's judge, the call's memo, the fund's stakes on both sides. */
export function openCallIxs(call: CallRecord, collateralMint: string = USDC_MINT): TransactionInstruction[] {
  const vault = call.vault;
  const position = { signer: call.markets, betVault: vault, vaultCollateral: vaultCollateralAddress(vault, collateralMint), userCollateral: ata(collateralMint, call.markets), position: betPositionAddress(vault, call.markets) };
  return [
    initializeBetVaultIx(
      { authority: call.markets, betVault: vault, collateralMint, vaultCollateral: vaultCollateralAddress(vault, collateralMint) },
      {
        vaultId: BigInt(call.vaultId),
        name: ruleName(call.rule),
        commitSeconds: call.commitSeconds,
        marketSeconds: call.marketSeconds,
        minTotal: BigInt(call.minTotal),
        lpBps: call.lpBps,
        resolver: call.judge,
        allowlist: [],
        voidGraceSeconds: call.voidGraceSeconds,
      },
    ),
    memoIx(callMemo(call.n, call.chanceBps, call.ruleHash)),
    betCommitIx(position, "yes", BigInt(call.stakes.yes)),
    betCommitIx(position, "no", BigInt(call.stakes.no)),
  ];
}

export type StepContext = Readonly<{
  /** The key the step is signed by. */
  self: string;
  vault: BetVaultState | null;
  verdict?: Extract<Verdict, { kind: "result" }>;
  call?: CallRecord;
  marketId?: bigint;
}>;

/** The step's instructions; throws when the context lacks what the step needs. */
export function stepIxs(step: Step, ctx: StepContext): TransactionInstruction[] {
  const need = <T>(value: T | null | undefined, what: string): T => {
    if (value === null || value === undefined) throw new Error(`${step.kind} needs ${what}`);
    return value;
  };
  switch (step.kind) {
    case "open-call":
      return openCallIxs(need(ctx.call, "the call"));
    case "rent-back":
      return rentBackIxs(ctx.self, need(step.vault, "a pari"), need(step.to, "a recipient"), BigInt(need(step.lamports, "an amount")));
    case "refund-call":
      return ownExitIxs(ctx.self, need(ctx.vault, "the pari"), "refund");
    case "claim-call": {
      const vault = need(ctx.vault, "the pari");
      return [...(vault.settled ? [] : settleIxs(ctx.self, vault)), ...ownExitIxs(ctx.self, vault, "claim")];
    }
    case "void-call": {
      const vault = need(ctx.vault, "the pari");
      return [...voidIxs(ctx.self, vault), ...ownExitIxs(ctx.self, vault, "claim")];
    }
    case "settle":
      return settleIxs(ctx.self, need(ctx.vault, "the pari"));
    case "void":
      return voidIxs(ctx.self, need(ctx.vault, "the pari"));
    case "resolve":
      return resultIxs(ctx.self, need(ctx.vault, "the pari"), need(ctx.verdict, "a result"), step.n ?? null);
    case "launch-pari":
    case "launch-call":
      return launchIxs(ctx.self, need(ctx.vault, "the pari"), need(ctx.marketId, "a market id"));
  }
}

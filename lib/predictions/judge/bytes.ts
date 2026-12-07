/**
 * The judge's instructions, built from a pari's own address — the same builders the bounds rebuild them with
 * (`../signer/bounds.ts`), so what the sentinel asks the judge to sign is what the bounds expect, byte for byte.
 */

import { SystemProgram, PublicKey, type TransactionInstruction } from "@solana/web3.js";

import { memoIx } from "../pm-amm/ix.ts";
import { marketKeys } from "../pm-amm/market.ts";
import { launchAccounts } from "../pm-amm/bet/build.ts";
import { claimBetIx, launchBetVaultIx, refundBetIx, resolveBetVaultIx, settleBetVaultIx, voidBetVaultIx } from "../pm-amm/bet/ix.ts";
import { betPositionAddress, vaultCollateralAddress, vaultLpPositionAddress, type BetVaultState } from "../pm-amm/bet/vault.ts";
import { ata } from "../pm-amm/market.ts";
import { gradResultMemo, resultMemo } from "../rule/rule.ts";
import { rentMemo } from "./memo.ts";
import { isGradResultVerdict, type ResultVerdict } from "./read.ts";

type Vault = Pick<BetVaultState, "address" | "collateralMint" | "market">;

const vaultMarket = (signer: string, vault: Vault) => {
  if (!vault.market) throw new Error("the pari has no market yet");
  return { signer, betVault: vault.address, market: vault.market, marketVault: marketKeys(vault.market).vault, vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint), vaultLpPosition: vaultLpPositionAddress(vault.market, vault.address) };
};

/** The result named and the pari settled, in one message: memo, resolve, settle. */
export function resultIxs(judge: string, vault: Vault, verdict: ResultVerdict, n: number | null): TransactionInstruction[] {
  if (!vault.market) throw new Error("the pari has no market yet");
  const memo = isGradResultVerdict(verdict)
    ? gradResultMemo(verdict.grad ? { grad: true, at: verdict.at, tx: verdict.tx } : { grad: false, by: verdict.by, at: verdict.at, tx: verdict.tx })
    : resultMemo({ n, price: verdict.price, bar: verdict.bar, check: verdict.check });
  return [memoIx(memo), resolveBetVaultIx(judge, vault.address, vault.market, verdict.side), settleBetVaultIx(vaultMarket(judge, vault))];
}

export const settleIxs = (signer: string, vault: Vault): TransactionInstruction[] => [settleBetVaultIx(vaultMarket(signer, vault))];
export const voidIxs = (signer: string, vault: Vault): TransactionInstruction[] => [voidBetVaultIx(vaultMarket(signer, vault))];

/** A person's pari launched by the judge, at the rent its creator put aside. */
export const launchIxs = (payer: string, vault: Pick<BetVaultState, "address" | "collateralMint">, marketId: bigint): TransactionInstruction[] => [launchBetVaultIx(launchAccounts(payer, vault, marketId), marketId)];

/** The launch's rent going back to the wallet that put it aside: the memo naming the pari, and one transfer. */
export function rentBackIxs(judge: string, vault: string, to: string, lamports: bigint): TransactionInstruction[] {
  return [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: new PublicKey(judge), toPubkey: new PublicKey(to), lamports })];
}

/** The signer's own way out of a pari: its claim after the result, its refund when it did not start or was voided. */
export function ownExitIxs(owner: string, vault: Pick<BetVaultState, "address" | "collateralMint">, kind: "claim" | "refund"): TransactionInstruction[] {
  const accounts = { signer: owner, betVault: vault.address, vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint), userCollateral: ata(vault.collateralMint, owner), position: betPositionAddress(vault.address, owner) };
  return [kind === "claim" ? claimBetIx(accounts) : refundBetIx(accounts)];
}

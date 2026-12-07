/**
 * The bytes of every pari transaction a wallet signs — pure: the caller brings the vault as read, the blockhash and
 * whether the wallet's collateral account is there.
 *
 * A plan names the action and every figure it carries; `planInstructions` turns it into the action's own instructions
 * with every account derived from the vault's address (`vault.ts`), never taken from an answer. The byte check
 * (`check.ts`) rebuilds the same list from the same plan and holds the transaction to it.
 *
 * - open — `initialize_bet_vault` → the memo with the rule's hash (a pari with a rule) → the first stake → the rent
 *   for the launch, put aside for Ryntra's judge (only when the judge launches it);
 * - commit — a stake;
 * - launch — the market starts at the stakes' odds;
 * - resolve — the resolver names the side, and the vault collects in the same transaction;
 * - claim — the vault collects first when no one has, then the wallet's share;
 * - refund — the stake back 1:1;
 * - void — the vault is voided, then the wallet claims its share at once.
 *
 * Every one ends with Ryntra's mark (`RYNTRA_MARK`), so the chain tells what came through Ryntra — but an opening that
 * carries its rule's memo, which marks it already.
 */

import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

import { seal, type Budget } from "../build.ts";
import { createAtaIdempotentIx, markIx, memoIx } from "../ix.ts";
import { ata, marketKeys, metadataAddress } from "../market.ts";
import {
  betCommitIx,
  claimBetIx,
  initializeBetVaultIx,
  launchBetVaultIx,
  refundBetIx,
  resolveBetVaultIx,
  settleBetVaultIx,
  voidBetVaultIx,
  type BetSide,
  type InitializeBetVaultArgs,
  type PositionAccounts,
  type VaultMarketAccounts,
} from "./ix.ts";
import { betPositionAddress, betVaultAddress, marketAddress, vaultCollateralAddress, vaultLpPositionAddress, type BetVaultState } from "./vault.ts";

/** What the creator puts aside for Ryntra's judge to launch the market: a plain transfer of lamports. */
export type Prepay = Readonly<{ to: string; lamports: bigint }>;

export type PariPlan =
  | Readonly<{
      kind: "open";
      owner: string;
      collateralMint: string;
      args: InitializeBetVaultArgs;
      side: BetSide;
      amount: bigint;
      /** The memo the creation carries (`ryntra:pari:1|h=…`); null — none. */
      memo: string | null;
      prepay: Prepay | null;
    }>
  | Readonly<{ kind: "commit"; owner: string; vault: BetVaultState; side: BetSide; amount: bigint }>
  | Readonly<{ kind: "launch"; owner: string; vault: BetVaultState; marketId: bigint }>
  | Readonly<{ kind: "resolve"; owner: string; vault: BetVaultState; side: BetSide }>
  /** `settle` — the vault collects from its market first (no one has yet). */
  | Readonly<{ kind: "claim"; owner: string; vault: BetVaultState; settle: boolean }>
  | Readonly<{ kind: "refund"; owner: string; vault: BetVaultState }>
  | Readonly<{ kind: "void"; owner: string; vault: BetVaultState }>;

export type PariKind = PariPlan["kind"];

/** The kinds whose transaction pays the wallet out: its collateral account may be opened for it first. */
export const PAYS_OUT: readonly PariKind[] = ["claim", "refund", "void"];

function positionAccounts(owner: string, vault: Pick<BetVaultState, "address" | "collateralMint">): PositionAccounts {
  return {
    signer: owner,
    betVault: vault.address,
    vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint),
    userCollateral: ata(vault.collateralMint, owner),
    position: betPositionAddress(vault.address, owner),
  };
}

function vaultMarketAccounts(owner: string, vault: BetVaultState): VaultMarketAccounts {
  if (!vault.market) throw new RangeError("the vault has no market yet");
  return {
    signer: owner,
    betVault: vault.address,
    market: vault.market,
    marketVault: marketKeys(vault.market).vault,
    vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint),
    vaultLpPosition: vaultLpPositionAddress(vault.market, vault.address),
  };
}

/** The market a launch with this id creates, and every account it opens. */
export function launchAccounts(owner: string, vault: Pick<BetVaultState, "address" | "collateralMint">, marketId: bigint) {
  const market = marketAddress(marketId);
  const keys = marketKeys(market);
  return {
    payer: owner,
    betVault: vault.address,
    market,
    collateralMint: vault.collateralMint,
    yesMint: keys.yesMint,
    noMint: keys.noMint,
    marketVault: keys.vault,
    vaultCollateral: vaultCollateralAddress(vault.address, vault.collateralMint),
    vaultLpPosition: vaultLpPositionAddress(market, vault.address),
    yesMetadata: metadataAddress(keys.yesMint),
    noMetadata: metadataAddress(keys.noMint),
  };
}

/** The action's own instructions, in order — what the byte check holds a transaction to. */
export function planInstructions(plan: PariPlan): TransactionInstruction[] {
  const own = actionInstructions(plan);
  return plan.kind === "open" && plan.memo !== null ? own : [...own, markIx()];
}

function actionInstructions(plan: PariPlan): TransactionInstruction[] {
  switch (plan.kind) {
    case "open": {
      const betVault = betVaultAddress(plan.args.vaultId);
      const vault = { address: betVault, collateralMint: plan.collateralMint };
      const init = initializeBetVaultIx({ authority: plan.owner, betVault, collateralMint: plan.collateralMint, vaultCollateral: vaultCollateralAddress(betVault, plan.collateralMint) }, plan.args);
      return [
        init,
        ...(plan.memo === null ? [] : [memoIx(plan.memo)]),
        betCommitIx(positionAccounts(plan.owner, vault), plan.side, plan.amount),
        ...(plan.prepay === null ? [] : [SystemProgram.transfer({ fromPubkey: new PublicKey(plan.owner), toPubkey: new PublicKey(plan.prepay.to), lamports: plan.prepay.lamports })]),
      ];
    }
    case "commit":
      return [betCommitIx(positionAccounts(plan.owner, plan.vault), plan.side, plan.amount)];
    case "launch":
      return [launchBetVaultIx(launchAccounts(plan.owner, plan.vault, plan.marketId), plan.marketId)];
    case "resolve":
      if (!plan.vault.market) throw new RangeError("the vault has no market yet");
      return [resolveBetVaultIx(plan.owner, plan.vault.address, plan.vault.market, plan.side), settleBetVaultIx(vaultMarketAccounts(plan.owner, plan.vault))];
    case "claim":
      return [...(plan.settle ? [settleBetVaultIx(vaultMarketAccounts(plan.owner, plan.vault))] : []), claimBetIx(positionAccounts(plan.owner, plan.vault))];
    case "refund":
      return [refundBetIx(positionAccounts(plan.owner, plan.vault))];
    case "void":
      return [voidBetVaultIx(vaultMarketAccounts(plan.owner, plan.vault)), claimBetIx(positionAccounts(plan.owner, plan.vault))];
  }
}

/** The collateral coin a plan moves. */
export const collateralOf = (plan: PariPlan): string => (plan.kind === "open" ? plan.collateralMint : plan.vault.collateralMint);

/**
 * A plan's exact bytes: version 0, the wallet pays, the compute budget first; on a payout, the wallet's collateral
 * account opened (idempotently, at its own cost) when it is not there.
 */
export function pariBytes(plan: PariPlan, collateralExists: boolean, blockhash: string, budget: Budget): Uint8Array {
  const mint = collateralOf(plan);
  const opening = PAYS_OUT.includes(plan.kind) && !collateralExists ? [createAtaIdempotentIx(plan.owner, ata(mint, plan.owner), plan.owner, mint)] : [];
  return seal(plan.owner, blockhash, budget, [...opening, ...planInstructions(plan)]);
}

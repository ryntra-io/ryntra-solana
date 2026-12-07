/**
 * The return policy: the one way the agent's key acts for the futures vault, held by the smart account program itself.
 * Through it the key may only bring her money home and step aside — every account that matters is pinned:
 *
 *   0. approve Ember, from the vault's Phoenix-dollar account, by the vault (Ember's withdrawal burns through it);
 *   1. withdraw from the vault's trader account into the vault's own Phoenix-dollar account (Phoenix pays out only to an
 *      account of the trader's owner — the vault — besides);
 *   2. turn those dollars into USDC in the vault's own USDC account (Ember, 1:1);
 *   3. send USDC from the vault to her own USDC account — no other account;
 *   4. hand the trader's delegate back to the vault (the agent's term is over, or it stops).
 *
 * Never: another delegate (the new one is pinned to the vault), the swap lock, a deposit, a transfer to anyone else. The
 * policy has no end: the way home stands as long as there is money to bring; her stop removes it.
 *
 * The vault may lower its USDC and Phoenix-dollar accounts only through these instructions: the program refuses any vault
 * account of a coin a policy names no limit for (`account_tracking.rs`), so both mints carry a limit — the whole of a u64,
 * since every way out lands with her.
 */

import { createApproveInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";

import { TOKEN_PROGRAM_ID, type AccountConstraint, type DataConstraint, type ProgramInteractionPolicy } from "../mandate/ssa.ts";
import { EMBER_PROGRAM, EMBER_STATE } from "../phoenix/collateral.ts";
import { PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY } from "../phoenix/onboard.ts";
import { PHOENIX, PHOENIX_USD, USDC, type FuturesAccounts } from "./accounts.ts";

const tagOf = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

/** Anchor's tags: the first 8 bytes of sha256("global:<name>") of each program's instruction. */
export const TAG = Object.freeze({
  withdrawFunds: tagOf("f1241d6fd01f68d9"),
  depositFunds: tagOf("ca2734d33514fa58"),
  delegateTrader: tagOf("03a4c06a775b7ae0"),
  emberDeposit: tagOf("f223c68952e1f2b6"),
  emberWithdraw: tagOf("b712469c946da122"),
});

/** SPL Token's own: Approve (4) and TransferChecked (12). */
export const TOKEN_APPROVE = 4;
export const TOKEN_TRANSFER_CHECKED = 12;
export const USDC_DECIMALS = 6;
const U64_MAX = (1n << 64n) - 1n;

export const EMBER = new PublicKey(EMBER_PROGRAM);
export const EMBER_STATE_KEY = new PublicKey(EMBER_STATE);

/** Which of the policy's rules each instruction of an execution claims to meet — the program checks exactly that one. */
export const RETURN = Object.freeze({ approve: 0, withdraw: 1, unwrap: 2, toHer: 3, handBack: 4 });

const keys = (index: number, ...list: readonly PublicKey[]): AccountConstraint => ({ index, rule: { kind: "keys", keys: list }, owner: null });
const startsWith = (bytes: Uint8Array): DataConstraint => ({ offset: 0, value: { kind: "bytes", value: bytes }, operator: "equals" });

export function returnPolicyOf(accounts: FuturesAccounts): ProgramInteractionPolicy {
  const { vault, trader, vaultUsdc, vaultPhoenixUsd, humanUsdc } = accounts;
  return {
    accountIndex: accounts.vaultIndex,
    /*
     * Each rule pins what carries the safety and nothing the program holds already: inside an execution of this policy the
     * one signer is the vault itself (the program signs for it), so every «owner» and «authority» place can only be the
     * vault — the token program, Phoenix and Ember each check it — and is not pinned again. That keeps the policy within
     * one transaction of her approval.
     */
    constraints: [
      /* Approve: from the vault's Phoenix dollars, to Ember's state — never another delegate over them. */
      { programId: TOKEN_PROGRAM_ID, accounts: [keys(0, vaultPhoenixUsd), keys(1, EMBER_STATE_KEY)], data: [startsWith(Uint8Array.of(TOKEN_APPROVE))] },
      /* Withdraw: the vault's own trader account, into the vault's own Phoenix-dollar account. */
      { programId: PHOENIX, accounts: [keys(4, trader), keys(7, vaultPhoenixUsd)], data: [startsWith(TAG.withdrawFunds)] },
      /* Ember's withdrawal carries Some(amount): the option's byte is pinned too, so «all» is never asked of it blind. */
      { programId: EMBER, accounts: [keys(4, vaultUsdc), keys(5, vaultPhoenixUsd)], data: [startsWith(Uint8Array.from([...TAG.emberWithdraw, 1]))] },
      /* USDC to her own account — the receiver pinned; the mint follows from it (TransferChecked holds both to one mint). */
      { programId: TOKEN_PROGRAM_ID, accounts: [keys(2, humanUsdc)], data: [startsWith(Uint8Array.of(TOKEN_TRANSFER_CHECKED))] },
      /* The delegate of the vault's trader account, back to the vault and no one else. */
      { programId: PHOENIX, accounts: [keys(4, trader), keys(5, vault)], data: [startsWith(TAG.delegateTrader)] },
    ],
    spendingLimits: [
      { mint: USDC, start: 0n, expiration: null, period: "daily", maxPerPeriod: U64_MAX },
      { mint: PHOENIX_USD, start: 0n, expiration: null, period: "daily", maxPerPeriod: U64_MAX },
    ],
  };
}

/* ------------------------------------------------------------------ the vault's own instructions, built here */

/**
 * Phoenix's `DelegateTrader` (SDK 0.6.2 layout, only the tag in its data): the trader's owner signs, the trader account
 * changes, the new delegate is named. To the agent's key at enable; back to the vault at the end, by the agent or by her.
 */
export function delegateInstruction(accounts: Pick<FuturesAccounts, "vault" | "trader">, delegate: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PHOENIX,
    keys: [
      { pubkey: PHOENIX, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_LOG_AUTHORITY), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_GLOBAL_CONFIG), isSigner: false, isWritable: false },
      { pubkey: accounts.vault, isSigner: true, isWritable: false },
      { pubkey: accounts.trader, isSigner: false, isWritable: true },
      { pubkey: delegate, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(TAG.delegateTrader),
  });
}

/** USDC from the vault to her own account — the one way money leaves the vault. */
export const toHerInstruction = (accounts: Pick<FuturesAccounts, "vault" | "vaultUsdc" | "humanUsdc">, amountMicro: bigint): TransactionInstruction =>
  createTransferCheckedInstruction(accounts.vaultUsdc, USDC, accounts.humanUsdc, accounts.vault, amountMicro, USDC_DECIMALS);

/** The approval Ember's withdrawal burns through: exactly the amount, from the vault's Phoenix dollars. */
export const emberApproveInstruction = (accounts: Pick<FuturesAccounts, "vault" | "vaultPhoenixUsd">, amountMicro: bigint): TransactionInstruction =>
  createApproveInstruction(accounts.vaultPhoenixUsd, EMBER_STATE_KEY, accounts.vault, amountMicro);

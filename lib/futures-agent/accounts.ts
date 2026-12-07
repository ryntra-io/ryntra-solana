/**
 * Where the futures agent's money lives: a vault of the person's own smart account — not her wallet, not the spot
 * budget's vault — which owns a Phoenix trader account of its own. Phoenix's word of 30.11: its delegate permission
 * covers a whole wallet, so an agent trades from a wallet that holds only its budget. The vault is that wallet: a program
 * address with no key, whose every signature is her smart account's — hers alone (the settings signer) or the agent's
 * through the one return policy (`./policy.ts`).
 *
 * Checked on mainnet by simulation: Phoenix registers a trader account for a program address (the trader's authority is
 * only named, the payer signs), and the vault deposits, names the delegate, withdraws and returns through the smart
 * account's CPI.
 */

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

import { ssaAddress } from "../mandate/ssa.ts";
import { PHOENIX_PROGRAM, PHOENIX_USD_MINT, USDC_MINT, traderAccountOf } from "../phoenix/collateral.ts";

/**
 * The vaults futures budgets wait in, one per agent: a band apart from the spot budget's (0), the pool keepers' (from 1
 * up, one per care), the income vault (99), the ladders' (100–199), the autopays' (128–255) and the grids' (200–254).
 * An agent takes the first index of the band no futures agent of hers holds and whose vault holds nothing on chain.
 */
export const FUTURES_VAULT_FIRST = 60;
export const FUTURES_VAULT_LAST = 98;
export const futuresVaultIndexOk = (index: number): boolean => Number.isInteger(index) && index >= FUTURES_VAULT_FIRST && index <= FUTURES_VAULT_LAST;

export const USDC = new PublicKey(USDC_MINT);
export const PHOENIX_USD = new PublicKey(PHOENIX_USD_MINT);
export const PHOENIX = new PublicKey(PHOENIX_PROGRAM);

export type FuturesAccounts = Readonly<{
  settings: PublicKey;
  /** The vault's index in her smart account (`FUTURES_VAULT_FIRST` … `FUTURES_VAULT_LAST`). */
  vaultIndex: number;
  /** The vault: the trader account's owner, and where the money passes on its way in and home. */
  vault: PublicKey;
  /** Phoenix's trader account of the vault, PDA 0, subaccount 0 — cross margin. */
  trader: PublicKey;
  /** The vault's USDC and Phoenix-dollar accounts (Ember turns one into the other, 1:1). */
  vaultUsdc: PublicKey;
  vaultPhoenixUsd: PublicKey;
  /** Her own USDC account: the one place the return policy sends money. */
  humanUsdc: PublicKey;
  /** The trader's TP/SL account (`["conditional_orders", trader]`). */
  conditional: PublicKey;
  /** The return policy and its seed — the settings' next. */
  policy: PublicKey;
  policySeed: bigint;
}>;

export const conditionalOf = (trader: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from("conditional_orders"), trader.toBuffer()], PHOENIX)[0];

export function futuresAccountsOf(settings: PublicKey, human: PublicKey, policySeed: bigint, vaultIndex: number = FUTURES_VAULT_FIRST): FuturesAccounts {
  if (!futuresVaultIndexOk(vaultIndex)) throw new Error(`A futures budget lives in vault ${FUTURES_VAULT_FIRST} to ${FUTURES_VAULT_LAST}.`);
  const vault = ssaAddress.vault(settings, vaultIndex);
  const trader = new PublicKey(traderAccountOf(vault.toBase58()));
  return {
    settings,
    vaultIndex,
    vault,
    trader,
    vaultUsdc: getAssociatedTokenAddressSync(USDC, vault, true),
    vaultPhoenixUsd: getAssociatedTokenAddressSync(PHOENIX_USD, vault, true),
    humanUsdc: getAssociatedTokenAddressSync(USDC, human, true),
    conditional: conditionalOf(trader),
    policy: ssaAddress.policy(settings, policySeed),
    policySeed,
  };
}

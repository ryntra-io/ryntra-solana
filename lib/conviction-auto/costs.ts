/**
 * What turning the agent's ladder on costs in SOL, told before the one signature. Plain numbers, no imports: the window
 * loads it.
 *
 * - the vault's SOL for the pool's rent, where the agent has to make the pool — it stays with the pool for ever, as
 *   every pool's does — and for the ladder's position: its NFT, its head, its ranges — back when the position is
 *   closed after the lock; whatever is not spent comes back at the stop;
 * - SOL for the agent's network fees — spent, the person pays the agent's way (decision 95);
 * - the policy's rent — back when it is removed;
 * - the vault's two token accounts — back at the stop;
 * - the smart account where the person has none: its settings' rent and the program's own creation fee.
 */

/** The pool from the public static config, made by the vault — its head, oracle, two reserves: some 0.009 SOL on the fork of mainnet, with room to spare. */
export const CONVICTION_POOL_RENT_LAMPORTS = 20_000_000n;
/** The ladder's position in its five ranges, its NFT and its accounts: some 0.0185 SOL on the fork of mainnet, with room to spare. */
export const CONVICTION_LADDER_RENT_LAMPORTS = 40_000_000n;
export const CONVICTION_AGENT_FEE_LAMPORTS = 5_000_000n;
/** The policy's rent as the program holds it on the fork of mainnet (1 366 bytes). */
export const CONVICTION_POLICY_RENT_LAMPORTS = 7_590_000n;
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
export const TOKEN_2022_ACCOUNT_RENT_LAMPORTS = 2_303_760n;
export const SMART_ACCOUNT_RENT_LAMPORTS = 3_090_480n;

export type ConvictionEntryCost = Readonly<{
  totalLamports: bigint;
  /** Of it, what comes back to the person: the position's rent once closed, the policy's, the vault's accounts, what is not spent. */
  backLamports: bigint;
  parts: Readonly<{ poolRent: bigint; ladderRent: bigint; agentFees: bigint; policy: bigint; accounts: bigint; smartAccount: bigint }>;
}>;

export function convictionEntryCost(input: Readonly<{ poolStands: boolean; vaultAccounts: readonly bigint[]; smartAccountFee: bigint | null }>): ConvictionEntryCost {
  const accounts = input.vaultAccounts.reduce((sum, rent) => sum + rent, 0n);
  const smartAccount = input.smartAccountFee === null ? 0n : SMART_ACCOUNT_RENT_LAMPORTS + input.smartAccountFee;
  const poolRent = input.poolStands ? 0n : CONVICTION_POOL_RENT_LAMPORTS;
  const parts = { poolRent, ladderRent: CONVICTION_LADDER_RENT_LAMPORTS, agentFees: CONVICTION_AGENT_FEE_LAMPORTS, policy: CONVICTION_POLICY_RENT_LAMPORTS, accounts, smartAccount };
  return {
    totalLamports: parts.poolRent + parts.ladderRent + parts.agentFees + parts.policy + parts.accounts + parts.smartAccount,
    backLamports: parts.ladderRent + parts.policy + accounts,
    parts,
  };
}

/**
 * The cost the Launch form tells before the agent's approval is asked, the coin not out yet: the pool still to be made,
 * the vault's account of a Token-2022 coin and of the pair, a smart account to open — the most a first approval takes
 * but the smart account program's own creation fee (read at the review, as the grid's estimate leaves it).
 */
export const CONVICTION_ENTRY_ESTIMATE = convictionEntryCost({ poolStands: false, vaultAccounts: [TOKEN_2022_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS], smartAccountFee: 0n });

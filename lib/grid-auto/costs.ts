/**
 * What turning a grid on costs in SOL, told before the one signature: the screen's line and the server's
 * review count it the same way. Plain numbers, no imports: the window loads it.
 *
 * - the vault's SOL for its orders' rent — back to the person as orders close and at the stop;
 * - SOL for the agent's network fees — spent, the person pays the agent's way (decision 95);
 * - the rent of the two policies — back when they are removed (revoke or stop);
 * - the rent of the token accounts the approval opens: the vault's two (back at the stop) and the person's own where
 *   they had none (they stay the person's);
 * - the smart account where the person has none: its settings' rent (stays theirs, with the account) and the program's
 *   own creation fee, read from its config.
 */

export const GRID_RENT_LAMPORTS = 100_000_000n;
export const GRID_AGENT_FEE_LAMPORTS = 10_000_000n;
/**
 * The two policies' rent, as the mainnet program holds it on the fork: with no cap and no end date —
 * 11 023 600 lamports; a grid approved before 27.11, with its bounds and its end, — 12 608 560 (1 125 and 1 101 bytes).
 */
export const GRID_POLICIES_RENT_LAMPORTS = 11_023_600n;
export const GRID_POLICIES_RENT_LAMPORTS_CAPPED = 12_608_560n;
/** A token account's rent: 165 bytes; a Token-2022 account with its extensions a little more. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
export const TOKEN_2022_ACCOUNT_RENT_LAMPORTS = 2_303_760n;
/** A smart account's settings with one signer, rent-exempt. */
export const SMART_ACCOUNT_RENT_LAMPORTS = 3_090_480n;

export type GridEntryCost = Readonly<{
  /** Everything the approval takes in SOL. */
  totalLamports: bigint;
  /** Of it, what comes back to the person: the vault's rent, the policies', the vault's accounts. */
  backLamports: bigint;
  parts: Readonly<{ vaultRent: bigint; agentFees: bigint; policies: bigint; accounts: bigint; smartAccount: bigint }>;
}>;

/**
 * The cost of the one approval. `newAccounts` — token accounts it opens: the vault's (always two) and the person's own
 * it finds missing; `smartAccount` — null where the person has one, else the program's creation fee.
 */
export function gridEntryCost(input: Readonly<{ vaultAccounts: readonly bigint[]; ownAccounts: readonly bigint[]; smartAccountFee: bigint | null }>): GridEntryCost {
  const vaultAccounts = input.vaultAccounts.reduce((sum, rent) => sum + rent, 0n);
  const ownAccounts = input.ownAccounts.reduce((sum, rent) => sum + rent, 0n);
  const smartAccount = input.smartAccountFee === null ? 0n : SMART_ACCOUNT_RENT_LAMPORTS + input.smartAccountFee;
  const parts = { vaultRent: GRID_RENT_LAMPORTS, agentFees: GRID_AGENT_FEE_LAMPORTS, policies: GRID_POLICIES_RENT_LAMPORTS, accounts: vaultAccounts + ownAccounts, smartAccount };
  return {
    totalLamports: parts.vaultRent + parts.agentFees + parts.policies + parts.accounts + parts.smartAccount,
    backLamports: GRID_RENT_LAMPORTS + GRID_POLICIES_RENT_LAMPORTS + vaultAccounts,
    parts,
  };
}

/** The window's estimate before the review answers: both vault accounts, no own account missing, a smart account to make. */
export const GRID_ENTRY_ESTIMATE = gridEntryCost({ vaultAccounts: [TOKEN_ACCOUNT_RENT_LAMPORTS, TOKEN_2022_ACCOUNT_RENT_LAMPORTS], ownAccounts: [], smartAccountFee: 0n });

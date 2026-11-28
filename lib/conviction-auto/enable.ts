/**
 * What the person signs for a ladder the agent puts in by itself: turn it on, and stop — everything back. Each is one
 * approval of their wallet (a transaction or two at once); nothing here holds or asks for a key.
 *
 * - **Enable.** Their smart account (made in the same approval when they have none), the ladder's vault
 *   (`CONVICTION_VAULT_BASE` and up) with its accounts of the coin and of the pair, the coins they give the ladder —
 *   for the creator the first purchase (or the coins they hold), for any other holder the sum they name, with no cap —
 *   SOL in the vault for the pool's rent where the agent has to make it and for the position's, a little for the agent's
 *   network fees, and the policy of `./terms.ts`. The agent then waits for the curve to graduate and does the rest.
 * - **Stop.** The policy removed, if it still stands, in the first transaction; then, as the settings signer, the
 *   ladder's NFT — a position already locked keeps its lock — moved to the person's own wallet, the coins still in the
 *   vault sent back, the vault's accounts closed and its spare SOL returned. With no policy and no Ryntra in the way.
 */

import { createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

import { careOwnerExecuteInstruction, careVaultOf } from "../care/ssa-care.ts";
import { fits, type Cluster, type SmartAccount } from "../mandate/human.ts";
import { ALL_PERMISSIONS, createSmartAccountInstruction, nextPolicySeed, settingsSyncInstruction, ssaAddress, type SettingsState } from "../mandate/ssa.ts";
import { CONVICTION_AGENT_FEE_LAMPORTS, CONVICTION_LADDER_RENT_LAMPORTS, CONVICTION_POOL_RENT_LAMPORTS } from "./costs.ts";
import { CONVICTION_VAULT_BASE, CONVICTION_VAULT_LAST, TOKEN_2022_PROGRAM, convictionPolicy, convictionTermsRefusal, vaultAccountOf, type ConvictionAutoTerms } from "./terms.ts";

/** One ladder the agent puts in: the terms and the accounts they live in. Public data only. */
export type ConvictionAuto = Readonly<{
  cluster: Cluster;
  terms: ConvictionAutoTerms;
  settings: PublicKey;
  vaultIndex: number;
  vault: PublicKey;
  policy: PublicKey;
  seed: bigint;
}>;

export const ownAccount = (owner: PublicKey, mint: PublicKey, program: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, program);

export type ConvictionEnablePlan = Readonly<{ ladder: ConvictionAuto; transactions: readonly (readonly TransactionInstruction[])[] }>;

/** Turn the ladder on: the person's transactions, in the order they land, asked of the wallet at once. */
export function planConvictionEnable(
  input: Readonly<{
    cluster: Cluster;
    terms: ConvictionAutoTerms;
    account: SmartAccount;
    /** The coins the ladder takes, the coin's smallest units; none — the vault waits empty (the creator's first purchase lands later). */
    coins: bigint;
    decimals: number;
    nowSeconds: bigint;
    vaultIndex?: number;
    /** Whether the pool is there already: the vault then needs no rent for it. */
    poolStands: boolean;
    rentLamports?: bigint;
    agentFeeLamports?: bigint;
  }>,
): ConvictionEnablePlan {
  const { terms } = input;
  const refusal = convictionTermsRefusal(terms, input.nowSeconds);
  if (refusal) throw new Error(`The ladder is not written: ${refusal}.`);
  if (input.coins <= 0n) throw new Error("Some of the coin goes into the ladder.");
  const human = terms.human;
  const pool = terms.pool;
  const setup: TransactionInstruction[] = [];

  let settings: PublicKey;
  let seed: bigint;
  if (input.account.kind === "absent") {
    settings = ssaAddress.settings(input.account.config.smartAccountIndex + 1n);
    setup.push(createSmartAccountInstruction({ creator: human, treasury: input.account.config.treasury, settings }));
    seed = 1n;
  } else {
    const state = input.account.state;
    if (!state.signers.some((signer) => signer.key.equals(human)) || state.threshold !== 1 || state.timeLock !== 0) throw new Error("The smart account is not one the person alone controls at once.");
    settings = input.account.settings;
    seed = nextPolicySeed(state);
  }
  const vaultIndex = input.vaultIndex ?? CONVICTION_VAULT_BASE;
  if (!Number.isInteger(vaultIndex) || vaultIndex < CONVICTION_VAULT_BASE || vaultIndex > CONVICTION_VAULT_LAST) throw new Error(`A ladder waits in vault ${CONVICTION_VAULT_BASE} to ${CONVICTION_VAULT_LAST}.`);
  const vault = careVaultOf(settings, vaultIndex);
  const policy = ssaAddress.policy(settings, seed);

  /* The vault's two accounts: the coin's, which the deposit takes from, and the pair's, which the program names beside it. */
  const coinAccount = vaultAccountOf(vault, pool.mintX, pool.programX);
  setup.push(createAssociatedTokenAccountIdempotentInstruction(human, coinAccount, vault, pool.mintX, pool.programX));
  setup.push(createAssociatedTokenAccountIdempotentInstruction(human, vaultAccountOf(vault, pool.mintY, pool.programY), vault, pool.mintY, pool.programY));
  setup.push(createTransferCheckedInstruction(ownAccount(human, pool.mintX, pool.programX), pool.mintX, coinAccount, human, input.coins, input.decimals, [], pool.programX));
  const rent = input.rentLamports ?? CONVICTION_LADDER_RENT_LAMPORTS + (input.poolStands ? 0n : CONVICTION_POOL_RENT_LAMPORTS);
  if (rent > 0n) setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: vault, lamports: rent }));
  const agentFee = input.agentFeeLamports ?? CONVICTION_AGENT_FEE_LAMPORTS;
  if (agentFee > 0n) setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: terms.agent, lamports: agentFee }));

  const ladder: ConvictionAuto = { cluster: input.cluster, terms, settings, vaultIndex, vault, policy, seed };

  /* In order: the setup, then the policy — as few transactions as fit the packet. */
  const transactions: (readonly TransactionInstruction[])[] = [];
  let current: TransactionInstruction[] = [];
  for (const instruction of [...setup, policyCreateInstruction(ladder)]) {
    if (fits(human, [...current, instruction])) {
      current.push(instruction);
      continue;
    }
    if (!current.length || !fits(human, [instruction])) throw new Error("The ladder's policy does not fit one transaction.");
    transactions.push(current);
    current = [instruction];
  }
  if (current.length) transactions.push(current);
  return { ladder, transactions };
}

/** The ladder's policy created by the person, its rent paid by them. */
export function policyCreateInstruction(ladder: ConvictionAuto): TransactionInstruction {
  const human = ladder.terms.human;
  return settingsSyncInstruction({
    settings: ladder.settings,
    rentPayer: human,
    signers: [human],
    policyAccounts: [ladder.policy],
    actions: [{ kind: "policyCreate", create: { seed: ladder.seed, policy: convictionPolicy(ladder.terms, ladder.vault, ladder.vaultIndex), signers: [{ key: ladder.terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: ladder.terms.expiresAt } }],
  });
}

/**
 * Finish an approval that landed in part: the smart account and the vault's coins stand, the policy does not. It is
 * created with the seed the account counts now — the one the first approval named may have gone to another policy.
 */
export function planConvictionResume(ladder: ConvictionAuto, state: SettingsState, nowSeconds: bigint): ConvictionEnablePlan {
  const human = ladder.terms.human;
  if (!state.signers.some((signer) => signer.key.equals(human)) || state.threshold !== 1 || state.timeLock !== 0) throw new Error("The smart account is not one the person alone controls at once.");
  const refusal = convictionTermsRefusal(ladder.terms, nowSeconds);
  if (refusal) throw new Error(`The ladder is not resumed: ${refusal}.`);
  const seed = nextPolicySeed(state);
  const next: ConvictionAuto = { ...ladder, seed, policy: ssaAddress.policy(ladder.settings, seed) };
  return { ladder: next, transactions: [[policyCreateInstruction(next)]] };
}

/** The agent revoked: the policy removed, its rent back to the person. The vault and what is in it stay theirs. */
export function planConvictionRevoke(ladder: ConvictionAuto): readonly TransactionInstruction[] {
  const human = ladder.terms.human;
  return [settingsSyncInstruction({ settings: ladder.settings, rentPayer: human, signers: [human], policyAccounts: [ladder.policy], actions: [{ kind: "policyRemove", policy: ladder.policy }] })];
}

/** What of the ladder the vault holds when the stop is built, read from the chain. */
export type LadderLeft = Readonly<{
  policy: boolean;
  coin: Readonly<{ exists: boolean; amount: bigint }>;
  pair: Readonly<{ exists: boolean; amount: bigint }>;
  lamports: bigint;
  /** The positions' NFTs the vault holds — the ladder's, locked or not. */
  nfts: readonly PublicKey[];
  /** Whether the person's own account of the coin stands (the coins come back to it). */
  ownCoin: boolean;
}>;

/**
 * Stop and take everything back, as the chain stands: the policy removed first — from that block the agent signs
 * nothing that lands; then, as the settings signer, each ladder's NFT moved to the person's own wallet (its position and
 * its lock go with it), the vault's coins sent to them, its accounts closed, its spare SOL returned. Nothing that is no
 * longer there is named: a stop asked again builds only what is left.
 */
export function planConvictionStop(ladder: ConvictionAuto, left: LadderLeft, decimals: Readonly<{ coin: number; pair: number }>): readonly (readonly TransactionInstruction[])[] {
  const human = ladder.terms.human;
  const pool = ladder.terms.pool;
  const asOwner = (inner: readonly TransactionInstruction[]) => careOwnerExecuteInstruction({ settings: ladder.settings, signer: human, instructions: inner, accountIndex: ladder.vaultIndex });
  const transactions: TransactionInstruction[][] = [];
  if (left.policy) transactions.push([...planConvictionRevoke(ladder)]);
  for (const nft of left.nfts) {
    const target = ownAccount(human, nft, TOKEN_2022_PROGRAM);
    const source = ownAccount(ladder.vault, nft, TOKEN_2022_PROGRAM);
    transactions.push([
      createAssociatedTokenAccountIdempotentInstruction(human, target, human, nft, TOKEN_2022_PROGRAM),
      asOwner([createTransferCheckedInstruction(source, nft, target, ladder.vault, 1, 0, [], TOKEN_2022_PROGRAM), createCloseAccountInstruction(source, human, ladder.vault, [], TOKEN_2022_PROGRAM)]),
    ]);
  }
  const sweep: TransactionInstruction[] = [];
  const before: TransactionInstruction[] = [];
  const sides = [
    { mint: pool.mintX, program: pool.programX, held: left.coin, decimals: decimals.coin },
    { mint: pool.mintY, program: pool.programY, held: left.pair, decimals: decimals.pair },
  ];
  for (const side of sides) {
    if (!side.held.exists) continue;
    const account = vaultAccountOf(ladder.vault, side.mint, side.program);
    if (side.held.amount > 0n) {
      if (side.mint.equals(pool.mintX) && !left.ownCoin) before.push(createAssociatedTokenAccountIdempotentInstruction(human, ownAccount(human, side.mint, side.program), human, side.mint, side.program));
      if (!side.mint.equals(pool.mintX)) before.push(createAssociatedTokenAccountIdempotentInstruction(human, ownAccount(human, side.mint, side.program), human, side.mint, side.program));
      sweep.push(createTransferCheckedInstruction(account, side.mint, ownAccount(human, side.mint, side.program), ladder.vault, side.held.amount, side.decimals, [], side.program));
    }
    sweep.push(createCloseAccountInstruction(account, human, ladder.vault, [], side.program));
  }
  if (left.lamports > 0n) sweep.push(SystemProgram.transfer({ fromPubkey: ladder.vault, toPubkey: human, lamports: left.lamports }));
  if (sweep.length) transactions.push([...before, asOwner(sweep)]);
  return transactions;
}

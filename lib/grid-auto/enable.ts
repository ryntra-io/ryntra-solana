/**
 * What the person signs for a grid that runs by itself: turn it on, revoke the agent, stop and take
 * everything back. Each is one approval of their wallet (a few transactions at once); nothing here holds or asks for a
 * key.
 *
 * - **Enable.** Their smart account (made in the same approval when they have none), the grid's vault
 *   (`GRID_VAULT_BASE` and up) with its two accounts of the pool's coins and what they put in, their own two accounts
 *   (where the stop lands), SOL in the vault for the orders' rent (back when an order closes) and a little for the
 *   agent's network fees, and the two policies of `./terms.ts`. The agent then places the grid from the vault.
 * - **Revoke.** Both policies removed: from the next block the agent can sign nothing that touches the vault.
 * - **Resume.** An approval that landed only in part — the smart account and the vault's money there, a policy not —
 *   is finished from where it stands: the policies still missing, with the seeds the account counts now.
 * - **Stop.** The person's own token accounts made where missing and the revoke of whatever policy still stands, in the
 *   first transaction; then, as the settings signer, every order of the vault collected straight into their own accounts
 *   and closed with its rent to them; last, what the vault still holds sent to them — a coin's withheld transfer fee
 *   harvested first, so its account closes, and wrapped SOL coming back as SOL. With no policy and no Ryntra in the way:
 *   `docs/grid-auto/WITHDRAW.md` does the same from any wallet.
 */

import { createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createHarvestWithheldTokensToMintInstruction, createSyncNativeInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

import { careOwnerExecuteInstruction, careVaultOf } from "../care/ssa-care.ts";
import { fits, type Cluster, type SmartAccount } from "../mandate/human.ts";
import { ALL_PERMISSIONS, NATIVE_MINT, createSmartAccountInstruction, nextPolicySeed, settingsSyncInstruction, ssaAddress, type SettingsState } from "../mandate/ssa.ts";
import { GRID_AGENT_FEE_LAMPORTS, GRID_RENT_LAMPORTS } from "./costs.ts";
import { GRID_VAULT_BASE, GRID_VAULT_LAST, gridPolicies, gridTermsRefusal, vaultAccountOf, type GridAutoTerms, type Pair } from "./terms.ts";

export { GRID_AGENT_FEE_LAMPORTS, GRID_RENT_LAMPORTS };

/** One grid that runs by itself: the terms and the accounts they live in. Public data only. */
export type GridAuto = Readonly<{
  cluster: Cluster;
  terms: GridAutoTerms;
  settings: PublicKey;
  vaultIndex: number;
  vault: PublicKey;
  placePolicy: PublicKey;
  tendPolicy: PublicKey;
  placeSeed: bigint;
  tendSeed: bigint;
}>;

export const ownAccount = (owner: PublicKey, mint: PublicKey, program: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, program);

export type GridEnablePlan = Readonly<{ grid: GridAuto; transactions: readonly (readonly TransactionInstruction[])[] }>;
export type Decimals = Readonly<{ x: number; y: number }>;

/** Turn the grid on: the person's transactions, in the order they land, asked of the wallet at once. */
export function planGridEnable(
  input: Readonly<{ cluster: Cluster; terms: GridAutoTerms; account: SmartAccount; fund: Pair; decimals: Decimals; nowSeconds: bigint; vaultIndex?: number; rentLamports?: bigint; agentFeeLamports?: bigint }>,
): GridEnablePlan {
  const { terms } = input;
  const refusal = gridTermsRefusal(terms, input.nowSeconds);
  if (refusal) throw new Error(`The grid is not written: ${refusal}.`);
  if (input.fund.x < 0n || input.fund.y < 0n || input.fund.x + input.fund.y === 0n) throw new Error("Something goes into the grid.");
  const human = terms.human;
  const pool = terms.pool;
  const setup: TransactionInstruction[] = [];

  let settings: PublicKey;
  let placeSeed: bigint;
  if (input.account.kind === "absent") {
    settings = ssaAddress.settings(input.account.config.smartAccountIndex + 1n);
    setup.push(createSmartAccountInstruction({ creator: human, treasury: input.account.config.treasury, settings }));
    placeSeed = 1n;
  } else {
    const state = input.account.state;
    if (!state.signers.some((signer) => signer.key.equals(human)) || state.threshold !== 1 || state.timeLock !== 0) throw new Error("The smart account is not one the person alone controls at once.");
    settings = input.account.settings;
    placeSeed = nextPolicySeed(state);
  }
  const tendSeed = placeSeed + 1n;
  const vaultIndex = input.vaultIndex ?? GRID_VAULT_BASE;
  if (!Number.isInteger(vaultIndex) || vaultIndex < GRID_VAULT_BASE || vaultIndex > GRID_VAULT_LAST) throw new Error(`A grid lives in vault ${GRID_VAULT_BASE} to ${GRID_VAULT_LAST}.`);
  const vault = careVaultOf(settings, vaultIndex);
  const placePolicy = ssaAddress.policy(settings, placeSeed);
  const tendPolicy = ssaAddress.policy(settings, tendSeed);

  const sides = [
    { mint: pool.mintX, program: pool.programX, amount: input.fund.x, decimals: input.decimals.x },
    { mint: pool.mintY, program: pool.programY, amount: input.fund.y, decimals: input.decimals.y },
  ];
  for (const side of sides) {
    /* Their own account first — the stop lands there — then the vault's, where every order takes from and every collect pays. */
    setup.push(createAssociatedTokenAccountIdempotentInstruction(human, ownAccount(human, side.mint, side.program), human, side.mint, side.program));
    const vaultAccount = vaultAccountOf(vault, side.mint, side.program);
    setup.push(createAssociatedTokenAccountIdempotentInstruction(human, vaultAccount, vault, side.mint, side.program));
    if (side.amount <= 0n) continue;
    if (side.mint.equals(NATIVE_MINT)) setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: vaultAccount, lamports: side.amount }), createSyncNativeInstruction(vaultAccount));
    else setup.push(createTransferCheckedInstruction(ownAccount(human, side.mint, side.program), side.mint, vaultAccount, human, side.amount, side.decimals, [], side.program));
  }
  const rent = input.rentLamports ?? GRID_RENT_LAMPORTS;
  if (rent > 0n) setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: vault, lamports: rent }));
  const agentFee = input.agentFeeLamports ?? GRID_AGENT_FEE_LAMPORTS;
  if (agentFee > 0n) setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: terms.agent, lamports: agentFee }));

  const grid: GridAuto = { cluster: input.cluster, terms, settings, vaultIndex, vault, placePolicy, tendPolicy, placeSeed, tendSeed };
  const create = (seed: bigint, policy: PublicKey, which: "place" | "tend") => policyCreateInstruction(grid, seed, policy, which);

  /* In order: the setup, then the place policy, then the tend one — as few transactions as fit the packet. */
  const transactions: (readonly TransactionInstruction[])[] = [];
  let current: TransactionInstruction[] = [];
  for (const instruction of [...setup, create(placeSeed, placePolicy, "place"), create(tendSeed, tendPolicy, "tend")]) {
    if (fits(human, [...current, instruction])) {
      current.push(instruction);
      continue;
    }
    if (!current.length || !fits(human, [instruction])) throw new Error("A grid policy does not fit one transaction.");
    transactions.push(current);
    current = [instruction];
  }
  if (current.length) transactions.push(current);
  return { grid, transactions };
}

/** One of the grid's two policies created by the person, its rent paid by them. */
export function policyCreateInstruction(grid: GridAuto, seed: bigint, policy: PublicKey, which: "place" | "tend"): TransactionInstruction {
  const human = grid.terms.human;
  const policies = gridPolicies(grid.terms, grid.vault, grid.vaultIndex);
  return settingsSyncInstruction({
    settings: grid.settings,
    rentPayer: human,
    signers: [human],
    policyAccounts: [policy],
    actions: [{ kind: "policyCreate", create: { seed, policy: policies[which], signers: [{ key: grid.terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: grid.terms.expiresAt } }],
  });
}

/**
 * Finish an approval that landed in part: the smart account stands and the vault holds the money, a policy does not.
 * The policies still missing are created with the seeds the account counts now — a seed the first approval named may
 * have gone to another policy since — and the grid is told its policies' new addresses.
 */
export function planGridResume(grid: GridAuto, state: SettingsState, present: Readonly<{ place: boolean; tend: boolean }>, nowSeconds: bigint): GridEnablePlan {
  const human = grid.terms.human;
  if (!state.signers.some((signer) => signer.key.equals(human)) || state.threshold !== 1 || state.timeLock !== 0) throw new Error("The smart account is not one the person alone controls at once.");
  const refusal = gridTermsRefusal(grid.terms, nowSeconds);
  if (refusal) throw new Error(`The grid is not resumed: ${refusal}.`);
  if (present.place && present.tend) return { grid, transactions: [] };
  let seed = nextPolicySeed(state);
  let next = grid;
  const transactions: (readonly TransactionInstruction[])[] = [];
  if (!present.place) {
    const placeSeed = seed;
    seed += 1n;
    next = { ...next, placeSeed, placePolicy: ssaAddress.policy(grid.settings, placeSeed) };
  }
  if (!present.tend) {
    const tendSeed = seed;
    next = { ...next, tendSeed, tendPolicy: ssaAddress.policy(grid.settings, tendSeed) };
  }
  if (!present.place) transactions.push([policyCreateInstruction(next, next.placeSeed, next.placePolicy, "place")]);
  if (!present.tend) transactions.push([policyCreateInstruction(next, next.tendSeed, next.tendPolicy, "tend")]);
  return { grid: next, transactions };
}

/**
 * Revoke the agent: the policies named removed — by default both — their rent back to the person. The vault and its
 * orders stay theirs. A policy the chain no longer carries is not named: its removal would fail the whole transaction.
 */
export function planGridRevoke(grid: GridAuto, policies: readonly PublicKey[] = [grid.placePolicy, grid.tendPolicy]): readonly TransactionInstruction[] {
  if (!policies.length) return [];
  const human = grid.terms.human;
  return [
    settingsSyncInstruction({
      settings: grid.settings,
      rentPayer: human,
      signers: [human],
      policyAccounts: [...policies],
      actions: policies.map((policy) => ({ kind: "policyRemove" as const, policy })),
    }),
  ];
}

/** An order of the vault as the stop takes it: the calls that collect what is left of it and close it, built by the server. */
export type StopOrder = Readonly<{ calls: readonly TransactionInstruction[] }>;

/** What the vault holds outside its orders when the stop is built, read from the chain: each coin's account — whether it stands, and its balance — and its spare SOL. */
export type VaultLeft = Readonly<{ x: Readonly<{ exists: boolean; amount: bigint }>; y: Readonly<{ exists: boolean; amount: bigint }>; lamports: bigint }>;

export type StopOptions = Readonly<{
  /** The policies the chain still carries — removed in the first transaction; none — no revoke. */
  policies?: readonly PublicKey[];
  /** The person's own token accounts the chain lacks — made first, idempotently: every collect pays into them. */
  ensureOwn?: readonly Readonly<{ mint: PublicKey; program: PublicKey }>[];
  /** The coins with a transfer fee whose vault account may hold a withheld fee: harvested to the mint before it closes. */
  harvest?: readonly Readonly<{ mint: PublicKey; program: PublicKey }>[];
}>;

/**
 * Stop and take everything back, as the chain stands: first the person's missing token accounts and the revoke of the
 * policies still standing — the agent stops in that block; then the orders, a few to a transaction, each collected into
 * the person's own accounts and closed with its rent to them, as the settings signer; last, what the vault holds
 * besides — a withheld fee harvested first, each coin's balance to the person, each account that stands closed, the
 * spare SOL to them — and the wrapped SOL the collects paid them unwrapped. Nothing that is no longer there is named:
 * a stop asked again builds only what is left, and nothing at all when nothing is.
 */
export function planGridStop(grid: GridAuto, orders: readonly StopOrder[], vault: VaultLeft, decimals: Decimals, options: StopOptions = {}): readonly (readonly TransactionInstruction[])[] {
  const human = grid.terms.human;
  const pool = grid.terms.pool;
  const asOwner = (inner: readonly TransactionInstruction[]) => careOwnerExecuteInstruction({ settings: grid.settings, signer: human, instructions: inner, accountIndex: grid.vaultIndex });
  const transactions: TransactionInstruction[][] = [];
  const first: TransactionInstruction[] = [];
  /* The person's own accounts are made only where something will be paid into them: a collect, or a coin swept to them. */
  const sweepsTo = [vault.x.exists && vault.x.amount > 0n && !pool.mintX.equals(NATIVE_MINT), vault.y.exists && vault.y.amount > 0n && !pool.mintY.equals(NATIVE_MINT)];
  if (orders.length || sweepsTo.some(Boolean)) {
    for (const coin of options.ensureOwn ?? []) first.push(createAssociatedTokenAccountIdempotentInstruction(human, ownAccount(human, coin.mint, coin.program), human, coin.mint, coin.program));
  }
  first.push(...planGridRevoke(grid, options.policies ?? [grid.placePolicy, grid.tendPolicy]));
  if (first.length) transactions.push(first);
  let calls: TransactionInstruction[] = [];
  for (const order of orders) {
    if (calls.length && fits(human, [asOwner([...calls, ...order.calls])])) {
      calls.push(...order.calls);
      continue;
    }
    if (calls.length) transactions.push([asOwner(calls)]);
    if (!fits(human, [asOwner(order.calls)])) throw new Error("An order's collect and close do not fit one transaction.");
    calls = [...order.calls];
  }
  if (calls.length) transactions.push([asOwner(calls)]);
  const before: TransactionInstruction[] = [];
  const sweep: TransactionInstruction[] = [];
  const sides = [
    { mint: pool.mintX, program: pool.programX, held: vault.x, decimals: decimals.x },
    { mint: pool.mintY, program: pool.programY, held: vault.y, decimals: decimals.y },
  ];
  for (const side of sides) {
    if (!side.held.exists) continue;
    const vaultAccount = vaultAccountOf(grid.vault, side.mint, side.program);
    if ((options.harvest ?? []).some((coin) => coin.mint.equals(side.mint))) before.push(createHarvestWithheldTokensToMintInstruction(side.mint, [vaultAccount], side.program));
    if (!side.mint.equals(NATIVE_MINT) && side.held.amount > 0n) sweep.push(createTransferCheckedInstruction(vaultAccount, side.mint, ownAccount(human, side.mint, side.program), grid.vault, side.held.amount, side.decimals, [], side.program));
    sweep.push(createCloseAccountInstruction(vaultAccount, human, grid.vault, [], side.program));
  }
  if (vault.lamports > 0n) sweep.push(SystemProgram.transfer({ fromPubkey: grid.vault, toPubkey: human, lamports: vault.lamports }));
  if (sweep.length) transactions.push([...before, asOwner(sweep)]);
  /* The collects paid the wrapped-SOL side into the person's own account: it comes back as SOL. */
  const native = sides.find((side) => side.mint.equals(NATIVE_MINT));
  if (native && orders.length && transactions.length) transactions[transactions.length - 1]!.push(createCloseAccountInstruction(ownAccount(human, native.mint, native.program), human, human, [], native.program));
  return transactions;
}

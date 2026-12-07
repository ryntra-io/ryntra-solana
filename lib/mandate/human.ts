/**
 * What the person signs: turn the agent on, stop it, take the rest back. Each is one transaction and one
 * signature of her wallet; nothing here holds or asks for a key.
 *
 * - **Enable.** Her smart account (created in the same transaction when she has none), the budget moved into its vault,
 *   and the agent's policy — the terms of `./terms.ts` — at once. She pays the policy's rent, and it comes back to her
 *   when the policy goes.
 * - **Stop.** The policy removed: from the next block the agent can sign whatever it likes — nothing it signs moves the
 *   budget. A trade it prepared before falls on chain.
 * - **Withdraw.** As the smart account's settings signer she moves the rest to her wallet herself: no policy, no agent,
 *   no Ryntra in the way. SOL comes back unwrapped.
 */

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, type AddressLookupTableAccount } from "@solana/web3.js";

import {
  ALL_PERMISSIONS,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createSmartAccountInstruction,
  nextPolicySeed,
  ownerExecuteInstruction,
  settingsSyncInstruction,
  ssaAddress,
  type ProgramConfig,
  type SettingsState,
} from "./ssa.ts";
import { budgetProgramOf, budgetToken, copyChunks, copySalePolicyOf, heldAccountOf, mandatePolicy, openSalePolicyOf, payeeOf, salePolicyOf, termsRefusal, vaultIndexOf, type HeldCoin, type MandateTerms } from "./terms.ts";
import { INCOME_RESERVE_LAMPORTS, INCOME_VAULT_INDEX, incomeAccountOf, incomePolicyOf } from "./income.ts";

export type Cluster = "devnet" | "mainnet";

/** One mandate: the terms and the accounts they live in. Public data only. */
export type Mandate = Readonly<{
  cluster: Cluster;
  terms: MandateTerms;
  settings: PublicKey;
  vault: PublicKey;
  policy: PublicKey;
  policySeed: bigint;
  /** The vault's token account of the budget — the only account the agent may spend from. */
  budgetAccount: PublicKey;
  /** The sale's own policy, when the agent keeps the coin it buys (`terms.heldCoin`) and may sell it on its own. */
  salePolicy?: PublicKey | undefined;
  /** Her copy's sales' policies, one for each group of its coins (`terms.copyCoins`, `copyChunks`), in that order. */
  salePolicies?: readonly PublicKey[] | undefined;
  /** The income policy, when her income goes into her private balance by itself (`terms.income`). */
  incomePolicy?: PublicKey | undefined;
  /** The sale's policy of an agent that finds its coins by itself (`terms.openCoins`, `openSalePolicyOf`): any coin of its vault. */
  openSalePolicy?: PublicKey | undefined;
}>;

/** The person's smart account as the chain has it: none yet (the program's config names the next one), or hers. */
export type SmartAccount = Readonly<{ kind: "absent"; config: ProgramConfig }> | Readonly<{ kind: "present"; settings: PublicKey; state: SettingsState }>;

/**
 * The person's transactions, in the order they land: one when everything fits a packet (the devnet stand, a person who
 * already has a smart account), two otherwise — the account and the budget first, then the policy — both asked of her
 * wallet at once, one approval.
 */
export type EnablePlan = Readonly<{ mandate: Mandate; transactions: readonly (readonly TransactionInstruction[])[] }>;

/** The owner's canonical account of `mint` under the coin's token program — Token's unless named. */
export const tokenAccountOf = (owner: PublicKey, mint: PublicKey, program: PublicKey = TOKEN_PROGRAM_ID) => getAssociatedTokenAddressSync(mint, owner, true, program);

/** A token the agent buys for her: its mint, and its program when it is not Token's (a coin of Token-2022). */
export type ReceiveMint = PublicKey | Readonly<{ mint: PublicKey; program: PublicKey }>;

const receiveOf = (entry: ReceiveMint): Readonly<{ mint: PublicKey; program: PublicKey }> => (entry instanceof PublicKey ? { mint: entry, program: TOKEN_PROGRAM_ID } : entry);

/**
 * Turn the agent on: one transaction the person signs. `fund` moves that much of the budget's token into the vault;
 * `receiveMints` — the tokens the agent buys for her whose accounts she opens now (her own; their rent is hers and stays
 * hers); `agentFeeLamports` — SOL for the agent's network fees, when the person pays them.
 */
export function planEnable(
  input: Readonly<{ cluster: Cluster; terms: MandateTerms; account: SmartAccount; fund: bigint; nowSeconds: bigint; receiveMints?: readonly ReceiveMint[]; agentFeeLamports?: bigint }>,
): EnablePlan {
  const { terms } = input;
  const refusal = termsRefusal(terms, input.nowSeconds);
  if (refusal) throw new Error(`The mandate is not written: ${refusal}.`);
  if (input.fund < 0n) throw new Error("The budget moved in is not negative.");
  const human = terms.human;
  const instructions: TransactionInstruction[] = [];

  let settings: PublicKey;
  let policySeed: bigint;
  if (input.account.kind === "absent") {
    settings = ssaAddress.settings(input.account.config.smartAccountIndex + 1n);
    instructions.push(createSmartAccountInstruction({ creator: human, treasury: input.account.config.treasury, settings }));
    policySeed = 1n;
  } else {
    if (!input.account.state.signers.some((signer) => signer.key.equals(human)) || input.account.state.threshold !== 1 || input.account.state.timeLock !== 0) {
      throw new Error("The smart account is not one the person alone controls at once.");
    }
    settings = input.account.settings;
    policySeed = nextPolicySeed(input.account.state);
  }
  const vault = ssaAddress.vault(settings, vaultIndexOf(terms));
  const policy = ssaAddress.policy(settings, policySeed);
  const budgetProgram = budgetProgramOf(terms);
  const budgetAccount = tokenAccountOf(vault, terms.budgetMint, budgetProgram);

  instructions.push(createAssociatedTokenAccountIdempotentInstruction(human, budgetAccount, vault, terms.budgetMint, budgetProgram));
  if (input.fund > 0n) {
    if (terms.budgetMint.equals(NATIVE_MINT)) {
      instructions.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: budgetAccount, lamports: input.fund }), createSyncNativeInstruction(budgetAccount));
    } else {
      const decimals = budgetDecimalsOf(terms);
      instructions.push(createTransferCheckedInstruction(tokenAccountOf(human, terms.budgetMint, budgetProgram), terms.budgetMint, budgetAccount, human, input.fund, decimals, [], budgetProgram));
    }
  }
  const fixed = terms.fixedBuy;
  const held = terms.heldCoin;
  const receive = [...(input.receiveMints ?? []).map(receiveOf), ...(fixed ? [{ mint: fixed.outputMint, program: fixed.outputProgram ?? TOKEN_PROGRAM_ID }] : []), ...(held ? [held] : [])];
  /* With her income going private, what the agent brings her lands in the income vault — its accounts open instead. */
  const payee = payeeOf(terms);
  for (const { mint, program } of new Map(receive.map((entry) => [entry.mint.toBase58(), entry])).values()) {
    /* A coin the agent keeps lands in the budget's vault, never in the income vault: no account of it opens there. */
    if (!(terms.income && held && held.mint.equals(mint))) instructions.push(createAssociatedTokenAccountIdempotentInstruction(human, tokenAccountOf(payee, mint, program), payee, mint, program));
    /*
     * Jupiter's `route_v2` lands the output in the vault's own account of the mint first, then hands it on to her.
     * The coin the agent keeps lands there and stays, on either venue.
     */
    if (terms.venue.kind === "jupiter" || (held && held.mint.equals(mint))) instructions.push(createAssociatedTokenAccountIdempotentInstruction(human, tokenAccountOf(vault, mint, program), vault, mint, program));
  }
  if (input.agentFeeLamports && input.agentFeeLamports > 0n) instructions.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: terms.agent, lamports: input.agentFeeLamports }));

  /* An agent that finds its coins: its open sale's policy follows its buy's, the next seed, in the same approval. */
  if (terms.openCoins) return planOpenEnable({ ...input, instructions, settings, vault, policy, policySeed, budgetAccount });
  /* A copy's sales' policies follow its buy's, the next seeds of the same account, in the same approval. */
  if (terms.copyCoins) return withIncome(planCopyEnable({ ...input, instructions, settings, vault, policy, policySeed, budgetAccount }), terms, policySeed + 1n + BigInt(copyChunks(terms.copyCoins).length));
  /* The sale's policy follows the buy's, the next seed of the same account, in the same approval. */
  const salePolicy = terms.heldCoin ? ssaAddress.policy(settings, policySeed + 1n) : undefined;
  const saleCreate =
    terms.heldCoin && salePolicy
      ? settingsSyncInstruction({
          settings,
          rentPayer: human,
          signers: [human],
          policyAccounts: [salePolicy],
          actions: [
            {
              kind: "policyCreate",
              create: { seed: policySeed + 1n, policy: salePolicyOf(terms, { vault, budgetAccount }), signers: [{ key: terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: terms.expiresAt },
            },
          ],
        })
      : null;
  const policyCreate =
    settingsSyncInstruction({
      settings,
      rentPayer: human,
      signers: [human],
      policyAccounts: [policy],
      actions: [
        {
          kind: "policyCreate",
          create: {
            seed: policySeed,
            policy: mandatePolicy(terms, { vault, budgetAccount }),
            signers: [{ key: terms.agent, permissions: ALL_PERMISSIONS }],
            threshold: 1,
            start: null,
            expiresAt: terms.expiresAt,
          },
        },
      ],
    });
  const mandate: Mandate = { cluster: input.cluster, terms, settings, vault, policy, policySeed, budgetAccount, ...(salePolicy ? { salePolicy } : {}) };
  const sale: (readonly TransactionInstruction[])[] = saleCreate ? [[saleCreate]] : [];
  if (saleCreate && !fits(human, [saleCreate])) throw new Error("The mandate's sale policy does not fit one transaction.");
  const next = policySeed + (saleCreate ? 2n : 1n);
  if (fits(human, [...instructions, policyCreate])) return withIncome({ mandate, transactions: [[...instructions, policyCreate], ...sale] }, terms, next);
  if (!fits(human, [policyCreate]) || !fits(human, instructions)) throw new Error("The mandate's policy does not fit one transaction.");
  return withIncome({ mandate, transactions: [instructions, [policyCreate], ...sale] }, terms, next);
}

/**
 * Her income into her private balance by itself: the income vault's account of wrapped SOL opened and its reserve
 * put in (what a sale's SOL is unwrapped through, `./income.ts`), its account of the budget's coin when it is not SOL, and
 * the income policy at the next seed — its own transaction, in the same approval. Nothing when the terms have no income.
 */
function withIncome(plan: EnablePlan, terms: MandateTerms, seed: bigint): EnablePlan {
  const income = terms.income;
  if (!income) return plan;
  const { mandate } = plan;
  const human = terms.human;
  const incomePolicy = ssaAddress.policy(mandate.settings, seed);
  const setup: TransactionInstruction[] = [createAssociatedTokenAccountIdempotentInstruction(human, incomeAccountOf(income.vault, NATIVE_MINT), income.vault, NATIVE_MINT, TOKEN_PROGRAM_ID)];
  if (!terms.budgetMint.equals(NATIVE_MINT) && !terms.budgetCoin) setup.push(createAssociatedTokenAccountIdempotentInstruction(human, incomeAccountOf(income.vault, terms.budgetMint), income.vault, terms.budgetMint, TOKEN_PROGRAM_ID));
  setup.push(SystemProgram.transfer({ fromPubkey: human, toPubkey: income.vault, lamports: INCOME_RESERVE_LAMPORTS }));
  const create = incomePolicyCreate(mandate.settings, terms, incomePolicy, seed);
  if (!fits(human, [create])) throw new Error("The income policy does not fit one transaction.");
  const transactions = fits(human, [...setup, create]) ? [[...setup, create]] : [setup, [create]];
  return { mandate: { ...mandate, incomePolicy }, transactions: [...plan.transactions, ...transactions] };
}

/** The income policy written by her one signature — the agent its one signer, until the mandate's end. */
export function incomePolicyCreate(settings: PublicKey, terms: Pick<MandateTerms, "human" | "agent" | "expiresAt" | "income">, at: PublicKey, seed: bigint): TransactionInstruction {
  if (!terms.income) throw new Error("No income terms.");
  return settingsSyncInstruction({
    settings,
    rentPayer: terms.human,
    signers: [terms.human],
    policyAccounts: [at],
    actions: [{ kind: "policyCreate", create: { seed, policy: incomePolicyOf(terms.income), signers: [{ key: terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: terms.expiresAt } }],
  });
}

/**
 * Her copy turned on: what `planEnable` built (her account, the budget moved in, the agent's SOL), then the buy's
 * policy, then a sale's policy for each group of her coins at the next seeds — all asked of her wallet at once, one
 * approval. The vault's accounts of her coins are not opened now: the agent opens each, at its own cost, before its first
 * buy of that coin (the signer lets it open only the vault's or her own account), and her stop closes each to her.
 */
function planCopyEnable(
  input: Parameters<typeof planEnable>[0] & Readonly<{ instructions: readonly TransactionInstruction[]; settings: PublicKey; vault: PublicKey; policy: PublicKey; policySeed: bigint; budgetAccount: PublicKey }>,
): EnablePlan {
  const { terms, settings, vault, policy, policySeed, budgetAccount } = input;
  const human = terms.human;
  const create = (seed: bigint, at: PublicKey, rules: ReturnType<typeof mandatePolicy>) =>
    settingsSyncInstruction({
      settings,
      rentPayer: human,
      signers: [human],
      policyAccounts: [at],
      actions: [{ kind: "policyCreate", create: { seed, policy: rules, signers: [{ key: terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: terms.expiresAt } }],
    });
  const salePolicies = copyChunks(terms.copyCoins ?? []).map((_coins, chunk) => ssaAddress.policy(settings, policySeed + 1n + BigInt(chunk)));
  const policyCreate = create(policySeed, policy, mandatePolicy(terms, { vault, budgetAccount }));
  const sales = salePolicies.map((at, chunk) => [create(policySeed + 1n + BigInt(chunk), at, copySalePolicyOf(terms, { vault, budgetAccount }, chunk))]);
  if (sales.some((sale) => !fits(human, sale))) throw new Error("A sale's policy of the copy does not fit one transaction.");
  const mandate: Mandate = { cluster: input.cluster, terms, settings, vault, policy, policySeed, budgetAccount, salePolicies };
  if (fits(human, [...input.instructions, policyCreate])) return { mandate, transactions: [[...input.instructions, policyCreate], ...sales] };
  if (!fits(human, [policyCreate]) || !fits(human, input.instructions)) throw new Error("The mandate's policy does not fit one transaction.");
  return { mandate, transactions: [input.instructions, [policyCreate], ...sales] };
}

/**
 * An agent that finds its coins by itself, turned on: what `planEnable` built (her account, the budget moved into the
 * Scout's own vault, the agent's SOL), then the buy's policy, then the open sale's policy at the next seed — all asked of
 * her wallet at once, one approval. No account of a coin opens now: the agent opens the vault's own account of each coin it
 * finds, at its own cost, in the buy's transaction; her stop closes each to her.
 */
function planOpenEnable(
  input: Parameters<typeof planEnable>[0] & Readonly<{ instructions: readonly TransactionInstruction[]; settings: PublicKey; vault: PublicKey; policy: PublicKey; policySeed: bigint; budgetAccount: PublicKey }>,
): EnablePlan {
  const { terms, settings, vault, policy, policySeed, budgetAccount } = input;
  const human = terms.human;
  const create = (seed: bigint, at: PublicKey, rules: ReturnType<typeof mandatePolicy>) =>
    settingsSyncInstruction({
      settings,
      rentPayer: human,
      signers: [human],
      policyAccounts: [at],
      actions: [{ kind: "policyCreate", create: { seed, policy: rules, signers: [{ key: terms.agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: terms.expiresAt } }],
    });
  const openSalePolicy = ssaAddress.policy(settings, policySeed + 1n);
  const policyCreate = create(policySeed, policy, mandatePolicy(terms, { vault, budgetAccount }));
  const saleCreate = create(policySeed + 1n, openSalePolicy, openSalePolicyOf(terms, { vault, budgetAccount }));
  if (!fits(human, [saleCreate])) throw new Error("The open sale's policy does not fit one transaction.");
  const mandate: Mandate = { cluster: input.cluster, terms, settings, vault, policy, policySeed, budgetAccount, openSalePolicy };
  if (fits(human, [...input.instructions, policyCreate])) return { mandate, transactions: [[...input.instructions, policyCreate], [saleCreate]] };
  if (!fits(human, [policyCreate]) || !fits(human, input.instructions)) throw new Error("The mandate's policy does not fit one transaction.");
  return { mandate, transactions: [input.instructions, [policyCreate], [saleCreate]] };
}

/**
 * Which of her copy's sales' policies this is — its group's index (`copyChunks`) — or null: no copy, another
 * policy, or a mandate whose sales' policies are not one for each group of its coins.
 */
export function copySaleChunk(mandate: Pick<Mandate, "terms" | "salePolicies">, policy: PublicKey): number | null {
  const coins = mandate.terms.copyCoins;
  const policies = mandate.salePolicies;
  if (!coins || !policies || policies.length !== copyChunks(coins).length) return null;
  const at = policies.findIndex((entry) => entry.equals(policy));
  return at < 0 ? null : at;
}

/** Whether these instructions make one transaction within the packet ceiling. */
export function fits(payer: PublicKey, instructions: readonly TransactionInstruction[]): boolean {
  try {
    return wireSize(unsignedTransaction(payer, instructions, PublicKey.default.toBase58())) <= MAX_TRANSACTION_BYTES;
  } catch {
    /* web3.js refuses to serialize a message over the ceiling. */
    return false;
  }
}

/**
 * Stop the agent: the policy removed — and the sale's, when it has one; and every sale's policy of her
 * copy. Their rent goes back to the person who paid it.
 */
export function planStop(mandate: Mandate): readonly TransactionInstruction[] {
  const human = mandate.terms.human;
  const policies = [mandate.policy, ...(mandate.salePolicy ? [mandate.salePolicy] : []), ...(mandate.salePolicies ?? []), ...(mandate.openSalePolicy ? [mandate.openSalePolicy] : []), ...(mandate.incomePolicy ? [mandate.incomePolicy] : [])];
  return [settingsSyncInstruction({ settings: mandate.settings, rentPayer: human, signers: [human], policyAccounts: policies, actions: policies.map((policy) => ({ kind: "policyRemove" as const, policy })) })];
}

/** The coin the agent kept for her in the vault, as her withdraw takes it back. */
export type HeldBalance = Pick<HeldCoin, "mint" | "program"> & Readonly<{ decimals: number; balance: bigint; transferFee?: boolean | undefined }>;

/**
 * Take the coin the agent kept back, as the settings signer: all of it to her own account of it, then the
 * vault's account closed to her (its rent was hers). A coin with a transfer fee keeps what it withheld in the account: that
 * share is swept to the mint first, as with a coin she sold (`planWithdraw`).
 */
export function planWithdrawHeld(mandate: Mandate, held: HeldBalance): readonly TransactionInstruction[] {
  const human = mandate.terms.human;
  const account = heldAccountOf(mandate.vault, held);
  const inner: TransactionInstruction[] = [];
  if (held.balance > 0n) inner.push(createTransferCheckedInstruction(account, held.mint, tokenAccountOf(human, held.mint, held.program), mandate.vault, held.balance, held.decimals, [], held.program));
  inner.push(createCloseAccountInstruction(account, human, mandate.vault, [], held.program));
  const sweep = held.transferFee ? [createHarvestWithheldTokensToMintInstruction(held.mint, [account], held.program)] : [];
  return [createAssociatedTokenAccountIdempotentInstruction(human, tokenAccountOf(human, held.mint, held.program), human, held.mint, held.program), ...sweep, ownerExecuteInstruction({ settings: mandate.settings, signer: human, instructions: inner, accountIndex: vaultIndexOf(mandate.terms) })];
}

/** What the income vault holds — its accounts of coins (with what is left in them) and its own SOL. */
export type IncomeHoldings = Readonly<{
  coins: readonly Readonly<{ mint: PublicKey; program: PublicKey; decimals: number; balance: bigint }>[];
  /** Whether its account of wrapped SOL is open (its lamports — rent and any wrapped SOL — go back to her on close). */
  wrapped: boolean;
  lamports: bigint;
}>;

/**
 * The income vault emptied to her, as the settings signer, when her agent stops: what a trade gave over its
 * minimum since the last deposit, the rent of its accounts and its reserve. The vault keeps nothing; no policy, no agent.
 */
export function planIncomeWithdraw(mandate: Mandate, holdings: IncomeHoldings): readonly TransactionInstruction[] {
  const income = mandate.terms.income;
  if (!income) return [];
  const human = mandate.terms.human;
  const before: TransactionInstruction[] = [];
  const inner: TransactionInstruction[] = [];
  for (const coin of holdings.coins) {
    const account = incomeAccountOf(income.vault, coin.mint, coin.program);
    if (coin.balance > 0n) {
      before.push(createAssociatedTokenAccountIdempotentInstruction(human, tokenAccountOf(human, coin.mint, coin.program), human, coin.mint, coin.program));
      inner.push(createTransferCheckedInstruction(account, coin.mint, tokenAccountOf(human, coin.mint, coin.program), income.vault, coin.balance, coin.decimals, [], coin.program));
    }
    inner.push(createCloseAccountInstruction(account, human, income.vault, [], coin.program));
  }
  if (holdings.wrapped) inner.push(createCloseAccountInstruction(incomeAccountOf(income.vault, NATIVE_MINT), human, income.vault, [], TOKEN_PROGRAM_ID));
  if (holdings.lamports > 0n) inner.push(SystemProgram.transfer({ fromPubkey: income.vault, toPubkey: human, lamports: holdings.lamports }));
  if (!inner.length) return [];
  return [...before, ownerExecuteInstruction({ settings: mandate.settings, signer: human, instructions: inner, accountIndex: INCOME_VAULT_INDEX })];
}

/**
 * Take the rest back, as the settings signer: SOL — the vault's wSOL account closed straight into her wallet (all of it,
 * unwrapped, its rent too); USDC or a coin she gave to sell — the balance to her account, then the empty account closed to
 * her. A coin with a transfer fee keeps what it withheld in the account, and the program closes no such account: that
 * share is swept to the coin's mint first — anyone may, and nothing moves to anyone.
 */
export function planWithdraw(mandate: Mandate, balance: bigint, options: Readonly<{ keepOpen?: boolean }> = {}): readonly TransactionInstruction[] {
  const human = mandate.terms.human;
  const mint = mandate.terms.budgetMint;
  const program = budgetProgramOf(mandate.terms);
  const inner: TransactionInstruction[] = [];
  /* A coin's account a working agent still routes its buys through stays open — it is emptied, not closed. */
  const keep = Boolean(options.keepOpen) && !mint.equals(NATIVE_MINT);
  if (!mint.equals(NATIVE_MINT) && balance > 0n) {
    inner.push(createTransferCheckedInstruction(mandate.budgetAccount, mint, tokenAccountOf(human, mint, program), mandate.vault, balance, budgetDecimalsOf(mandate.terms), [], program));
  }
  if (!keep) inner.push(createCloseAccountInstruction(mandate.budgetAccount, human, mandate.vault, [], program));
  if (!inner.length) return [];
  const before = mint.equals(NATIVE_MINT) ? [] : [createAssociatedTokenAccountIdempotentInstruction(human, tokenAccountOf(human, mint, program), human, mint, program)];
  const sweep = !keep && mandate.terms.budgetCoin?.transferFee ? [createHarvestWithheldTokensToMintInstruction(mint, [mandate.budgetAccount], program)] : [];
  return [...before, ...sweep, ownerExecuteInstruction({ settings: mandate.settings, signer: human, instructions: inner, accountIndex: vaultIndexOf(mandate.terms) })];
}

/**
 * Part of the budget back while another budget of the same smart account still lives on its account
 * (`./shared-vault.server.ts`): `amount` to her, as the settings signer, and the account stays open. SOL lands in her own
 * account of wrapped SOL and — `unwrap` — that account is closed into her wallet, all of it SOL (what else of hers was
 * wrapped there with it); USDC or a coin — into her own account of it.
 */
export function planWithdrawPart(mandate: Mandate, amount: bigint, options: Readonly<{ unwrap: boolean }>): readonly TransactionInstruction[] {
  if (amount <= 0n) return [];
  const mint = mandate.terms.budgetMint;
  if (!mint.equals(NATIVE_MINT)) return planWithdraw(mandate, amount, { keepOpen: true });
  const human = mandate.terms.human;
  const hers = tokenAccountOf(human, NATIVE_MINT);
  return [
    createAssociatedTokenAccountIdempotentInstruction(human, hers, human, NATIVE_MINT, TOKEN_PROGRAM_ID),
    ownerExecuteInstruction({ settings: mandate.settings, signer: human, instructions: [createTransferCheckedInstruction(mandate.budgetAccount, NATIVE_MINT, hers, mandate.vault, amount, budgetDecimalsOf(mandate.terms), [], TOKEN_PROGRAM_ID)], accountIndex: vaultIndexOf(mandate.terms) }),
    ...(options.unwrap ? [createCloseAccountInstruction(hers, human, human)] : []),
  ];
}

/** The decimals of the budget's token: SOL's or USDC's, or the coin's own. */
function budgetDecimalsOf(terms: MandateTerms): number {
  if (terms.budgetCoin) return terms.budgetCoin.decimals;
  return budgetToken(terms.budgetMint)!.decimals;
}

/** Stop and take the rest back in one signature. */
export function planStopAndWithdraw(mandate: Mandate, balance: bigint): readonly TransactionInstruction[] {
  return [...planStop(mandate), ...planWithdraw(mandate, balance)];
}

/** A v0 transaction for one payer, unsigned. */
export function unsignedTransaction(payer: PublicKey, instructions: readonly TransactionInstruction[], blockhash: string, lookupTables: readonly AddressLookupTableAccount[] = []): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [...instructions] }).compileToV0Message([...lookupTables]);
  return new VersionedTransaction(message);
}

/** Solana's packet ceiling for one serialized transaction. */
export const MAX_TRANSACTION_BYTES = 1_232;

export const wireSize = (transaction: VersionedTransaction) => transaction.serialize().length;

/**
 * What the person signs for the futures agent: turn it on, and stop it. One approval of her wallet each; nothing here
 * holds or asks for a key.
 *
 * - **Enable.** Her smart account (created in the same approval when she has none), her USDC moved into its futures vault,
 *   the vault's TP/SL account (its rent is hers), and — as the vault, with her signature as the settings signer — the
 *   deposit into Phoenix, the swap lock, and the agent's key named the trader's delegate; then the return policy and the
 *   SOL the agent's network fees take. Phoenix's registration of the vault's trader account goes before it, built and sent
 *   by Phoenix (`./register.ts`).
 * - **Stop.** As the vault: the delegate back to the vault — from that instruction on the agent's key trades nothing.
 *   No position standing: everything out of Phoenix and every USDC of the vault to her, the return policy removed — all
 *   in the same approval (`planHerWithdraw`), no Ryntra after it. A position standing: every TP/SL cancelled and the
 *   position closed (`planStop`); what the close leaves free comes home by the agent's return policy at once (the only
 *   thing the key can still do), or by her next tap of the same button — then the first case — with no Ryntra at all.
 *   Phoenix's withdrawal names its amount, and what a close leaves is known only once it lands: that is why a standing
 *   position takes the two steps.
 *
 * Every instruction Phoenix's SDK builds for the vault comes in from the caller and is held here to exactly the action:
 * the deposit and the withdrawal by the collateral's own check, with the vault in the wallet's place
 * (`collateralCallsOnly`). The transactions are laid out in order, each within the packet's ceiling, all signed at once.
 */

import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

import { fits } from "../mandate/human.ts";
import { createSmartAccountInstruction, nextPolicySeed, ownerExecuteInstruction, settingsSyncInstruction, ssaAddress, type ProgramConfig, type SettingsState } from "../mandate/ssa.ts";
import { collateralCallsOnly } from "../phoenix/collateral.ts";
import { lockSwapInstruction } from "../phoenix/delegate.ts";
import type { TxView } from "../solana/v1-tx.ts";
import { FUTURES_VAULT_FIRST, PHOENIX, PHOENIX_USD, USDC, futuresAccountsOf, type FuturesAccounts } from "./accounts.ts";
import { USDC_DECIMALS, delegateInstruction, returnPolicyOf, toHerInstruction } from "./policy.ts";
import { termsRefusal, type FuturesTerms } from "./terms.ts";

/** The person's smart account as the chain has it: none yet (the program's config names the next), or hers. */
export type SmartAccount = Readonly<{ kind: "absent"; config: ProgramConfig }> | Readonly<{ kind: "present"; settings: PublicKey; state: SettingsState }>;


/** A view of instructions as the collateral's check reads a transaction: the vault as payer and its one signer. */
function vaultView(vault: PublicKey, instructions: readonly TransactionInstruction[]): TxView {
  return {
    format: "legacy",
    payer: vault.toBase58(),
    lifetime: "",
    config: null,
    instructions: instructions.map((ix) => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((key) => ({ pubkey: key.pubkey.toBase58(), isSigner: key.isSigner, isWritable: key.isWritable })), data: Buffer.from(ix.data) })),
  };
}

/**
 * The deposit's or the withdrawal's instructions as the SDK built them for the vault, held to the action: the account
 * openings it adds are dropped (they would pay from the vault; she opens them at enable), and what stays must be exactly
 * Ember's and Phoenix's instructions — and, for a withdrawal, the approval — for this amount between the vault's own
 * accounts. Throws with the reason otherwise.
 */
export function vaultCollateral(action: "deposit" | "withdraw", vault: PublicKey, amountMicro: bigint, built: readonly TransactionInstruction[]): readonly TransactionInstruction[] {
  const kept = built.filter((ix) => ix.programId.toBase58() !== "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const check = collateralCallsOnly(vaultView(vault, kept), { action, owner: vault.toBase58(), amountMicro });
  if (!check.ok) throw new Error(`The vault's ${action} is not as built here: ${check.reason}`);
  return kept;
}

/** The record of one futures agent: its terms and the public addresses it lives at. */
export type FuturesAgent = Readonly<{ terms: FuturesTerms } & FuturesAccounts>;

export type EnablePlan = Readonly<{ agent: FuturesAgent; transactions: readonly (readonly TransactionInstruction[])[] }>;

/** Instructions in order, as few transactions as the packet's ceiling allows; one instruction too large alone throws. */
export function packed(payer: PublicKey, instructions: readonly TransactionInstruction[]): readonly (readonly TransactionInstruction[])[] {
  const out: TransactionInstruction[][] = [];
  let current: TransactionInstruction[] = [];
  for (const instruction of instructions) {
    if (fits(payer, [...current, instruction])) {
      current.push(instruction);
      continue;
    }
    if (current.length === 0 || !fits(payer, [instruction])) throw new Error("An instruction does not fit a transaction on its own.");
    out.push(current);
    current = [instruction];
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * Turn the futures agent on. `deposit` — the SDK's deposit of `terms.marginMicro` for the vault (Ember, then Phoenix);
 * `createConditional` — the SDK's opening of the vault's TP/SL account, paid by her, or null when the account is there;
 * `agentLamports` — SOL she gives the agent's key for its network fees. `maxLeverage` — the market's own most.
 */
export function planEnable(
  input: Readonly<{
    terms: FuturesTerms;
    account: SmartAccount;
    nowSeconds: bigint;
    maxLeverage: number | null;
    deposit: readonly TransactionInstruction[];
    createConditional: TransactionInstruction | null;
    agentLamports: bigint;
    /** The vault this agent lives in: the first of the band she does not use (`./accounts.ts`). */
    vaultIndex?: number;
  }>,
): EnablePlan {
  const { terms } = input;
  const refusal = termsRefusal(terms, input.nowSeconds, input.maxLeverage);
  if (refusal) throw new Error(`The futures budget is not written: ${refusal}.`);
  if (input.agentLamports < 0n) throw new Error("The agent's SOL is not negative.");
  const human = terms.human;
  const head: TransactionInstruction[] = [];
  let settings: PublicKey;
  let policySeed: bigint;
  if (input.account.kind === "absent") {
    settings = ssaAddress.settings(input.account.config.smartAccountIndex + 1n);
    head.push(createSmartAccountInstruction({ creator: human, treasury: input.account.config.treasury, settings }));
    policySeed = 1n;
  } else {
    const state = input.account.state;
    if (!state.signers.some((signer) => signer.key.equals(human)) || state.threshold !== 1 || state.timeLock !== 0) throw new Error("The smart account is not one the person alone controls at once.");
    settings = input.account.settings;
    policySeed = nextPolicySeed(state);
  }
  const accounts = futuresAccountsOf(settings, human, policySeed, input.vaultIndex ?? FUTURES_VAULT_FIRST);
  const deposit = vaultCollateral("deposit", accounts.vault, terms.marginMicro, input.deposit);
  if (input.createConditional) conditionalOpeningOk(input.createConditional, accounts, human);

  const budget: TransactionInstruction[] = [
    ...head,
    createAssociatedTokenAccountIdempotentInstruction(human, accounts.vaultUsdc, accounts.vault, USDC),
    createAssociatedTokenAccountIdempotentInstruction(human, accounts.vaultPhoenixUsd, accounts.vault, PHOENIX_USD),
    createTransferCheckedInstruction(accounts.humanUsdc, USDC, accounts.vaultUsdc, human, terms.marginMicro, USDC_DECIMALS),
    ...(input.createConditional ? [input.createConditional] : []),
    /* As the vault: the money into Phoenix, the swap lock (the registration sets it too — set again, never assumed), the agent named. */
    ownerExecuteInstruction({ settings, signer: human, accountIndex: accounts.vaultIndex, instructions: [...deposit, lockSwapInstruction(accounts.vault.toBase58()), delegateInstruction(accounts, terms.agent)] }),
  ];
  const policy = settingsSyncInstruction({
    settings,
    rentPayer: human,
    signers: [human],
    actions: [{ kind: "policyCreate", create: { seed: policySeed, policy: returnPolicyOf(accounts), signers: [{ key: terms.agent, permissions: 7 }], threshold: 1, start: null, expiresAt: null } }],
    policyAccounts: [accounts.policy],
  });
  const tail: TransactionInstruction[] = [policy, ...(input.agentLamports > 0n ? [SystemProgram.transfer({ fromPubkey: human, toPubkey: terms.agent, lamports: input.agentLamports })] : [])];
  return { agent: { terms, ...accounts }, transactions: packed(human, [...budget, ...tail]) };
}

/** The SDK's opening of the TP/SL account: Phoenix's, paid by her, for the vault's own trader account. */
function conditionalOpeningOk(instruction: TransactionInstruction, accounts: FuturesAccounts, human: PublicKey): void {
  const at = (index: number) => instruction.keys[index]?.pubkey;
  const ok = instruction.programId.equals(PHOENIX) && at(3)?.equals(human) && instruction.keys[3]!.isSigner && at(5)?.equals(accounts.trader) && at(6)?.equals(accounts.conditional) && instruction.keys.every((key) => !key.isSigner || key.pubkey.equals(human));
  if (!ok) throw new Error("The TP/SL account's opening is not the vault's own, paid by the person.");
}

/**
 * Her stop, as the vault: the delegate back to the vault first — from there on the agent's key moves nothing in Phoenix —
 * then `close`, the SDK's cancels of every TP/SL and the reduce-only close of the whole position, built for the vault as
 * its own signer (empty when there is no position). One execution; the packet laid out as the enable's.
 */
export function planStop(agent: FuturesAgent, close: readonly TransactionInstruction[]): readonly (readonly TransactionInstruction[])[] {
  for (const instruction of close) {
    if (!instruction.programId.equals(PHOENIX)) throw new Error("A step of the stop is not Phoenix's own.");
    if (instruction.keys.some((key) => key.isSigner && !key.pubkey.equals(agent.vault))) throw new Error("A step of the stop is signed by someone other than the vault.");
    if (!instruction.keys.some((key) => key.pubkey.equals(agent.trader))) throw new Error("A step of the stop is not on the vault's own trader account.");
  }
  const execution = ownerExecuteInstruction({ settings: agent.settings, signer: agent.terms.human, accountIndex: agent.vaultIndex, instructions: [delegateInstruction(agent, agent.vault), ...close] });
  return packed(agent.terms.human, [execution]);
}

/**
 * Her own withdrawal, with no Ryntra in the way — her stop when no position stands: as the vault, the delegate back to
 * the vault, `freeMicro` out of Phoenix (the SDK's withdrawal, held to the amount) and everything the vault holds in USDC
 * to her own account; then the return policy removed — its rent comes back to her. `vaultUsdcMicro` — what already waits
 * in the vault's USDC account; `handBack: false` — no trader account to hand back (her approval stopped before it).
 */
export function planHerWithdraw(agent: FuturesAgent, input: Readonly<{ freeMicro: bigint; vaultUsdcMicro: bigint; withdraw: readonly TransactionInstruction[]; removePolicy: boolean; handBack?: boolean }>): readonly (readonly TransactionInstruction[])[] {
  const inner: TransactionInstruction[] = input.handBack === false ? [] : [delegateInstruction(agent, agent.vault)];
  if (input.freeMicro > 0n) inner.push(...vaultCollateral("withdraw", agent.vault, input.freeMicro, input.withdraw));
  const home = input.freeMicro + input.vaultUsdcMicro;
  if (home > 0n) inner.push(toHerInstruction(agent, home));
  const execution = inner.length > 0 ? [ownerExecuteInstruction({ settings: agent.settings, signer: agent.terms.human, accountIndex: agent.vaultIndex, instructions: inner })] : [];
  const remove = input.removePolicy ? [settingsSyncInstruction({ settings: agent.settings, rentPayer: agent.terms.human, signers: [agent.terms.human], actions: [{ kind: "policyRemove", policy: agent.policy }], policyAccounts: [agent.policy] })] : [];
  if (execution.length === 0 && remove.length === 0) throw new Error("Nothing of hers is left to bring home.");
  return packed(agent.terms.human, [...execution, ...remove]);
}


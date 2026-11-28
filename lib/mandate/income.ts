/**
 * The bots' income goes into the person's private balance by itself: the «income» policy of her smart account.
 *
 * Until now what the agent earned for her — a regular buy's coin, the money of its own exit, a copy's sale — landed in her
 * wallet, and «Hide» was one more signature of hers. Here it lands in a vault of her smart account kept for it
 * (`INCOME_VAULT_INDEX`, apart from the budget's 0), and in the same transaction a second execution — under this policy —
 * puts it into her private balance on Helius Privacy Rings. The ring's `deposit` needs no proof and no key of hers: the
 * depositor names the recipient's `owner_hash` in the clear, and the program builds the note from it (spec, `deposit`).
 *
 * The policy holds, on chain:
 * - **only the ring's deposit, from the income vault, to her own private address:** the deposit's bytes are pinned from
 *   the tag to the recipient — one asset, one note, the view tag and the `owner_hash` of her registry record, no memo. A
 *   stolen agent key can put what lies in the income vault into her private balance, and nowhere else;
 * - **SOL as SOL:** a sale's money comes as wrapped SOL; the ring takes SOL as lamports. So the vault's one account of
 *   wrapped SOL may be closed into the vault itself and opened again, paid by the vault — the vault keeps a reserve
 *   (`INCOME_RESERVE_LAMPORTS`) so that it never ends below rent;
 * - **no spending limit:** the program then tracks no account of the vault (`account_tracking.rs` runs only for a
 *   policy with limits), which is what lets the wrapped SOL account close. Nothing in the policy can send a lamport or a
 *   coin anywhere but into the ring for her, so there is no limit to keep.
 *
 * `owner_hash` is read from the chain, never taken from a caller: `Poseidon(hash_bytes(0x53 ‖ wallet), nullifier_pk)` with
 * the nullifier key of her record in the ring's registry (`helius-labs/privacy-rings`, `keypair/src/hash.rs`,
 * `hasher/src/primitives/hash_bytes.rs`; checked against the SDK's own `ownerHash()` on devnet). The default ring tags each
 * note by its owner's Ed25519 key, so the view tag is her wallet's 32 bytes.
 *
 * Pure: the server, the agent's signer and the tests share it. It signs nothing and sends nothing.
 */

import { createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { poseidon2 } from "poseidon-lite";

import { instructionRefusal, type AccountFacts, type InnerInstruction } from "./judge.ts";
import {
  NATIVE_MINT,
  SSA_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  policyExecuteInstruction,
  readPolicyExecute,
  ssaAddress,
  type AccountConstraint,
  type DataConstraint,
  type InstructionConstraint,
  type PolicyExecuteView,
  type ProgramInteractionPolicy,
} from "./ssa.ts";

/* ------------------------------------------------------------------ the ring */

/** Helius Privacy Rings: the pool and the users' registry — one address on both networks (`helius-truth` §10). */
export const RING_PROGRAM_ID = new PublicKey("ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW");
export const RING_REGISTRY_ID = new PublicKey("regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** `deposit` — the ring's instruction tag 15: a public deposit without a proof. */
export const RING_DEPOSIT_TAG = 15;
const USER_RECORD_SEED = new TextEncoder().encode("zolana/registry/v0");
const USER_RECORD_DISCRIMINATOR = 1;
/** discriminator 1 · owner 32 · bump 1 · nullifier key 32 · viewing key 33 · merge scheme 1 */
const USER_RECORD_BYTES = 100;
const NULLIFIER_AT = 34;
/** `'S'` — the tag of a Solana owner identity in `hash_bytes`. */
const SOLANA_OWNER_TAG = 0x53;

const utf8 = (text: string) => new TextEncoder().encode(text);

/** The ring's SOL interface, `["sol_interface", [0]]` — the account deposited lamports go into (the ring's own constant; `income.test.mjs` derives it). */
export const RING_SOL_INTERFACE = new PublicKey("CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE");

/** The ring's state tree `id` — the SDK's default is 0 on both networks. */
export function ringTree(id = 0): PublicKey {
  return PublicKey.findProgramAddressSync([utf8("tree"), Uint8Array.of(id & 0xff, (id >> 8) & 0xff)], RING_PROGRAM_ID)[0];
}

/** The ring's vault of a coin — `["spl_asset_vault", mint]` — and its bump, which the deposit names. */
export function ringCoinVault(mint: PublicKey): Readonly<{ address: PublicKey; bump: number }> {
  const [address, bump] = PublicKey.findProgramAddressSync([utf8("spl_asset_vault"), mint.toBytes()], RING_PROGRAM_ID);
  return { address, bump };
}

/** Her record in the ring's registry: where the private address of a wallet lives. */
export const userRecordOf = (owner: PublicKey): PublicKey => PublicKey.findProgramAddressSync([USER_RECORD_SEED, owner.toBytes()], RING_REGISTRY_ID)[0];

/** The nullifier key of her record, read from its bytes; null when the data is not her record. */
export function readUserRecord(data: Uint8Array | undefined, owner: PublicKey): Readonly<{ nullifier: Uint8Array }> | null {
  if (!data || data.length < USER_RECORD_BYTES || data[0] !== USER_RECORD_DISCRIMINATOR) return null;
  if (!new PublicKey(data.subarray(1, 33)).equals(owner)) return null;
  return { nullifier: Uint8Array.from(data.subarray(NULLIFIER_AT, NULLIFIER_AT + 32)) };
}

/* ------------------------------------------------------------------ owner hash */

const BN254 = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const fieldOf = (bytes: Uint8Array): bigint => bytes.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);
const bytes32 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  for (let i = 31, v = value; i >= 0; i -= 1, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
};

/**
 * The owner hash of a Solana wallet's private address: `Poseidon(identity, nullifier_pk)`, where `identity` is
 * `hash_bytes_33(0x53 ‖ wallet)` — the 33 bytes packed into 31-byte big-endian chunks and folded with Poseidon.
 */
export function ownerHashOf(owner: PublicKey, nullifier: Uint8Array): Uint8Array {
  if (nullifier.length !== 32) throw new Error("a nullifier key is 32 bytes");
  const tagged = Uint8Array.from([SOLANA_OWNER_TAG, ...owner.toBytes()]);
  const identity = poseidon2([fieldOf(tagged.subarray(0, 31)), fieldOf(tagged.subarray(31))]);
  const key = fieldOf(nullifier);
  if (key >= BN254) throw new Error("the nullifier key is not a field element");
  return bytes32(poseidon2([identity, key]));
}

/* ------------------------------------------------------------------ the income vault and its terms */

/**
 * The vault her income waits in for the instant between the trade and the deposit — apart from the budget's (0), the
 * ladders' (100–199) and the grids' (200–254).
 */
export const INCOME_VAULT_INDEX = 99;

/** What the income vault keeps of its own SOL, so that it never ends a transaction below rent: an account with no data. */
export const INCOME_RESERVE_LAMPORTS = 890_880n;

export const incomeVaultOf = (settings: PublicKey): PublicKey => ssaAddress.vault(settings, INCOME_VAULT_INDEX);

/** The income vault's own account of a coin — where a trade's output lands. */
export const incomeAccountOf = (vault: PublicKey, mint: PublicKey, program: PublicKey = TOKEN_PROGRAM_ID): PublicKey => getAssociatedTokenAddressSync(mint, vault, true, program);

/** The income terms of a mandate: the income vault, and her private address as the ring's deposit names it. */
export type IncomeTerms = Readonly<{ vault: PublicKey; ownerHash: Uint8Array; viewTag: Uint8Array }>;

/** Her income terms, read from her registry record; null when her wallet has no private balance. */
export function incomeTermsOf(input: Readonly<{ settings: PublicKey; owner: PublicKey; record: Uint8Array | undefined }>): IncomeTerms | null {
  const read = readUserRecord(input.record, input.owner);
  if (!read) return null;
  return { vault: incomeVaultOf(input.settings), ownerHash: ownerHashOf(input.owner, read.nullifier), viewTag: input.owner.toBytes() };
}

/* ------------------------------------------------------------------ the deposit */

/** Where the deposit keeps what the policy pins: the head (tag, one asset, its kind), then one entry. */
export const DEPOSIT_LAYOUT = Object.freeze({
  sol: { head: 5, viewTag: 5, ownerHash: 37, amount: 69, memo: 77, size: 78 },
  /* The coin's asset kind carries the ring vault's bump at 3: the policy pins 0..3 and 4.. around it. */
  coin: { head: 3, bump: 3, entry: 4, viewTag: 6, ownerHash: 38, amount: 70, memo: 78, size: 79 },
});

/** The deposit's accounts: tree, depositor, the ring itself, then SOL's (system, interface) or a coin's four. */
export const DEPOSIT_ACCOUNTS = Object.freeze({ tree: 0, depositor: 1, ring: 2, sol: { system: 3, solInterface: 4 }, coin: { tokenProgram: 3, mint: 4, source: 5, coinVault: 6 } });

const u64le = (value: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt.asUintN(64, value), true);
  return out;
};

/**
 * The ring's `deposit` of one note to one recipient: SOL from the depositor's lamports, or a coin from `source` — a token
 * account the depositor is the authority of. The bytes are the SDK's own (`instruction/deposit.rs`, `spr@0.9.0-alpha`).
 */
export function ringDepositInstruction(
  input: Readonly<{ depositor: PublicKey; ownerHash: Uint8Array; viewTag: Uint8Array; amount: bigint; coin?: Readonly<{ mint: PublicKey; program: PublicKey; source: PublicKey }> | undefined; tree?: PublicKey }>,
): TransactionInstruction {
  if (input.ownerHash.length !== 32 || input.viewTag.length !== 32) throw new Error("the recipient is 32 + 32 bytes");
  if (input.amount <= 0n || input.amount > (1n << 64n) - 1n) throw new Error("a deposit is above zero and a u64");
  const meta = (pubkey: PublicKey, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });
  const head = [meta(input.tree ?? ringTree(), true), meta(input.depositor, true, true), meta(RING_PROGRAM_ID, false)];
  const entry = [...input.viewTag, ...input.ownerHash, ...u64le(input.amount), 0];
  if (!input.coin) {
    return new TransactionInstruction({
      programId: RING_PROGRAM_ID,
      keys: [...head, meta(SystemProgram.programId, false), meta(RING_SOL_INTERFACE, true)],
      data: Buffer.from([RING_DEPOSIT_TAG, 1, 0, 1, 0, ...entry]),
    });
  }
  const vault = ringCoinVault(input.coin.mint);
  return new TransactionInstruction({
    programId: RING_PROGRAM_ID,
    keys: [...head, meta(input.coin.program, false), meta(input.coin.mint, false), meta(input.coin.source, true), meta(vault.address, true)],
    data: Buffer.from([RING_DEPOSIT_TAG, 1, 1, vault.bump, 1, 0, ...entry]),
  });
}

/* ------------------------------------------------------------------ the policy */

const keys = (index: number, ...pinned: PublicKey[]): AccountConstraint => ({ index, rule: { kind: "keys", keys: pinned }, owner: null });
const slice = (offset: number, bytes: Uint8Array): DataConstraint => ({ offset, value: { kind: "bytes", value: bytes }, operator: "equals" });
const byte = (offset: number, value: number): DataConstraint => ({ offset, value: { kind: "u8", value }, operator: "equals" });

/** The policy's constraints, in the order the agent names them. */
export const INCOME_RULE = Object.freeze({ depositSol: 0, depositCoin: 1, closeWrapped: 2, openWrapped: 3 });

const TOKEN_CLOSE_ACCOUNT = 9;
const ATA_CREATE_IDEMPOTENT = 1;

/**
 * The income policy: four instructions, nothing else, for the income vault alone.
 * 0. the ring's SOL deposit — one note, to her private address (tag, one SOL asset, one entry, her view tag and owner hash);
 * 1. the ring's coin deposit — the same, of any coin the ring takes (the ring's vault bump at byte 3 is the coin's own);
 * 2. the income vault's account of wrapped SOL closed into the income vault (the lamports the ring then takes);
 * 3. the same account opened again (its address names its owner, its coin and its program — the ATA program checks it).
 * No spending limit: no account of the vault is tracked, and none needs to be — nothing here pays anyone but her.
 *
 * What is left unpinned, on purpose, to fit the packet: the
 * depositor and the reopening's payer — only a signer of the transaction can be either, and the only signers are the
 * income vault and the agent's own key; the tree — the ring takes only its own; the memo — clear text the program
 * commits nowhere. The agent's signer holds them all the same (`incomeRefusal`).
 */
export function incomePolicyOf(income: IncomeTerms): ProgramInteractionPolicy {
  const recipient = Uint8Array.from([...income.viewTag, ...income.ownerHash]);
  const wrapped = incomeAccountOf(income.vault, NATIVE_MINT);
  const coin = DEPOSIT_LAYOUT.coin;
  const constraints: InstructionConstraint[] = [
    { programId: RING_PROGRAM_ID, accounts: [], data: [slice(0, Uint8Array.from([RING_DEPOSIT_TAG, 1, 0, 1, 0, ...recipient]))] },
    { programId: RING_PROGRAM_ID, accounts: [], data: [slice(0, Uint8Array.of(RING_DEPOSIT_TAG, 1, 1)), slice(coin.entry, Uint8Array.from([1, 0, ...recipient]))] },
    { programId: TOKEN_PROGRAM_ID, accounts: [keys(0, wrapped), keys(1, income.vault)], data: [byte(0, TOKEN_CLOSE_ACCOUNT)] },
    { programId: ASSOCIATED_TOKEN_PROGRAM_ID, accounts: [keys(1, wrapped)], data: [byte(0, ATA_CREATE_IDEMPOTENT)] },
  ];
  return { accountIndex: INCOME_VAULT_INDEX, constraints, spendingLimits: [] };
}

/* ------------------------------------------------------------------ the agent's execution */

/**
 * What one income execution deposits. A coin: `amount` of it from the income vault's account `source`. SOL: the account of
 * wrapped SOL closed into the vault, `amount` lamports deposited, the account opened again.
 */
export type IncomeMove = Readonly<{ kind: "coin"; mint: PublicKey; program: PublicKey; source: PublicKey; amount: bigint }> | Readonly<{ kind: "sol"; amount: bigint }>;

/** The inner instructions of one income execution and the rule each claims. */
export function incomeInner(income: IncomeTerms, move: IncomeMove): Readonly<{ instructions: readonly TransactionInstruction[]; indices: readonly number[] }> {
  const deposit = (coin?: Readonly<{ mint: PublicKey; program: PublicKey; source: PublicKey }>) =>
    ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: income.viewTag, amount: move.amount, coin });
  if (move.kind === "coin") return { instructions: [deposit({ mint: move.mint, program: move.program, source: move.source })], indices: [INCOME_RULE.depositCoin] };
  const wrapped = incomeAccountOf(income.vault, NATIVE_MINT);
  return {
    instructions: [
      createCloseAccountInstruction(wrapped, income.vault, income.vault, [], TOKEN_PROGRAM_ID),
      deposit(),
      createAssociatedTokenAccountIdempotentInstruction(income.vault, wrapped, income.vault, NATIVE_MINT, TOKEN_PROGRAM_ID),
    ],
    indices: [INCOME_RULE.closeWrapped, INCOME_RULE.depositSol, INCOME_RULE.openWrapped],
  };
}

/** The income execution the agent signs: the inner instructions under the income policy, for the income vault. */
export function incomeExecuteInstruction(input: Readonly<{ policy: PublicKey; agent: PublicKey; income: IncomeTerms; move: IncomeMove }>): TransactionInstruction {
  const inner = incomeInner(input.income, input.move);
  return policyExecuteInstruction({ policy: input.policy, signer: input.agent, instructions: inner.instructions, constraintIndices: inner.indices, accountIndex: INCOME_VAULT_INDEX });
}

/**
 * SOL a sale brought, as a deposit: what the wrapped account holds after the trade at least (`atLeast` — what it held
 * plus the trade's minimum), and whatever the vault holds over its reserve. After the close, the deposit and the reopening
 * the vault keeps its reserve plus what the trade gave over its minimum; null — nothing to deposit.
 */
export function solIncomeAmount(input: Readonly<{ atLeast: bigint; vaultLamports: bigint }>): bigint | null {
  const amount = input.atLeast + input.vaultLamports - INCOME_RESERVE_LAMPORTS;
  return amount > 0n ? amount : null;
}

/**
 * The income deposit a landed transaction made of what came into `receiver`: its amount and the income vault it came from;
 * null — none. `instructions` — the transaction's own, with their accounts resolved. What the trade brought is then what
 * the account kept, plus what the vault's own SOL changed by, plus this amount (`./tick.server.ts` `receivedIn`).
 */
export function incomeDepositOf(instructions: readonly Readonly<{ programId: PublicKey; keys: readonly PublicKey[]; data: Uint8Array }>[], receiver: PublicKey): Readonly<{ amount: bigint; vault: PublicKey }> | null {
  for (const instruction of instructions) {
    if (!instruction.programId.equals(SSA_PROGRAM_ID)) continue;
    let view: PolicyExecuteView;
    try {
      view = readPolicyExecute(instruction, INCOME_VAULT_INDEX);
    } catch {
      continue;
    }
    const deposit = view.instructions.find((inner) => inner.programId.equals(RING_PROGRAM_ID));
    const amount = deposit ? depositAmountOf(deposit) : null;
    const vault = deposit?.accounts[DEPOSIT_ACCOUNTS.depositor];
    if (!deposit || amount === null || !vault) continue;
    const sol = deposit.data[2] === 0;
    const from = sol ? view.instructions.find((inner) => inner.programId.equals(TOKEN_PROGRAM_ID))?.accounts[0] : deposit.accounts[DEPOSIT_ACCOUNTS.coin.source];
    if (from?.equals(receiver)) return { amount, vault };
  }
  return null;
}

/* ------------------------------------------------------------------ the signer's rule */

/** What the trade before it promised: the account its money lands in, the mint, and how much reaches it at least. */
export type IncomeExpect = Readonly<{ receiver: PublicKey; mint: PublicKey; atLeast: bigint; vaultLamports?: bigint | undefined }>;

const readU64 = (data: Uint8Array, at: number): bigint | null => (at + 8 <= data.length ? new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true) : null);

/** The amount of a deposit the policy's rules let through; null — not such a deposit. */
export function depositAmountOf(inner: InnerInstruction): bigint | null {
  if (!inner.programId.equals(RING_PROGRAM_ID) || inner.data[0] !== RING_DEPOSIT_TAG) return null;
  if (inner.data.length === DEPOSIT_LAYOUT.sol.size && inner.data[2] === 0) return readU64(inner.data, DEPOSIT_LAYOUT.sol.amount);
  if (inner.data.length === DEPOSIT_LAYOUT.coin.size && inner.data[2] === 1) return readU64(inner.data, DEPOSIT_LAYOUT.coin.amount);
  return null;
}

/**
 * Why an execution is not the income deposit of this trade; null when it is. The rules are written from the terms — never
 * from the caller — and checked as the program checks them (`./judge.ts`); over them, the signer's own: the income vault,
 * the ring's default tree, exactly the shape `incomeInner` builds, the coin the trade brought from the very account it
 * landed in, and no more than it brought (with, for SOL, what the vault holds over its reserve).
 */
export function incomeRefusal(view: PolicyExecuteView, input: Readonly<{ policy: PublicKey; agent: PublicKey; income: IncomeTerms; expect: IncomeExpect; facts: AccountFacts }>): string | null {
  if (!view.policy.equals(input.policy)) return "an income execution under another policy";
  if (view.signers.length !== 1 || !view.signers[0]!.equals(input.agent)) return "an income execution signed by someone other than the agent";
  if (!view.constraintIndices || view.constraintIndices.length !== view.instructions.length) return "an income execution that does not name its rules";
  const rules = incomePolicyOf(input.income);
  for (const [at, inner] of view.instructions.entries()) {
    const constraint = rules.constraints[view.constraintIndices[at]!];
    if (!constraint) return "an income execution naming a rule the policy does not have";
    const refusal = instructionRefusal(inner, constraint, input.facts);
    if (refusal) return `the income deposit: ${refusal}`;
  }
  const { expect } = input;
  const sol = expect.mint.equals(NATIVE_MINT);
  const shape = sol ? [INCOME_RULE.closeWrapped, INCOME_RULE.depositSol, INCOME_RULE.openWrapped] : [INCOME_RULE.depositCoin];
  if (view.constraintIndices.length !== shape.length || shape.some((rule, at) => view.constraintIndices![at] !== rule)) return "the income execution is not one deposit of what the trade brought";
  const deposit = view.instructions[sol ? 1 : 0]!;
  if (!deposit.accounts[DEPOSIT_ACCOUNTS.tree]?.equals(ringTree())) return "the income deposit writes another tree";
  if (!deposit.accounts[DEPOSIT_ACCOUNTS.depositor]?.equals(input.income.vault)) return "the income deposit is not from the income vault";
  if (deposit.data[deposit.data.length - 1] !== 0) return "the income deposit carries a memo";
  if (sol) {
    const [close, , open] = view.instructions;
    if (close!.accounts[2] && !close!.accounts[2].equals(input.income.vault)) return "the wrapped SOL is closed by someone other than the income vault";
    if (!open!.accounts[0]?.equals(input.income.vault)) return "the income vault does not pay its own account's reopening";
  }
  const amount = depositAmountOf(deposit);
  if (amount === null || amount <= 0n) return "the income deposit names no amount";
  if (sol) {
    if (!expect.receiver.equals(incomeAccountOf(input.income.vault, NATIVE_MINT))) return "the sale's SOL does not land in the income vault";
    const most = solIncomeAmount({ atLeast: expect.atLeast, vaultLamports: expect.vaultLamports ?? 0n });
    if (most === null || amount > most) return "the income deposit is more than the trade brought";
    return null;
  }
  const source = deposit.accounts[DEPOSIT_ACCOUNTS.coin.source];
  const mint = deposit.accounts[DEPOSIT_ACCOUNTS.coin.mint];
  if (!source?.equals(expect.receiver) || !mint?.equals(expect.mint)) return "the income deposit is not of the coin the trade brought, from where it landed";
  if (!expect.receiver.equals(incomeAccountOf(input.income.vault, expect.mint, input.facts.get(expect.receiver.toBase58())?.owner ?? TOKEN_PROGRAM_ID))) return "the trade's coin does not land in the income vault";
  if (amount > expect.atLeast) return "the income deposit is more than the trade brought";
  return null;
}

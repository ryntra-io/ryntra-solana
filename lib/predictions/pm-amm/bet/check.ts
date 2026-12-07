/**
 * The check of a pari transaction before any wallet sees it — and again on the bytes the wallet hands back.
 *
 * It reads the serialized bytes, not the builder's intent, and refuses with a reason anything that is not exactly the
 * plan (`build.ts`):
 *
 * - a version-0 message with no lookup tables, so every account is in plain sight; the wallet pays the network fee and
 *   is the only signature the message needs;
 * - compute budget: at most one unit limit within 1.4 M units and one unit price whose fee stays within its ceiling;
 * - programs: pm-AMM; on a payout, the associated-token program opening the wallet's own collateral account at its own
 *   cost (idempotently, once, before anything else); the memo carries exactly the plan's — Ryntra's mark, or on an
 *   opening with a rule, the rule's memo — and the System program only the plan's one transfer to Ryntra's judge;
 * - the action's own instructions exactly as the plan derives them, in order, byte for byte: the program, every account
 *   in the program's order, the arguments. Every account is derived from the vault's address, so the wallet's stake
 *   goes only to its pari's bank and every payout only to the wallet's own collateral account;
 * - no account is writable beyond the ones the plan writes.
 *
 * Nothing here signs or sends. What the bytes actually do on mainnet is proven separately, by simulation
 * (`action.server.ts`).
 */

import { VersionedTransaction, type MessageV0, type TransactionInstruction } from "@solana/web3.js";

import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID, MAX_UNITS, PRIORITY_FEE_CEILING_LAMPORTS, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../constants.ts";
import { readComputeBudget } from "../ix.ts";
import { ata } from "../market.ts";
import { collateralOf, PAYS_OUT, planInstructions, type PariPlan } from "./build.ts";

export const PARI_CHECK_REASONS = ["VERSION", "LOOKUP_TABLE", "PAYER", "SIGNERS", "PROGRAM", "BUDGET", "TOKEN_ACCOUNT", "SHAPE", "ACCOUNTS", "TERMS"] as const;
export type PariCheckReason = (typeof PARI_CHECK_REASONS)[number];

export type PariCheckRefusal = Readonly<{ ok: false; reason: PariCheckReason; detail: string }>;
export type PariCheckResult = Readonly<{ ok: true }> | PariCheckRefusal;

const refuse = (reason: PariCheckReason, detail: string): PariCheckRefusal => ({ ok: false, reason, detail });

type Ix = Readonly<{ program: string; accounts: readonly string[]; data: Uint8Array }>;

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const equalKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

function readMessage(bytes: Uint8Array): Readonly<{ message: MessageV0; keys: readonly string[]; ixs: readonly Ix[] }> | PariCheckRefusal {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(bytes);
  } catch {
    return refuse("SHAPE", "the bytes are not a transaction");
  }
  if (tx.message.version !== 0) return refuse("VERSION", "a version-0 message is expected");
  const message = tx.message as MessageV0;
  if (message.addressTableLookups.length > 0) return refuse("LOOKUP_TABLE", "every account must be in the message itself");
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  const ixs = message.compiledInstructions.map((ix) => ({ program: keys[ix.programIdIndex] ?? "", accounts: ix.accountKeyIndexes.map((i) => keys[i] ?? ""), data: ix.data }));
  return { message, keys, ixs };
}

function budgetRefusal(ixs: readonly Ix[]): PariCheckRefusal | null {
  let limit: number | null = null;
  let price: bigint | null = null;
  for (const ix of ixs) {
    if (ix.program !== COMPUTE_BUDGET_PROGRAM_ID) continue;
    if (ix.accounts.length > 0) return refuse("BUDGET", "a compute-budget instruction names no accounts");
    const read = readComputeBudget(ix.data);
    if (!read) return refuse("BUDGET", "unknown compute-budget instruction");
    if (read.kind === "limit") {
      if (limit !== null) return refuse("BUDGET", "two unit limits");
      limit = read.units;
    } else {
      if (price !== null) return refuse("BUDGET", "two unit prices");
      price = read.microLamports;
    }
  }
  if (limit !== null && (limit <= 0 || limit > MAX_UNITS)) return refuse("BUDGET", "unit limit out of range");
  if (price !== null && (price * BigInt(limit ?? MAX_UNITS)) / 1_000_000n > BigInt(PRIORITY_FEE_CEILING_LAMPORTS)) return refuse("BUDGET", "priority fee over its ceiling");
  return null;
}

/** The wallet's own collateral account opened idempotently, at its own cost. */
function openingRefusal(ix: Ix, owner: string, mint: string): PariCheckRefusal | null {
  if (ix.data.length !== 1 || ix.data[0] !== 1) return refuse("TOKEN_ACCOUNT", "only an idempotent opening is allowed");
  const want = [owner, ata(mint, owner), owner, mint, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID];
  if (!equalKeys(ix.accounts, want)) return refuse("TOKEN_ACCOUNT", "a token account may be opened only for the wallet's own collateral, at its cost");
  return null;
}

const asIx = (ix: TransactionInstruction): Ix => ({ program: ix.programId.toBase58(), accounts: ix.keys.map((k) => k.pubkey.toBase58()), data: Uint8Array.from(ix.data) });

/** The keys a plan may write: the wallet itself, its opened account, and every account the action's own instructions write. */
function writableOf(plan: PariPlan, opened: boolean, expected: readonly TransactionInstruction[]): ReadonlySet<string> {
  const out = new Set<string>([plan.owner]);
  if (opened) out.add(ata(collateralOf(plan), plan.owner));
  for (const ix of expected) for (const k of ix.keys) if (k.isWritable) out.add(k.pubkey.toBase58());
  return out;
}

/** Holds a pari transaction to its plan. */
export function checkPari(bytes: Uint8Array, plan: PariPlan): PariCheckResult {
  const read = readMessage(bytes);
  if ("ok" in read) return read;
  const { message, keys, ixs } = read;
  if (keys[0] !== plan.owner) return refuse("PAYER", "the wallet must pay the network fee");
  if (message.header.numRequiredSignatures !== 1) return refuse("SIGNERS", "the wallet must be the only signature");
  const budget = budgetRefusal(ixs);
  if (budget) return budget;

  let expected: TransactionInstruction[];
  try {
    expected = planInstructions(plan);
  } catch {
    return refuse("TERMS", "the plan does not build");
  }
  const rest = ixs.filter((ix) => ix.program !== COMPUTE_BUDGET_PROGRAM_ID);
  /* The compute budget comes first and only first: an instruction of it after the action would be a second budget's place. */
  const firstOther = ixs.findIndex((ix) => ix.program !== COMPUTE_BUDGET_PROGRAM_ID);
  if (firstOther !== -1 && ixs.slice(firstOther).some((ix) => ix.program === COMPUTE_BUDGET_PROGRAM_ID)) return refuse("SHAPE", "the compute budget comes first");

  let opened = false;
  let at = 0;
  if (rest[0]?.program === ASSOCIATED_TOKEN_PROGRAM_ID) {
    if (!PAYS_OUT.includes(plan.kind)) return refuse("TOKEN_ACCOUNT", "this action opens no token account");
    const bad = openingRefusal(rest[0], plan.owner, collateralOf(plan));
    if (bad) return bad;
    opened = true;
    at = 1;
  }
  const own = rest.slice(at);
  if (own.length !== expected.length) return refuse("SHAPE", `the action is ${expected.length} instruction(s), the bytes carry ${own.length}`);
  for (let i = 0; i < expected.length; i += 1) {
    const want = asIx(expected[i]!);
    const got = own[i]!;
    if (got.program !== want.program) return refuse("PROGRAM", `program ${got.program} is not the action's`);
    if (!equalKeys(got.accounts, want.accounts)) return refuse("ACCOUNTS", "an account is not the one the vault derives");
    if (!equalBytes(got.data, want.data)) return refuse("TERMS", "the arguments are not the plan's");
  }

  const allowed = writableOf(plan, opened, expected);
  for (let i = 0; i < keys.length; i += 1) if (message.isAccountWritable(i) && !allowed.has(keys[i]!)) return refuse("ACCOUNTS", `account ${keys[i]} is writable beyond the plan`);
  return { ok: true };
}

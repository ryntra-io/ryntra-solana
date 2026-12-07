/**
 * Trades in one tap through the trader's delegate.
 *
 * Phoenix lets a trader account name one position authority — a key that places, cuts, closes and cancels orders and
 * TP/SL for the account, but never withdraws and never names another (mainnet simulations of 29.11). Here that key is
 * the person's own device key, made in the browser and never sent anywhere (`terminal/futures/delegate-key.ts`). Three
 * transactions belong to it, and each is built by the server, held byte for byte to what the person asked, sealed and
 * relayed once:
 *
 * - **enable** — the wallet signs and pays: first locks the account against a swap of its collateral by any delegate
 *   (Phoenix's trader bit `disablePositionAuthoritySwap`, `UpdateTraderPreferenceBits`, Phoenix's answer of
 *   30.11), then names the device key the account's delegate (`DelegateTrader`), tops the key up to the SOL its trades'
 *   network fees take, and opens the account's TP/SL account if it is not there (its rent is more than the key holds).
 *   Any of these the chain already shows is left out; none left — nothing to sign. A delegate is never named on an
 *   account whose bit the chain does not show, or that the same transaction does not set first. The same signature may
 *   bring the wallet's USDC into the account as collateral: Phoenix's own deposit, held to exactly the asked
 *   amount by the collateral's rule (`collateralCallsOnly`) — so the trades after it go by the key, no wallet window.
 * - **stop** — the wallet signs and pays: names the wallet itself again (Phoenix's own revocation). From the next
 *   instruction the key trades nothing.
 * - **sweep** — the key signs and pays: what SOL it still holds goes back to the wallet, to the last lamport.
 *
 * Pure: the request, the plan, the exact instructions each step is, what a built transaction may call, and the seal.
 * The chain and the relay are `delegate-flow.ts`; the wiring `delegate.server.ts`.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { buildCreateConditionalOrdersAccountIx, buildDelegateTraderIx, decodeTrader, getCreateConditionalOrdersAccountEncoder, DISCRIMINANTS } from "@ellipsis-labs/rise";
import { PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";

import { legacyView, type TxView } from "../solana/v1-tx.ts";

import { collateralCallsOnly, PHOENIX_PROGRAM, traderAccountOf, web3Instruction, type KitInstruction } from "./collateral.ts";
import { MIN_COLLATERAL_MICRO } from "./collateral-model.ts";
import { CONDITIONAL_CAPACITY, conditionalOrdersOf, delegateKeyOk, PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY, type Env } from "./orders.ts";

/* ------------------------------------------------------------------ sums */

/**
 * What the enable tops the device key up to: the network fees of its trades, a few hundred of them at the engine's
 * priority (≈5 000 + 11 000 … 15 000 lamports a trade — research §3). The person sees the sum before the signature;
 * «Stop» and the sweep bring back what is left.
 */
export const DELEGATE_FLOAT_LAMPORTS = 10_000_000;
/**
 * Below this the key asks to be topped up. A payer may not drop under its rent floor (890 880 lamports for a plain
 * account) — only to zero — so what the key can spend on fees is what it holds above that floor: the mark is the floor
 * and some fifty trades' fees. The enable then tops it up again.
 */
export const RENT_FLOOR_LAMPORTS = 890_880;
export const DELEGATE_LOW_LAMPORTS = RENT_FLOOR_LAMPORTS + 1_000_000;
/** A top-up smaller than this is not worth a signature of its own: the key is left as it is. */
export const DELEGATE_TOPUP_MIN_LAMPORTS = 1_000_000;
/** The TP/SL account Ryntra opens (capacity 32), bytes as the chain held it in a simulation of 29.11: its rent is shown before the enable. */
export const CONDITIONAL_ACCOUNT_BYTES = 3_680;
/** The network's fee for one signature: what the sweep keeps back so the key ends at exactly zero. */
export const SIGNATURE_FEE_LAMPORTS = 5_000;

/* ------------------------------------------------- the trader's swap lock */

/**
 * Phoenix's `UpdateTraderPreferenceBits` (SDK 0.7.2 onwards, `buildUpdateTraderPreferenceBitsIx`; the pinned 0.6.2 has
 * no builder, so its bytes are written here exactly as the SDK writes them): the 8-byte tag — the first eight bytes of
 * sha256 of «global:update_trader_preference_bits» — then a u32 count of toggles and each toggle's target (u8) and
 * `set` (bool). One toggle, `PositionAuthoritySwap` (1) with `set: false`, sets bit 1 of the trader's preferences:
 * no position authority may swap the account's collateral (program error 0x1001 `AuthPositionAuthoritySwapDisabled`,
 * 7101 in the SDK's older docs). Only the trader's own wallet can sign it — and only it can clear the bit again.
 */
export const UPDATE_TRADER_PREFERENCE_BITS_TAG: Uint8Array = Uint8Array.from(createHash("sha256").update("global:update_trader_preference_bits").digest().subarray(0, 8));
const POSITION_AUTHORITY_SWAP = 1;
export const LOCK_SWAP_DATA: Uint8Array = Uint8Array.from([...UPDATE_TRADER_PREFERENCE_BITS_TAG, 1, 0, 0, 0, POSITION_AUTHORITY_SWAP, 0]);

/** The lock's instruction: Phoenix's three, the wallet signing, the wallet again in the permission slot, its trader account. */
export function lockSwapInstruction(owner: string): TransactionInstruction {
  const wallet = new PublicKey(owner);
  return {
    programId: new PublicKey(PHOENIX_PROGRAM),
    keys: [
      { pubkey: new PublicKey(PHOENIX_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_LOG_AUTHORITY), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_GLOBAL_CONFIG), isSigner: false, isWritable: false },
      { pubkey: wallet, isSigner: true, isWritable: false },
      { pubkey: wallet, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(traderAccountOf(owner)), isSigner: false, isWritable: true },
    ],
    data: Buffer.from(LOCK_SWAP_DATA),
  };
}

/**
 * What a trader account's own bytes say for a delegate: its position authority and whether the swap
 * lock stands. Null — not this wallet's account, or bytes the pinned SDK does not read.
 */
export type TraderGuard = Readonly<{ authority: string; swapLocked: boolean }>;
export function traderGuardOf(data: Uint8Array, owner: string): TraderGuard | null {
  try {
    const trader = decodeTrader(data) as unknown as { authority: unknown; positionAuthority: unknown; disablePositionAuthoritySwap?: unknown; preferences?: { disablePositionAuthoritySwap?: unknown } };
    if (String(trader.authority) !== owner) return null;
    const locked = trader.disablePositionAuthoritySwap ?? trader.preferences?.disablePositionAuthoritySwap;
    if (typeof locked !== "boolean") return null;
    return { authority: String(trader.positionAuthority), swapLocked: locked };
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- request */

export type DelegateAction = "status" | "enable" | "stop" | "sweep";
/** `depositMicro` — USDC the enable brings into the account in the same signature; 0 — none. */
export type DelegateRequest = Readonly<{ action: DelegateAction; owner: string; key: string | null; depositMicro: bigint }>;

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function walletOk(value: unknown): value is string {
  if (typeof value !== "string" || !WALLET.test(value)) return false;
  try {
    return PublicKey.isOnCurve(new PublicKey(value).toBytes());
  } catch {
    return false;
  }
}

/* Up to a u64's 20 digits: Phoenix and Ember carry the amount as a u64, the only ceiling there is. */
const DIGITS = /^\d{1,20}$/;

/**
 * The browser's body, field by field: the wallet, the action, — for all but «stop» — the device key and, for «enable»
 * only, the collateral it brings: a whole number of micro-dollars, a dollar at least (every deposit's least).
 */
export function parseDelegateRequest(body: unknown): DelegateRequest | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as Record<string, unknown>;
  const { action, owner, key, deposit } = raw;
  if (action !== "status" && action !== "enable" && action !== "stop" && action !== "sweep") return null;
  if (!walletOk(owner)) return null;
  let depositMicro = 0n;
  if (deposit !== undefined && deposit !== null) {
    if (action !== "enable" || typeof deposit !== "string" || !DIGITS.test(deposit)) return null;
    depositMicro = BigInt(deposit);
    if (depositMicro < MIN_COLLATERAL_MICRO || depositMicro >= 1n << 64n) return null;
  }
  if (key === undefined || key === null) return action === "stop" || action === "status" ? { action, owner, key: null, depositMicro } : null;
  if (!delegateKeyOk(key, owner)) return null;
  return { action, owner, key, depositMicro };
}

/* ------------------------------------------------------------------ plan */

/** What the chain holds now, read at the build: the account's delegate, the key's SOL, the TP/SL account. */
export type DelegateFacts = Readonly<{
  /** The wallet's trader account stands on the chain, owned by Phoenix. */
  account: boolean;
  /** The trader account's position authority; null — no account, or bytes this SDK does not read. */
  authority: string | null;
  /** The account's swap lock (`disablePositionAuthoritySwap`) as the chain holds it; null — not read. */
  swapLocked: boolean | null;
  keyLamports: number;
  conditionalAccount: boolean;
}>;

export type DelegateStep =
  | Readonly<{ ix: "lockSwap" }>
  | Readonly<{ ix: "delegate"; to: string }>
  | Readonly<{ ix: "fund"; lamports: number }>
  | Readonly<{ ix: "createConditional" }>
  | Readonly<{ ix: "sweep"; lamports: number }>;

export type DelegatePlan = Readonly<{ ok: true; payer: string; steps: readonly DelegateStep[] }> | Readonly<{ ok: false; code: string; reason: string }>;

/** The steps a request is, from the chain's facts — never the browser's. No steps: nothing to sign. */
export function planDelegate(request: DelegateRequest, facts: DelegateFacts): DelegatePlan {
  const { owner, key } = request;
  if (!facts.account) return { ok: false, code: "ACCOUNT_NEEDED", reason: "This wallet has no Phoenix account yet." };
  /* «Stop» is the way out: `DelegateTrader` back to the wallet is harmless whatever the account's bytes read as now. */
  if (request.action === "stop") return { ok: true, payer: owner, steps: facts.authority === owner ? [] : [{ ix: "delegate", to: owner }] };
  if (request.action === "enable") {
    if (facts.authority === null || facts.swapLocked === null) return { ok: false, code: "PHOENIX_UNREADABLE", reason: "Phoenix's account could not be read. Nothing was built." };
    const steps: DelegateStep[] = [];
    /* The money's guard before the delegate: the lock first, in the same transaction — or no delegate at all. */
    if (!facts.swapLocked) steps.push({ ix: "lockSwap" });
    if (facts.authority !== key) steps.push({ ix: "delegate", to: key! });
    const topUp = DELEGATE_FLOAT_LAMPORTS - facts.keyLamports;
    if (topUp >= DELEGATE_TOPUP_MIN_LAMPORTS) steps.push({ ix: "fund", lamports: topUp });
    if (!facts.conditionalAccount) steps.push({ ix: "createConditional" });
    return { ok: true, payer: owner, steps };
  }
  if (request.action === "sweep") {
    /* The live delegate's SOL pays its trades: never brought back while the chain still names the key. */
    if (facts.authority === key) return { ok: false, code: "DELEGATE_ACTIVE", reason: "The key is still the account's delegate: turn it off first." };
    const lamports = facts.keyLamports - SIGNATURE_FEE_LAMPORTS;
    return { ok: true, payer: key!, steps: lamports > 0 ? [{ ix: "sweep", lamports }] : [] };
  }
  return { ok: false, code: "BAD_REQUEST", reason: "A status is read, not built." };
}

/** Each step's instruction — Phoenix's by its SDK's own pure builders, SOL by the system program. */
export function stepInstruction(step: DelegateStep, owner: string, key: string | null): TransactionInstruction {
  const trader = traderAccountOf(owner);
  switch (step.ix) {
    case "lockSwap":
      return lockSwapInstruction(owner);
    case "delegate":
      return web3Instruction(buildDelegateTraderIx({ traderWallet: owner as never, traderAccount: trader as never, newPositionAuthority: step.to as never }) as unknown as KitInstruction);
    case "fund":
      return SystemProgram.transfer({ fromPubkey: new PublicKey(owner), toPubkey: new PublicKey(key!), lamports: step.lamports });
    case "createConditional":
      return web3Instruction(buildCreateConditionalOrdersAccountIx({ payer: owner as never, traderWallet: owner as never, traderAccount: trader as never, traderConditionalOrders: conditionalOrdersOf(trader) as never, capacity: CONDITIONAL_CAPACITY }) as unknown as KitInstruction);
    case "sweep":
      return SystemProgram.transfer({ fromPubkey: new PublicKey(key!), toPubkey: new PublicKey(owner), lamports: step.lamports });
  }
}

/* ------------------------------------------------- what a build may call */

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/** `depositMicro` — the collateral the enable brings after its steps: held to the deposit's own rule. */
export type DelegateExpectation = Readonly<{ owner: string; key: string | null; payer: string; steps: readonly DelegateStep[]; depositMicro?: bigint }>;
export type DelegateCheck = Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;
const no = (reason: string): DelegateCheck => ({ ok: false, reason });

type Key = Readonly<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
const keyIs = (key: Key | undefined, pubkey: string, signer: boolean, writable: boolean) => key !== undefined && key.pubkey === pubkey && key.isSigner === signer && key.isWritable === writable;

/** A system transfer of exactly `lamports` from `from` (signing) to `to`: its four-byte tag 2, then the amount. */
function transferMatches(keys: readonly Key[], data: Uint8Array, from: string, to: string, lamports: number): boolean {
  if (keys.length !== 2 || !keyIs(keys[0], from, true, true) || keys[1]?.pubkey !== to || !keys[1].isWritable || keys[1].isSigner) return false;
  if (data.length !== 12) return false;
  const bytes = Buffer.from(data);
  return bytes.readUInt32LE(0) === 2 && bytes.readBigUInt64LE(4) === BigInt(lamports);
}

function stepMatches(instruction: Readonly<{ programId: string; keys: readonly Key[]; data: Uint8Array }>, step: DelegateStep, expected: DelegateExpectation): string | null {
  const { owner, key } = expected;
  const trader = traderAccountOf(owner);
  const { keys, data } = instruction;
  /* A legacy message carries one set of flags per account: Phoenix's deposit writes its global config, so beside the
     collateral the config reads writable in every instruction — still Phoenix's own, still signing nothing. */
  const config = (at: Key | undefined) => keyIs(at, PHOENIX_GLOBAL_CONFIG, false, false) || ((expected.depositMicro ?? 0n) > 0n && keyIs(at, PHOENIX_GLOBAL_CONFIG, false, true));
  switch (step.ix) {
    case "lockSwap": {
      /* Exactly the one toggle that sets the lock — never one that clears it, never the collateral sweep's. */
      if (instruction.programId !== PHOENIX_PROGRAM) return "The swap lock is not set by Phoenix's program.";
      if (!Buffer.from(data).equals(Buffer.from(LOCK_SWAP_DATA))) return "The swap lock's instruction is not the one that sets it.";
      const ok =
        keys.length === 6 &&
        keyIs(keys[0], PHOENIX_PROGRAM, false, false) &&
        keyIs(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
        config(keys[2]) &&
        keys[3]?.pubkey === owner &&
        keys[3].isSigner &&
        keys[4]?.pubkey === owner &&
        keyIs(keys[5], trader, false, true);
      return ok ? null : "The swap lock is not the wallet's own account.";
    }
    case "delegate": {
      /* `DelegateTrader`: Phoenix's three, the wallet signing, its own trader account, the new authority — and only its tag. */
      if (instruction.programId !== PHOENIX_PROGRAM) return "The delegate is not named by Phoenix's program.";
      if (!Buffer.from(data).equals(Buffer.from(DISCRIMINANTS.DELEGATE_TRADER!))) return "The delegate's instruction carries more than Phoenix's own tag.";
      const ok =
        keys.length === 6 &&
        keyIs(keys[0], PHOENIX_PROGRAM, false, false) &&
        keyIs(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
        config(keys[2]) &&
        /* The wallet signs; it is writable in the message whenever it also pays, which the flags carry for every place. */
        keys[3]?.pubkey === owner &&
        keys[3].isSigner &&
        keyIs(keys[4], trader, false, true) &&
        keys[5]?.pubkey === step.to &&
        /* The new authority signs for nothing here — save «stop», where it is the wallet itself, a signer anyway. */
        (!keys[5].isSigner || step.to === owner);
      return ok ? null : "The delegate is not the wallet's own account naming the asked key.";
    }
    case "fund":
      if (instruction.programId !== SYSTEM_PROGRAM || !transferMatches(keys, data, owner, key!, step.lamports)) return "The top-up is not the asked SOL from the wallet to its device key.";
      return null;
    case "sweep":
      if (instruction.programId !== SYSTEM_PROGRAM || !transferMatches(keys, data, key!, owner, step.lamports)) return "The sweep is not the key's SOL back to the wallet.";
      return null;
    case "createConditional": {
      /* [3] the wallet pays, [4] it owns, [5] its trader account, [6] that trader's TP/SL account, [7] the system program. */
      if (instruction.programId !== PHOENIX_PROGRAM) return "The TP/SL account is not opened by Phoenix's program.";
      if (!Buffer.from(data).equals(Buffer.from(getCreateConditionalOrdersAccountEncoder().encode(CONDITIONAL_CAPACITY)))) return "The TP/SL account is not the asked size.";
      const ok =
        keys.length === 8 &&
        keyIs(keys[0], PHOENIX_PROGRAM, false, false) &&
        keys[1]?.pubkey === PHOENIX_LOG_AUTHORITY &&
        keys[2]?.pubkey === PHOENIX_GLOBAL_CONFIG &&
        keys[3]?.pubkey === owner &&
        keys[3].isSigner &&
        keys[4]?.pubkey === owner &&
        keys[5]?.pubkey === trader &&
        keys[6]?.pubkey === conditionalOrdersOf(trader) &&
        keys[7]?.pubkey === SYSTEM_PROGRAM;
      return ok ? null : "The TP/SL account is not the wallet's own.";
    }
  }
}

/**
 * A built transaction before it is shown: legacy, paid by the one the plan names, signed by no one else, and nothing in
 * it but the plan's steps in the plan's order — each exactly — a compute budget and, when the enable brings collateral,
 * after the steps the wallet's own deposit of exactly that amount and nothing else (`collateralCallsOnly`).
 */
export function delegateCallsOnly(built: Transaction | TxView, expected: DelegateExpectation): DelegateCheck {
  const view = built instanceof Transaction ? legacyView(built) : built;
  if (view.format !== "legacy") return no("A delegate's transaction is built as legacy bytes only.");
  if (view.payer !== expected.payer) return no("The built transaction is paid by someone other than the plan names.");
  const deposit = expected.depositMicro ?? 0n;
  if (deposit > 0n && expected.payer !== expected.owner) return no("Collateral is brought by the wallet's own signature only.");
  let next = 0;
  const rest: TxView["instructions"][number][] = [];
  for (const instruction of view.instructions) {
    if (instruction.keys.some((key) => key.isSigner && key.pubkey !== expected.payer)) return no(`An instruction of ${instruction.programId} names a signer the plan does not.`);
    if (instruction.programId === COMPUTE_BUDGET) continue;
    const step = expected.steps[next];
    if (!step) {
      if (deposit === 0n) return no(`The built transaction has an instruction of ${instruction.programId} beyond the plan.`);
      rest.push(instruction);
      continue;
    }
    /* The steps come first, then the deposit: an instruction of the deposit's never stands among them. */
    if (rest.length) return no("A step of the plan stands after the collateral.");
    const mismatch = stepMatches(instruction, step, expected);
    if (mismatch) return no(mismatch);
    next += 1;
  }
  if (next !== expected.steps.length) return no("The built transaction is missing a step of the plan.");
  if (deposit > 0n) {
    const own = collateralCallsOnly({ ...view, instructions: rest }, { action: "deposit", owner: expected.owner, amountMicro: deposit });
    if (!own.ok) return no(own.reason);
  }
  return { ok: true };
}

/* ---------------------------------------------------------------- ticket */

/** The seal between a build and the relay, under its own purpose: the wallet, the key, the action and the bytes' digest. */
export const DELEGATE_TICKET_KEY_ENV = "BETA_TOKEN_SECRET";
const PURPOSE = "phoenix.delegate.v1";

/** `depositMicro` — the collateral an enable brings, digits; absent — none: the deposit's own stop is asked again at the relay. */
export type DelegateTicket = Readonly<{ v: 1; owner: string; key: string | null; action: "enable" | "stop" | "sweep"; payer: string; depositMicro?: string; messages: readonly string[]; issuedAt: number; expiresAt: number }>;

function secretOf(env: Env): string | null {
  const value = env[DELEGATE_TICKET_KEY_ENV];
  return value && value.length >= 16 ? value : null;
}

const mac = (payload: string, secret: string) => createHmac("sha256", secret).update(`${PURPOSE}.${payload}`).digest("base64url");

export const delegateTicketKeyConfigured = (env: Env): boolean => secretOf(env) !== null;

export function issueDelegateTicket(input: Omit<DelegateTicket, "v" | "issuedAt" | "expiresAt">, env: Env, now: number, ttlMs: number): string | null {
  const secret = secretOf(env);
  if (!secret) return null;
  const ticket: DelegateTicket = { v: 1, ...input, issuedAt: now, expiresAt: now + Math.max(0, ttlMs) };
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export type DelegateTicketRead = Readonly<{ ok: true; ticket: DelegateTicket }> | Readonly<{ ok: false; code: "TICKET_INVALID" | "TICKET_EXPIRED" }>;

export function readDelegateTicket(value: unknown, env: Env, now = Date.now()): DelegateTicketRead {
  const secret = secretOf(env);
  if (!secret || typeof value !== "string" || value.length > 4096) return { ok: false, code: "TICKET_INVALID" };
  const dot = value.lastIndexOf(".");
  if (dot < 1) return { ok: false, code: "TICKET_INVALID" };
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1), "base64url");
  const expected = Buffer.from(mac(payload, secret), "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, code: "TICKET_INVALID" };
  let parsed: Partial<DelegateTicket>;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<DelegateTicket>;
  } catch {
    return { ok: false, code: "TICKET_INVALID" };
  }
  const action = parsed.action;
  if (
    parsed.v !== 1 ||
    typeof parsed.owner !== "string" ||
    !WALLET.test(parsed.owner) ||
    (parsed.key !== null && (typeof parsed.key !== "string" || !WALLET.test(parsed.key))) ||
    (action !== "enable" && action !== "stop" && action !== "sweep") ||
    typeof parsed.payer !== "string" ||
    parsed.payer !== (action === "sweep" ? parsed.key : parsed.owner) ||
    (parsed.depositMicro !== undefined && (action !== "enable" || typeof parsed.depositMicro !== "string" || !DIGITS.test(parsed.depositMicro))) ||
    !Array.isArray(parsed.messages) ||
    parsed.messages.length !== 1 ||
    !parsed.messages.every((digest) => typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)) ||
    typeof parsed.issuedAt !== "number" ||
    typeof parsed.expiresAt !== "number"
  ) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (parsed.issuedAt > now + 60_000) return { ok: false, code: "TICKET_INVALID" };
  if (now > parsed.expiresAt) return { ok: false, code: "TICKET_EXPIRED" };
  return { ok: true, ticket: parsed as DelegateTicket };
}

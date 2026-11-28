import { createHmac, timingSafeEqual } from "node:crypto";

import { PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";

import { walletAdditionsAllowed } from "../liquidity/studio/ticket.ts";
import { base58 } from "../solana/limits/model.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";

import { collateralDigest, PHOENIX_PROGRAM, TICKET_KEY_ENV, TICKET_TTL_MS, traderAccountOf, type Env } from "./collateral.ts";

/**
 * A person's Phoenix trader account opened from the ticket's first tap, with nothing called «an account» on screen. Phoenix's builder onboarding (`POST /v1/exchange/build-register-ixs` → `send-register-ixs`) lets Ryntra
 * register the account without an invite: the person's wallet pays the account's rent and signs as the fee payer,
 * Phoenix signs as the onboarder after its own simulation and sends. Ryntra pays nothing and holds no key.
 *
 * Pure: the checks on what Phoenix built, the transaction, the seal between the build and the wallet's bytes. The
 * reads and the sending are `onboard-flow.ts` and `onboard.server.ts`.
 *
 * Nothing here can move more than the account's rent: the build must be exactly Phoenix's registration of the
 * wallet's own PDA 0 with 32 positions and the onboarder's switching on of its trading, byte for byte as Phoenix built
 * it on 28.11 — anything else is refused before the wallet is asked.
 */

/** The fewest positions Phoenix takes for an onboarded account: the smallest account, the least rent. */
export const REGISTER_MAX_POSITIONS = 32;
/** The account's size at 32 positions, as Phoenix's registration simulated on mainnet on 28.11: its rent is read for this many bytes. */
export const TRADER_ACCOUNT_BYTES = 1_520;
/** Both signatures' fee — the wallet's and the onboarder's — paid by the wallet as the fee payer. */
export const REGISTER_FEE_LAMPORTS = 10_000;
/** The cost measured on 28.11 (rent of 1,520 bytes and the fee): what the ticket says when the rent cannot be read. */
export const REGISTER_LAMPORTS_MEASURED = 8_381_840;
/** A Solana token account's size: the wallet's Phoenix dollar account, made by its first deposit, needs this much rent too. */
export const TOKEN_ACCOUNT_BYTES = 165;
/** The next moves' network fees, kept beside the costs. */
export const REGISTER_FEES_AFTER_LAMPORTS = 100_000;
/** A wallet holds at least this much USDC (micro-dollars) before its account is opened: a dollar, the trade's least. */
export const REGISTER_MIN_USDC_MICRO = 1_000_000n;

/** What the wallet pays once for its account: the rent of the account's bytes and both signatures. */
export const registerCost = (accountRent: number): number => accountRent + REGISTER_FEE_LAMPORTS;
/** What the wallet must hold beyond the account's cost, so its first deposit and moves still go after it is paid for. */
export const registerHeadroom = (tokenAccountRent: number): number => tokenAccountRent + REGISTER_FEES_AFTER_LAMPORTS;

/** Phoenix's own accounts every one of its instructions names first (its log authority and global configuration, SDK `getPhoenixInstructionAddresses`). */
export const PHOENIX_LOG_AUTHORITY = "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS";
export const PHOENIX_GLOBAL_CONFIG = "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
/** `register_trader` (SDK `RegisterTrader`): u32 positions, u32 preferences, u8 PDA index, u8 subaccount. */
export const REGISTER_DISCRIMINATOR = [75, 243, 224, 167, 1, 5, 51, 32] as const;
/** The onboarder's switching on of a trader's capabilities: u32 count, then (capability, on) byte pairs. */
export const CAPABILITIES_DISCRIMINATOR = [207, 170, 17, 21, 53, 35, 88, 151] as const;
const MAX_CAPABILITIES = 16;
/** The capabilities a trader needs, ids 0 … 5, every one switched on in Phoenix's onboarding of 28.11. */
const TRADER_CAPABILITIES = 6;

type Key = Readonly<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
type BuiltIx = Readonly<{ data: readonly number[]; keys: readonly Key[]; programId: string }>;

/** What Phoenix's `build-register-ixs` answers, as its SDK types it. */
export type RegisterIxs = Readonly<{
  instructions: readonly BuiltIx[];
  traderPda: string;
  traderOnboarder: string;
  txFeePayer: string;
  maxPositions: number;
  includeRegisterTrader: boolean;
}>;

export type RegisterCheck = Readonly<{ ok: true; registers: boolean }> | Readonly<{ ok: false; reason: string }>;

const isKey = (value: unknown): value is Key =>
  Boolean(value) && typeof (value as Key).pubkey === "string" && typeof (value as Key).isSigner === "boolean" && typeof (value as Key).isWritable === "boolean";
const isBytes = (value: unknown): value is readonly number[] => Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
const startsWith = (data: readonly number[], prefix: readonly number[]) => prefix.every((byte, at) => data[at] === byte);
const u32 = (data: readonly number[], at: number) => (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16)) + data[at + 3]! * 0x1000000;
const key = (entry: Key | undefined, pubkey: string, signer: boolean, writable: boolean) =>
  entry !== undefined && entry.pubkey === pubkey && entry.isSigner === signer && entry.isWritable === writable;
const plain = (entry: Key | undefined, writable: boolean) => entry !== undefined && !entry.isSigner && entry.isWritable === writable && validKey(entry.pubkey);
function validKey(value: string): boolean {
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

/** `register_trader` of the wallet's own PDA 0, 32 positions, the wallet paying: nothing else in its bytes or accounts. */
function registersOwn(ix: BuiltIx, owner: string): boolean {
  const { data, keys } = ix;
  if (data.length !== 18 || !startsWith(data, REGISTER_DISCRIMINATOR)) return false;
  // 32 positions, no preference bits (they would turn off the collateral sweep or swap the position authority), PDA 0, subaccount 0.
  if (u32(data, 8) !== REGISTER_MAX_POSITIONS || u32(data, 12) !== 0 || data[16] !== 0 || data[17] !== 0) return false;
  return (
    keys.length === 7 &&
    key(keys[0], PHOENIX_PROGRAM, false, false) &&
    key(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
    key(keys[2], PHOENIX_GLOBAL_CONFIG, false, false) &&
    key(keys[3], owner, true, true) &&
    key(keys[4], owner, false, false) &&
    key(keys[5], traderAccountOf(owner), false, true) &&
    key(keys[6], SYSTEM_PROGRAM, false, false)
  );
}

/**
 * The onboarder switching the wallet's account on: every capability it names switched on, none named twice, and all six
 * a trader needs among them (SDK `ALL_TRADER_CAPABILITY_TOGGLES`: limit and market orders, risk-reducing and -increasing
 * trades, deposits, withdrawals) — never one switched off. The onboarder is the only signer; Phoenix's arenas (the
 * global trader index and active trader buffer, two or more writable accounts) follow; nothing of the wallet's.
 */
function switchesOn(ix: BuiltIx, owner: string, onboarder: string): boolean {
  const { data, keys } = ix;
  if (data.length < 12 || !startsWith(data, CAPABILITIES_DISCRIMINATOR)) return false;
  const count = u32(data, 8);
  if (count < TRADER_CAPABILITIES || count > MAX_CAPABILITIES || data.length !== 12 + 2 * count) return false;
  const named = new Set<number>();
  for (let at = 12; at < data.length; at += 2) {
    if (data[at + 1] !== 1 || named.has(data[at]!)) return false;
    named.add(data[at]!);
  }
  for (let capability = 0; capability < TRADER_CAPABILITIES; capability += 1) if (!named.has(capability)) return false;
  return (
    keys.length >= 8 &&
    key(keys[0], PHOENIX_PROGRAM, false, false) &&
    key(keys[1], PHOENIX_LOG_AUTHORITY, false, false) &&
    key(keys[2], PHOENIX_GLOBAL_CONFIG, false, false) &&
    key(keys[3], onboarder, true, false) &&
    plain(keys[4], true) &&
    key(keys[5], traderAccountOf(owner), false, true) &&
    keys.slice(6).every((entry) => plain(entry, true)) &&
    keys.every((entry) => entry.pubkey !== owner)
  );
}

/**
 * Whether what Phoenix built is exactly the opening of this very wallet's account: its registration (PDA 0, 32
 * positions, the wallet paying) when the account is not there yet, and the onboarder's switching on of its trading —
 * nothing more, in this order, every instruction Phoenix's and checked in its bytes and accounts, not only in the
 * answer's labels.
 */
export function checkRegister(built: unknown, owner: string): RegisterCheck {
  if (!built || typeof built !== "object") return { ok: false, reason: "no answer" };
  const answer = built as RegisterIxs;
  if (answer.txFeePayer !== owner) return { ok: false, reason: "fee payer" };
  if (answer.traderPda !== traderAccountOf(owner)) return { ok: false, reason: "trader account" };
  if (typeof answer.traderOnboarder !== "string" || answer.traderOnboarder === owner || !validKey(answer.traderOnboarder)) return { ok: false, reason: "onboarder" };
  if (answer.maxPositions !== REGISTER_MAX_POSITIONS) return { ok: false, reason: "positions" };
  const instructions = Array.isArray(answer.instructions) ? answer.instructions : [];
  const registers = answer.includeRegisterTrader === true;
  if (instructions.length !== (registers ? 2 : 1)) return { ok: false, reason: "instructions" };
  for (const ix of instructions) {
    if (!ix || ix.programId !== PHOENIX_PROGRAM || !Array.isArray(ix.keys) || !ix.keys.every(isKey) || !isBytes(ix.data)) return { ok: false, reason: "program" };
  }
  if (registers && !registersOwn(instructions[0]!, owner)) return { ok: false, reason: "registration" };
  if (!switchesOn(instructions[registers ? 1 : 0]!, owner, answer.traderOnboarder)) return { ok: false, reason: "capabilities" };
  return { ok: true, registers };
}

/** The registration as the wallet signs it: Phoenix's instructions, the wallet paying, the blockhash; no signature yet. */
export function registerTransaction(built: RegisterIxs, owner: string, blockhash: string): Transaction {
  const tx = new Transaction({ feePayer: new PublicKey(owner), recentBlockhash: blockhash });
  for (const ix of built.instructions) {
    tx.add(
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((entry) => ({ pubkey: new PublicKey(entry.pubkey), isSigner: entry.isSigner, isWritable: entry.isWritable })),
        data: Buffer.from(ix.data),
      }),
    );
  }
  return tx;
}

/** The transaction's bytes for the wallet, and the digest the seal holds — over the bytes read back, as the relay reads them. */
export function registerWire(tx: Transaction): Readonly<{ wire: string; digest: string }> {
  const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  return { wire, digest: collateralDigest(Transaction.from(Buffer.from(wire, "base64"))) };
}

/* ---------------------------------------------------------------- seal */

const PURPOSE = "phoenix.register.v1";
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The seal over a registration: whose, Phoenix's onboarder, what the bytes do, whether they create the account. */
export type RegisterTicket = Readonly<{ v: 1; owner: string; onboarder: string; digest: string; registers: boolean; issuedAt: number; expiresAt: number }>;

const secretOf = (env: Env): string | null => {
  const value = env[TICKET_KEY_ENV];
  return value && value.length >= 16 ? value : null;
};
const mac = (payload: string, secret: string) => createHmac("sha256", secret).update(`${PURPOSE}.${payload}`).digest("base64url");

export const registerKeyConfigured = (env: Env): boolean => secretOf(env) !== null;

/** The seal over the registration the wallet is about to sign; it dies with the bytes' blockhash (`ttlMs`, at most one life). */
export function issueRegisterTicket(input: Pick<RegisterTicket, "owner" | "onboarder" | "digest" | "registers">, env: Env, now = Date.now(), ttlMs = TICKET_TTL_MS): string | null {
  const secret = secretOf(env);
  if (!secret) return null;
  const ticket: RegisterTicket = { v: 1, ...input, issuedAt: now, expiresAt: now + Math.max(0, Math.min(ttlMs, TICKET_TTL_MS)) };
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export type RegisterTicketRead = Readonly<{ ok: true; ticket: RegisterTicket }> | Readonly<{ ok: false; code: "TICKET_INVALID" | "TICKET_EXPIRED" }>;

export function readRegisterTicket(value: unknown, env: Env, now = Date.now()): RegisterTicketRead {
  const secret = secretOf(env);
  if (!secret || typeof value !== "string" || value.length > 2048) return { ok: false, code: "TICKET_INVALID" };
  const dot = value.lastIndexOf(".");
  if (dot < 1) return { ok: false, code: "TICKET_INVALID" };
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1), "base64url");
  const expected = Buffer.from(mac(payload, secret), "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, code: "TICKET_INVALID" };
  let parsed: Partial<RegisterTicket>;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<RegisterTicket>;
  } catch {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (
    parsed.v !== 1 ||
    typeof parsed.owner !== "string" ||
    !WALLET.test(parsed.owner) ||
    typeof parsed.onboarder !== "string" ||
    !WALLET.test(parsed.onboarder) ||
    typeof parsed.digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(parsed.digest) ||
    typeof parsed.registers !== "boolean" ||
    typeof parsed.issuedAt !== "number" ||
    typeof parsed.expiresAt !== "number"
  ) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (parsed.issuedAt > now + 60_000) return { ok: false, code: "TICKET_INVALID" };
  if (now > parsed.expiresAt) return { ok: false, code: "TICKET_EXPIRED" };
  return { ok: true, ticket: parsed as RegisterTicket };
}

export type RegisterSigned = Readonly<{ ok: true; wire: string; signature: string }> | Readonly<{ ok: false; code: "SIGNED_MISMATCH" | "NOT_SIGNED" }>;

/**
 * The wallet's bytes against the seal: the one legacy transaction, doing what the digest says, paid for by the seal's
 * wallet, signed by exactly the wallet and Phoenix's onboarder — the wallet's signature real over these bytes, the
 * onboarder's place left for Phoenix.
 */
export function checkRegisterSigned(ticket: Pick<RegisterTicket, "owner" | "onboarder" | "digest">, wire: unknown): RegisterSigned {
  if (typeof wire !== "string" || wire.length > 4096) return { ok: false, code: "SIGNED_MISMATCH" };
  let transaction: Transaction;
  let exact: VersionedTransaction;
  try {
    transaction = Transaction.from(Buffer.from(wire, "base64"));
    exact = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
  } catch {
    return { ok: false, code: "SIGNED_MISMATCH" };
  }
  if (exact.version !== "legacy" || transaction.feePayer?.toBase58() !== ticket.owner) return { ok: false, code: "SIGNED_MISMATCH" };
  if (collateralDigest(transaction) !== ticket.digest || !walletAdditionsAllowed(transaction)) return { ok: false, code: "SIGNED_MISMATCH" };
  const required = exact.message.staticAccountKeys.slice(0, exact.message.header.numRequiredSignatures).map((entry) => entry.toBase58());
  if (required.length !== 2 || required[0] !== ticket.owner || required[1] !== ticket.onboarder) return { ok: false, code: "SIGNED_MISMATCH" };
  const own = exact.signatures[0];
  if (!own || !own.some((byte) => byte !== 0) || !ed25519Valid(exact.message.serialize(), own, new PublicKey(ticket.owner))) return { ok: false, code: "NOT_SIGNED" };
  return { ok: true, wire, signature: base58(own) };
}

/** The body for `send-register-ixs`: the wallet-signed transaction, the onboarder's place left for Phoenix. */
export function sendBody(wire: string, owner: string) {
  return {
    transaction: wire,
    traderAuthority: owner,
    txFeePayer: owner,
    maxPositions: REGISTER_MAX_POSITIONS,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  };
}

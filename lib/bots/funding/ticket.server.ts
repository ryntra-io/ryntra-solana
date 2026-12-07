/**
 * HMAC-SHA256 review tickets and one-shot atomic claim ledger for the funding bot.
 *
 * Binds the exact semantic/message digests of all transactions in a multi-leg batch (optional
 * Phoenix registration, Phoenix FOK short, spot buy/sell, and pre-signed conditional
 * reduce-only unwind) to the wallet, market, amounts, and user rules.
 *
 * Wallet adoption:
 * - Single-signer Phoenix transactions (Leg 1 short, Leg 3 unwind, Exit close) seal via
 *   `collateralDigest` and verify via `checkSigned` (`lib/phoenix/collateral.ts`), safely
 *   accepting Phantom / Wallet Standard ComputeBudget repricing and read-only Lighthouse
 *   assertions while rejecting any change to trade instructions, accounts, or signers.
 * - Single-signer Spot transactions (DFlow Spot / Jupiter /build) accept exact matches or
 *   recognised wallet guards via `assessSwapWalletAdoption` (`lib/solana/swap-adoption.ts`)
 *   pinned to the reviewed wire stored in Guard under the ticket ID.
 * - Co-signed transactions (DFlow Equities RFQ, JupiterZ pre-signed, Phoenix register) require
 *   exact message byte equality since any modification invalidates the co-signer's signature.
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { PublicKey, Transaction } from "@solana/web3.js";

import type { GuardStore } from "../../guard/store.ts";
import { checkSigned, collateralDigest } from "../../phoenix/collateral.ts";
import { base58 } from "../../solana/limits/model.ts";
import { ed25519Valid } from "../../solana/limits/trigger-tx.ts";
import { assessSwapWalletAdoption } from "../../solana/swap-adoption.ts";
import { isV1Wire, readV1 } from "../../solana/v1-tx.ts";
import type { FundingAssetClass, FundingRules, FundingSpotRoute } from "./model.ts";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  decodeFundingWire,
  LIGHTHOUSE_PROGRAM_ID,
  type DecodedFundingWire,
} from "./verify-client.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const FUNDING_TICKET_KEY_ENV = "BETA_TOKEN_SECRET";
const PURPOSE = "ryntra.funding-bot.v1";
export const FUNDING_TICKET_COLLECTION = "fundingBotTickets";
const MAX_TICKET_LENGTH = 16_384;
const MAX_CLOCK_SKEW_MS = 60_000;

export type FundingSpotSubmitMode = "rpc" | "dflow-equities" | "jupiter-execute";

export type FundingEntryTicketPayload = Readonly<{
  v: 1;
  id: string;
  action: "entry";
  owner: string;
  symbol: string;
  name: string;
  assetClass: FundingAssetClass;
  spotMint: string;
  spotSymbol: string;
  spotDecimals: number;
  spotUiMultiplier: number;
  spotIssuer: string | null;
  spotPerPerpUnit: number;
  spotRoute: FundingSpotRoute;
  spotSubmitMode: FundingSpotSubmitMode;
  spotAllowMakerCoSigner: boolean;
  spotRequestId: string | null;
  spotLastValidBlockHeight: string | null;
  notionalUsd: number;
  leverage: number;
  requiredMarginUsd: number;
  /** Micro-USDC deposited into Phoenix inside Leg 1 ("0" when no deposit). */
  depositMicro: string;
  termDays: number;
  sizeLots: string;
  sizeUnits: number;
  spotAmountRaw: string;
  spotExpectedOutRaw: string;
  spotMinOutRaw: string;
  entryPerpUsd: number;
  entrySpotUsd: number;
  entryBasisBps: number;
  entryFundingAnnualPct: number;
  entryCostUsd: number;
  estExitCostUsd: number;
  rules: FundingRules;
  /** Exact raw message SHA-256 hex digest of optional Phoenix register tx, or null. */
  registerDigest: string | null;
  /**
   * Digests for [leg1PerpShort (collateralDigest), leg2SpotBuy (wireMessageDigest), leg3PerpUnwind (collateralDigest)].
   */
  messages: readonly [string, string, string];
  issuedAt: number;
  expiresAt: number;
}>;

export type FundingExitTicketPayload = Readonly<{
  v: 1;
  id: string;
  action: "exit" | "unwind";
  owner: string;
  positionId: string;
  symbol: string;
  spotMint: string;
  spotRoute: FundingSpotRoute;
  spotSubmitMode: FundingSpotSubmitMode | null;
  spotAllowMakerCoSigner: boolean;
  /** True when review built a short-only safety close because a live spot sell quote was unavailable while user still held spot. */
  spotUnavailable?: boolean;
  spotRequestId: string | null;
  spotLastValidBlockHeight: string | null;
  /** Semantic `collateralDigest` hex of Phoenix reduce-only close tx, or null if spot-only. */
  perpCloseDigest: string | null;
  /** Exact raw message SHA-256 hex digest of spot sell back to USDC tx, or null if unwind-only. */
  spotSellDigest: string | null;
  currentPerpUsd: number;
  currentSpotUsd: number;
  issuedAt: number;
  expiresAt: number;
}>;

export type FundingTicketPayload = FundingEntryTicketPayload | FundingExitTicketPayload;

function secretOf(env: Env): string | null {
  const value = env[FUNDING_TICKET_KEY_ENV];
  return value && value.length >= 16 ? value : null;
}

export function fundingTicketKeyConfigured(env: Env): boolean {
  return secretOf(env) !== null;
}

const mac = (payload: string, secret: string): string =>
  createHmac("sha256", secret).update(`${PURPOSE}.${payload}`).digest("base64url");

/** Computes canonical SHA-256 hex digest of a Solana wire transaction's exact serialized message bytes. */
export function wireMessageDigest(wireBase64: string): string | null {
  const wire = decodeFundingWire(wireBase64);
  if (!wire) return null;
  return createHash("sha256").update(wire.messageBytes).digest("hex");
}

/**
 * Computes the semantic digest (`collateralDigest`) of a single-signer Phoenix legacy or v1 transaction.
 * Excludes ComputeBudget and Lighthouse instructions so wallet-standard guard additions pass verification.
 */
export function phoenixSemanticDigest(wireBase64: string): string | null {
  const wire = decodeFundingWire(wireBase64);
  if (!wire || (wire.version !== "legacy" && wire.version !== 1)) return null;
  try {
    const raw = Buffer.from(wireBase64, "base64");
    if (isV1Wire(raw)) return collateralDigest(readV1(raw).view);
    return collateralDigest(Transaction.from(raw));
  } catch {
    return null;
  }
}

export function newFundingTicketId(): string {
  return randomUUID();
}

export function issueFundingTicket(
  payload:
    | Omit<FundingEntryTicketPayload, "v" | "id" | "issuedAt" | "expiresAt">
    | Omit<FundingExitTicketPayload, "v" | "id" | "issuedAt" | "expiresAt">,
  env: Env,
  nowMs: number,
  ttlMs: number,
  explicitId?: string,
): string | null {
  const secret = secretOf(env);
  if (!secret) return null;
  const full = {
    ...payload,
    v: 1 as const,
    id: explicitId ?? randomUUID(),
    issuedAt: nowMs,
    expiresAt: nowMs + Math.max(1_000, ttlMs),
  };
  const encoded = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  return `${encoded}.${mac(encoded, secret)}`;
}

export type ReadTicketResult =
  | Readonly<{ ok: true; ticket: FundingTicketPayload }>
  | Readonly<{ ok: false; code: "TICKET_INVALID" | "TICKET_EXPIRED" }>;

export function readFundingTicket(sealed: unknown, env: Env, nowMs: number): ReadTicketResult {
  const secret = secretOf(env);
  if (!secret || typeof sealed !== "string" || sealed.length === 0 || sealed.length > MAX_TICKET_LENGTH) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  const dot = sealed.indexOf(".");
  if (dot <= 0 || dot !== sealed.lastIndexOf(".")) return { ok: false, code: "TICKET_INVALID" };
  const encoded = sealed.slice(0, dot);
  const sig = sealed.slice(dot + 1);
  const expected = mac(encoded, secret);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: "TICKET_INVALID" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, code: "TICKET_INVALID" };
  const ticket = parsed as FundingTicketPayload;
  if (
    ticket.v !== 1 ||
    typeof ticket.id !== "string" ||
    ticket.id.length === 0 ||
    typeof ticket.owner !== "string" ||
    typeof ticket.issuedAt !== "number" ||
    !Number.isFinite(ticket.issuedAt) ||
    typeof ticket.expiresAt !== "number" ||
    !Number.isFinite(ticket.expiresAt) ||
    ticket.issuedAt > nowMs + MAX_CLOCK_SKEW_MS
  ) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (nowMs > ticket.expiresAt) return { ok: false, code: "TICKET_EXPIRED" };
  return { ok: true, ticket };
}

export type VerifiedSignedTx = Readonly<{
  wireBase64: string;
  signature: string;
  messageDigest: string;
  adopted?: boolean;
}>;

/**
 * Verifies a single user-signed wire transaction against its exact expected message SHA-256 hex digest
 * and confirms the wallet's Ed25519 signature over those exact message bytes.
 */
export function verifySignedWire(
  signedWireBase64: unknown,
  expectedOwner: string,
  expectedDigestHex: string,
): Readonly<{ ok: true; value: VerifiedSignedTx }> | Readonly<{ ok: false; code: "TAMPERED" | "NOT_SIGNED" }> {
  if (typeof signedWireBase64 !== "string" || signedWireBase64.length === 0 || signedWireBase64.length > 8_192) {
    return { ok: false, code: "TAMPERED" };
  }
  const wire = decodeFundingWire(signedWireBase64);
  if (!wire) return { ok: false, code: "TAMPERED" };

  const digest = createHash("sha256").update(wire.messageBytes).digest("hex");
  if (digest !== expectedDigestHex) {
    return { ok: false, code: "TAMPERED" };
  }
  if (wire.staticAccounts[0] !== expectedOwner) {
    return { ok: false, code: "TAMPERED" };
  }
  const ownerSig = wire.signatures[expectedOwner];
  if (!ownerSig || ownerSig.length !== 64 || ownerSig.every((b) => b === 0)) {
    return { ok: false, code: "NOT_SIGNED" };
  }
  let ownerKey: PublicKey;
  try {
    ownerKey = new PublicKey(expectedOwner);
  } catch {
    return { ok: false, code: "TAMPERED" };
  }
  if (!ed25519Valid(wire.messageBytes, ownerSig, ownerKey)) {
    return { ok: false, code: "NOT_SIGNED" };
  }
  return {
    ok: true,
    value: {
      wireBase64: signedWireBase64,
      signature: base58(ownerSig),
      messageDigest: digest,
      adopted: false,
    },
  };
}

/**
 * Verifies a single-signer Phoenix transaction (legacy or v1) against its sealed `collateralDigest`,
 * tolerating Phantom / Wallet Standard ComputeBudget and read-only Lighthouse assertions while
 * verifying the wallet's Ed25519 signature over the signed message bytes.
 */
export function verifySignedPhoenixWire(
  signedWireBase64: unknown,
  expectedOwner: string,
  expectedSemanticDigestHex: string,
): Readonly<{ ok: true; value: VerifiedSignedTx }> | Readonly<{ ok: false; code: "TAMPERED" | "NOT_SIGNED" }> {
  const checked = checkSigned({ owner: expectedOwner, messages: [expectedSemanticDigestHex] }, [signedWireBase64]);
  if (!checked.ok) {
    return { ok: false, code: checked.code === "NOT_SIGNED" ? "NOT_SIGNED" : "TAMPERED" };
  }
  const digest = wireMessageDigest(checked.wire) ?? expectedSemanticDigestHex;
  return {
    ok: true,
    value: {
      wireBase64: checked.wire,
      signature: checked.signature,
      messageDigest: digest,
      adopted: false,
    },
  };
}

const WALLET_GUARD_PROGRAMS = new Set<string>([COMPUTE_BUDGET_PROGRAM_ID, LIGHTHOUSE_PROGRAM_ID]);

/**
 * Canonical resolved account identity for any instruction account index on legacy or v0 wires:
 * - Static keys resolve to `s:<pubkey>:<signer>:<writable>` independent of key-array renumbering.
 * - ALT keys resolve to `a:<lookupTableAddress>:<w|r>:<indexInTable>` independent of static-key shifts.
 */
function canonicalAccountRef(wire: DecodedFundingWire, idx: number): string | null {
  const staticLen = wire.staticAccounts.length;
  if (idx < 0) return null;
  if (idx < staticLen) {
    const pubkey = wire.staticAccounts[idx];
    if (!pubkey) return null;
    const signer = idx < wire.header.numSignerAccounts;
    const writable = signer
      ? idx < wire.header.numSignerAccounts - wire.header.numReadonlySignerAccounts
      : idx < staticLen - wire.header.numReadonlyNonSignerAccounts;
    return `s:${pubkey}:${signer ? 1 : 0}:${writable ? 1 : 0}`;
  }
  let offset = idx - staticLen;
  for (const lut of wire.addressTableLookups) {
    if (offset < lut.writableIndexes.length) {
      return `a:${lut.lookupTableAddress}:w:${lut.writableIndexes[offset]}`;
    }
    offset -= lut.writableIndexes.length;
  }
  for (const lut of wire.addressTableLookups) {
    if (offset < lut.readonlyIndexes.length) {
      return `a:${lut.lookupTableAddress}:r:${lut.readonlyIndexes[offset]}`;
    }
    offset -= lut.readonlyIndexes.length;
  }
  return null;
}

/**
 * Verifies 100% mathematical equality of every non-guard business instruction between the
 * reviewed wire and a wallet-adopted wire: exact program, exact data bytes, and exact resolved
 * static/ALT accounts and signer/writable privileges (closing v0 ALT-index & static-account redirects).
 */
function businessInstructionsIdentical(reviewed: DecodedFundingWire, signed: DecodedFundingWire): boolean {
  if (reviewed.version !== signed.version) return false;
  if (reviewed.lifetimeToken !== signed.lifetimeToken) return false;
  if (reviewed.header.numSignerAccounts !== 1 || signed.header.numSignerAccounts !== 1) return false;
  if (reviewed.staticAccounts[0] !== signed.staticAccounts[0]) return false;

  const extractBusiness = (wire: DecodedFundingWire) =>
    wire.instructions
      .filter((ix) => !WALLET_GUARD_PROGRAMS.has(wire.staticAccounts[ix.programAddressIndex] ?? ""))
      .map((ix) => ({
        program: wire.staticAccounts[ix.programAddressIndex] ?? "",
        data: ix.data,
        accounts: ix.accountIndices.map((idx) => canonicalAccountRef(wire, idx)),
      }));

  const left = extractBusiness(reviewed);
  const right = extractBusiness(signed);
  if (left.length !== right.length || left.length === 0) return false;

  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (!a.program || a.program !== b.program) return false;
    if (a.data.byteLength !== b.data.byteLength) return false;
    for (let j = 0; j < a.data.byteLength; j += 1) {
      if (a.data[j] !== b.data[j]) return false;
    }
    if (a.accounts.length !== b.accounts.length) return false;
    for (let k = 0; k < a.accounts.length; k += 1) {
      if (a.accounts[k] === null || a.accounts[k] !== b.accounts[k]) return false;
    }
  }
  return true;
}

/**
 * Verifies a signed spot swap wire against its sealed review digest:
 * - Exact byte match always passes (for both co-signed and single-signer swaps).
 * - For single-signer swaps (`!allowMakerCoSigner`), if the wallet attached bounded ComputeBudget
 *   or read-only Lighthouse assertions, validates BOTH `assessSwapWalletAdoption` AND exact
 *   canonical static+ALT business-instruction account & privilege equality against the reviewed
 *   wire pinned to `expectedDigestHex`, then verifies the wallet's Ed25519 signature.
 */
export function verifySignedSpotWire(args: Readonly<{
  signedWireBase64: unknown;
  expectedOwner: string;
  expectedDigestHex: string;
  allowMakerCoSigner: boolean;
  reviewedWireBase64: string | null;
}>): Readonly<{ ok: true; value: VerifiedSignedTx }> | Readonly<{ ok: false; code: "TAMPERED" | "NOT_SIGNED" }> {
  const exact = verifySignedWire(args.signedWireBase64, args.expectedOwner, args.expectedDigestHex);
  if (exact.ok || exact.code === "NOT_SIGNED") return exact;
  if (args.allowMakerCoSigner || !args.reviewedWireBase64 || typeof args.signedWireBase64 !== "string") {
    return { ok: false, code: "TAMPERED" };
  }
  if (wireMessageDigest(args.reviewedWireBase64) !== args.expectedDigestHex) {
    return { ok: false, code: "TAMPERED" };
  }
  const adoption = assessSwapWalletAdoption({
    reviewedWireBase64: args.reviewedWireBase64,
    signedWireBase64: args.signedWireBase64,
  });
  if (!adoption.ok) return { ok: false, code: "TAMPERED" };
  const reviewedWire = decodeFundingWire(args.reviewedWireBase64);
  const signedWire = decodeFundingWire(args.signedWireBase64);
  if (!reviewedWire || !signedWire || signedWire.staticAccounts[0] !== args.expectedOwner) {
    return { ok: false, code: "TAMPERED" };
  }
  if (!businessInstructionsIdentical(reviewedWire, signedWire)) {
    return { ok: false, code: "TAMPERED" };
  }
  const ownerSig = signedWire.signatures[args.expectedOwner];
  if (!ownerSig || ownerSig.length !== 64 || ownerSig.every((b) => b === 0)) {
    return { ok: false, code: "NOT_SIGNED" };
  }
  let ownerKey: PublicKey;
  try {
    ownerKey = new PublicKey(args.expectedOwner);
  } catch {
    return { ok: false, code: "TAMPERED" };
  }
  if (!ed25519Valid(signedWire.messageBytes, ownerSig, ownerKey)) {
    return { ok: false, code: "NOT_SIGNED" };
  }
  return {
    ok: true,
    value: {
      wireBase64: args.signedWireBase64,
      signature: base58(ownerSig),
      messageDigest: createHash("sha256").update(signedWire.messageBytes).digest("hex"),
      adopted: adoption.lane === "WALLET_GUARDS",
    },
  };
}

/** Stores the reviewed unsigned spot wire under the ticket ID for optional wallet-guard adoption checks. */
export async function saveReviewedSpotWire(store: GuardStore, ticketId: string, wireBase64: string, expiresAt: number): Promise<void> {
  await store
    .collection<Readonly<{ wireBase64: string; expiresAt: number }>>(FUNDING_TICKET_COLLECTION)
    .set(`w:${ticketId}`, { wireBase64, expiresAt });
}

export async function readReviewedSpotWire(store: GuardStore, ticketId: string): Promise<string | null> {
  const row = await store
    .collection<Readonly<{ wireBase64: string; expiresAt: number }>>(FUNDING_TICKET_COLLECTION)
    .get(`w:${ticketId}`);
  return row && typeof row.wireBase64 === "string" ? row.wireBase64 : null;
}

/**
 * Atomically claims a funding ticket ID once in the Guard store so replaying the same
 * signed bundle can never broadcast twice.
 */
export async function claimFundingTicketOnce(
  store: GuardStore,
  ticketId: string,
  owner: string,
  nowMs: number,
): Promise<boolean> {
  const key = `t:${ticketId}`;
  return store.collection<Readonly<{ owner: string; claimedAt: number }>>(FUNDING_TICKET_COLLECTION).insertIfAbsent(key, {
    owner,
    claimedAt: nowMs,
  });
}

/**
 * HMAC-sealed ticket for DLMM Pro one-ticket Reposition («Перекласти») and single-position Zap Out to SOL.
 *
 * Distinct domain separation (`earn-pro.extra.v1`) keeps these tickets strictly isolated from `/api/v1/earn/pro/submit`.
 * Supports sealed fresh-NFT cosigners (reposition) and verified address lookup tables (Jupiter Zap Out), while holding
 * every signed transaction to the exact reviewed message digest, fee payer, wallet-addition rules, and Ed25519 checks.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { VersionedTransaction, type AddressLookupTableAccount } from "@solana/web3.js";

import {
  MAX_TICKET_LOOKUPS,
  TICKET_KEY_ENV,
  TICKET_TTL_MS,
  decodeWire,
  openCosigners,
  reviewedDigest,
  sealCosigners,
  walletAdditionsAllowed,
  type Cosigner,
} from "../liquidity/studio/ticket.ts";
import { base58 } from "../solana/limits/model.ts";
import { ed25519Valid } from "../solana/limits/trigger-tx.ts";
import type { EarnProNetwork } from "./gate.ts";
import { MAX_TICKET_MESSAGES } from "./ticket.ts";

const PURPOSE = "earn-pro.extra.v1";

export const EARN_PRO_EXTRA_ACTIONS = ["reposition", "zap_out"] as const;
export type EarnProExtraAction = (typeof EARN_PRO_EXTRA_ACTIONS)[number];

type Env = Readonly<Record<string, string | undefined>>;

export type EarnProExtraTicket = Readonly<{
  v: 1;
  network: EarnProNetwork;
  owner: string;
  action: EarnProExtraAction;
  pool: string;
  /** Existing position NFT being withdrawn. */
  nftMint: string;
  /** Fresh position NFT opened during reposition; null for zap_out. */
  newNftMint: string | null;
  messages: readonly string[];
  cosign: string | null;
  /** Verified address lookup tables used by version-0 Jupiter Zap Out transactions; absent means zero ALTs allowed. */
  lookups?: readonly string[];
  issuedAt: number;
  expiresAt: number;
}>;

const secretOf = (env: Env): string | null => {
  const value = env[TICKET_KEY_ENV];
  return value && value.length >= 16 ? value : null;
};
const mac = (payload: string, secret: string) => createHmac("sha256", secret).update(`${PURPOSE}.${payload}`).digest("base64url");
const isAddress = (value: unknown): value is string => typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

export function digestOfExtra(wireBase64: string, tables: readonly AddressLookupTableAccount[] = []): string | null {
  const decoded = decodeWire(wireBase64, tables);
  return decoded ? reviewedDigest(decoded) : null;
}

export function issueEarnProExtraTicket(
  input: Omit<EarnProExtraTicket, "v" | "issuedAt" | "expiresAt">,
  env: Env,
  now = Date.now(),
  ttlMs = TICKET_TTL_MS,
): string | null {
  const secret = secretOf(env);
  if (!secret) return null;
  const ticket: EarnProExtraTicket = {
    v: 1,
    ...input,
    issuedAt: now,
    expiresAt: now + Math.max(0, Math.min(ttlMs, TICKET_TTL_MS)),
  };
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export type EarnProExtraTicketRead =
  | Readonly<{ ok: true; ticket: EarnProExtraTicket }>
  | Readonly<{ ok: false; code: "TICKET_INVALID" | "TICKET_EXPIRED" }>;

export function readEarnProExtraTicket(value: unknown, env: Env, now = Date.now()): EarnProExtraTicketRead {
  const secret = secretOf(env);
  if (!secret || typeof value !== "string" || value.length > 8_192) return { ok: false, code: "TICKET_INVALID" };
  const dot = value.lastIndexOf(".");
  if (dot < 1) return { ok: false, code: "TICKET_INVALID" };
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1), "base64url");
  const expected = Buffer.from(mac(payload, secret), "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, code: "TICKET_INVALID" };
  let parsed: Partial<EarnProExtraTicket>;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<EarnProExtraTicket>;
  } catch {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (
    parsed.v !== 1 ||
    (parsed.network !== "devnet" && parsed.network !== "mainnet") ||
    !isAddress(parsed.owner) ||
    typeof parsed.action !== "string" ||
    !(EARN_PRO_EXTRA_ACTIONS as readonly string[]).includes(parsed.action) ||
    !isAddress(parsed.pool) ||
    !isAddress(parsed.nftMint) ||
    !(parsed.newNftMint === null || isAddress(parsed.newNftMint)) ||
    !Array.isArray(parsed.messages) ||
    parsed.messages.length === 0 ||
    parsed.messages.length > MAX_TICKET_MESSAGES ||
    !parsed.messages.every((digest) => typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)) ||
    !(parsed.cosign === null || (typeof parsed.cosign === "string" && parsed.cosign.length <= 4_096)) ||
    !(parsed.lookups === undefined || (Array.isArray(parsed.lookups) && parsed.lookups.length <= MAX_TICKET_LOOKUPS && parsed.lookups.every(isAddress))) ||
    typeof parsed.issuedAt !== "number" ||
    typeof parsed.expiresAt !== "number"
  ) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (parsed.issuedAt > now + 60_000) return { ok: false, code: "TICKET_INVALID" };
  if (now > parsed.expiresAt) return { ok: false, code: "TICKET_EXPIRED" };
  return { ok: true, ticket: parsed as EarnProExtraTicket };
}

export type EarnProExtraSigned =
  | Readonly<{ ok: true; signatures: readonly string[]; wires: readonly string[] }>
  | Readonly<{ ok: false; code: "SIGNED_MISMATCH" | "NOT_SIGNED"; index: number }>;

/**
 * Verifies every wallet-signed transaction against the sealed extra ticket, adds any sealed fresh-NFT cosigner
 * signature over the exact signed message, and checks every required Ed25519 signature.
 */
export function checkEarnProExtraSigned(
  ticket: EarnProExtraTicket,
  signed: readonly unknown[],
  cosigners: readonly Cosigner[],
  tables: readonly AddressLookupTableAccount[] = [],
): EarnProExtraSigned {
  const sealedLookups = new Set(ticket.lookups ?? []);
  if (signed.length !== ticket.messages.length) {
    return { ok: false, code: "SIGNED_MISMATCH", index: Math.min(signed.length, ticket.messages.length) };
  }
  const signatures: string[] = [];
  const wires: string[] = [];
  for (let index = 0; index < signed.length; index += 1) {
    const wire = signed[index];
    if (typeof wire !== "string" || wire.length > 4_096) return { ok: false, code: "SIGNED_MISMATCH", index };
    let exact: VersionedTransaction;
    try {
      exact = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    } catch {
      return { ok: false, code: "SIGNED_MISMATCH", index };
    }
    if (exact.version !== 0) return { ok: false, code: "SIGNED_MISMATCH", index };
    const lookups = exact.message.addressTableLookups;
    if (lookups.length > 0 && !lookups.every((lookup) => sealedLookups.has(lookup.accountKey.toBase58()))) {
      return { ok: false, code: "SIGNED_MISMATCH", index };
    }
    const decoded = decodeWire(wire, tables);
    if (!decoded) return { ok: false, code: "SIGNED_MISMATCH", index };
    if (reviewedDigest(decoded) !== ticket.messages[index] || !walletAdditionsAllowed(decoded)) {
      return { ok: false, code: "SIGNED_MISMATCH", index };
    }
    if (decoded.feePayer?.toBase58() !== ticket.owner) return { ok: false, code: "SIGNED_MISMATCH", index };
    const mine = cosigners.filter((cosigner) => cosigner.index === index).map((cosigner) => cosigner.key);
    try {
      if (mine.length) exact.sign(mine);
    } catch {
      return { ok: false, code: "SIGNED_MISMATCH", index };
    }
    const message = exact.message.serialize();
    const required = exact.message.staticAccountKeys.slice(0, exact.message.header.numRequiredSignatures);
    const allReal = required.every((signer, at) => {
      const signature = exact.signatures[at];
      return Boolean(signature) && signature!.some((byte) => byte !== 0) && ed25519Valid(message, signature!, signer);
    });
    if (!allReal) return { ok: false, code: "NOT_SIGNED", index };
    signatures.push(base58(exact.signatures[0]!));
    wires.push(Buffer.from(exact.serialize()).toString("base64"));
  }
  return { ok: true, signatures, wires };
}

export { openCosigners, sealCosigners, TICKET_TTL_MS, type Cosigner };

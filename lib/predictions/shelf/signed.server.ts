/**
 * The seal between a ticket and its one send.
 *
 * When the server hands out a ticket it seals what the ticket is: the provider, the person, the action, the market, the
 * provider's own note, and a digest of the exact message the person's wallet will sign — signed with the server's key,
 * dying with the bytes. The send takes only bytes whose message is that message to the byte (a wallet that changes a
 * message makes another transaction, and a provider's co-signature would no longer hold), whose first signature is the
 * person's own over it, and whose other signatures are the ones the ticket carried. Then it sends them once.
 *
 * A provider with its own check of signed bytes (`ShelfProvider.accept`) reads them itself, from the ticket the seal
 * names: the seal is opened here first, so the ticket is still one the server handed out, unchanged and fresh.
 *
 * Without the server's key there is no seal and nothing is sent.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { PublicKey, VersionedTransaction } from "@solana/web3.js";

import { base58 } from "../../solana/limits/model.ts";
import { ed25519Valid } from "../../solana/limits/trigger-tx.ts";
import type { ShelfAction, ShelfTicket } from "./types.ts";

export const SEAL_KEY_ENV = "BETA_TOKEN_SECRET";
const PURPOSE = "predictions.shelf.v2";

type Env = Readonly<Record<string, string | undefined>>;

export type SealBody = Readonly<{ provider: string; owner: string; action: ShelfAction; market: string; note: string | null; digest: string; until: number }>;

const digestOf = (message: Uint8Array) => createHash("sha256").update(message).digest("hex");
const keyOf = (env: Env) => env[SEAL_KEY_ENV]?.trim() || null;
const mac = (key: string, body: SealBody) =>
  createHmac("sha256", key)
    .update(JSON.stringify([PURPOSE, body.provider, body.owner, body.action, body.market, body.note, body.digest, body.until]))
    .digest("base64url");

/** The ticket's seal, or null when the server has no key or the ticket's bytes do not read (then it hands out no ticket). */
export function sealTicket(ticket: Pick<ShelfTicket, "provider" | "owner" | "action" | "market" | "transaction" | "at" | "signableMs"> & Readonly<{ note?: string | null }>, env: Env = process.env): string | null {
  const key = keyOf(env);
  if (!key) return null;
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64"));
  } catch {
    // Bytes that do not read are no ticket: nothing is sealed.
    return null;
  }
  const body: SealBody = { provider: ticket.provider, owner: ticket.owner, action: ticket.action, market: ticket.market, note: ticket.note ?? null, digest: digestOf(tx.message.serialize()), until: ticket.at + ticket.signableMs };
  return `${Buffer.from(JSON.stringify(body)).toString("base64url")}.${mac(key, body)}`;
}

export type Opened = Readonly<{ ok: true; body: SealBody; built: VersionedTransaction }> | Readonly<{ ok: false; reason: "SEAL" | "AGED" | "UNREADABLE" | "MESSAGE" }>;

/**
 * A seal opened: the server's own, still fresh, and over exactly the ticket's bytes handed back as `unsigned`. What
 * the body says is then what the server sealed.
 */
export function openSeal(seal: string, unsigned: string, now = Date.now(), env: Env = process.env): Opened {
  const key = keyOf(env);
  const [head, tag] = typeof seal === "string" ? seal.split(".") : [];
  if (!key || !head || !tag) return { ok: false, reason: "SEAL" };
  let body: SealBody;
  try {
    body = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as SealBody;
  } catch {
    return { ok: false, reason: "SEAL" };
  }
  if (typeof body !== "object" || body === null) return { ok: false, reason: "SEAL" };
  const want = Buffer.from(mac(key, body));
  const got = Buffer.from(tag);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "SEAL" };
  if (now > body.until) return { ok: false, reason: "AGED" };
  let built: VersionedTransaction;
  try {
    built = VersionedTransaction.deserialize(Buffer.from(unsigned, "base64"));
  } catch {
    return { ok: false, reason: "UNREADABLE" };
  }
  if (digestOf(built.message.serialize()) !== body.digest) return { ok: false, reason: "MESSAGE" };
  return { ok: true, body, built };
}

export type Accepted = Readonly<{ ok: true; wire: Uint8Array; signature: string; body: SealBody }> | Readonly<{ ok: false; reason: "SEAL" | "AGED" | "UNREADABLE" | "MESSAGE" | "SIGNATURE" | "OTHER_SIGNATURE" }>;

/** The person's signed bytes, held to an opened seal: the same message, the person's real signature, the ticket's other signatures unchanged. */
export function exactSigned(opened: Readonly<{ body: SealBody; built: VersionedTransaction }>, signed: string): Accepted {
  let back: VersionedTransaction;
  try {
    back = VersionedTransaction.deserialize(Buffer.from(signed, "base64"));
  } catch {
    return { ok: false, reason: "UNREADABLE" };
  }
  const message = back.message.serialize();
  if (digestOf(message) !== opened.body.digest) return { ok: false, reason: "MESSAGE" };
  const first = back.signatures[0];
  if (!first || first.every((b) => b === 0) || !ed25519Valid(message, first, new PublicKey(opened.body.owner))) return { ok: false, reason: "SIGNATURE" };
  for (let i = 1; i < back.signatures.length; i += 1) {
    const a = back.signatures[i]!;
    const b = opened.built.signatures[i];
    if (!b || a.length !== b.length || a.some((v, j) => v !== b[j])) return { ok: false, reason: "OTHER_SIGNATURE" };
  }
  return { ok: true, wire: back.serialize(), signature: base58(first), body: opened.body };
}

/**
 * The person's signed bytes, held to the sealed ticket: the seal opened, then the same message, the person's real
 * signature, the ticket's other signatures unchanged. `unsigned` — the ticket's own bytes as handed out (their
 * co-signatures are compared).
 */
export function acceptSigned(seal: string, unsigned: string, signed: string, now = Date.now(), env: Env = process.env): Accepted {
  const opened = openSeal(seal, unsigned, now, env);
  return opened.ok ? exactSigned(opened, signed) : opened;
}

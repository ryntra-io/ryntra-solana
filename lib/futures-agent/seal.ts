/**
 * The seal between what a route built for her wallet and what it relays: whose, for what, and the digest of each message
 * — signed with the server's key under its own purpose, as the collateral's and the orders' seals. The wallet hands back
 * signed bytes; only bytes whose messages are these, signed by her, go to the chain. Nothing secret rides in it.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SEAL_KEY_ENV = "BETA_TOKEN_SECRET";
const PURPOSE = "futures.agent.v1";
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type SealAction = "enable" | "stop" | "withdraw";

export type Seal = Readonly<{
  v: 1;
  owner: string;
  action: SealAction;
  /** The agent's record key (`./record.ts`). */
  key: string;
  /** sha256 of each message, in the order they land. */
  messages: readonly string[];
  /** Phoenix's registration ahead of them: its message's digest and Phoenix's onboarder. */
  register: Readonly<{ digest: string; onboarder: string }> | null;
  /** A stop that brings everything home in her own signature: the USDC it sends her, micro-dollars as digits. */
  homeMicro?: string;
  issuedAt: number;
  expiresAt: number;
}>;

type Env = Readonly<Record<string, string | undefined>>;

const secretOf = (env: Env): string | null => {
  const value = env[SEAL_KEY_ENV];
  return value && value.length >= 16 ? value : null;
};
const mac = (payload: string, secret: string) => createHmac("sha256", secret).update(`${PURPOSE}.${payload}`).digest("base64url");

export const sealKeyConfigured = (env: Env): boolean => secretOf(env) !== null;
export const messageDigest = (message: Uint8Array): string => createHash("sha256").update(message).digest("hex");

export function issueSeal(input: Omit<Seal, "v" | "issuedAt" | "expiresAt">, env: Env, now: number, ttlMs: number): string | null {
  const secret = secretOf(env);
  if (!secret) return null;
  const seal: Seal = { v: 1, ...input, issuedAt: now, expiresAt: now + Math.max(0, ttlMs) };
  const payload = Buffer.from(JSON.stringify(seal)).toString("base64url");
  return `${payload}.${mac(payload, secret)}`;
}

export type SealRead = Readonly<{ ok: true; seal: Seal }> | Readonly<{ ok: false; code: "TICKET_INVALID" | "TICKET_EXPIRED" }>;

export function readSeal(value: unknown, env: Env, now: number): SealRead {
  const secret = secretOf(env);
  if (!secret || typeof value !== "string" || value.length > 8192) return { ok: false, code: "TICKET_INVALID" };
  const dot = value.lastIndexOf(".");
  if (dot < 1) return { ok: false, code: "TICKET_INVALID" };
  const payload = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1), "base64url");
  const expected = Buffer.from(mac(payload, secret), "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, code: "TICKET_INVALID" };
  let parsed: Partial<Seal>;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Seal>;
  } catch {
    return { ok: false, code: "TICKET_INVALID" };
  }
  const digest = (entry: unknown) => typeof entry === "string" && /^[0-9a-f]{64}$/.test(entry);
  if (
    parsed.v !== 1 ||
    typeof parsed.owner !== "string" ||
    !WALLET.test(parsed.owner) ||
    (parsed.action !== "enable" && parsed.action !== "stop" && parsed.action !== "withdraw") ||
    typeof parsed.key !== "string" ||
    !Array.isArray(parsed.messages) ||
    parsed.messages.length < 1 ||
    parsed.messages.length > 6 ||
    !parsed.messages.every(digest) ||
    (parsed.register !== null && (!parsed.register || !digest(parsed.register.digest) || typeof parsed.register.onboarder !== "string" || !WALLET.test(parsed.register.onboarder))) ||
    (parsed.homeMicro !== undefined && (typeof parsed.homeMicro !== "string" || !/^\d{1,24}$/.test(parsed.homeMicro))) ||
    typeof parsed.issuedAt !== "number" ||
    typeof parsed.expiresAt !== "number"
  ) {
    return { ok: false, code: "TICKET_INVALID" };
  }
  if (parsed.issuedAt > now + 60_000) return { ok: false, code: "TICKET_INVALID" };
  if (now > parsed.expiresAt) return { ok: false, code: "TICKET_EXPIRED" };
  return { ok: true, seal: parsed as Seal };
}

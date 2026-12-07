/**
 * The seal between an action's ticket and its one send.
 *
 * A ticket's terms — who, which market, the action and every figure the byte check holds the bytes to — are signed
 * with the server's key when the ticket is handed out, with the moment the bytes stop being signable. The send opens
 * the seal first: the terms it then checks the signed bytes against are the ones the server itself built, simulated
 * and judged, unchanged; a request cannot bring its own. Without the server's key there is no seal and nothing is sent.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { canonicalTerms, readTerms, type ActionTerms } from "./action.ts";

export const ACTION_SEAL_KEY_ENV = "BETA_TOKEN_SECRET";
const PURPOSE = "predictions.pm-amm.action.v1";

type Env = Readonly<Record<string, string | undefined>>;

const keyOf = (env: Env) => env[ACTION_SEAL_KEY_ENV]?.trim() || null;
const mac = (key: string, terms: ActionTerms, until: number) => createHmac("sha256", key).update(JSON.stringify([PURPOSE, canonicalTerms(terms), until])).digest("base64url");

/** The seal of a ticket's terms, good until `until` (ms since the epoch); null when the server has no key. */
export function sealAction(terms: ActionTerms, until: number, env: Env = process.env): string | null {
  const key = keyOf(env);
  if (!key) return null;
  return `${Buffer.from(JSON.stringify({ terms, until })).toString("base64url")}.${mac(key, terms, until)}`;
}

export type OpenedAction = Readonly<{ ok: true; terms: ActionTerms; until: number }> | Readonly<{ ok: false; reason: "SEAL" | "AGED" }>;

/** A seal opened: the server's own and still fresh. What the terms say is then what the server sealed. */
export function openAction(seal: unknown, now = Date.now(), env: Env = process.env): OpenedAction {
  const key = keyOf(env);
  const [head, tag, ...rest] = typeof seal === "string" ? seal.split(".") : [];
  if (!key || !head || !tag || rest.length > 0) return { ok: false, reason: "SEAL" };
  let terms: ActionTerms | null;
  let until: unknown;
  try {
    const body = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as { terms?: unknown; until?: unknown } | null;
    terms = readTerms(body?.terms);
    until = body?.until;
  } catch {
    return { ok: false, reason: "SEAL" };
  }
  if (!terms || typeof until !== "number" || !Number.isSafeInteger(until)) return { ok: false, reason: "SEAL" };
  const want = Buffer.from(mac(key, terms, until));
  const got = Buffer.from(tag);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "SEAL" };
  if (now > until) return { ok: false, reason: "AGED" };
  return { ok: true, terms, until };
}

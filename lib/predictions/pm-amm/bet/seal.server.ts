/**
 * The seal between a pari ticket and its one send — the same seal as an action's (`../seal.server.ts`), over the
 * pari's own terms and under a purpose of its own, so a seal of one can never open the other.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { ACTION_SEAL_KEY_ENV } from "../seal.server.ts";
import { canonicalPariTerms, readPariTerms, type PariTerms } from "./terms.ts";

const PURPOSE = "predictions.pm-amm.pari.v1";

type Env = Readonly<Record<string, string | undefined>>;

const keyOf = (env: Env) => env[ACTION_SEAL_KEY_ENV]?.trim() || null;
const mac = (key: string, terms: PariTerms, until: number) => createHmac("sha256", key).update(JSON.stringify([PURPOSE, canonicalPariTerms(terms), until])).digest("base64url");

/** The seal of a ticket's terms, good until `until` (ms since the epoch); null when the server has no key. */
export function sealPari(terms: PariTerms, until: number, env: Env = process.env): string | null {
  const key = keyOf(env);
  if (!key) return null;
  return `${Buffer.from(JSON.stringify({ terms, until })).toString("base64url")}.${mac(key, terms, until)}`;
}

export type OpenedPari = Readonly<{ ok: true; terms: PariTerms; until: number }> | Readonly<{ ok: false; reason: "SEAL" | "AGED" }>;

/** A seal opened: the server's own and still fresh. */
export function openPari(seal: unknown, now = Date.now(), env: Env = process.env): OpenedPari {
  const key = keyOf(env);
  const [head, tag, ...rest] = typeof seal === "string" ? seal.split(".") : [];
  if (!key || !head || !tag || rest.length > 0) return { ok: false, reason: "SEAL" };
  let terms: PariTerms | null;
  let until: unknown;
  try {
    const body = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as { terms?: unknown; until?: unknown } | null;
    terms = readPariTerms(body?.terms);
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

/**
 * Which pari keys this server has, from the names of its environment — never their values in a log.
 *
 * - `RYNTRA_PARI_MARKETS` — the markets key's public address; `RYNTRA_PARI_MARKETS_KMS_KEY` — its KMS key version;
 * - `RYNTRA_PARI_JUDGE` — the judge's public address (read by the pari engine too); `RYNTRA_PARI_JUDGE_KMS_KEY` — its
 *   KMS key version;
 * - the KMS token and endpoint — the same names Launch's KMS signer reads (`RYNTRA_LAUNCH_KMS_*`);
 * - `RYNTRA_PARI_SIGNER=closed` — the emergency switch: neither key signs; every step goes to the panel by hand.
 *
 * A role is on when its address and its KMS key version are both here and a KMS token can be had; otherwise it is off,
 * and the sentinel's steps for it wait in the panel, where a person with the right signs them.
 */

import { PublicKey } from "@solana/web3.js";

import { kmsEndpoint, kmsKeySigner, kmsTokenSource, KMS_KEY_VERSION, type Fetch } from "../../launch/signer/gcp-kms.server.ts";
import type { KeySigner } from "../../launch/signer/signer.server.ts";
import type { PariRole } from "./bounds.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const PARI_SIGNER_SWITCH = "RYNTRA_PARI_SIGNER";
export const PARI_SIGNER_ENV: Readonly<Record<PariRole, Readonly<{ address: string; kmsKey: string }>>> = Object.freeze({
  markets: { address: "RYNTRA_PARI_MARKETS", kmsKey: "RYNTRA_PARI_MARKETS_KMS_KEY" },
  judge: { address: "RYNTRA_PARI_JUDGE", kmsKey: "RYNTRA_PARI_JUDGE_KMS_KEY" },
});

function addressOf(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  try {
    return new PublicKey(text).toBase58() === text ? text : null;
  } catch {
    return null;
  }
}

/** The role's public address as configured; null — none. */
export const pariAddress = (role: PariRole, env: Env = process.env): string | null => addressOf(env[PARI_SIGNER_ENV[role].address]);

export const pariSignerClosed = (env: Env = process.env) => env[PARI_SIGNER_SWITCH]?.trim().toLowerCase() === "closed";

export type PariKey = Readonly<{ address: string; key: KeySigner }>;

/** The role's KMS key with the address it signs for; null when it is not configured here or the switch is closed. */
export function pariKey(role: PariRole, env: Env = process.env, options: Readonly<{ fetch?: Fetch; oidcToken?: () => Promise<string | null> }> = {}): PariKey | null {
  if (pariSignerClosed(env)) return null;
  const address = pariAddress(role, env);
  const keyVersion = env[PARI_SIGNER_ENV[role].kmsKey]?.trim();
  const endpoint = kmsEndpoint(env.RYNTRA_LAUNCH_KMS_ENDPOINT);
  const token = kmsTokenSource(env, options);
  if (!address || !keyVersion || !KMS_KEY_VERSION.test(keyVersion) || !endpoint || !token) return null;
  return { address, key: kmsKeySigner({ keyVersion, address, endpoint, token, ...(options.fetch ? { fetch: options.fetch } : {}) }) };
}

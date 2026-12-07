/**
 * CoinGecko API access — where a server read goes and with what.
 *
 * With `RYNTRA_COINGECKO_API_KEY` in the environment every read goes to the paid API
 * (`https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`); without it, to the public API
 * (`https://api.coingecko.com/api/v3`) and, for on-chain reads, to the public GeckoTerminal API — fewer points
 * and longer memories, never an error. The key lives only inside the closure `headers()` returns: it is not a
 * field of any object here, so it cannot reach a route's answer, a log line or the browser by `JSON.stringify`.
 *
 * Server only. The browser's own chart read (`city/lib/chart/direct.ts`) never sees the key.
 */

export const COINGECKO_API_KEY_ENV = "RYNTRA_COINGECKO_API_KEY";
export const COINGECKO_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
export const COINGECKO_PUBLIC_BASE = "https://api.coingecko.com/api/v3";
export const COINGECKO_KEY_HEADER = "x-cg-pro-api-key";
/** The public on-chain API without a key: the same paths as `…/api/v3/onchain`, under `/api/v2`. */
export const GECKOTERMINAL_PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";
/** The paid API's on-chain paths. */
export const COINGECKO_ONCHAIN_PRO_BASE = `${COINGECKO_PRO_BASE}/onchain`;

/** The plan a read went out on: `pro` — with Ryntra's key; `public` — keyless. */
export type CoingeckoPlan = "pro" | "public";

export type CoingeckoAccess = Readonly<{
  plan: CoingeckoPlan;
  /** The REST base of this plan. */
  base: string;
  /** The on-chain base of this plan (GeckoTerminal's public API without a key). */
  onchainBase: string;
  /** The request headers; the key, when there is one, only here. */
  headers: () => Record<string, string>;
}>;

const KEY_SHAPE = /^[A-Za-z0-9_-]{8,128}$/;

/** The key as the environment holds it, or null when it is absent or not a key's shape. Never logged. */
function keyOf(env: Record<string, string | undefined>): string | null {
  const raw = env[COINGECKO_API_KEY_ENV]?.trim();
  return raw && KEY_SHAPE.test(raw) ? raw : null;
}

/** Whether a key is set — the only fact about the key that leaves this file. */
export function coingeckoKeyed(env: Record<string, string | undefined> = process.env): boolean {
  return keyOf(env) !== null;
}

export function coingeckoAccess(env: Record<string, string | undefined> = process.env): CoingeckoAccess {
  const key = keyOf(env);
  if (key) {
    return Object.freeze({
      plan: "pro" as const,
      base: COINGECKO_PRO_BASE,
      onchainBase: COINGECKO_ONCHAIN_PRO_BASE,
      headers: () => ({ accept: "application/json", [COINGECKO_KEY_HEADER]: key }),
    });
  }
  return publicAccess();
}

/** The keyless way, also the spare one when the paid read cannot be had. */
export function publicAccess(): CoingeckoAccess {
  return Object.freeze({
    plan: "public" as const,
    base: COINGECKO_PUBLIC_BASE,
    onchainBase: GECKOTERMINAL_PUBLIC_BASE,
    headers: () => ({ accept: "application/json" }),
  });
}

/**
 * The paid on-chain address of a public GeckoTerminal one (`https://api.geckoterminal.com/api/v2/<path>` →
 * `https://pro-api.coingecko.com/api/v3/onchain/<path>`); null for any other address.
 */
export function onchainProUrl(publicUrl: string): string | null {
  const prefix = `${GECKOTERMINAL_PUBLIC_BASE}/`;
  if (!publicUrl.startsWith(prefix)) return null;
  return `${COINGECKO_ONCHAIN_PRO_BASE}/${publicUrl.slice(prefix.length)}`;
}

/** A text with the key, if any slipped into it, replaced — for the reasons a failure carries. */
export function withoutKey(text: string, env: Record<string, string | undefined> = process.env): string {
  const key = keyOf(env);
  return key ? text.split(key).join("•••") : text;
}

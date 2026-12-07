/**
 * One HTTP read of CoinGecko, bounded and parsed. Nothing here decides where to read or whether there is
 * budget — `client.server.ts` does; this only asks once, reads at most `ceilingBytes`, and says what came back in
 * words a caller can act on. The request's headers (the key among them) are never part of what it returns.
 */

export type CoingeckoFailureCode = "RATE_LIMITED" | "REFUSED" | "UNREACHABLE" | "MALFORMED" | "NOT_FOUND" | "NEEDS_KEY";

export type CoingeckoFailure = Readonly<{
  ok: false;
  code: CoingeckoFailureCode;
  reason: string;
  /** After a refusal for rate, or with the budget spent: how long until asking again may help, ms. */
  retryAfterMs?: number | null;
  /** The HTTP status, where one came. */
  status?: number;
}>;

export type CoingeckoBody = Readonly<{ ok: true; body: unknown }>;

export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_CEILING_BYTES = 4 * 1024 * 1024;

/** `Retry-After` in ms: whole seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export async function requestJson(
  url: string,
  headers: Record<string, string>,
  options: Readonly<{ fetcher?: typeof fetch; timeoutMs?: number; ceilingBytes?: number; label?: string }> = {},
): Promise<CoingeckoBody | CoingeckoFailure> {
  const fetcher = options.fetcher ?? globalThis.fetch;
  const ceiling = options.ceilingBytes ?? DEFAULT_CEILING_BYTES;
  const label = options.label ?? "CoinGecko";
  let response: Response;
  try {
    response = await fetcher(url, { headers, signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) });
  } catch (failure) {
    return { ok: false, code: "UNREACHABLE", reason: `${label} did not answer: ${failure instanceof Error ? failure.name : "network"}` };
  }
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: "RATE_LIMITED", reason: `${label} refused for rate.`, retryAfterMs: retryAfterMs(response.headers.get("retry-after")), status: 429 };
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: "NOT_FOUND", reason: `${label} has no such record.`, status: 404 };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: "REFUSED", reason: `${label} refused the read: HTTP ${response.status}`, status: response.status };
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > ceiling) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: "MALFORMED", reason: `${label} answered more than the read takes.`, status: response.status };
  }
  try {
    const text = await response.text();
    if (text.length > ceiling) return { ok: false, code: "MALFORMED", reason: `${label} answered more than the read takes.`, status: response.status };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "MALFORMED", reason: `${label} returned unreadable JSON.`, status: response.status };
  }
}

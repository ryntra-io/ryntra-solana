import { sharedRead } from "../stocks/shared-read.ts";

/**
 * One copy of a slow read for every instance, warm before anyone asks.
 *
 * Why: with little traffic every
 * instance's memory was cold, and each real visitor waited for the providers — the Pulse 2.6–5 s, a coin's trades
 * 1.3–4 s — while the same answer warm took 50–80 ms. The platform's data cache (`sharedRead`) holds one copy for every
 * instance; the warmer (`lib/warm/market.server.ts`) reads it every two minutes, so the copy a visitor meets is warm,
 * and the next one is read behind it.
 *
 * A copy is never trusted past `heldMs`: older, it is no copy at all — the source is read here, now, as before this
 * layer, and that answer is the answer. A copy older than `staleAfterMs` is answered with `stale: true`, so the screens
 * and the edge treat it as a held copy (the edge keeps it seconds, not its full time).
 *
 * Reads only. Quotes, orders and swaps never pass through here.
 */
export async function warmShared<T extends Readonly<{ ok: true; observedAt: string; stale?: boolean }>, F extends Readonly<{ ok: false }>>(
  key: readonly string[],
  seconds: number,
  read: () => Promise<T | F>,
  limits: Readonly<{ heldMs: number; staleAfterMs?: number; now?: () => number }>,
  /** Which answers are kept for every instance: a good one that is not itself a held copy, unless said otherwise. */
  keep: (value: T | F) => boolean = (value) => value.ok && value.stale !== true,
): Promise<T | F> {
  let shared: T | F;
  /* What the source answered when this very call read it (the first read, with no copy yet). A read the platform makes
     behind a served copy answers later and with a newer time, so it never passes for the copy served. */
  let readHere: string | null = null;
  const once = async () => {
    const value = await read();
    if (value.ok) readHere = value.observedAt;
    return value;
  };
  try {
    shared = await sharedRead<T | F>(["warm", "v1", ...key], Math.max(5, Math.round(seconds)), once, keep);
  } catch {
    return read();
  }
  if (!shared.ok) return shared;
  const now = (limits.now ?? Date.now)();
  const age = now - Date.parse(shared.observedAt);
  /* The answer of this call's own read is the answer, however old a held copy inside it says it is: never read twice. */
  if (readHere !== shared.observedAt && (!Number.isFinite(age) || age > limits.heldMs)) return read();
  if (limits.staleAfterMs !== undefined && age > limits.staleAfterMs && shared.stale !== true) return { ...shared, stale: true };
  return shared;
}

import { PULSE_CACHE, pulseWindowOf, type PulseFeed, type PulseMode } from "./pulse.ts";
import { readPulse, type PulseRead } from "./pulse.server.ts";
import type { SpotSourceFailure } from "./markets.server.ts";
import { tokenEventsEndpoint } from "./token-events.server.ts";
import { readTokenTrades, type TokenPageFailure, type TokenTradesRead } from "./token-page.server.ts";
import { isNativeToken, type TokenWindow } from "./token-page.ts";
import { walletAgesOpen } from "./wallet-labels.server.ts";
import { warmShared } from "./warm-read.ts";

/**
 * Home's Pulse and a coin's trades, one copy for every instance (`warmShared`): what the routes answer and
 * what the market's warmer reads every two minutes (`lib/warm/market.server.ts`) are the same copy.
 */

/** A Pulse copy older than this is no copy: the feed is read now, as before. Its own lists may be held three minutes. */
export const PULSE_HELD_MS = 3 * 60_000;
/** A Pulse copy older than this is answered as a held copy (`stale`): the edge keeps it seconds and the next ask is fresh. */
export const PULSE_STALE_AFTER_MS = 60_000;
/** A trades copy older than this is no copy: the trades are read now, as before. */
export const TRADES_HELD_MS = 150_000;
/** A trades copy older than this is answered as a held copy (`stale`): the edge keeps it seconds and the next ask is fresh. */
export const TRADES_STALE_AFTER_MS = 30_000;
/** How long a coin's trades copy is fresh for every instance: half of the source's own pool read (`POOL_TRADES_TTL_MS`). */
const TRADES_FRESH_S = 15;

export type SharedPulseFeed = Exclude<PulseFeed, "watchlist">;

/** One feed of the Pulse, as every instance reads it. A person's watchlist is theirs and never shared. */
export function sharedPulse(feed: SharedPulseFeed, window: TokenWindow, mode: PulseMode): Promise<PulseRead | SpotSourceFailure> {
  return warmShared<PulseRead, SpotSourceFailure>(["spot-pulse", feed, window, mode], PULSE_CACHE[feed][0], () => readPulse(feed, window, { mode }), { heldMs: PULSE_HELD_MS, staleAfterMs: PULSE_STALE_AFTER_MS }, (value) => value.ok);
}

/** The warmer's read of a feed as Home opens it (its default window). */
export function warmPulse(feed: SharedPulseFeed, mode: PulseMode): Promise<PulseRead | SpotSourceFailure> {
  return sharedPulse(feed, pulseWindowOf(feed, null), mode);
}

/** A coin's trades as every instance reads them: one read of the sources per coin for the whole deployment. */
export function sharedTokenTrades(mint: string): Promise<TokenTradesRead | TokenPageFailure> {
  return warmShared<TokenTradesRead, TokenPageFailure>(["spot-token-trades", mint], TRADES_FRESH_S, () => readTokenTrades(mint), { heldMs: TRADES_HELD_MS, staleAfterMs: TRADES_STALE_AFTER_MS });
}

/**
 * The warmer's read of a coin's trades — only where it spends nothing of the node's: its trades from GeckoTerminal (the
 * chain's events closed, or SOL itself, which they never read) and no wallet aged for the marks (`RYNTRA_SPOT_WALLET_AGES`
 * closed). Either open, a coin's tape is read by its own visitors, never every two minutes around the clock: the events
 * cost ~11 credits a coin a pass (`token-events.server.ts`), and the ages would spend the day's budget of reads the
 * visitors' marks need (`wallet-labels.server.ts`). `null` — not read.
 */
export function warmTokenTrades(mint: string, open: Readonly<{ events: () => string | null; ages: () => boolean }> = { events: tokenEventsEndpoint, ages: walletAgesOpen }): Promise<TokenTradesRead | TokenPageFailure> | null {
  if (open.ages()) return null;
  if (!isNativeToken(mint) && open.events() !== null) return null;
  return sharedTokenTrades(mint);
}

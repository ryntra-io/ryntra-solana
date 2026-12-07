/**
 * The other venues for the brief: the same asset's funding and open interest where it trades besides Phoenix, from the
 * CoinGecko layer's venue board (`lib/coingecko/readers.server.ts`), in the engine's own shape (`CrossVenue`). The board
 * is read once for everyone and kept as long as a round of the brief; the engine works without it, so every failure
 * here — no answer, no key, an answer too old, an answer too slow — is quietly nothing.
 */

import { FUNDING_VENUES, assetKey, type FundingVenue } from "../coingecko/derivatives.ts";
import { fundingAcross, readVenueBoard, type VenueBoard } from "../coingecko/readers.server.ts";
import type { CrossVenue, CrossVenueQuote } from "./types.ts";

/** The venue whose markets the brief is of: its own row is the join, never a quote. */
const OURS: FundingVenue = "phoenix";
/** A venue's row older than this is not shown as now: funding moves by the hour. */
export const VENUE_MAX_AGE_MS = 30 * 60_000;
/** The mapped board is shared this long — a round of the brief. */
const KEEP_MS = 60_000;
/** The brief does not wait for the other venues longer than this; a slower read serves the next ask. */
const WAIT_MS = 3_000;

/**
 * The board as the engine's input: for each of our perpetuals, the perpetual on the same asset on every other compared
 * venue. The join is CoinGecko's own id of the asset (a coin's or a real-world asset's) — two tickers that only share
 * letters are never taken for one asset. Funding is a per cent a year; where the venue's period is its default rather
 * than the market's own, the quote says `approximate`. Null when nothing fresh joins.
 */
export function crossVenueFrom(board: VenueBoard, now: number): CrossVenue | null {
  const ours = board.venues[OURS];
  if (!ours?.length) return null;
  const quotes: CrossVenueQuote[] = [];
  const times: number[] = [];
  for (const market of ours) {
    if (market.contract !== "perpetual") continue;
    const key = assetKey(market);
    if (!key || key.startsWith("base:")) continue;
    for (const [venue, ticker] of fundingAcross(board, key)) {
      if (venue === OURS) continue;
      const at = board.times[venue];
      if (at === null || now - at > VENUE_MAX_AGE_MS) continue;
      if (ticker.fundingAnnualPercent === null && ticker.openInterestUsd === null) continue;
      times.push(at);
      quotes.push({
        symbol: market.symbol,
        venue: FUNDING_VENUES[venue].label,
        fundingAnnualPercent: ticker.fundingAnnualPercent,
        openInterestUsd: ticker.openInterestUsd,
        at,
        ...(ticker.periodCertain ? {} : { approximate: true }),
      });
    }
  }
  return quotes.length ? { source: "coingecko", observedAt: Math.min(...times), quotes } : null;
}

export type CrossVenueReader = () => Promise<CrossVenue | null>;

/**
 * A reader of the other venues that never throws and never holds the brief up: one read of the board per `keepMs` for
 * everyone who asks, an answer within `waitMs` or nothing this time (the read goes on and serves the next ask).
 */
export function crossVenueReader(
  options: Readonly<{ board?: () => Promise<VenueBoard>; now?: () => number; keepMs?: number; waitMs?: number }> = {},
): CrossVenueReader {
  const board = options.board ?? (() => readVenueBoard({ priority: "read" }));
  const now = options.now ?? Date.now;
  const keepMs = options.keepMs ?? KEEP_MS;
  const waitMs = options.waitMs ?? WAIT_MS;
  let kept: { at: number; value: Promise<CrossVenue | null> } | null = null;
  return () => {
    const at = now();
    if (!kept || at - kept.at >= keepMs) {
      const value = Promise.resolve()
        .then(board)
        .then(
          (read) => crossVenueFrom(read, now()),
          () => null,
        );
      kept = { at, value };
    }
    const pending = kept.value;
    return new Promise<CrossVenue | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), waitMs);
      void pending.then((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  };
}

/** The other venues for the brief's route: shared by every ask of this instance. */
export const readCrossVenue: CrossVenueReader = crossVenueReader();

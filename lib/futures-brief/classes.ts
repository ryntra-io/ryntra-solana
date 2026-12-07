/**
 * Asset classes and trading hours: crypto trades around the clock; stocks, commodities and currency pairs
 * follow their underlying market's calendar, and while it is shut Phoenix prices the perpetual itself — a move then is
 * no market's move. Read from Phoenix's catalog: `metadata.assetClass`, `metadata.calendar.nextMarketTransitionUtc`,
 * `metadata.earningsDates` and the session state `market-data.ts` already parses.
 */

import { stateOf, symbolKey, type FuturesMarket } from "../phoenix/market-data.ts";
import type { AssetClass, MarketCatalogEntry, MarketSession, MarketStatsEntry } from "./types.ts";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const msOfIso = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

/** The catalog's extra words per market (`GET /v1/view/exchange/markets`), by `symbolKey`. */
export function catalogFrom(config: unknown): Map<string, MarketCatalogEntry> {
  const out = new Map<string, MarketCatalogEntry>();
  for (const raw of Array.isArray(config) ? config : []) {
    if (!isObject(raw) || typeof raw.symbol !== "string") continue;
    const metadata = isObject(raw.metadata) ? raw.metadata : {};
    const calendar = isObject(metadata.calendar) ? metadata.calendar : {};
    const word = typeof metadata.assetClass === "string" && metadata.assetClass.trim() ? metadata.assetClass.trim().toLowerCase() : null;
    const earnings = (Array.isArray(metadata.earningsDates) ? metadata.earningsDates : [])
      .map(msOfIso)
      .filter((at): at is number => at !== null)
      .sort((a, b) => a - b);
    out.set(symbolKey(raw.symbol), { assetClassWord: word, nextTransitionAt: msOfIso(calendar.nextMarketTransitionUtc), earningsAt: earnings });
  }
  return out;
}

const finite = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * What the stats state beyond `FuturesMarket` (`GET /v1/markets/stats/latest`), by `symbolKey`: the row's own time
 * (`timestamp_ms`) and the running hour's funding a year, per cent (`annualized_funding_rate` — the stats'
 * `current_funding_rate`, a per cent an hour, times the hours of a year: checked against the fixture's rows). A rate
 * of 2 000 % a year or more is a unit misread, never shown.
 */
export function statsFrom(stats: unknown): Map<string, MarketStatsEntry> {
  const out = new Map<string, MarketStatsEntry>();
  const rows = isObject(stats) && Array.isArray(stats.markets) ? stats.markets : [];
  for (const raw of rows) {
    if (!isObject(raw) || typeof raw.symbol !== "string") continue;
    const at = finite(raw.timestamp_ms);
    const annual = finite(raw.annualized_funding_rate);
    out.set(symbolKey(raw.symbol), { at: at !== null && at > 0 ? at : null, fundingNowAnnualPercent: annual !== null && Math.abs(annual) < 2_000 ? annual : null });
  }
  return out;
}

const CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "CNH", "CNY", "MXN", "SEK", "NOK", "SGD", "HKD", "KRW", "INR", "TRY", "ZAR", "BRL"]);

/** A currency pair by its symbol: two ISO codes back to back (EURUSD, USDJPY). */
export const isCurrencyPair = (symbol: string): boolean => /^[A-Z]{6}$/.test(symbol.toUpperCase()) && CURRENCIES.has(symbol.slice(0, 3).toUpperCase()) && CURRENCIES.has(symbol.slice(3).toUpperCase());

/**
 * A market's class: Phoenix's `assetClass` word first; a calendar market without one that is two currencies is a pair;
 * then the catalog group `market-data.ts` reads; a calendar market with nothing more is `other` — never guessed as a stock.
 */
export function assetClassOf(market: Pick<FuturesMarket, "symbol" | "group" | "calendar">, entry: MarketCatalogEntry | undefined): AssetClass {
  const word = entry?.assetClassWord ?? null;
  if (word === "crypto" || word === "cryptocurrency") return "crypto";
  if (word === "equities" || word === "equity" || word === "stocks" || word === "stock") return "equity";
  if (word === "commodities" || word === "commodity") return "commodity";
  if (word === "fx" || word === "forex" || word === "currencies" || word === "currency") return "fx";
  if (isCurrencyPair(market.symbol)) return "fx";
  if (market.group === "crypto" && !market.calendar) return "crypto";
  if (market.group === "equity") return "equity";
  if (market.group === "commodity") return "commodity";
  return market.calendar ? "other" : "crypto";
}

/** Where a market's hours stand now: the underlying open or not, its next change, the next earnings date ahead. */
export function sessionOf(market: Pick<FuturesMarket, "status" | "state" | "calendar">, assetClass: AssetClass, entry: MarketCatalogEntry | undefined, now: number): MarketSession {
  const state = stateOf(market);
  const underlyingOpen = !market.calendar ? state !== "paused" : state === "trading" ? true : state === "underlyingClosed" || state === "internalPricing" ? false : null;
  const transition = entry?.nextTransitionAt ?? null;
  const earnings = assetClass === "equity" ? (entry?.earningsAt.find((at) => at >= now - 86_400_000) ?? null) : null;
  return { state, underlyingOpen, nextTransitionAt: transition !== null && transition > now ? transition : null, nextEarningsAt: earnings };
}

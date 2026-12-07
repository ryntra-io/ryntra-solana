/**
 * Futures by venue from CoinGecko — the types and the parsing, no network.
 *
 * Two answers carry the same markets differently:
 *  - `/derivatives` — the tickers of every venue, `exchange_id` on each, funding at the venue's full precision, open interest and volume in USD;
 *  - `/derivatives/exchanges/{id}?include_tickers=unexpired` — every market of one venue (all 111 of Phoenix), but
 *    funding rounded to three decimals (Phoenix BTC `0.001` where Phoenix itself says `0.001252`), volume in base
 *    units with a USD conversion beside it.
 * A venue is read from its own answer and its funding is taken from `/derivatives` where that holds the same market
 * (`mergeFunding`), so a number is never rounder than the source allows; `fundingStep` says how round it is.
 *
 * Unknown is null, never zero: a field CoinGecko did not send, sent as text that is no number, or a spread of exactly
 * zero on an order book (a book with bid equal to ask is not measured, it is missing) — null.
 *
 * Two fields are brought to one meaning here, at the parser, so no reader converts again:
 *  - **the spread** is a per cent in both. `/derivatives` sends `spread` as a per cent in steps of 0.01; a venue
 *    answer sends `bid_ask_spread` as a fraction of the price
 *    and is multiplied by a hundred;
 *  - **the basis** is the perpetual's premium over its index, `(last − index) / index`, positive when the contract
 *    trades above the index. CoinGecko states the opposite in both answers — `(index − last) / last` (Phoenix BTC
 *    last 60 627 over index 60 620 comes as `-0.012`) — and is converted (`premiumPercent`).
 */

/* ------------------------------------------------------------------ funding: units and periods */

/**
 * The venues Ryntra compares with Phoenix, CoinGecko's ids. CoinGecko states each venue's `funding_rate` as a per cent
 * of the position for **the venue's own funding period** — it does not bring venues to one period. The period of each
 * venue is from the venue's own documentation, quoted below; where a venue sets it per market, the default is used and
 * the ticker says so (`periodCertain: false`).
 */
export const FUNDING_VENUES = {
  /* Phoenix: funding settles every hour — the markets' own `fundingIntervalSeconds: 3600`
     (`GET perp-api.phoenix.trade/v1/view/exchange/markets`), points an hour apart in `GET /v1/funding/{symbol}/rates`,
     whose `fundingRatePercentage` is a per cent for that hour. */
  phoenix: { label: "Phoenix", periodHours: 1, periodCertain: true, doc: "https://perp-api.phoenix.trade/v1/view/exchange/markets" },
  /* «Funding is paid every hour … at one eighth of the computed 8-hour rate»; the interest component is
     «0.01% every 8 hours, which is 0.00125% every hour». */
  hyperliquid: { label: "Hyperliquid", periodHours: 1, periodCertain: true, doc: "https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding" },
  /* Binance USDⓈ-M: «Funding payments occur every 8 hours» (00:00, 08:00, 16:00 UTC); some contracts settle every 4, 2
     or 1 hours and a capped contract may move to 1 hour — per contract in `GET /fapi/v1/fundingInfo`. */
  binance_futures: { label: "Binance", periodHours: 8, periodCertain: false, doc: "https://www.binance.com/en/support/faq/360033525031" },
  /* Bybit: `fundingInterval` 480 minutes by default per instrument; some 240 or less, and a capped contract may move to
     1 hour. */
  bybit: { label: "Bybit", periodHours: 8, periodCertain: false, doc: "https://bybit-exchange.github.io/docs/v5/market/instrument" },
  /* OKX: «every 8 hours … unless specified otherwise (i.e. every 1, 2 or 4 hours)». */
  okex_swap: { label: "OKX", periodHours: 8, periodCertain: false, doc: "https://www.okx.com/help/perps-funding-fee-mechanism" },
  /* Drift: funding is exchanged every hour. CoinGecko lists the venue, but its venue answer is «market not found»;
     its tickers come from `/derivatives` only. */
  drift_protocol: { label: "Drift", periodHours: 1, periodCertain: true, doc: "https://docs.drift.trade/trading/funding-rates" },
  /* Pacifica: «funding rates are updated every hour», paid hourly. */
  pacifica: { label: "Pacifica", periodHours: 1, periodCertain: true, doc: "https://pacifica.gitbook.io/docs/trading-on-pacifica/funding-rates" },
} as const;

export type FundingVenue = keyof typeof FUNDING_VENUES;
export const FUNDING_VENUE_IDS = Object.keys(FUNDING_VENUES) as readonly FundingVenue[];

export function isFundingVenue(id: string): id is FundingVenue {
  return Object.prototype.hasOwnProperty.call(FUNDING_VENUES, id);
}

const HOURS_A_YEAR = 365 * 24;

/**
 * A funding rate as a per cent a year: the per cent a period × the periods in a year (simple, not compounded — the
 * way venues and screeners quote APR). Null when the rate or the period is unknown.
 */
export function annualFundingPercent(ratePercent: number | null, periodHours: number | null): number | null {
  if (ratePercent === null || !Number.isFinite(ratePercent) || periodHours === null || !(periodHours > 0)) return null;
  return ratePercent * (HOURS_A_YEAR / periodHours);
}

/** The period of `venue`'s funding, hours; null for a venue whose period Ryntra has not read from its documents. */
export function fundingPeriodHours(venue: string): number | null {
  return isFundingVenue(venue) ? FUNDING_VENUES[venue].periodHours : null;
}

/* ------------------------------------------------------------------ the ticker */

export type DerivativeTicker = Readonly<{
  /** CoinGecko's venue id (`phoenix`, `binance_futures`, …). */
  venue: string;
  symbol: string;
  base: string | null;
  target: string | null;
  /** CoinGecko's coin id of the underlying (`bitcoin`); null for a stock, a metal or an index. */
  coinId: string | null;
  /** CoinGecko's RWA id of the underlying (`apple`); null for a coin. */
  rwaId: string | null;
  contract: "perpetual" | "futures" | null;
  last: number | null;
  index: number | null;
  /**
   * The contract's premium over its index, `(last − index) / index`, per cent: positive — the contract trades above
   * the index, negative — below. Converted from CoinGecko's `(index − last) / last` (`premiumPercent`); in the
   * venue's own quote, so `last` and `index` of `/derivatives` (converted to USD) do not reproduce it exactly.
   */
  basisPercent: number | null;
  /** Bid-ask spread, per cent of the price, from either answer; null when not measured. */
  spreadPercent: number | null;
  /** Funding, per cent of the position for one period of the venue, positive — longs pay. */
  fundingPercent: number | null;
  /** The period `fundingPercent` is for, hours. */
  fundingPeriodHours: number | null;
  /**
   * Whether the period is the market's own (true) or the venue's default (false: Binance, Bybit and OKX set it per
   * contract and are read at their default 8 hours). With false, `fundingAnnualPercent` is approximate — a screen
   * marks it so («≈»).
   */
  periodCertain: boolean;
  /** The same funding, per cent a year; approximate where `periodCertain` is false. */
  fundingAnnualPercent: number | null;
  /** How round `fundingPercent` is, per cent a period: 0.001 from a venue answer, null at full precision. */
  fundingStep: number | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  change24hPercent: number | null;
  /** The last trade CoinGecko saw, ms. */
  lastTradedAt: number | null;
  /** When a dated contract expires, ms; null for a perpetual. */
  expiresAt: number | null;
}>;

export type DerivativesVenue = Readonly<{
  id: string;
  name: string | null;
  openInterestBtc: number | null;
  volume24hBtc: number | null;
  perpetualPairs: number | null;
  futuresPairs: number | null;
  tickers: readonly DerivativeTicker[];
}>;

/* ------------------------------------------------------------------ parsing helpers */

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A finite number from a number or a numeric text; null otherwise. */
export function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nonNegative(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n >= 0 ? n : null;
}

function positive(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n > 0 ? n : null;
}

function text(value: unknown, max = 120): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : null;
}

/** A time CoinGecko sends as unix seconds, unix ms or an ISO text, in ms; null otherwise. */
export function timeOf(value: unknown): number | null {
  const n = numberOf(value);
  if (n !== null && n > 0) return n < 1e12 ? Math.round(n * 1_000) : Math.round(n);
  if (typeof value === "string") {
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

function contractOf(value: unknown): DerivativeTicker["contract"] {
  return value === "perpetual" || value === "futures" ? value : null;
}

function withFunding(venue: string, fundingPercent: number | null, step: number | null): Pick<DerivativeTicker, "fundingPercent" | "fundingPeriodHours" | "periodCertain" | "fundingAnnualPercent" | "fundingStep"> {
  const period = fundingPeriodHours(venue);
  return {
    fundingPercent,
    fundingPeriodHours: period,
    periodCertain: isFundingVenue(venue) ? FUNDING_VENUES[venue].periodCertain : false,
    fundingAnnualPercent: annualFundingPercent(fundingPercent, period),
    fundingStep: fundingPercent === null ? null : step,
  };
}

/**
 * The contract's premium over its index, per cent, from CoinGecko's basis `b = (index − last) / last × 100`:
 * `last / index = 1 / (1 + b/100)`, so the premium is `−b / (1 + b/100)`. Null when the basis is unknown or says the
 * index is nothing (`b ≤ −100`).
 */
export function premiumPercent(coingeckoBasisPercent: number | null): number | null {
  if (coingeckoBasisPercent === null || !Number.isFinite(coingeckoBasisPercent)) return null;
  const ratio = 1 + coingeckoBasisPercent / 100;
  if (!(ratio > 0)) return null;
  const premium = -coingeckoBasisPercent / ratio;
  /* No negative zero for a contract standing exactly on its index. */
  return premium === 0 ? 0 : premium;
}

/** A venue answer's `bid_ask_spread` — a fraction of the price — as a per cent; null when not measured (zero). */
export function spreadPercentOfFraction(fraction: unknown): number | null {
  const value = positive(fraction);
  return value === null ? null : value * 100;
}

/** The rounding of a venue answer's funding (three decimals of a per cent). */
export const VENUE_FUNDING_STEP = 0.001;

/** One ticker of `/derivatives/exchanges/{id}?include_tickers=unexpired`; null when it is not one. */
export function parseVenueTicker(raw: unknown, venue: string): DerivativeTicker | null {
  if (!isObject(raw)) return null;
  const symbol = text(raw.symbol);
  if (!symbol) return null;
  const converted = isObject(raw.converted_volume) ? raw.converted_volume : {};
  return {
    venue,
    symbol,
    base: text(raw.base),
    target: text(raw.target),
    coinId: text(raw.coin_id),
    rwaId: text(raw.rwa_id),
    contract: contractOf(raw.contract_type),
    last: positive(raw.last),
    index: positive(raw.index),
    basisPercent: premiumPercent(numberOf(raw.index_basis_percentage)),
    spreadPercent: spreadPercentOfFraction(raw.bid_ask_spread),
    ...withFunding(venue, numberOf(raw.funding_rate), VENUE_FUNDING_STEP),
    openInterestUsd: nonNegative(raw.open_interest_usd),
    volume24hUsd: nonNegative(converted.usd),
    change24hPercent: numberOf(raw.h24_percentage_change),
    lastTradedAt: timeOf(raw.last_traded),
    expiresAt: timeOf(raw.expired_at),
  };
}

/** `/derivatives/exchanges/{id}?include_tickers=unexpired`; null when the body is not a venue. */
export function parseDerivativesVenue(body: unknown, venue: string): DerivativesVenue | null {
  if (!isObject(body)) return null;
  const raw = Array.isArray(body.tickers) ? body.tickers : null;
  if (!raw && text(body.name) === null) return null;
  const tickers: DerivativeTicker[] = [];
  for (const item of raw ?? []) {
    const ticker = parseVenueTicker(item, venue);
    if (ticker) tickers.push(ticker);
  }
  return {
    id: venue,
    name: text(body.name),
    openInterestBtc: nonNegative(body.open_interest_btc),
    volume24hBtc: nonNegative(body.trade_volume_24h_btc),
    perpetualPairs: nonNegative(body.number_of_perpetual_pairs),
    futuresPairs: nonNegative(body.number_of_futures_pairs),
    tickers,
  };
}

/** One ticker of `/derivatives` (any venue, `exchange_id` on it); null when it is not one. */
export function parseDerivativesTicker(raw: unknown): DerivativeTicker | null {
  if (!isObject(raw)) return null;
  const symbol = text(raw.symbol);
  const venue = text(raw.exchange_id, 80);
  if (!symbol || !venue) return null;
  return {
    venue,
    symbol,
    base: text(raw.index_id),
    target: null,
    coinId: text(raw.coin_id),
    rwaId: text(raw.rwa_id),
    contract: contractOf(raw.contract_type),
    last: positive(raw.price),
    index: positive(raw.index),
    basisPercent: premiumPercent(numberOf(raw.basis)),
    /* Already a per cent here, in steps of 0.01. */
    spreadPercent: positive(raw.spread),
    ...withFunding(venue, numberOf(raw.funding_rate), null),
    openInterestUsd: nonNegative(raw.open_interest),
    volume24hUsd: nonNegative(raw.volume_24h),
    change24hPercent: numberOf(raw.price_percentage_change_24h),
    lastTradedAt: timeOf(raw.last_traded_at),
    expiresAt: timeOf(raw.expired_at),
  };
}

/** `/derivatives`; null when the body is not a list. */
export function parseDerivativesTickers(body: unknown): readonly DerivativeTicker[] | null {
  if (!Array.isArray(body)) return null;
  const out: DerivativeTicker[] = [];
  for (const item of body) {
    const ticker = parseDerivativesTicker(item);
    if (ticker) out.push(ticker);
  }
  return out;
}

/** One underlying of `/derivatives/underlyings`: what the venues trade on it, summed. */
export type DerivativeUnderlying = Readonly<{
  id: string;
  symbol: string | null;
  name: string | null;
  coinId: string | null;
  rwaId: string | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  venues: number | null;
}>;

/**
 * `/derivatives/underlyings` — a list of underlyings (or `{ data: [...] }`). The answer's shape was not seen keyless;
 * the fields are read by their CoinGecko names wherever they stand and missing ones stay null.
 */
export function parseDerivativesUnderlyings(body: unknown): readonly DerivativeUnderlying[] | null {
  const list = Array.isArray(body) ? body : isObject(body) && Array.isArray(body.data) ? body.data : null;
  if (!list) return null;
  const out: DerivativeUnderlying[] = [];
  for (const raw of list) {
    if (!isObject(raw)) continue;
    const id = text(raw.id) ?? text(raw.index_id) ?? text(raw.symbol);
    if (!id) continue;
    out.push({
      id,
      symbol: text(raw.symbol) ?? text(raw.index_id),
      name: text(raw.name),
      coinId: text(raw.coin_id),
      rwaId: text(raw.rwa_id),
      openInterestUsd: nonNegative(raw.open_interest_usd ?? raw.open_interest),
      volume24hUsd: nonNegative(raw.volume_24h_usd ?? raw.volume_24h ?? raw.h24_volume),
      venues: nonNegative(raw.number_of_exchanges ?? raw.exchanges_count ?? raw.markets_count),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ joining */

function marketKey(ticker: DerivativeTicker): string {
  return `${ticker.venue}|${ticker.symbol.toUpperCase()}`;
}

/**
 * A venue's tickers with funding at full precision where `/derivatives` holds the same market (same venue, same
 * symbol): the rest keep the venue answer's rounded rate, with its step.
 */
export function mergeFunding(venue: readonly DerivativeTicker[], precise: readonly DerivativeTicker[]): readonly DerivativeTicker[] {
  const byMarket = new Map<string, DerivativeTicker>();
  for (const ticker of precise) if (ticker.fundingPercent !== null) byMarket.set(marketKey(ticker), ticker);
  return venue.map((ticker) => {
    const better = byMarket.get(marketKey(ticker));
    if (!better) return ticker;
    return { ...ticker, ...withFunding(ticker.venue, better.fundingPercent, null) };
  });
}

const DOLLAR_TARGETS = new Set(["USD", "USDT", "USDC", "USDE", "USDH", "FDUSD", "PYUSD"]);

/** The asset a ticker is on, as one key across venues: CoinGecko's coin id, else its RWA id, else the base symbol. */
export function assetKey(ticker: Pick<DerivativeTicker, "coinId" | "rwaId" | "base">): string | null {
  if (ticker.coinId) return `coin:${ticker.coinId}`;
  if (ticker.rwaId) return `rwa:${ticker.rwaId}`;
  return ticker.base ? `base:${ticker.base.toUpperCase()}` : null;
}

/**
 * For each venue, its perpetual on the asset `key` against a dollar (where the venue answer names the target) — the
 * one with the most open interest when a venue lists several (Binance: BTCUSDT, BTCUSDC, BTCUSD_PERP).
 */
export function perpetualsOn(key: string, tickers: readonly DerivativeTicker[]): ReadonlyMap<string, DerivativeTicker> {
  const out = new Map<string, DerivativeTicker>();
  for (const ticker of tickers) {
    if (ticker.contract !== "perpetual" || assetKey(ticker) !== key) continue;
    if (ticker.target && !DOLLAR_TARGETS.has(ticker.target.toUpperCase())) continue;
    const held = out.get(ticker.venue);
    if (!held || (ticker.openInterestUsd ?? -1) > (held.openInterestUsd ?? -1)) out.set(ticker.venue, ticker);
  }
  return out;
}

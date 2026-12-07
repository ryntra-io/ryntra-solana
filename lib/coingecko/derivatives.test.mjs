import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  FUNDING_VENUES,
  annualFundingPercent,
  assetKey,
  mergeFunding,
  parseDerivativesTickers,
  parseDerivativesUnderlyings,
  parseDerivativesVenue,
  parseVenueTicker,
  perpetualsOn,
  premiumPercent,
  spreadPercentOfFraction,
} from "./derivatives.ts";

/* Fixtures: CoinGecko's public answers and Phoenix's own funding, read together on 01.12.2026 ~18:03 UTC. */
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const derivatives = fixture("derivatives.json");
const phoenixVenue = fixture("venue-phoenix.json");
const hyperliquidVenue = fixture("venue-hyperliquid.json");
const pacificaVenue = fixture("venue-pacifica.json");
const phoenixOwn = fixture("phoenix-own-funding.json");

const HOURS_A_YEAR = 8_760;

test("a venue answer parses: every market, USD volume from the conversion, last trade in ms", () => {
  const venue = parseDerivativesVenue(phoenixVenue, "phoenix");
  assert.equal(venue.name, "Phoenix");
  assert.equal(venue.perpetualPairs, 111);
  const btc = venue.tickers.find((t) => t.symbol === "BTC");
  assert.equal(btc.coinId, "bitcoin");
  assert.equal(btc.contract, "perpetual");
  assert.equal(btc.last, 60627);
  assert.equal(btc.index, 60620);
  assert.equal(btc.openInterestUsd, 3014253.1462);
  assert.ok(Math.abs(btc.volume24hUsd - 8323992.725758721) < 1e-6, "USD, not the base units of `h24_volume`");
  assert.equal(btc.lastTradedAt, 1796147735_000);
  assert.equal(btc.expiresAt, null);
  assert.equal(btc.fundingStep, 0.001, "a venue answer's funding is rounded to three decimals");
  const aapl = venue.tickers.find((t) => t.symbol === "AAPL");
  assert.equal(aapl.coinId, null);
  assert.equal(aapl.rwaId, "apple");
  assert.equal(assetKey(aapl), "rwa:apple");
});

test("unknown is null, never zero", () => {
  const t = parseVenueTicker({ symbol: "X", bid_ask_spread: 0, funding_rate: "n/a", open_interest_usd: null, last: "", index: -1, converted_volume: {} }, "phoenix");
  assert.equal(t.spreadPercent, null, "a spread of exactly zero on a book is not measured");
  assert.equal(t.fundingPercent, null);
  assert.equal(t.fundingAnnualPercent, null);
  assert.equal(t.fundingStep, null);
  assert.equal(t.openInterestUsd, null);
  assert.equal(t.volume24hUsd, null);
  assert.equal(t.last, null);
  assert.equal(t.index, null);
  assert.equal(t.lastTradedAt, null);
  assert.equal(parseVenueTicker({ funding_rate: 1 }, "phoenix"), null, "no symbol — no ticker");
  assert.equal(parseDerivativesVenue("nope", "phoenix"), null);
  assert.equal(parseDerivativesTickers({}), null);
  const zero = parseVenueTicker({ symbol: "Z", funding_rate: 0 }, "hyperliquid");
  assert.equal(zero.fundingPercent, 0, "a funding of zero said by the venue stays zero");
});

test("`/derivatives` parses with `exchange_id` and funding at full precision", () => {
  const all = parseDerivativesTickers(derivatives);
  assert.ok(all.length > 10);
  const hl = all.find((t) => t.venue === "hyperliquid" && t.symbol === "BTC-USD");
  assert.equal(hl.fundingPercent, -0.00066976);
  assert.equal(hl.fundingStep, null);
  assert.equal(hl.openInterestUsd, 1128247805.39);
  const binance = all.find((t) => t.venue === "binance_futures" && t.symbol === "BTCUSDT");
  assert.equal(binance.fundingPercent, 0.005519);
  assert.equal(binance.coinId, "bitcoin");
});

/*
 * The basis is the contract's premium over its index, positive when the contract trades above it. CoinGecko sends the
 * opposite — `(index − last) / last` — in both answers; the fixtures pin the sign: Phoenix BTC last 60 627 over index
 * 60 620 comes as `-0.012` and is +0.012 here.
 */
test("the basis is the premium of the contract over its index: positive above the index, in both answers", () => {
  const raw = phoenixVenue.tickers.find((t) => t.symbol === "BTC");
  assert.equal(raw.last, 60627);
  assert.equal(raw.index, 60620);
  assert.equal(raw.index_basis_percentage, -0.012, "CoinGecko's own sign: (index − last) / last");
  const btc = parseDerivativesVenue(phoenixVenue, "phoenix").tickers.find((t) => t.symbol === "BTC");
  assert.ok(btc.last > btc.index && btc.basisPercent > 0, "above the index — a positive premium");
  const own = ((btc.last - btc.index) / btc.index) * 100;
  assert.ok(Math.abs(btc.basisPercent - own) < 0.001, `${btc.basisPercent} vs (last − index) / index ${own}`);
  /* Every market of the three venue answers: the premium is (last − index) / index within the answer's rounding. */
  let checked = 0;
  for (const [body, venue] of [[phoenixVenue, "phoenix"], [hyperliquidVenue, "hyperliquid"], [pacificaVenue, "pacifica"]]) {
    for (const t of parseDerivativesVenue(body, venue).tickers) {
      if (t.last === null || t.index === null || t.basisPercent === null) continue;
      const premium = ((t.last - t.index) / t.index) * 100;
      assert.ok(Math.abs(t.basisPercent - premium) < 0.002, `${venue} ${t.symbol}: ${t.basisPercent} vs ${premium}`);
      if (Math.abs(premium) > 0.002) assert.equal(Math.sign(t.basisPercent), Math.sign(premium), `${venue} ${t.symbol}: the sign`);
      checked += 1;
    }
  }
  assert.ok(checked >= 12, `only ${checked} markets checked`);
  /* `/derivatives` carries the same figure under `basis`, at full precision: the same market, the same sign. */
  const precise = parseDerivativesTickers(derivatives).find((t) => t.venue === "hyperliquid" && t.symbol === "BTC-USD");
  const venueOwn = parseDerivativesVenue(hyperliquidVenue, "hyperliquid").tickers.find((t) => t.symbol === "BTC-USD");
  assert.ok(venueOwn.last > venueOwn.index && venueOwn.basisPercent > 0 && precise.basisPercent > 0);
  assert.ok(Math.abs(precise.basisPercent - venueOwn.basisPercent) < 0.001, "one meaning in both answers");
  assert.equal(premiumPercent(null), null);
  assert.equal(premiumPercent(0), 0);
  assert.ok(Object.is(premiumPercent(0), 0), "no negative zero");
  assert.equal(premiumPercent(-100), null, "a basis that says the index is nothing is unknown");
  assert.ok(Math.abs(premiumPercent(-50) - 100) < 1e-9, "last twice the index is a premium of 100 %");
});

/*
 * The spread is a per cent in both answers. A venue answer sends a fraction of the price, `/derivatives` a per cent in steps of 0.01.
 */
test("the spread is a per cent from either answer: the two agree in magnitude on the same market", () => {
  const precise = parseDerivativesTickers(derivatives);
  const venue = parseDerivativesVenue(hyperliquidVenue, "hyperliquid").tickers;
  const btc = venue.find((t) => t.symbol === "BTC-USD");
  assert.ok(Math.abs(btc.spreadPercent - 0.0016531931425548446) < 1e-12, "the fraction times a hundred");
  assert.ok(Math.abs((btc.spreadPercent / 100) * btc.last - 1) < 0.01, "one dollar on the price");
  let compared = 0;
  for (const own of venue) {
    const other = precise.find((t) => t.venue === "hyperliquid" && t.symbol === own.symbol);
    if (!other || own.spreadPercent === null || other.spreadPercent === null) continue;
    const ratio = other.spreadPercent / own.spreadPercent;
    assert.ok(ratio > 0.1 && ratio < 10, `${own.symbol}: ${own.spreadPercent} % by the venue answer, ${other.spreadPercent} % by /derivatives`);
    /* `/derivatives` never says less than its 0.01 step: the venue answer's finer figure is at or under it. */
    assert.ok(own.spreadPercent <= other.spreadPercent + 1e-12, `${own.symbol}: under the rounded figure`);
    compared += 1;
  }
  assert.ok(compared >= 2, `only ${compared} markets stand in both answers`);
  for (const t of [...venue, ...parseDerivativesVenue(pacificaVenue, "pacifica").tickers]) {
    if (t.spreadPercent !== null) assert.ok(t.spreadPercent > 0.0005 && t.spreadPercent < 1, `${t.symbol}: ${t.spreadPercent} % is a spread of a liquid book`);
  }
  assert.equal(spreadPercentOfFraction(0), null, "a book with bid equal to ask is not measured");
  assert.equal(spreadPercentOfFraction("n/a"), null);
});

/*
 * Funding to a year — the period of each venue is its own (documents in `FUNDING_VENUES`), CoinGecko passes the rate
 * through as a per cent for that period.
 */
test("funding is brought to a per cent a year by each venue's own period", () => {
  assert.equal(FUNDING_VENUES.phoenix.periodHours, 1);
  assert.equal(FUNDING_VENUES.hyperliquid.periodHours, 1);
  assert.equal(FUNDING_VENUES.binance_futures.periodHours, 8);
  assert.equal(FUNDING_VENUES.bybit.periodHours, 8);
  assert.equal(FUNDING_VENUES.okex_swap.periodHours, 8);
  assert.equal(FUNDING_VENUES.drift_protocol.periodHours, 1);
  assert.equal(FUNDING_VENUES.pacifica.periodHours, 1);
  /* The interest part both venues charge with no premium is the same rate by their own documents: one per cent a year after the
     periods are brought together, or the periods are wrong. */
  const hourly = annualFundingPercent(0.00125, FUNDING_VENUES.hyperliquid.periodHours);
  const eightly = annualFundingPercent(0.01, FUNDING_VENUES.binance_futures.periodHours);
  assert.ok(Math.abs(hourly - 10.95) < 1e-9);
  assert.ok(Math.abs(eightly - 10.95) < 1e-9);
  assert.equal(annualFundingPercent(null, 8), null);
  assert.equal(annualFundingPercent(0.01, null), null);
});

test("a venue read at its default period says so on every ticker, from either answer", () => {
  const all = parseDerivativesTickers(derivatives);
  for (const venue of ["binance_futures", "bybit", "okex_swap"]) {
    const some = all.filter((t) => t.venue === venue);
    assert.ok(some.length > 0, venue);
    for (const t of some) assert.equal(t.periodCertain, false, `${venue} ${t.symbol}: a year's figure is approximate`);
  }
  for (const t of all.filter((t) => t.venue === "hyperliquid")) assert.equal(t.periodCertain, true);
  for (const t of parseDerivativesVenue(phoenixVenue, "phoenix").tickers) assert.equal(t.periodCertain, true);
  const merged = mergeFunding(parseDerivativesVenue(hyperliquidVenue, "hyperliquid").tickers, all);
  for (const t of merged) assert.equal(t.periodCertain, true, "the merge keeps the flag");
  assert.equal(parseDerivativesTickers([{ symbol: "X", exchange_id: "some_venue", funding_rate: 0.01 }])[0].periodCertain, false, "a venue whose period was not read is never certain");
});

/*
 * The reconciliation with the venue itself on three markets: Phoenix's own `fundingRatePercentage` for BTC, ETH and
 * SOL (an hour each, `fundingIntervalSeconds: 3600`) against CoinGecko's Phoenix answer read at the same minute. The
 * venue answer rounds to three decimals, so the two agree within half a step — 0.0005 % an hour, 4.38 % a year — and
 * never differ by the factor a wrong period makes (×8).
 */
test("reconciliation with Phoenix itself on BTC, ETH and SOL", () => {
  const venue = parseDerivativesVenue(phoenixVenue, "phoenix");
  for (const symbol of ["BTC", "ETH", "SOL"]) {
    assert.equal(phoenixOwn.fundingIntervalSeconds[symbol], 3_600, `${symbol}: Phoenix settles every hour`);
    const own = Number(phoenixOwn.rates[symbol].at(-1).fundingRatePercentage);
    const ownAnnual = own * HOURS_A_YEAR;
    const gecko = venue.tickers.find((t) => t.symbol === symbol);
    assert.equal(gecko.fundingPeriodHours, 1);
    assert.ok(Math.abs(gecko.fundingPercent - own) <= gecko.fundingStep / 2 + 1e-12, `${symbol}: ${gecko.fundingPercent} vs Phoenix ${own}`);
    assert.ok(Math.abs(gecko.fundingAnnualPercent - ownAnnual) <= (gecko.fundingStep / 2) * HOURS_A_YEAR + 1e-9, `${symbol}: a year`);
    assert.ok(gecko.fundingAnnualPercent / ownAnnual > 0.5 && gecko.fundingAnnualPercent / ownAnnual < 2, `${symbol}: no period mistake`);
  }
});

test("the full-precision rate replaces the rounded one where `/derivatives` holds the same market", () => {
  const hl = parseDerivativesVenue(hyperliquidVenue, "hyperliquid");
  const rounded = hl.tickers.find((t) => t.symbol === "BTC-USD");
  assert.equal(rounded.fundingPercent, -0.001);
  const merged = mergeFunding(hl.tickers, parseDerivativesTickers(derivatives));
  const btc = merged.find((t) => t.symbol === "BTC-USD");
  assert.equal(btc.fundingPercent, -0.00066976);
  assert.equal(btc.fundingStep, null);
  assert.ok(Math.abs(btc.fundingAnnualPercent - -0.00066976 * HOURS_A_YEAR) < 1e-9);
  assert.equal(btc.openInterestUsd, rounded.openInterestUsd, "the rest of the venue's own answer stays");
  const sol = merged.find((t) => t.symbol === "SOL-USD");
  assert.equal(sol.fundingStep, 0.001, "a market `/derivatives` does not hold keeps the venue's rounded rate");
});

test("the same asset across venues: one perpetual a venue, the one with the most open interest", () => {
  const all = [
    ...parseDerivativesVenue(phoenixVenue, "phoenix").tickers,
    ...parseDerivativesVenue(hyperliquidVenue, "hyperliquid").tickers,
    ...parseDerivativesVenue(pacificaVenue, "pacifica").tickers,
    ...parseDerivativesTickers(derivatives),
  ];
  const btc = perpetualsOn("coin:bitcoin", all);
  assert.equal(btc.get("phoenix").symbol, "BTC");
  assert.equal(btc.get("pacifica").symbol, "BTC-PERP_USDC");
  assert.equal(btc.get("binance_futures").symbol, "BTCUSDT", "BTCUSDT over BTCUSDC and BTCUSD_PERP");
  assert.ok(btc.has("hyperliquid") && btc.has("bybit") && btc.has("okex_swap"));
  const apple = perpetualsOn("rwa:apple", all);
  assert.deepEqual([...apple.keys()].sort(), ["hyperliquid", "phoenix"]);
});

test("`/derivatives/underlyings` (paid only): a list or `{ data }`, missing fields null", () => {
  const list = parseDerivativesUnderlyings([{ id: "bitcoin", symbol: "btc", open_interest_usd: "12.5", volume_24h: 3 }, { nope: 1 }]);
  assert.deepEqual(list, [{ id: "bitcoin", symbol: "btc", name: null, coinId: null, rwaId: null, openInterestUsd: 12.5, volume24hUsd: 3, venues: null }]);
  assert.equal(parseDerivativesUnderlyings({ data: [] }).length, 0);
  assert.equal(parseDerivativesUnderlyings(fixture("paid-only-refused.json")), null, "the keyless refusal is no list");
});

// Run from repo root: node --test lib/futures-brief/cross-venue.server.test.mjs
//
// The other venues for the brief, from the CoinGecko layer's recorded answers (`lib/coingecko/fixtures`): the board is
// mapped to the engine's input by the asset's own id, funding a year with the approximate ones marked, a venue's old row
// left out; the engine then stands every market that has a funding rate against the venues — read deep or not; and the
// reader is one read a round for everyone, quietly nothing when the source fails, has nothing or is slow.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { FUNDING_VENUES, FUNDING_VENUE_IDS, mergeFunding, parseDerivativesTickers, parseDerivativesVenue } from "../coingecko/derivatives.ts";
import { inputFrom } from "./assemble.ts";
import { briefFrom, reasonsOf } from "./brief.ts";
import { VENUE_MAX_AGE_MS, crossVenueFrom, crossVenueReader } from "./cross-venue.server.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../coingecko/fixtures/${name}`, import.meta.url), "utf8"));
const SNAPSHOT = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/snapshot.json.gz", import.meta.url))));
const PARAMS = { sizeUsd: 10_000, riskUsd: 100 };
const NOW = SNAPSHOT.at;

/** The board as `readVenueBoard` builds it: each venue's own answer where recorded, else what `/derivatives` has of it. */
function boardAt(readAt, over = {}) {
  const precise = parseDerivativesTickers(fixture("derivatives.json"));
  const venues = {};
  const times = {};
  for (const venue of FUNDING_VENUE_IDS) {
    const own = existsSync(new URL(`../coingecko/fixtures/venue-${venue}.json`, import.meta.url)) ? `venue-${venue}.json` : null;
    const tickers = own ? mergeFunding(parseDerivativesVenue(fixture(own), venue).tickers, precise) : precise.filter((ticker) => ticker.venue === venue);
    venues[venue] = tickers.length ? tickers : null;
    times[venue] = tickers.length ? readAt : null;
  }
  return { venues: { ...venues, ...over.venues }, times: { ...times, ...over.times }, readAt, stale: false };
}

const BOARD = boardAt(NOW - 60_000);
const near = (a, b) => Math.abs(a - b) < 1e-9;

test("the board is mapped by the asset's own id: each other venue's perpetual, funding a year, the approximate ones marked", () => {
  const cross = crossVenueFrom(BOARD, NOW);
  assert.equal(cross.source, "coingecko");
  assert.equal(cross.observedAt, NOW - 60_000);
  const btc = cross.quotes.filter((quote) => quote.symbol === "BTC");
  /* The compared venues that list it and answered in the recording — ours is the join, never a quote. */
  const listed = FUNDING_VENUE_IDS.filter((venue) => venue !== "phoenix" && BOARD.venues[venue]?.some((ticker) => ticker.coinId === "bitcoin")).map((venue) => FUNDING_VENUES[venue].label);
  assert.equal(listed.length, 5);
  assert.deepEqual(btc.map((quote) => quote.venue).sort(), [...listed].sort());
  /* Per cent a period × the periods of a year: 0.005519 % for eight hours on a venue of eight-hour funding, −0.00066976 % an hour on an hourly one. */
  const eightHours = btc.find((quote) => near(quote.fundingAnnualPercent, 0.005519 * (8760 / 8)));
  const hourly = btc.find((quote) => near(quote.fundingAnnualPercent, -0.00066976 * 8760));
  assert.ok(eightHours && hourly);
  assert.equal(eightHours.approximate, true, "its period is the venue's default, not the market's own");
  assert.equal("approximate" in hourly, false, "an hourly venue's period is the market's own");
  assert.equal(btc.filter((quote) => quote.approximate).length, 3);
  assert.ok(eightHours.openInterestUsd > 0);
  assert.ok(btc.every((quote) => quote.at === NOW - 60_000));
  for (const quote of cross.quotes) {
    assert.ok(Object.values(FUNDING_VENUES).some((venue) => venue.label === quote.venue), quote.venue);
    assert.notEqual(quote.venue, FUNDING_VENUES.phoenix.label);
  }
  /* A stock and a metal by their real-world asset id — gold is the same asset under other letters there. */
  const of = (symbol) => cross.quotes.filter((quote) => quote.symbol === symbol);
  assert.equal(of("AAPL").length, 1);
  assert.deepEqual(of("GOLD").map((quote) => quote.venue), [eightHours.venue]);
  /* Tickers that only share letters with ours are never taken for one asset. */
  const bare = (venue, symbol) => ({ ...BOARD.venues.phoenix.find((ticker) => ticker.symbol === "BTC"), venue, symbol, base: "KITE", coinId: null, rwaId: null });
  const lettersOnly = { ...BOARD, venues: { ...BOARD.venues, phoenix: [bare("phoenix", "KITE")], pacifica: [bare("pacifica", "KITE-PERP_USDC")] } };
  assert.equal(crossVenueFrom(lettersOnly, NOW), null, "the same letters on another venue are not the same asset");
});

test("a venue's row older than half an hour is not shown as now; nothing fresh — nothing at all", () => {
  const old = boardAt(NOW - 60_000, { times: { binance_futures: NOW - VENUE_MAX_AGE_MS - 1 } });
  const cross = crossVenueFrom(old, NOW);
  assert.equal(cross.quotes.some((quote) => quote.venue === FUNDING_VENUES.binance_futures.label), false);
  assert.ok(cross.quotes.some((quote) => quote.venue === FUNDING_VENUES.bybit.label));
  assert.equal(crossVenueFrom(boardAt(NOW - VENUE_MAX_AGE_MS - 1), NOW), null);
  assert.equal(crossVenueFrom(boardAt(NOW, { venues: { phoenix: null } }), NOW), null, "without our own markets there is nothing to join");
  const empty = { venues: Object.fromEntries(FUNDING_VENUE_IDS.map((venue) => [venue, null])), times: Object.fromEntries(FUNDING_VENUE_IDS.map((venue) => [venue, null])), readAt: null, stale: false };
  assert.equal(crossVenueFrom(empty, NOW), null);
});

test("the engine stands every market with a funding rate against the venues — read deep or not", () => {
  const crossVenue = crossVenueFrom(BOARD, NOW);
  const full = briefFrom(inputFrom(SNAPSHOT, { ...PARAMS, crossVenue }));
  const none = briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, { ...PARAMS, crossVenue }));
  assert.equal(full.inputsAt.crossVenue, crossVenue.observedAt);
  for (const symbol of ["BTC", "ETH", "SOL"]) {
    const deep = full.markets.find((market) => market.symbol === symbol);
    const bare = none.markets.find((market) => market.symbol === symbol);
    assert.equal(bare.deep, false);
    assert.equal(bare.fundingAnnualPercent, null, "no settled rate without the deep read");
    assert.ok(bare.fundingNowAnnualPercent, "the running rate is stated for every market");
    for (const market of [deep, bare]) {
      const gap = market.fundingVsVenues;
      assert.ok(gap, `${symbol}: against the venues`);
      assert.ok(gap.venues >= 2);
      assert.equal(gap.medianAnnualPercent.source, "cross.coingecko");
      assert.ok(gap.each.every((row) => row.annualPercent.source === "cross.coingecko"));
    }
    assert.deepEqual(bare.fundingVsVenues.each, deep.fundingVsVenues.each, "the venues' own figures are the same either way");
    assert.ok(near(bare.fundingVsVenues.deviationPoints.value, bare.fundingNowAnnualPercent.value - bare.fundingVsVenues.medianAnnualPercent.value), "the running rate where no settled one was read");
    assert.ok(near(deep.fundingVsVenues.deviationPoints.value, deep.fundingAnnualPercent.value - deep.fundingVsVenues.medianAnnualPercent.value), "the settled rate where it was read — as before");
    assert.ok(bare.fundingVsVenues.each.some((row) => row.approximate) && bare.fundingVsVenues.each.some((row) => !row.approximate));
  }
  /* A market nobody else lists, and the brief without the input, stand alone. */
  assert.ok(none.markets.some((market) => market.fundingNowAnnualPercent && market.fundingVsVenues === null));
  assert.ok(briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, PARAMS)).markets.every((market) => market.fundingVsVenues === null));
  /* A gap is a reason by data, and a market not read deep is still never suggested. */
  const wide = none.markets.map((market) => ({ market, reasons: reasonsOf(market) })).filter(({ reasons }) => reasons.some((reason) => reason.code === "FUNDING_GAP"));
  for (const { market } of wide) assert.equal(none.skipped.find((skip) => skip.symbol === market.symbol)?.code, "NO_DEEP_READ", market.symbol);
  assert.deepEqual(none.candidates, []);
});

test("the reader: one read of the board a round for everyone, quietly nothing when the source fails, has nothing or is slow", async () => {
  let clock = NOW;
  let reads = 0;
  const read = crossVenueReader({
    board: async () => {
      reads += 1;
      return BOARD;
    },
    now: () => clock,
    keepMs: 60_000,
    waitMs: 200,
  });
  const [first, second] = await Promise.all([read(), read()]);
  assert.ok(first.quotes.length > 0);
  assert.equal(second, first);
  clock += 59_999;
  assert.equal(await read(), first);
  assert.equal(reads, 1, "every ask of the round is the one read");
  clock += 1;
  await read();
  assert.equal(reads, 2, "the next round reads again");

  const failing = crossVenueReader({ board: async () => Promise.reject(new Error("no answer")), now: () => clock, waitMs: 200 });
  assert.equal(await failing(), null, "the source did not answer");
  const throwing = crossVenueReader({
    board: () => {
      throw new Error("no key");
    },
    now: () => clock,
    waitMs: 200,
  });
  assert.equal(await throwing(), null, "the source could not be asked");
  const bare = crossVenueReader({ board: async () => boardAt(clock, { venues: { phoenix: null } }), now: () => clock, waitMs: 200 });
  assert.equal(await bare(), null, "the source has nothing of ours");

  /* A slow source: the brief goes without it this time; the read goes on and serves the next ask of the round. */
  let release;
  let slowReads = 0;
  const slow = crossVenueReader({
    board: () => {
      slowReads += 1;
      return new Promise((resolve) => {
        release = () => resolve(boardAt(clock - 60_000));
      });
    },
    now: () => clock,
    waitMs: 30,
  });
  assert.equal(await slow(), null);
  release();
  const late = await slow();
  assert.ok(late && late.quotes.length > 0);
  assert.equal(slowReads, 1);
});

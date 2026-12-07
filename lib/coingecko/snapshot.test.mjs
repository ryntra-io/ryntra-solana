import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach, beforeEach } from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { COINGECKO_API_KEY_ENV } from "./access.ts";
import { resetCoingeckoClient } from "./client.server.ts";
import { mergeFunding, parseDerivativesTickers, parseDerivativesVenue } from "./derivatives.ts";
import { FUNDING_HOURS_COLLECTION, collectSnapshot, readFundingHistory, readFundingHistoryAll, resetFundingHistory } from "./snapshot.server.ts";
import { HISTORY_HOURS, HOUR_MS, MAX_HOUR_BYTES, fitHour, fundingSeries, hourBytes, hourIndex, hourOf, inRing, parseHour, slotKey, snapshotHour } from "./snapshot.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const precise = parseDerivativesTickers(fixture("derivatives.json"));
const venues = {
  phoenix: parseDerivativesVenue(fixture("venue-phoenix.json"), "phoenix").tickers,
  hyperliquid: mergeFunding(parseDerivativesVenue(fixture("venue-hyperliquid.json"), "hyperliquid").tickers, precise),
  pacifica: parseDerivativesVenue(fixture("venue-pacifica.json"), "pacifica").tickers,
  binance_futures: precise.filter((t) => t.venue === "binance_futures"),
  bybit: precise.filter((t) => t.venue === "bybit"),
  okex_swap: precise.filter((t) => t.venue === "okex_swap"),
  drift_protocol: null,
};
const AT = Date.UTC(2026, 11, 1, 18, 3, 0);
const BTC = "coin:bitcoin";

/** The rows of one asset in an hour, by venue id. */
function rowsOf(hour, asset) {
  const place = hour.assets.indexOf(asset);
  return new Map(hour.rows.filter((row) => row[1] === place).map((row) => [hour.venues[row[0]], row]));
}

beforeEach(() => {
  resetCoingeckoClient();
  resetFundingHistory();
});
afterEach(() => {
  resetCoingeckoClient();
  resetFundingHistory();
});

test("an hour's table: every Phoenix perpetual and its asset on each compared venue — funding and open interest only", () => {
  const hour = snapshotHour(venues, AT);
  assert.equal(hour.v, 1);
  assert.equal(hour.hour, hourIndex(AT));
  assert.equal(hourOf(AT), "2026-12-01T18:00:00Z");
  assert.equal(hour.at, AT);
  assert.ok(hour.rows.every((row) => row.length === 6), "venue, asset, symbol, funding, rounded, open interest");
  const btc = rowsOf(hour, BTC);
  assert.deepEqual([...btc.keys()].sort(), ["binance_futures", "bybit", "hyperliquid", "okex_swap", "pacifica", "phoenix"]);
  const hl = btc.get("hyperliquid");
  assert.equal(hl[2], "BTC-USD");
  assert.equal(hl[3], -0.00066976, "funding as read, at full precision");
  assert.equal(hl[4], 0, "full precision");
  assert.equal(hl[5], 1128250000, "open interest to six significant digits");
  assert.equal(btc.get("phoenix")[4], 1, "a venue answer's funding is its rounded figure");
  assert.ok(rowsOf(hour, "rwa:apple").has("phoenix"));
  assert.ok(!hour.assets.includes("coin:hyperliquid"), "an asset Phoenix does not list is not kept");
  /* The venue's period and whether it is certain stand once an hour. */
  const at = (venue) => hour.venues.indexOf(venue);
  assert.equal(hour.periods[at("phoenix")], 1);
  assert.equal(hour.periods[at("binance_futures")], 8);
  assert.equal(hour.certain[at("phoenix")], 1);
  assert.equal(hour.certain[at("binance_futures")], 0, "a default period — a year's figure is approximate");
  assert.equal(hour.certain[at("bybit")], 0);
  assert.equal(hour.certain[at("okex_swap")], 0);
  /* Phoenix's assets by its open interest, the most first: what leaves first when an hour is too large is the least. */
  const phoenixOi = hour.assets.map((asset) => rowsOf(hour, asset).get("phoenix")?.[5] ?? -1);
  assert.deepEqual(phoenixOi, [...phoenixOi].sort((a, b) => b - a));
  assert.deepEqual(parseHour(JSON.parse(JSON.stringify(hour))), hour, "reads back whole from the store's JSON");
});

test("the ring: a week of hours, an hour's place the same a week later, an hour inside its ceiling", () => {
  assert.equal(HISTORY_HOURS, 168);
  const hour = hourIndex(AT);
  assert.match(slotKey(hour), /^hour:\d{3}$/);
  assert.equal(slotKey(hour), slotKey(hour + HISTORY_HOURS), "a week later — the same place");
  assert.equal(new Set(Array.from({ length: 400 }, (_, i) => slotKey(hour + i))).size, HISTORY_HOURS, "168 places, for good");
  assert.throws(() => slotKey(-1));
  assert.throws(() => slotKey(1.5));
  assert.ok(inRing(hour, hour) && inRing(hour - 167, hour));
  assert.ok(!inRing(hour - 168, hour) && !inRing(hour + 1, hour));
  /* A real hour is far inside the ceiling; the plan's whole board — 111 markets on seven venues — still is. */
  const one = snapshotHour(venues, AT);
  assert.ok(hourBytes(one) < 4_096, `${hourBytes(one)} bytes for the fixtures' hour`);
  const many = {
    ...one,
    assets: Array.from({ length: 111 }, (_, i) => `coin:some-long-asset-name-${i}`),
    rows: Array.from({ length: 111 * 7 }, (_, i) => [i % 7, Math.floor(i / 7), `SOMESYMBOL-USDT-SWAP-${i}`, -0.00601342899928, 0, 1234567890.12]),
  };
  assert.ok(hourBytes(many) < MAX_HOUR_BYTES, `${hourBytes(many)} bytes for 777 rows`);
  assert.equal(fitHour(many).dropped, 0);
  /* Past the ceiling whole assets leave from the end, and the answer says how many. */
  const cut = fitHour(many, 16_000);
  assert.ok(cut.bytes <= 16_000 && cut.dropped > 0);
  assert.equal(cut.hour.assets.length, 111 - cut.dropped);
  assert.deepEqual(cut.hour.assets, many.assets.slice(0, cut.hour.assets.length), "the first assets stay");
  assert.ok(cut.hour.rows.every((row) => row[1] < cut.hour.assets.length), "no row of an asset that left");
  assert.equal(fitHour(many, 10).hour.rows.length, 0, "a ceiling nothing fits is an empty hour, never a throw");
});

test("a value that is not an hour is not read as one; a row that is not a row is left out", () => {
  assert.equal(parseHour(null), null);
  assert.equal(parseHour({ v: 2, hour: 1, at: 1, venues: [], assets: [], rows: [] }), null, "another version");
  assert.equal(parseHour({ v: 1, hour: 1.5, at: 1, venues: [], assets: [], rows: [] }), null);
  assert.equal(parseHour({ v: 1, hour: 1, at: 1, venues: [1], assets: [], rows: [] }), null);
  const hour = parseHour({ v: 1, hour: 5, at: 9, venues: ["phoenix"], periods: [1], certain: [1], assets: ["coin:x"], rows: [[0, 0, "X", "0.1", 1, null], [3, 0, "X", 1, 0, 1], [0, 0, "X", 0, 0, 0], "nope"] });
  assert.deepEqual(hour.rows, [[0, 0, "X", null, 1, null], [0, 0, "X", 0, 0, 0]], "text is no number; a venue out of the list is no row; zero said stays zero");
});

test("the series of the ring: one per venue and symbol, oldest first, a year's figure by the venue's period, marked when approximate", () => {
  const first = snapshotHour(venues, AT);
  const second = snapshotHour(venues, AT + HOUR_MS);
  const old = snapshotHour(venues, AT - HISTORY_HOURS * HOUR_MS);
  const all = fundingSeries([second, old, first], hourIndex(AT + HOUR_MS));
  const btc = all.get(BTC);
  assert.deepEqual(btc.map((s) => s.venue).sort(), ["binance_futures", "bybit", "hyperliquid", "okex_swap", "pacifica", "phoenix"]);
  const hl = btc.find((s) => s.venue === "hyperliquid");
  assert.equal(hl.symbol, "BTC-USD");
  assert.equal(hl.asset, BTC);
  assert.deepEqual(hl.points.map((p) => p.at), [hourIndex(AT) * HOUR_MS, hourIndex(AT + HOUR_MS) * HOUR_MS], "oldest first; the hour a week back is out of the ring");
  assert.equal(hl.points[0].fundingPercent, -0.00066976);
  assert.ok(Math.abs(hl.points[0].fundingAnnualPercent - -0.00066976 * 8_760) < 1e-9, "an hour's rate, 8 760 hours a year");
  assert.equal(hl.points[0].fundingRounded, false);
  assert.equal(hl.periodCertain, true);
  const binance = btc.find((s) => s.venue === "binance_futures");
  assert.equal(binance.fundingPeriodHours, 8);
  assert.equal(binance.periodCertain, false, "Binance at its default eight hours — the screen marks a year's figure");
  assert.ok(Math.abs(binance.points[0].fundingAnnualPercent - 0.005519 * 1_095) < 1e-9);
  assert.equal(btc.find((s) => s.venue === "phoenix").points[0].fundingRounded, true);
  assert.equal(fundingSeries([], hourIndex(AT)).size, 0);
});

/* The collector and the readers over a store: a fetch that answers the paid API's paths from the fixtures. */
const PAID = "https://pro-api.coingecko.com/api/v3";
const KEYED = { [COINGECKO_API_KEY_ENV]: "CG-test0key0value0000" };
function fixtureFetch() {
  return async (url) => {
    const href = String(url);
    if (href === `${PAID}/derivatives`) return new Response(JSON.stringify(fixture("derivatives.json")), { status: 200 });
    for (const venue of ["phoenix", "hyperliquid", "pacifica"]) {
      if (href === `${PAID}/derivatives/exchanges/${venue}?include_tickers=unexpired`) return new Response(JSON.stringify(fixture(`venue-${venue}.json`)), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
}

test("the hourly job writes the hour into the ring; run twice it is one row; the readers answer from it", async () => {
  const store = createMemoryGuardStore();
  const now = Date.now();
  const first = await collectSnapshot({ store, now, env: KEYED, fetcher: fixtureFetch() });
  assert.equal(first.stored, true);
  assert.equal(first.durable, false, "a memory store does not outlive the instance, and the answer says so");
  assert.equal(first.hour, hourOf(now));
  assert.ok(first.rows > 10 && first.bytes > 0 && first.bytes < MAX_HOUR_BYTES);
  assert.equal(first.dropped, 0);
  assert.ok(first.venues.phoenix > 0 && first.venues.hyperliquid > 0 && first.venues.pacifica > 0 && first.venues.binance_futures > 0);
  assert.equal(first.venues.drift_protocol, 0, "a venue CoinGecko has no answer and no tickers for");
  await collectSnapshot({ store, now, env: KEYED, fetcher: fixtureFetch() });
  const ring = store.collection(FUNDING_HOURS_COLLECTION);
  assert.equal((await ring.valuesWithPrefix("hour:")).length, 1, "the same hour replaces itself");
  assert.equal((await ring.get(slotKey(hourIndex(now)))).hour, hourIndex(now));

  const history = await readFundingHistory(BTC, { store, now });
  assert.equal(history.asset, BTC);
  assert.equal(history.source, "coingecko");
  assert.equal(history.from, hourIndex(now) * HOUR_MS);
  assert.equal(history.to, history.from);
  const phoenix = history.series.find((s) => s.venue === "phoenix");
  assert.equal(phoenix.symbol, "BTC");
  assert.equal(phoenix.points.length, 1);
  assert.equal(phoenix.points[0].openInterestUsd, 3014250);
  assert.equal(history.series.find((s) => s.venue === "okex_swap").periodCertain, false);
  const none = await readFundingHistory("coin:not-listed", { store, now });
  assert.deepEqual(none, { asset: "coin:not-listed", series: [], from: null, to: null, source: "coingecko" });
  const everything = await readFundingHistoryAll({ store, now });
  assert.ok(everything.size >= 3 && everything.has(BTC) && everything.has("rwa:apple"));
});

test("an hour with nothing read is not written, and a held answer from before the hour is not this hour's number", async () => {
  const store = createMemoryGuardStore();
  const now = Date.now();
  const down = await collectSnapshot({ store, now, env: KEYED, fetcher: async () => new Response("{}", { status: 503 }) });
  assert.equal(down.rows, 0);
  assert.equal(down.stored, false);
  assert.equal((await store.collection(FUNDING_HOURS_COLLECTION).valuesWithPrefix("hour:")).length, 0);
  /* Read now, then the source goes down: three hours on, the held board is three hours old — not that hour's. */
  resetCoingeckoClient();
  await collectSnapshot({ store, now, env: KEYED, fetcher: fixtureFetch() });
  const later = await collectSnapshot({ store, now: now + 3 * HOUR_MS, env: KEYED, fetcher: fixtureFetch() });
  assert.equal(later.rows, 0, "the board in memory was read three hours before");
  assert.equal(later.stored, false);
  assert.equal((await store.collection(FUNDING_HOURS_COLLECTION).valuesWithPrefix("hour:")).length, 1);
});

test("a store that does not answer: the readers say null, or the ring they held; a refused write fails the job", async () => {
  const good = createMemoryGuardStore();
  const now = Date.now();
  await collectSnapshot({ store: good, now, env: KEYED, fetcher: fixtureFetch() });
  let broken = false;
  const flaky = {
    ...good,
    collection: (name) => {
      const rows = good.collection(name);
      return { ...rows, valuesWithPrefix: (prefix) => (broken ? Promise.reject(new Error("down")) : rows.valuesWithPrefix(prefix)), set: (key, value) => (broken ? Promise.reject(new Error("down")) : rows.set(key, value)) };
    },
  };
  assert.equal((await readFundingHistory(BTC, { store: flaky, now })).series.length > 0, true);
  broken = true;
  const held = await readFundingHistory(BTC, { store: flaky, now: now + 10 * 60_000 });
  assert.ok(held && held.series.length > 0, "past its five minutes the ring is read again; the read fails; the held ring answers");
  resetFundingHistory();
  assert.equal(await readFundingHistory(BTC, { store: flaky, now }), null, "nothing held — null, never a throw");
  assert.equal(await readFundingHistoryAll({ store: null, now }), null, "no store — null");
  resetCoingeckoClient();
  await assert.rejects(collectSnapshot({ store: flaky, now, env: KEYED, fetcher: fixtureFetch() }), /down/, "the cron hears a refused write");
});

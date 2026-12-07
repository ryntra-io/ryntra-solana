// Run from repo root: node --test terminal/futures/screener/screener.test.mjs
//
// The futures screener on the brief engine's answer from Phoenix's real reads (`lib/futures-brief/fixtures`, all of
// Phoenix's markets with the busiest read deep): every view that ranks by a figure keeps every market — with thirty
// markets read deep, with three and with none — a figure the engine did not read is a dash and stands last whichever
// way the column sorts, the starred list keeps what a person starred, a round that read too little is a quiet line over
// a full table, the page asks again only while it is seen, and the view, the sort and the move read back as kept.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { inputFrom } from "../../../lib/futures-brief/assemble.ts";
import { briefFrom } from "../../../lib/futures-brief/brief.ts";
import { DASH, burstCell, changeCell, columnCell, depthCell, fundingCell, openInterestCell, priceCell, spanOf, usualSpan, volatilityCell, volumeCell } from "./cells.ts";
import { REFRESH_MS, startRefresh } from "../brief/refresh.ts";
import { STARRED_KEY, parseStarred, toggledStar } from "./starred.ts";
import { SCREENER } from "./words.ts";
import {
  COLUMN_IDS,
  DEFAULT_PREFS,
  DEFAULT_VIEW,
  DEFAULT_WINDOW,
  VIEWS,
  VIEW_IDS,
  briefOf,
  bySize,
  columnOfSort,
  columnsOf,
  depthCost,
  fundingOf,
  levelsShown,
  moveOf,
  nextSort,
  parsePrefs,
  phoneColumn,
  phoneNamed,
  restLeft,
  restUntil,
  rowsOf,
  sessionShown,
  sortFor,
  sortMark,
  sortRows,
  sortValue,
  staleSince,
  tableStateOf,
  windowOf,
} from "./view.ts";

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`../../../lib/futures-brief/fixtures/${name}.json.gz`, import.meta.url))));
const SNAPSHOT = load("snapshot");
const PARAMS = { sizeUsd: 10_000, riskUsd: 100 };
const BRIEF = briefFrom(inputFrom(SNAPSHOT, PARAMS));
const MARKETS = BRIEF.markets;
const NONE = new Set();

const descending = (values) => values.every((value, index) => index === 0 || values[index - 1] >= value);
const ascending = (values) => values.every((value, index) => index === 0 || values[index - 1] <= value);

test("the fixture is the engine's answer: every market, some read deep and some not", () => {
  assert.ok(MARKETS.length > 100, `${MARKETS.length} markets`);
  assert.ok(MARKETS.some((market) => market.deep));
  assert.ok(MARKETS.some((market) => !market.deep));
  assert.ok(MARKETS.some((market) => market.assetClass === "equity"));
});

/* The same read of Phoenix with only the first `count` of its deep reads: three is a round Phoenix cut short, none a round with no deep read at all. */
const withDeep = (count) => briefFrom(inputFrom({ ...SNAPSHOT, deep: Object.fromEntries(Object.entries(SNAPSHOT.deep).slice(0, count)) }, PARAMS)).markets;
const ROUNDS = { 30: MARKETS, 3: withDeep(3), 0: withDeep(0) };
const size = (value) => (value === null ? null : Math.abs(value));
/** The read figures stand first, in order; every market without one stands after them, in the order of `rest`. */
function ranked(rows, figure, rest, label) {
  const values = rows.map(figure);
  const read = values.filter((value) => value !== null);
  assert.deepEqual(values.slice(read.length), Array(values.length - read.length).fill(null), `${label}: unread last`);
  assert.ok(descending(read), `${label}: the read figures in order`);
  const tail = rows.slice(read.length).map(rest);
  const known = tail.filter((value) => value !== null);
  assert.ok(descending(known), `${label}: the rest by what was read for all`);
  assert.deepEqual(tail.slice(known.length), Array(tail.length - known.length).fill(null), `${label}: nothing read at all — last`);
  return read.length;
}

test("the default view is «Movers» by the day's move — read for every market — and shows every market with 30, 3 and 0 read deep", () => {
  assert.equal(DEFAULT_VIEW, "movers");
  assert.equal(DEFAULT_WINDOW, "24h");
  assert.equal(windowOf("movers", undefined), "24h");
  assert.deepEqual(VIEWS.movers.sort, { key: "moveSize", dir: "desc" });
  for (const [deep, markets] of Object.entries(ROUNDS)) {
    assert.equal(markets.filter((market) => market.deep).length, Number(deep), `${deep} deep in the round`);
    const rows = rowsOf(markets, "movers", VIEWS.movers.sort, NONE);
    assert.equal(rows.length, markets.length, `${deep} deep: every market`);
    const read = ranked(rows, (market) => size(moveOf(market, "24h")), (market) => market.volume24hUsd?.value ?? null, `${deep} deep`);
    assert.ok(read > 100, `${deep} deep: the day's move stands for the market, not for the deep few (${read})`);
    assert.notEqual(changeCell(rows[0], "24h", "en").text, DASH);
  }
  assert.deepEqual(columnsOf("movers", false, "24h"), ["market", "price", "change24h", "volume", "oi", "funding"], "the main columns are figures read for every market");
});

test("«Movers» by the hour or five minutes: the markets read deep first, the rest under them by the day's move — never left out", () => {
  for (const window of ["1h", "5m"]) {
    for (const [deep, markets] of Object.entries(ROUNDS)) {
      const rows = rowsOf(markets, "movers", VIEWS.movers.sort, NONE, "", window);
      assert.equal(rows.length, markets.length, `${window}, ${deep} deep: every market`);
      const read = ranked(rows, (market) => size(moveOf(market, window)), (market) => size(moveOf(market, "24h")), `${window}, ${deep} deep`);
      assert.equal(read, markets.filter((market) => moveOf(market, window) !== null).length);
      assert.ok(read <= Number(deep));
    }
    assert.equal(columnOfSort("moveSize", window), window === "1h" ? "change1h" : "change5m");
    assert.ok(columnsOf("movers", false, window).includes(columnOfSort("moveSize", window)), `${window}: its column joins the main ones`);
  }
  assert.deepEqual(columnsOf("movers", false, "1h"), ["market", "price", "change1h", "change24h", "volume", "oi", "funding"]);
  assert.equal(windowOf("movers", "1h"), "1h");
  assert.equal(windowOf("burst", "1h"), "5m", "only «Movers» follows the person's choice");
});

test("«Volume burst»: every market — a measured burst first, the biggest on top; the rest by the day's volume", () => {
  for (const [deep, markets] of Object.entries(ROUNDS)) {
    const rows = rowsOf(markets, "burst", VIEWS.burst.sort, NONE);
    assert.equal(rows.length, markets.length, `${deep} deep: every market`);
    const read = ranked(rows, (market) => market.volumeRatio1h?.value ?? null, (market) => market.volume24hUsd?.value ?? null, `${deep} deep`);
    assert.equal(read, markets.filter((market) => market.volumeRatio1h !== null).length);
  }
  assert.ok(rowsOf(MARKETS, "burst", VIEWS.burst.sort, NONE)[0].volumeRatio1h !== null);
  assert.equal(VIEWS.burst.window, "5m");
  assert.ok(VIEWS.burst.main.includes("change5m") && VIEWS.burst.main.includes("burst"));
});

test("«Volatility»: every market — the day's swing measured first, the widest on top, the book's cost beside it; the rest by the day's move", () => {
  for (const [deep, markets] of Object.entries(ROUNDS)) {
    const rows = rowsOf(markets, "volatility", VIEWS.volatility.sort, NONE);
    assert.equal(rows.length, markets.length, `${deep} deep: every market`);
    const read = ranked(rows, (market) => market.volatilityDay?.value ?? null, (market) => size(moveOf(market, "24h")), `${deep} deep`);
    assert.equal(read, markets.filter((market) => market.volatilityDay !== null).length);
  }
  assert.ok(VIEWS.volatility.main.includes("depth"));
});

test("«Funding»: every market — the running hour's rate where Phoenix states it — the largest either way first", () => {
  for (const [deep, markets] of Object.entries(ROUNDS)) {
    const rows = rowsOf(markets, "funding", VIEWS.funding.sort, NONE);
    assert.equal(rows.length, markets.length, `${deep} deep: every market`);
    const read = ranked(rows, (market) => size(fundingOf(market)), (market) => market.volume24hUsd?.value ?? null, `${deep} deep`);
    assert.ok(read > 100, `${deep} deep: the running rate stands for the market (${read})`);
  }
  const running = MARKETS.find((market) => market.fundingNowAnnualPercent && market.fundingAnnualPercent);
  if (running) assert.equal(fundingOf(running), running.fundingNowAnnualPercent.value);
  assert.equal(fundingOf({ fundingNowAnnualPercent: null, fundingAnnualPercent: { value: 7, source: "phoenix.funding", at: 0 } }), 7, "the settled rate when the running one is not stated");
});

test("«Stocks & commodities»: every market that keeps hours — stocks, commodities, currencies and what Phoenix lists with a calendar and no class — the busiest first", () => {
  const rows = rowsOf(MARKETS, "stocks", VIEWS.stocks.sort, NONE);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((market) => market.assetClass !== "crypto"));
  assert.equal(rows.length, MARKETS.filter((market) => market.assetClass !== "crypto").length);
  const unclassed = { ...MARKETS.find((market) => market.assetClass === "equity"), symbol: "UNCLASSED", assetClass: "other" };
  assert.ok(rowsOf([...MARKETS, unclassed], "stocks", VIEWS.stocks.sort, NONE).some((market) => market.symbol === "UNCLASSED"), "a calendar market without a class is not left out");
  assert.equal(rowsOf(ROUNDS[0], "stocks", VIEWS.stocks.sort, NONE).length, rows.length, "the same markets with nothing read deep");
  const volumes = rows.map((market) => market.volume24hUsd?.value ?? null);
  const read = volumes.filter((value) => value !== null);
  assert.ok(descending(read));
  assert.deepEqual(volumes.slice(read.length), Array(volumes.length - read.length).fill(null), "unread volumes stand last");
});

test("«Starred»: the starred markets only, whatever their figures — empty with none starred", () => {
  assert.deepEqual(rowsOf(MARKETS, "starred", VIEWS.starred.sort, NONE), []);
  const quiet = MARKETS.find((market) => !market.deep);
  const starred = new Set(["SOL", quiet.symbol.toUpperCase()]);
  const rows = rowsOf(MARKETS, "starred", VIEWS.starred.sort, starred);
  assert.deepEqual(rows.map((market) => market.symbol.toUpperCase()).sort(), [...starred].sort());
});

test("a search narrows a view by symbol or name, case-blind", () => {
  const rows = rowsOf(MARKETS, "stocks", VIEWS.stocks.sort, NONE, "nvd");
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((market) => /nvd/i.test(market.symbol) || /nvd/i.test(market.name ?? "")));
});

test("each view shows its own columns; «All» shows every one, its window's change among them", () => {
  for (const id of VIEW_IDS) {
    const main = columnsOf(id, false);
    assert.equal(main[0], "market");
    assert.ok(main.every((column) => COLUMN_IDS.includes(column)));
    assert.deepEqual(columnsOf(id, true), COLUMN_IDS);
    assert.deepEqual(columnsOf(id, true, "5m"), COLUMN_IDS, "«All» is the full set whatever the move");
    assert.ok(main.includes(columnOfSort(VIEWS[id].sort.key, VIEWS[id].window)), `${id}: the sorted column stands`);
    assert.ok(main.includes(VIEWS[id].figure), `${id}: the view's own figure stands`);
  }
});

test("a phone's row names its figure only when the sort over the list does not: never twice, and never the move", () => {
  assert.equal(phoneNamed("movers", VIEWS.movers.sort, "24h"), false, "the move's own choice names the move");
  assert.equal(phoneNamed("funding", VIEWS.funding.sort, "24h"), false, "the sort over the list says «Funding»");
  assert.equal(phoneNamed("movers", { key: "oi", dir: "desc" }, "24h"), false, "sorted by open interest — the sort says so");
  assert.equal(phoneNamed("funding", { key: "price", dir: "desc" }, "24h"), true, "by price the row shows the view's own figure, named");
  assert.equal(phoneNamed("stocks", { key: "symbol", dir: "asc" }, "24h"), false, "by name «Stocks» shows the move: its choice is the day");
  assert.equal(phoneNamed("burst", { key: "symbol", dir: "asc" }, "24h"), true);
});

test("a phone's row shows the figure the list is in order of — the view's own when the order is by name or price", () => {
  assert.equal(phoneColumn("movers", VIEWS.movers.sort, "24h"), "change24h");
  assert.equal(phoneColumn("movers", VIEWS.movers.sort, "1h"), "change1h");
  assert.equal(phoneColumn("movers", { key: "oi", dir: "desc" }, "24h"), "oi", "sorted by open interest — open interest on the row");
  assert.equal(phoneColumn("stocks", VIEWS.stocks.sort, "24h"), "volume", "«Stocks» is in order of volume — volume on the row");
  assert.equal(phoneColumn("stocks", { key: "symbol", dir: "asc" }, "24h"), "change24h");
  assert.equal(phoneColumn("funding", { key: "price", dir: "desc" }, "24h"), "funding");
  assert.equal(phoneColumn("burst", VIEWS.burst.sort, "5m"), "burst");
  for (const id of VIEW_IDS) for (const column of COLUMN_IDS) assert.equal(typeof columnCell(MARKETS[0], column, "uk").text, "string", `${id}/${column}`);
  const sol = MARKETS.find((market) => market.symbol === "SOL");
  assert.equal(columnCell(sol, "oi", "en").text, openInterestCell(sol, "en").text);
  assert.equal(columnCell(sol, "change24h", "en").text, changeCell(sol, "24h", "en").text);
  for (const lang of ["en", "uk"]) for (const key of ["shortVolume", "shortBurst", "shortVolatility", "shortOi", "shortFunding", "shortDepth", "change5m", "change1h", "change24h"]) assert.ok(SCREENER[lang][key].length <= 9, `${lang}.${key} is short enough for a phone's row and its sort`);
});

test("a figure the engine did not read is a dash, never a zero, and stands last whichever way it sorts", () => {
  const unread = MARKETS.find((market) => !market.deep);
  for (const lang of ["en", "uk"]) {
    assert.equal(changeCell(unread, "1h", lang).text, DASH);
    assert.equal(changeCell(unread, "5m", lang).text, DASH);
    assert.equal(burstCell(unread, lang).text, DASH);
    assert.equal(volatilityCell(unread, lang).text, DASH);
    assert.equal(depthCell(unread, lang).text, DASH);
  }
  const bare = { ...unread, price: null, volume24hUsd: null, openInterestUsd: null, fundingNowAnnualPercent: null, fundingAnnualPercent: null, move24h: null };
  for (const cell of [priceCell(bare, "en"), volumeCell(bare, "en"), openInterestCell(bare, "en"), fundingCell(bare, "en"), changeCell(bare, "24h", "en")]) assert.equal(cell.text, DASH);
  assert.equal(changeCell(bare, "24h", "en").tone, undefined);

  for (const key of ["change1h", "burst", "volatility", "depth"]) assert.equal(sortValue(unread, key, "1h"), null, key);
  for (const key of ["change5m", "change1h", "burst", "volatility", "depth", "moveSize"]) {
    for (const dir of ["asc", "desc"]) {
      const sorted = sortRows(MARKETS, { key, dir }, "1h");
      const firstNull = sorted.findIndex((market) => sortValue(market, key, "1h") === null);
      assert.ok(firstNull > 0, `${key} ${dir}`);
      assert.ok(sorted.slice(firstNull).every((market) => sortValue(market, key, "1h") === null), `${key} ${dir}: unread last`);
    }
  }
  for (const dir of ["asc", "desc"]) {
    const sorted = sortRows(MARKETS, { key: "volatility", dir }, "24h");
    const firstNull = sorted.findIndex((market) => market.volatilityDay === null);
    assert.ok(firstNull > 0);
    assert.ok(sorted.slice(firstNull).every((market) => market.volatilityDay === null), `${dir}: unread last`);
    const read = sorted.slice(0, firstNull).map((market) => market.volatilityDay.value);
    assert.ok(dir === "asc" ? ascending(read) : descending(read));
  }
});

test("a read figure reads in each language's own way", () => {
  const sol = MARKETS.find((market) => market.symbol === "SOL");
  const move = moveOf(sol, "24h");
  assert.notEqual(changeCell(sol, "24h", "en").text, DASH);
  assert.equal(changeCell(sol, "24h", "en").tone, move >= 0.00005 ? "up" : move <= -0.00005 ? "down" : undefined);
  assert.match(burstCell({ volumeRatio1h: { value: 2.44, source: "phoenix.candles.5m", at: 0 } }, "en").text, /^×2\.4$/);
  assert.equal(burstCell({ volumeRatio1h: { value: 2.44, source: "phoenix.candles.5m", at: 0 } }, "uk").text, "×2,4");
  assert.equal(volatilityCell({ volatilityDay: { value: 0.0345, source: "phoenix.candles.5m", at: 0 } }, "uk").text, "3,5%");
  assert.equal(fundingCell({ fundingNowAnnualPercent: { value: -12.34, source: "phoenix.stats", at: 0 }, fundingAnnualPercent: null }, "en").text, "−12.3%");
  assert.equal(fundingCell({ fundingNowAnnualPercent: { value: 0.01, source: "phoenix.stats", at: 0 }, fundingAnnualPercent: null }, "uk").text, "0,0%", "no sign on a rate that rounds to nothing");
});

test("the book's cost: the dearer side; a book that cannot fill the size is told, and ranks last", () => {
  const slip = (value, complete = true) => ({ averagePrice: 1, slippage: { value, source: "phoenix.book", at: 0 }, filledUsd: complete ? 10_000 : 4_000, complete });
  const thin = { depth: { sizeUsd: 10_000, mid: 1, buy: slip(0.001), sell: slip(0.02, false), at: 0 } };
  const deep = { depth: { sizeUsd: 10_000, mid: 1, buy: slip(0.0004), sell: slip(0.0007), at: 0 } };
  assert.deepEqual(depthCost(deep), { cost: 0.0007, complete: true, sizeUsd: 10_000 });
  assert.equal(depthCell(deep, "en").text, "0.07%");
  assert.equal(depthCell(thin, "en").short, true);
  assert.equal(depthCost({ depth: null }), null);
  assert.equal(sortValue(thin, "depth", "1h"), null, "a short book has no figure to rank");
  /* Whichever way the column sorts: the books that fill the size, then the short ones, then the unread. */
  const base = MARKETS.find((market) => !market.deep);
  const rows = [
    { ...base, symbol: "UNREAD", depth: null },
    { ...base, symbol: "SHORT", ...thin },
    { ...base, symbol: "DEAR", depth: { sizeUsd: 10_000, mid: 1, buy: slip(0.004), sell: slip(0.003), at: 0 } },
    { ...base, symbol: "CHEAP", ...deep },
  ];
  assert.deepEqual(sortRows(rows, { key: "depth", dir: "asc" }, "24h").map((market) => market.symbol), ["CHEAP", "DEAR", "SHORT", "UNREAD"]);
  assert.deepEqual(sortRows(rows, { key: "depth", dir: "desc" }, "24h").map((market) => market.symbol), ["DEAR", "CHEAP", "SHORT", "UNREAD"]);
});

test("a tap on a column's head: from the top, turned round, then back to the view's own order", () => {
  const preset = VIEWS.movers.sort;
  const first = nextSort(preset, "volume", preset);
  assert.deepEqual(first, { key: "volume", dir: "desc" });
  assert.deepEqual(nextSort(first, "volume", preset), { key: "volume", dir: "asc" });
  assert.deepEqual(nextSort({ key: "volume", dir: "asc" }, "volume", preset), preset);
  assert.deepEqual(nextSort(preset, "symbol", preset), { key: "symbol", dir: "asc" });
  assert.deepEqual(nextSort(preset, "depth", preset), { key: "depth", dir: "asc" }, "the cheapest book first");
  assert.equal(columnOfSort("moveSize", "1h"), "change1h");
  assert.equal(columnOfSort("fundingSize", "24h"), "funding");
});

test("one rule for a head's tap: by the figure with its sign, from the top; a view's own order by size reads as such and is never what a tap gives", () => {
  const preset = VIEWS.movers.sort;
  assert.equal(sortMark(preset), "size", "the view's own order: the biggest either way first");
  assert.equal(sortMark(VIEWS.funding.sort), "size");
  assert.ok(bySize("moveSize") && bySize("fundingSize") && !bySize("change24h"));
  /* The sorted head of «Movers» tapped: the day's move with its sign, the biggest rise first — a different mark. */
  const tapped = nextSort(preset, "change24h", preset);
  assert.deepEqual(tapped, { key: "change24h", dir: "desc" });
  assert.equal(sortMark(tapped), "desc");
  const signed = sortRows(MARKETS, tapped, "24h").map((market) => moveOf(market, "24h")).filter((value) => value !== null);
  assert.ok(descending(signed) && signed[signed.length - 1] < 0, "falls stand at the bottom, not among the biggest");
  assert.deepEqual(nextSort(tapped, "change24h", preset), { key: "change24h", dir: "asc" });
  assert.deepEqual(nextSort({ key: "change24h", dir: "asc" }, "change24h", preset), preset, "the third tap is the view's own again");
  for (const key of ["price", "change5m", "change1h", "change24h", "volume", "burst", "volatility", "oi", "funding"]) assert.deepEqual(nextSort(preset, key, preset), { key, dir: "desc" }, key);
  assert.equal(typeof SCREENER.en.bySize, "string");
});

test("the starred store: symbols only, each once, upper-case, as many as starred", () => {
  assert.deepEqual(parseStarred(null), []);
  assert.deepEqual(parseStarred("not json"), []);
  assert.deepEqual(parseStarred('{"a":1}'), []);
  assert.deepEqual(parseStarred(JSON.stringify(["sol", "SOL", "btc", 5, "../x", "GOLD"])), ["SOL", "BTC", "GOLD"]);
  let list = [];
  for (let index = 0; index < 150; index += 1) list = toggledStar(list, `M${index}`);
  assert.equal(list.length, 150, "no ceiling on how many");
  assert.deepEqual(toggledStar(["SOL", "BTC"], "sol"), ["BTC"]);
  assert.deepEqual(toggledStar(["SOL"], "eth"), ["SOL", "ETH"]);
  assert.deepEqual(toggledStar(["SOL"], "bad symbol"), ["SOL"]);
  assert.equal(STARRED_KEY, "ryntra.terminal.futures.starred.v1");
});

test("too little read: every row stands with what was read, under one quiet line with its retry — never a box in the table's place", () => {
  const short = briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, PARAMS));
  assert.equal(short.verdict?.code, "NOT_ENOUGH_READ");
  const answer = { ...short, retryAfterSeconds: 19.2 };
  assert.deepEqual(tableStateOf({ status: "ready", brief: answer }), { kind: "partial", retryAfterSeconds: 20 });
  assert.deepEqual(tableStateOf({ status: "ready", brief: { ...short, retryAfterSeconds: null } }), { kind: "partial", retryAfterSeconds: null });
  // The rows that came stand: the stats' figures are there; the deep ones are dashes.
  const stocks = rowsOf(short.markets, "stocks", VIEWS.stocks.sort, NONE);
  assert.ok(stocks.length > 0);
  assert.ok(stocks.every((market) => changeCell(market, "1h", "en").text === DASH));
  // Every view that ranks by a figure still shows every market.
  for (const id of ["movers", "burst", "volatility", "funding"]) assert.equal(rowsOf(short.markets, id, VIEWS[id].sort, NONE).length, short.markets.length, id);
  const first = rowsOf(short.markets, DEFAULT_VIEW, VIEWS[DEFAULT_VIEW].sort, NONE)[0];
  for (const cell of [priceCell(first, "en"), changeCell(first, "24h", "en"), volumeCell(first, "en"), openInterestCell(first, "en"), fundingCell(first, "en")]) assert.notEqual(cell.text, DASH, "the default view's row is whole");

  assert.deepEqual(tableStateOf({ status: "ready", brief: BRIEF }), { kind: "live" });
  assert.deepEqual(tableStateOf({ status: "reading", brief: null }), { kind: "loading" });
  assert.deepEqual(tableStateOf({ status: "failed", brief: null }), { kind: "failed" });
  assert.deepEqual(tableStateOf({ status: "failed", brief: BRIEF }), { kind: "live" }, "a failed read keeps the last one on screen");
});

test("«Try again» waits out a short round's rest, counted down; a read that failed after a good one says since when the rows stand", () => {
  const short = { ...briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, PARAMS)), retryAfterSeconds: 20 };
  const read = { status: "ready", brief: short, receivedAt: 1_000_000 };
  assert.equal(restUntil(read), 1_020_000);
  assert.equal(restLeft(restUntil(read), 1_000_000), 20);
  assert.equal(restLeft(restUntil(read), 1_001_500), 19);
  assert.equal(restLeft(restUntil(read), 1_020_000), 0);
  assert.equal(restLeft(restUntil(read), 1_090_000), 0);
  assert.equal(restUntil({ status: "ready", brief: BRIEF, receivedAt: 1_000_000 }), null, "a full read rests nothing");
  assert.equal(restUntil({ status: "ready", brief: { ...short, retryAfterSeconds: null }, receivedAt: 1_000_000 }), null);
  assert.equal(restLeft(null, 5), 0);

  assert.equal(staleSince({ status: "ready", brief: BRIEF, receivedAt: 5 }), null, "the newest read is on screen");
  assert.equal(staleSince({ status: "failed", brief: null }), null, "nothing on screen — the failure is told in the table's place");
  assert.equal(staleSince({ status: "failed", brief: BRIEF, receivedAt: 5 }), BRIEF.computedAt, "the time the rows were counted at");
  assert.equal(staleSince({ status: "failed", brief: { ...BRIEF, computedAt: undefined }, receivedAt: 5 }), 5);
  for (const lang of ["en", "uk"]) {
    assert.match(SCREENER[lang].stale("14:02"), /14:02/);
    assert.match(SCREENER[lang].againIn("18"), /18/);
  }
});

/* A page's clock, visibility and timers, driven by hand. */
function fakePage({ visible = true } = {}) {
  const page = { now: 0, visible, asks: [], askedAt: null, timers: new Map(), watchers: new Set(), next: 1 };
  const env = {
    now: () => page.now,
    visible: () => page.visible,
    onVisibility: (changed) => {
      page.watchers.add(changed);
      return () => page.watchers.delete(changed);
    },
    setTimer: (run, ms) => {
      const id = page.next++;
      page.timers.set(id, { run, at: page.now + ms });
      return id;
    },
    clearTimer: (id) => page.timers.delete(id),
    askedAt: () => page.askedAt,
    ask: () => {
      page.askedAt = page.now;
      page.asks.push(page.now);
    },
  };
  /* The clock moved on by `ms`, every timer due on the way run at its own moment. */
  page.pass = (ms) => {
    const until = page.now + ms;
    for (;;) {
      const due = [...page.timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      page.timers.delete(due[0]);
      page.now = due[1].at;
      due[1].run();
    }
    page.now = until;
  };
  page.show = (shown) => {
    page.visible = shown;
    for (const changed of [...page.watchers]) changed();
  };
  return { page, env };
}

test("the page asks as it opens and once an interval while it is seen — never sooner on its own, whatever the answer said", () => {
  assert.equal(REFRESH_MS, 60_000);
  const { page, env } = fakePage();
  const stop = startRefresh(env);
  assert.deepEqual(page.asks, [0], "once as it opens");
  /* A short round's rest of 20 s, then 40 s: no timer of its own asks at their end. */
  page.pass(59_999);
  assert.deepEqual(page.asks, [0]);
  page.pass(1);
  assert.deepEqual(page.asks, [0, 60_000]);
  page.pass(5 * 60_000);
  assert.deepEqual(page.asks, [0, 60_000, 120_000, 180_000, 240_000, 300_000, 360_000], "once a minute, not at the end of each rest");
  /* «Try again» by hand: the next ask of its own is an interval after it. */
  page.pass(10_000);
  env.ask();
  page.pass(59_999);
  assert.equal(page.asks.length, 8);
  page.pass(1);
  assert.equal(page.asks[page.asks.length - 1], 430_000);
  stop();
  page.pass(10 * 60_000);
  assert.equal(page.asks.length, 9, "stopped: nothing more");
  assert.equal(page.timers.size, 0);
  assert.equal(page.watchers.size, 0);
});

test("a hidden page asks nothing; seen again it asks once when its read is older than the interval, else when it turns that old", () => {
  const { page, env } = fakePage({ visible: false });
  const stop = startRefresh(env);
  page.pass(10 * 60_000);
  assert.deepEqual(page.asks, [], "opened in a hidden tab: nothing is asked");
  page.show(true);
  assert.deepEqual(page.asks, [600_000], "seen for the first time: asked once");
  page.pass(20_000);
  page.show(false);
  page.pass(30 * 60_000);
  assert.equal(page.asks.length, 1, "hidden for half an hour: not one ask");
  assert.equal(page.timers.size, 0, "and no timer waits behind it");
  page.show(true);
  assert.equal(page.asks.length, 2, "back in view with an old read: asked once");
  page.show(true);
  page.show(true);
  assert.equal(page.asks.length, 2, "and only once");
  /* A glance away and back within the minute asks nothing new, and the next ask keeps its minute. */
  const last = page.asks[1];
  page.pass(15_000);
  page.show(false);
  page.pass(15_000);
  page.show(true);
  assert.equal(page.asks.length, 2);
  page.pass(29_999);
  assert.equal(page.asks.length, 2);
  page.pass(1);
  assert.deepEqual(page.asks.slice(2), [last + 60_000]);
  stop();
});

test("a span of time reads short: minutes to the nearest five under an hour and a half, whole hours from there", () => {
  assert.equal(spanOf(null), null);
  assert.equal(spanOf(0), null);
  assert.deepEqual(spanOf(40 * 60_000), { unit: "min", count: 40 });
  assert.deepEqual(spanOf(62 * 60_000), { unit: "min", count: 60 });
  assert.deepEqual(spanOf(89 * 60_000), { unit: "min", count: 90 });
  assert.deepEqual(spanOf(3.2 * 3_600_000), { unit: "h", count: 3 });
  assert.deepEqual(spanOf(26 * 3_600_000), { unit: "h", count: 26 });
  const moved = (ms) => ({ openInterestChange: { value: 0.01, source: "phoenix.snapshots", at: 0 }, openInterestSpanMs: ms });
  assert.equal(usualSpan([]), null);
  assert.equal(usualSpan([{ openInterestChange: null, openInterestSpanMs: null }]), null, "no change read — no span told");
  assert.equal(usualSpan([moved(61 * 60_000), moved(3 * 3_600_000), moved(3.1 * 3_600_000)]), 3 * 3_600_000, "the span most of the rows are over");
  for (const lang of ["en", "uk"]) {
    assert.match(SCREENER[lang].oiInfoChange(SCREENER[lang].minutes("40")), /40/);
    assert.match(SCREENER[lang].oiOver(SCREENER[lang].hours("3")), /3/);
    assert.ok(!/change|зміна/i.test(SCREENER[lang].oiInfo), "without a change on screen the «i» names none");
    assert.ok(!/exchange|бірж/i.test(SCREENER[lang].fundingInfo), "without the other exchanges on screen the «i» names none");
    assert.match(SCREENER[lang].fundingInfoVenues, /exchange|бірж/i);
  }
});

test("an answer is read only when it carries markets", () => {
  assert.equal(briefOf(null), null);
  assert.equal(briefOf({ error: { code: "PHOENIX_UNAVAILABLE" } }), null);
  assert.equal(briefOf({ markets: [], coverage: { enough: false }, verdict: { code: "NOT_ENOUGH_READ" } })?.markets.length, 0);
});

test("the view and each view's sort read back as kept; anything else is the default", () => {
  assert.deepEqual(parsePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs("{"), DEFAULT_PREFS);
  const kept = parsePrefs(JSON.stringify({ view: "funding", sorts: { funding: { key: "oi", dir: "asc" }, movers: { key: "nope", dir: "asc" }, bogus: { key: "oi", dir: "asc" } } }));
  assert.equal(kept.view, "funding");
  assert.equal(kept.window, "24h", "a choice kept before the move was a choice reads as the day's");
  assert.equal(parsePrefs(JSON.stringify({ view: "movers", window: "1h" })).window, "1h");
  assert.equal(parsePrefs(JSON.stringify({ view: "movers", window: "7d" })).window, "24h");
  assert.deepEqual(kept.sorts, { funding: { key: "oi", dir: "asc" } });
  assert.deepEqual(sortFor(kept, "funding"), { key: "oi", dir: "asc" });
  assert.deepEqual(sortFor(kept, "movers"), VIEWS.movers.sort);
  assert.equal(parsePrefs(JSON.stringify({ view: "everything" })).view, "movers");
});

test("a row opens to its levels, nearest first on each side, and a session market's hours", () => {
  const withLevels = MARKETS.find((market) => market.levels.length >= 2 && market.price);
  const { support, resistance } = levelsShown(withLevels);
  const price = withLevels.price.value;
  assert.ok(support.every((level) => level.role === "support"));
  assert.ok(resistance.every((level) => level.role === "resistance"));
  assert.ok(ascending(support.map((level) => Math.abs(level.price.value - price))));
  const stock = MARKETS.find((market) => market.assetClass === "equity");
  const session = sessionShown(stock);
  assert.ok(session && "open" in session);
  const coin = MARKETS.find((market) => market.assetClass === "crypto" && market.session.state === "trading");
  assert.equal(sessionShown(coin), null, "a coin trades around the clock: no session line");
});

test("every level method and asset class has its words in both languages", () => {
  for (const lang of ["en", "uk"]) {
    for (const key of ["swing_cluster", "day_high", "day_low", "prev_day_high", "prev_day_low", "crypto", "equity", "commodity", "fx", "other", ...VIEW_IDS]) assert.equal(typeof SCREENER[lang][key], "string", `${lang}.${key}`);
  }
});

test("the page's head is the shelf's: its name and its one switch; the screener keeps none of its own", () => {
  assert.equal(SCREENER.en.title, "Perps");
  assert.equal(SCREENER.uk.title, "Перпи");
  for (const lang of ["en", "uk"]) {
    for (const key of ["views", "window"]) assert.equal(typeof SCREENER[lang][key], "string", `${lang}.${key}`);
    for (const key of ["shelfViews", "desk", "screener"]) assert.equal(SCREENER[lang][key], undefined, `${lang}.${key} is the shelf's own word`);
  }
  const head = readFileSync(new URL("./ScreenerScreen.tsx", import.meta.url), "utf8");
  assert.match(head, /<PageHead title=\{w\.title\} tabs=\{<FuturesViews bare \/>\}/, "the shelf's switch stands in the head");
  assert.ok(head.indexOf("<Tabs bare label={w.views}") > head.indexOf("<section"), "the six views are the table's own row, under the head");
  assert.ok(!existsSync(new URL("./ShelfSwitch.tsx", import.meta.url)), "no stand-in switch is left");
  assert.match(head, /useDayList\(\)/, "a row opened offers the day's list through the list's own hook");
});

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { STOCK_ISSUER_IDS } from "../../../lib/stocks/representations.ts";
import { MENU } from "../../shell/menu.ts";
import { shelfAt, STOCKS_PATH } from "../../shell/shelves.ts";
import { DEFAULT_SORT, DEFAULT_VIEW, ISSUER_TABS, STOCKS_KEPT_MS, STOCKS_READ, compare, keptStocks, exchangeOf, issuerTabs, matchOf, nothingOf, shelfRows, sortBy, stockOf, stocksOf } from "./model.ts";
import { STOCKS_SHELF } from "./words.ts";

/* The Stocks shelf at /stocks: every issuer the engine knows, the exchange open or closed now, the companies
   before their IPO, a search, and a row that opens the stock's own page. */

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");

const NOW = Date.parse("2026-12-01T16:00:00Z");
const LATER = new Date(NOW + 3_600_000).toISOString();
const EARLIER = new Date(NOW - 60_000).toISOString();

const row = (over) => ({
  mint: "Mint1111111111111111111111111111111111111111",
  symbol: "TSLAx",
  name: "Tesla",
  issuer: "xstocks",
  kind: "listed-equity",
  unitBasis: "share",
  tradable: true,
  mark: null,
  icon: null,
  halted: false,
  price: 412.5,
  change24h: 1.2,
  reference: 411,
  referenceState: "current",
  referenceAt: null,
  deviation: 0.3,
  period: "market",
  volume: 2_400_000,
  liquidity: 9_000_000,
  multiplierPending: null,
  multiplierPendingAt: null,
  sessionNextChangeAt: LATER,
  markPremium: null,
  markAt: null,
  ...over,
});

const UNIVERSE = {
  fetchedAt: new Date(NOW).toISOString(),
  rows: [
    row({}),
    row({ mint: "Mint2", symbol: "NVDAx", name: "NVIDIA", volume: 5_100_000, change24h: -2.4, price: 181.2 }),
    row({ mint: "Mint3", symbol: "ANT", name: "Anthropic", issuer: "backpack", period: "closed", volume: 900_000, liquidity: 1_200_000, price: 312 }),
    row({ mint: "Mint4", symbol: "TSLAon", name: "Tesla", issuer: "ondo", period: "extended", volume: 120_000, liquidity: null, price: 413.1 }),
    row({ mint: "Mint5", symbol: "SPACEX", name: "SpaceX", issuer: "prestocks", kind: "pre-ipo", unitBasis: "token", period: "unknown", sessionNextChangeAt: null, volume: 640_000, price: 212, change24h: null }),
    row({ mint: "Mint6", symbol: "OLDx", name: "Redeemed Co", tradable: false }),
    row({ mint: "Mint7", symbol: "HLTx", name: "Halted Inc", tradable: false, halted: true, volume: null }),
    row({ mint: "Mint8", symbol: "AAPLx", name: "Apple", period: "market", sessionNextChangeAt: EARLIER, volume: 1_000_000 }),
    row({ mint: "Mint9", symbol: "NOPE", issuer: "tessera" }),
    row({ mint: "Mint2", symbol: "NVDAx", name: "NVIDIA twice" }),
  ],
};

const STOCKS = stocksOf(UNIVERSE, NOW);
const symbols = (rows) => rows.map((stock) => stock.symbol);

test("the shelf reads the engine's universe and keeps every issuer it names, once each", () => {
  assert.equal(STOCKS_READ, "/api/stocks/universe?shape=slim");
  assert.deepEqual(symbols(STOCKS), ["TSLAx", "NVDAx", "ANT", "TSLAon", "SPACEX", "HLTx", "AAPLx"], "a redeemed token, an unknown issuer and a second copy of a mint are left out");
  assert.deepEqual([...new Set(STOCKS.map((stock) => stock.issuer))], ["xstocks", "backpack", "ondo", "prestocks"]);
  assert.equal(stocksOf({ error: { code: "UNAVAILABLE" } }, NOW), null, "an error is no answer");
  assert.equal(stocksOf(null, NOW), null);
  assert.deepEqual(stocksOf({ rows: [] }, NOW), []);
  const halted = STOCKS.find((stock) => stock.symbol === "HLTx");
  assert.equal(halted.halted, true, "a halted token stays on the shelf, marked, so its holder finds it");
  const preIpo = STOCKS.find((stock) => stock.symbol === "SPACEX");
  assert.deepEqual([preIpo.preIpo, preIpo.exchange, preIpo.change24h], [true, "preipo", null]);
});

test("the exchange's state is the engine's period, judged now; a change that has already passed is not known", () => {
  assert.equal(exchangeOf("market", LATER, NOW), "open");
  assert.equal(exchangeOf("closed", LATER, NOW), "closed");
  assert.equal(exchangeOf("overnight", null, NOW), "closed");
  assert.equal(exchangeOf("extended", LATER, NOW), "closed", "extended hours are not the regular session");
  assert.equal(exchangeOf("unknown", null, NOW), "unknown");
  assert.equal(exchangeOf("lunch", null, NOW), "unknown", "a period the engine never names is not guessed");
  assert.equal(exchangeOf("market", EARLIER, NOW), "unknown", "the close has passed since the read: never «open» on an old word");
  assert.equal(STOCKS.find((stock) => stock.symbol === "AAPLx").exchange, "unknown");
});

test("filters: the issuer, the exchange open or closed, before the IPO — each on its own and together", () => {
  const view = (over) => symbols(shelfRows(STOCKS, { ...DEFAULT_VIEW, ...over }));
  assert.deepEqual(view({}), ["NVDAx", "TSLAx", "AAPLx", "ANT", "SPACEX", "TSLAon", "HLTx"], "by the day's volume, largest first; no volume last");
  assert.deepEqual(view({ issuer: "xstocks" }), ["NVDAx", "TSLAx", "AAPLx", "HLTx"]);
  assert.deepEqual(view({ issuer: "prestocks" }), ["SPACEX"]);
  assert.deepEqual(view({ state: "open" }), ["NVDAx", "TSLAx", "HLTx"]);
  assert.deepEqual(view({ state: "closed" }), ["ANT", "TSLAon"]);
  assert.deepEqual(view({ state: "preipo" }), ["SPACEX"], "pre-IPO is its own: never open, never closed");
  assert.deepEqual(view({ state: "closed", issuer: "backpack" }), ["ANT"]);
  assert.deepEqual(view({ state: "preipo", issuer: "xstocks" }), []);
});

test("the search: the ticker first, then a word of the company, then anywhere; accents and case do not matter", () => {
  const search = (query) => symbols(shelfRows(STOCKS, { ...DEFAULT_VIEW, query }));
  assert.deepEqual(search("tsla"), ["TSLAx", "TSLAon"]);
  assert.deepEqual(search("TESLA"), ["TSLAx", "TSLAon"], "by the company too");
  assert.deepEqual(search("nvdax"), ["NVDAx"]);
  assert.deepEqual(search("x"), ["NVDAx", "TSLAx", "AAPLx", "SPACEX", "HLTx"], "equally close: by the day's volume");
  assert.deepEqual(search("space"), ["SPACEX"]);
  assert.deepEqual(search("zzz"), []);
  assert.deepEqual(search("  "), symbols(shelfRows(STOCKS, DEFAULT_VIEW)), "blank words are no search");
  const ant = STOCKS.find((stock) => stock.symbol === "ANT");
  assert.equal(matchOf(ant, "ant"), 3);
  assert.equal(matchOf(ant, "anthro"), 2);
  assert.equal(matchOf(ant, "thropic"), 1);
  assert.equal(matchOf(ant, "Mint3"), 1, "the mint's own address finds it");
  assert.equal(matchOf(ant, "tesla"), 0);
});

test("the sort: a column from its largest, again from its smallest; a figure not given stands last either way", () => {
  assert.deepEqual(DEFAULT_SORT, { key: "volume", down: true });
  assert.deepEqual(sortBy(DEFAULT_SORT, "price"), { key: "price", down: true });
  assert.deepEqual(sortBy({ key: "price", down: true }, "price"), { key: "price", down: false });
  const by = (sort) => symbols(shelfRows(STOCKS, { ...DEFAULT_VIEW, sort }));
  assert.deepEqual(by({ key: "price", down: true }), ["TSLAon", "TSLAx", "AAPLx", "HLTx", "ANT", "SPACEX", "NVDAx"]);
  assert.deepEqual(by({ key: "change", down: true }).at(-1), "SPACEX", "no move given: last");
  assert.deepEqual(by({ key: "change", down: false }).at(-1), "SPACEX", "and last the other way too");
  assert.deepEqual(by({ key: "change", down: false })[0], "NVDAx", "the largest fall first, from the smallest");
  assert.deepEqual(by({ key: "liquidity", down: true }).slice(-1), ["TSLAon"]);
  const [a, b] = STOCKS;
  assert.ok(compare(a, b, { key: "volume", down: true }) > 0, "NVDAx traded more than TSLAx");
});

test("the issuers' tabs: «All» and every issuer with stocks, counted under the exchange filter", () => {
  assert.deepEqual(ISSUER_TABS, ["all", ...STOCK_ISSUER_IDS]);
  assert.deepEqual(issuerTabs(STOCKS, "all", "all"), [
    { id: "all", count: 7 },
    { id: "xstocks", count: 4 },
    { id: "backpack", count: 1 },
    { id: "ondo", count: 1 },
    { id: "prestocks", count: 1 },
  ]);
  assert.deepEqual(issuerTabs(STOCKS, "open", "all").map((tab) => [tab.id, tab.count]), [["all", 3], ["xstocks", 3], ["backpack", 0], ["ondo", 0], ["prestocks", 0]], "a filter never hides a tab");
  const noOndo = STOCKS.filter((stock) => stock.issuer !== "ondo");
  assert.deepEqual(issuerTabs(noOndo, "all", "all").map((tab) => tab.id), ["all", "xstocks", "backpack", "prestocks"], "an issuer the engine lists nothing of shows no tab");
  assert.deepEqual(issuerTabs(noOndo, "all", "ondo").map((tab) => tab.id), ["all", "xstocks", "backpack", "ondo", "prestocks"], "unless it is the one chosen");
});

test("what the shelf says with nothing to show: reading, failed with «Try again», none on the market, or nothing matches", () => {
  assert.equal(nothingOf("reading", null, []), "reading");
  assert.equal(nothingOf("failed", null, []), "failed");
  assert.equal(nothingOf("ready", [], []), "none");
  assert.equal(nothingOf("ready", STOCKS, []), "noMatch");
  assert.equal(nothingOf("failed", STOCKS, STOCKS), null, "a failed read again keeps the rows it had");
});

test("the page, the menu and the words: /stocks in «Trade», a row is the stock's own page, every word in both languages", () => {
  assert.equal(STOCKS_PATH, "/stocks");
  assert.ok(existsSync(join(REPO, "app/(terminal)/stocks/page.tsx")));
  assert.equal(shelfAt(STOCKS_PATH), "market");
  const trade = MENU.find((group) => group.id === "trade");
  const item = trade.items.find((one) => one.id === "stocks");
  assert.deepEqual([item.ready, item.shelf, item.href], [true, "market", "/stocks"]);
  const screen = read("terminal/stocks/shelf/StocksScreen.tsx");
  assert.match(screen, /coinHref\(stock\.mint, 'live'\)/, "a row opens the stock's own page");
  assert.doesNotMatch(screen, /<Action\b/, "no amber action on a list");
  assert.deepEqual(Object.keys(STOCKS_SHELF.uk).sort(), Object.keys(STOCKS_SHELF.en).sort());
  for (const issuer of STOCK_ISSUER_IDS) assert.equal(typeof STOCKS_SHELF.en[issuer], "string", issuer);
  for (const lang of ["en", "uk"]) for (const said of Object.values(STOCKS_SHELF[lang])) if (typeof said === "string") assert.doesNotMatch(said, /soon|скоро/i, "nothing «coming»");
  assert.equal(stockOf({ ...row({}), issuer: "xstocks" }, NOW).exchange, "open");
});

test("the first frame stands on the rows kept from the last read, within the hour, judged again now", () => {
  const rows = [row({}), row({ mint: "Mint2222222222222222222222222222222222222222", symbol: "NVDAx", name: "NVIDIA" })];
  const kept = keptStocks({ at: NOW - 60_000, rows }, NOW);
  assert.equal(kept?.length, 2);
  assert.equal(kept?.[1].symbol, "NVDAx");
  assert.equal(keptStocks({ at: NOW - STOCKS_KEPT_MS - 1, rows }, NOW), null, "older than the hour: the read is waited for");
  assert.equal(keptStocks({ at: NOW + 60_000, rows }, NOW), null, "a clock from the future is not trusted");
  assert.equal(keptStocks({ at: NOW, rows: [] }, NOW), null, "nothing kept is no first frame");
  assert.equal(keptStocks(null, NOW), null);
  assert.equal(keptStocks({ rows }, NOW), null, "no time, no trust");
});

test("a company's logo comes through Ryntra's proxy from the token's own picture, the letter only when none loads", () => {
  const screen = read("terminal/stocks/shelf/StocksScreen.tsx");
  assert.match(screen, /logoChain\(stock\.mint, stock\.icon, logoOf\(/);
  assert.doesNotMatch(screen, /icon=\{stock\.icon\}/, "a picture from another site is refused by the page's own rules");
});

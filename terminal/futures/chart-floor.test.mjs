// Run from repo root: node --test terminal/futures/chart-floor.test.mjs
//
// The prediction markets on the futures chart: the floor's line while the ticket counts it and once its perp is open,
// the position's floor only while the wallet holds its bet, and the day's odds on Ryntra's markets' lines — never a
// stranger's look-alike — and nothing of it once a market has ended.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CHART_FLOOR } from "./chart-floor-words.ts";
import { chanceText, chartLevels, endsOf, floorLines, heldFloor, keepOdds, levelOf, levelPrice, levelsKey, oddsLevels, payingSide, readOdds, LEVEL_ID, ODDS_KEY } from "./chart-floor.ts";
import { perpPrice } from "./figures.ts";

const NOW = Date.UTC(2026, 11, 7, 12, 0);
const AT_20 = Date.UTC(2026, 11, 7, 20, 0);
const AT_19 = Date.UTC(2026, 11, 7, 19, 0);
const TOMORROW_20 = Date.UTC(2026, 11, 8, 20, 0);
const BASIS = { kind: "last", measure: "price", in: "USD", adjustment: "none", outcome: null };
const addr = (n) => `${String.fromCharCode(65 + n)}${"1".repeat(43)}`;
// The ticket's formats: the price at the market's tick, the end as a clock in the person's time (a stand-in clock here).
const FORMAT = (lang) => ({ price: (value) => perpPrice(value, 0.01, lang), at: () => "22:00" });

function row({ n, title, yes = 0.6, endMs = AT_20, status = "open", provider = "pm-amm", ryntra = true }) {
  return {
    provider,
    label: provider,
    summary: {
      id: addr(n),
      title,
      status,
      endDate: new Date(endMs).toISOString(),
      leading: [
        { id: `${addr(n)}:yes`, label: "Yes", probability: yes, venueMarketId: addr(n) },
        { id: `${addr(n)}:no`, label: "No", probability: 1 - yes, venueMarketId: addr(n) },
      ],
      pool: { ryntra },
    },
  };
}

const mark = (over = {}) => ({ at: NOW - 3_600_000, symbol: "SOL", side: "long", line: 60, event: addr(1), market: addr(1), ...over });
// The wallet's holding of a market's side, as the shelf's positions read gives it.
const holding = (over = {}) => ({
  provider: "pm-amm",
  id: `${addr(1)}:no`,
  event: addr(1),
  market: addr(1),
  title: "SOL above $60 at 20:00 UTC on 7 Dec 2026?",
  question: null,
  image: null,
  side: "no",
  contractsMicro: "5000000",
  costMicroUsd: null,
  valueMicroUsd: null,
  pnlMicroUsd: null,
  payoutMicroUsd: "5000000",
  state: "open",
  endsAt: null,
  ...over,
});

test("a chance in both languages", () => {
  assert.equal(chanceText(0.62, "en"), "62%");
  assert.equal(chanceText(0.62, "uk"), "62 %");
  assert.equal(chanceText(0.001, "en"), "<1%");
  assert.equal(chanceText(0.999, "en"), ">99%");
});

test("the ticket's floor is a dashed line on its market's line, on its own coin, until the market ends", () => {
  const plan = { symbol: "SOL", line: 62, endMs: AT_20, event: addr(1), market: addr(1) };
  const base = { symbol: "SOL-PERP", plan, positions: [], marks: [], holdings: [], ends: new Map(), nowMs: NOW };
  assert.deepEqual(floorLines(base), [{ state: "plan", price: 62, endMs: AT_20, event: addr(1), market: addr(1) }]);
  assert.deepEqual(floorLines({ ...base, plan: null }), []);
  assert.deepEqual(floorLines({ ...base, symbol: "BTC" }), [], "another coin's chart");
  assert.deepEqual(floorLines({ ...base, nowMs: AT_20 }), [], "the market has ended");
});

test("the side a floor's bet pays on: past the line on the position's losing side", () => {
  assert.equal(payingSide("SOL above $60 at 20:00 UTC on 7 Dec 2026?", "long"), "no");
  assert.equal(payingSide("SOL above $60 at 20:00 UTC on 7 Dec 2026?", "short"), "yes");
  assert.equal(payingSide("SOL below $60 at 20:00 UTC on 7 Dec 2026?", "long"), "yes");
  assert.equal(payingSide("SOL below $60 at 20:00 UTC on 7 Dec 2026?", "short"), "no");
  assert.equal(payingSide("Will SOL touch $65 before 20:00 UTC?", "long"), null, "a line touched on the way is no floor");
  assert.equal(payingSide(null, "long"), null);
});

test("a floor is held only with both the device's note and the wallet's holding of the paying side", () => {
  const ends = new Map([[addr(1), AT_20]]);
  assert.equal(heldFloor("SOL", "long", [mark()], [], ends, NOW), null, "a note without the holding: sold, or never bought");
  assert.equal(heldFloor("SOL", "long", [], [holding()], ends, NOW), null, "a holding without a note");
  assert.deepEqual(heldFloor("SOL", "long", [mark()], [holding()], ends, NOW), { ...mark(), endMs: AT_20, live: true }, "both");
  assert.equal(heldFloor("SOL", "long", [mark()], null, ends, NOW), null, "holdings not known — the read failed or is stale");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ side: "yes", id: `${addr(1)}:yes` })], ends, NOW), null, "the other side is no floor");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ contractsMicro: "0" })], ends, NOW), null, "nothing left of the side");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ market: addr(2) })], ends, NOW), null, "another market's holding");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ provider: "jupiter" })], ends, NOW), null);
  assert.equal(heldFloor("SOL", "short", [mark()], [holding()], ends, NOW), null, "the note is for the long");
  assert.equal(heldFloor("ETH", "long", [mark()], [holding()], ends, NOW), null);
});

test("after the end the way to the bet stays while the side is held; the line does not", () => {
  const ends = new Map([[addr(1), AT_20]]);
  const after = AT_20 + 60_000;
  const closed = heldFloor("SOL", "long", [mark()], [holding({ state: "closed" })], ends, after);
  assert.deepEqual(closed, { ...mark(), endMs: AT_20, live: false }, "ended, waiting for its result");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ state: "claimable" })], ends, after)?.live, false, "won, not collected yet");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ state: "lost" })], ends, after), null, "nothing to come");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding({ state: "claimed" })], ends, after), null, "collected");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding()], new Map(), NOW)?.endMs, null, "the shelf no longer lists its end: the link stands without a clock");
  assert.equal(heldFloor("SOL", "long", [mark()], [holding()], new Map(), NOW)?.live, false);
  // On the chart: a solid line only while the floor is live.
  const base = { symbol: "SOL", plan: null, positions: [{ symbol: "SOL", side: "long" }], marks: [mark()], holdings: [holding()], ends, nowMs: NOW };
  assert.deepEqual(floorLines(base), [{ state: "open", price: 60, endMs: AT_20, event: addr(1), market: addr(1) }]);
  assert.deepEqual(floorLines({ ...base, nowMs: after, holdings: [holding({ state: "closed" })] }), [], "past the end: no line, though the side is held");
  assert.deepEqual(floorLines({ ...base, holdings: [] }), [], "a note alone draws nothing");
  assert.deepEqual(floorLines({ ...base, holdings: null }), [], "holdings not known draw nothing");
  assert.deepEqual(floorLines({ ...base, positions: [] }), [], "no position open");
  assert.deepEqual(floorLines({ ...base, positions: [{ symbol: "SOL", side: "short" }] }), [], "a position on the other side");
});

test("the newest held note of the coin and side wins; the ticket's floor on the same market adds no second line", () => {
  const ends = new Map([
    [addr(1), AT_20],
    [addr(2), TOMORROW_20],
  ]);
  const older = mark({ at: NOW - 7_200_000 });
  const newer = mark({ at: NOW - 600_000, line: 58, event: addr(2), market: addr(2) });
  const both = [holding(), holding({ id: `${addr(2)}:no`, event: addr(2), market: addr(2), title: "SOL above $58 at 20:00 UTC on 8 Dec 2026?" })];
  assert.equal(heldFloor("SOL-PERP", "long", [older, newer], both, ends, NOW)?.line, 58);
  assert.equal(heldFloor("SOL-PERP", "long", [older, newer], both.slice(0, 1), ends, NOW)?.line, 60, "the newer bet sold: the older floor stands");
  const base = { symbol: "SOL", plan: null, positions: [{ symbol: "SOL", side: "long" }], marks: [older], holdings: both, ends, nowMs: NOW };
  assert.equal(floorLines({ ...base, plan: { symbol: "SOL", line: 60, endMs: AT_20, event: addr(1), market: addr(1) } }).length, 1);
  const other = { symbol: "SOL", line: 58, endMs: AT_20, event: addr(3), market: addr(3) };
  assert.deepEqual(floorLines({ ...base, plan: other }).map((one) => one.state), ["open", "plan"]);
});

test("the day's odds: Ryntra's markets on the coin of the soonest end, at most five nearest the mark, highest first", () => {
  const rows = [
    ...[50, 55, 58, 60, 62, 64, 66, 70].map((k, i) => row({ n: i, title: `SOL above $${k} at 20:00 UTC on 7 Dec 2026?`, yes: 1 - k / 100 })),
    row({ n: 10, title: "SOL above $61 at 20:00 UTC on 8 Dec 2026?", endMs: TOMORROW_20 }),
    row({ n: 11, title: "BTC above $98,000 at 20:00 UTC on 7 Dec 2026?" }),
    row({ n: 12, title: "Will SOL touch $65 before 20:00 UTC?" }),
    row({ n: 13, title: "SOL above $59 at 20:00 UTC on 7 Dec 2026?", status: "closed" }),
    row({ n: 14, title: "SOL above $57 at 20:00 UTC on 7 Dec 2026?", provider: "jupiter" }),
  ];
  const levels = oddsLevels(rows, "SOL-PERP", 61, NOW);
  assert.deepEqual(levels.map((one) => one.price), [66, 64, 62, 60, 58]);
  assert.ok(levels.every((one) => one.endMs === AT_20 && one.kind === "above"), "only the soonest end");
  assert.equal(levels.find((one) => one.price === 62)?.chance, 1 - 62 / 100);
  assert.deepEqual(oddsLevels(rows, "JUP", 1, NOW), [], "no markets on the coin");
  assert.deepEqual(oddsLevels(rows, "SOL", 61, AT_20).map((one) => one.price), [61], "the day's markets ended, the next day's are the soonest");
  assert.deepEqual(oddsLevels(null, "SOL", 61, NOW), []);
  // The shelf still lists a market as open a moment past its end: the chart no longer shows it.
  assert.deepEqual(oddsLevels(rows, "SOL", 60, AT_20 + 1).map((one) => one.price), [61]);
});

test("a stranger's market never reaches the odds: alone, earlier, or on the same minute", () => {
  const ladder = [58, 60, 62].map((k, i) => row({ n: i, title: `SOL above $${k} at 20:00 UTC on 7 Dec 2026?`, yes: 1 - k / 100 }));
  const stranger = (over) => row({ n: 20, title: "SOL above $61 at 19:00 UTC on 7 Dec 2026?", endMs: AT_19, yes: 0.99, ryntra: false, ...over });
  assert.deepEqual(oddsLevels([stranger({})], "SOL", 60, NOW), [], "alone: no levels");
  const withEarlier = oddsLevels([...ladder, stranger({})], "SOL", 60, NOW);
  assert.deepEqual(withEarlier, oddsLevels(ladder, "SOL", 60, NOW), "an earlier look-alike leaves the ladder untouched");
  assert.ok(withEarlier.every((one) => one.market !== addr(20)));
  const sameMinute = [...ladder, ...[59, 61, 63, 64].map((k, i) => row({ n: 21 + i, title: `SOL above $${k} at 20:00 UTC on 7 Dec 2026?`, ryntra: false }))];
  assert.deepEqual(oddsLevels(sameMinute, "SOL", 60, NOW).map((one) => one.price), [62, 60, 58], "the same minute's look-alikes push no line out");
  const sameLine = [row({ n: 30, title: "SOL above $60 at 20:00 UTC on 7 Dec 2026?", yes: 0.01, ryntra: false }), ...ladder];
  assert.equal(oddsLevels(sameLine, "SOL", 60, NOW).find((one) => one.price === 60)?.market, addr(1), "a stranger's market on the terminal's own line");
  const noPool = { ...ladder[0], summary: { ...ladder[0].summary, pool: null } };
  assert.deepEqual(oddsLevels([noPool], "SOL", 60, NOW), [], "no creator record, no odds");
});

test("a «below» market keeps its own question and its mirrored sign", () => {
  const below = oddsLevels([row({ n: 1, title: "SOL below $60 at 20:00 UTC on 7 Dec 2026?", yes: 0.3 })], "SOL", 61, NOW);
  assert.equal(below.length, 1);
  assert.equal(below[0].kind, "below");
  assert.equal(below[0].chance, 0.3);
  const en = chartLevels([], below, BASIS, CHART_FLOOR.en, FORMAT("en"), "en");
  assert.deepEqual(en.map((one) => one.say), ["30% < $60.00 · 22:00"]);
});

test("the chart's levels: the floor said «at», strict «>» for the odds, the ticket's formats, one line per height", () => {
  const floors = [{ state: "plan", price: 72, endMs: AT_20, event: addr(1), market: addr(1) }];
  const odds = [
    { price: 74, kind: "above", chance: 0.35, endMs: AT_20, provider: "pm-amm", event: addr(2), market: addr(2) },
    { price: 72, kind: "above", chance: 0.62, endMs: AT_20, provider: "pm-amm", event: addr(1), market: addr(1) },
  ];
  const en = chartLevels(floors, odds, BASIS, CHART_FLOOR.en, FORMAT("en"), "en");
  assert.deepEqual(en.map((one) => one.say), ["Floor $72.00 at 22:00", "35% > $74.00 · 22:00"]);
  assert.deepEqual(en.map((one) => one.tone), ["floor-plan", "odds"]);
  assert.ok(en.every((one) => one.kind === "level" && one.basis === BASIS && one.label === one.say));
  assert.ok(en.every((one) => !/until|≥|at or above/.test(one.say)), "no promise up to a time, no «at or above»");
  const uk = chartLevels([{ ...floors[0], state: "open" }], odds.slice(0, 1), BASIS, CHART_FLOOR.uk, FORMAT("uk"), "uk");
  assert.deepEqual(uk.map((one) => one.say), ["Підлога $72,00 о 22:00", "35 % > $74,00 · 22:00"]);
  assert.ok(uk.every((one) => !/ до /.test(one.say)));
  assert.equal(uk[0].tone, "floor-open");
  assert.deepEqual(levelOf(uk[0].id), { kind: "floor-open", market: addr(1) });
  assert.deepEqual(levelOf(LEVEL_ID.odds(addr(2))), { kind: "odds", market: addr(2) });
  assert.equal(levelOf("ticket-entry"), null);
  assert.equal(levelPrice(62.1 + 0.2), "62.3");
  assert.deepEqual(chartLevels([], [], BASIS, CHART_FLOOR.en, FORMAT("en"), "en"), [], "no markets — the chart as it was");
  // Another market's odds at a floor's own price give way: two labels never share one height.
  const samePrice = [{ price: 72, kind: "above", chance: 0.5, endMs: AT_20, provider: "pm-amm", event: addr(5), market: addr(5) }];
  assert.deepEqual(chartLevels(floors, samePrice, BASIS, CHART_FLOOR.en, FORMAT("en"), "en").map((one) => one.tone), ["floor-plan"]);
});

test("the position's floor under the chart says the same «at»", () => {
  assert.equal(CHART_FLOOR.en.held("$72.00", "22:00"), "Floor $72.00 at 22:00");
  assert.equal(CHART_FLOOR.uk.held("$72,00", "22:00"), "Підлога $72,00 о 22:00");
  assert.equal(CHART_FLOOR.en.heldPlain("$72.00"), "Floor $72.00");
  for (const lang of ["en", "uk"]) assert.doesNotMatch(CHART_FLOOR[lang].heldLabel("x"), /until|\bдо\b/);
});

test("an unchanged ladder has an unchanged key; a moved chance or a new line changes it", () => {
  const odds = [{ price: 74, kind: "above", chance: 0.35, endMs: AT_20, provider: "pm-amm", event: addr(2), market: addr(2) }];
  const one = chartLevels([], odds, BASIS, CHART_FLOOR.en, FORMAT("en"), "en");
  const again = chartLevels([], odds.map((level) => ({ ...level })), BASIS, CHART_FLOOR.en, FORMAT("en"), "en");
  assert.notEqual(one, again);
  assert.equal(levelsKey(one), levelsKey(again));
  assert.notEqual(levelsKey(one), levelsKey(chartLevels([], [{ ...odds[0], chance: 0.4 }], BASIS, CHART_FLOOR.en, FORMAT("en"), "en")));
  assert.notEqual(levelsKey(one), levelsKey(chartLevels([], [...odds, { ...odds[0], price: 76, market: addr(3), event: addr(3) }], BASIS, CHART_FLOOR.en, FORMAT("en"), "en")));
  assert.equal(levelsKey([]), "");
});

test("the end of each listed pm-AMM market, by its event", () => {
  const ends = endsOf([row({ n: 1, title: "SOL above $60 at 20:00 UTC on 7 Dec 2026?" }), row({ n: 2, title: "x", provider: "jupiter" })]);
  assert.deepEqual([...ends], [[addr(1), AT_20]]);
  assert.equal(endsOf(null).size, 0);
});

test("the «Odds» switch is on until the person turns it off, and kept on this device", () => {
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  assert.equal(readOdds(storage), true);
  keepOdds(storage, false);
  assert.equal(kept.get(ODDS_KEY), "off");
  assert.equal(readOdds(storage), false);
  keepOdds(storage, true);
  assert.equal(readOdds(storage), true);
  assert.equal(readOdds(null), true);
  const closed = { getItem: () => { throw new Error("closed"); }, setItem: () => { throw new Error("closed"); } };
  assert.equal(readOdds(closed), true);
  assert.doesNotThrow(() => keepOdds(closed, false));
});

test("the floor's dashed line stays through the Review: the plan under the signature stands in when the ticket's form is gone", () => {
  const hook = readFileSync(new URL("./useChartFloor.ts", import.meta.url), "utf8");
  assert.match(hook, /useFloor\(\(st\) => st\.plan \?\? st\.armed\?\.plan \?\? null\)/);
  // The line is the plan's own while the switch is on — the same rule on the ticket and in the Review.
  assert.match(hook, /on && plan \? \{ symbol: plan\.symbol, line: plan\.pick\.line, endMs: plan\.pick\.endMs, event: plan\.pick\.event, market: plan\.pick\.market \} : null/);
});

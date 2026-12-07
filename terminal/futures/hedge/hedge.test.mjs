import assert from "node:assert/strict";
import test from "node:test";

import { betWins, edgeOf, exitOf, hedgeHref, hedgeSide, hedgeSize, lossOf, lossSide, markAsked, perpAsked, perpAt, perpLeg, perpParams, pickHedge, scenariosOf, stakeText, yesOnRise } from "./model.ts";
import { HEDGE } from "./words.ts";

test("the loss a position can take: its size times the move from entry to its stop or liquidation", () => {
  assert.equal(lossOf("long", 1_000, 100, 95), 50);
  assert.equal(lossOf("short", 1_000, 100, 110), 100);
  assert.equal(lossOf("long", 1_000, 100, 105), null, "a long's exit above its entry is no loss");
  assert.equal(lossOf("short", 1_000, 100, 90), null, "a short's exit below its entry is no loss");
  for (const args of [[null, 100, 95], [1_000, null, 95], [1_000, 100, null], [0, 100, 95]]) assert.equal(lossOf("long", ...args), null);
});

test("which side of a price question wins when the position loses", () => {
  const above = { asset: "SOL", kind: "above", threshold: { usd: 160 }, touch: false };
  const below = { asset: "SOL", kind: "below", threshold: { usd: 120 }, touch: false };
  const reachUp = { asset: "SOL", kind: "reach", threshold: { usd: 170 }, touch: true };
  const reachDown = { asset: "SOL", kind: "reach", threshold: { usd: 110 }, touch: true };
  const moveUp = { asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true };
  assert.equal(yesOnRise(above, 140), true);
  assert.equal(yesOnRise(below, 140), false);
  assert.equal(yesOnRise(reachUp, 140), true);
  assert.equal(yesOnRise(reachDown, 140), false);
  // A long loses on a fall: the side that wins on a fall.
  assert.equal(hedgeSide(above, "long", 140), "no");
  assert.equal(hedgeSide(below, "long", 140), "yes");
  assert.equal(hedgeSide(reachDown, "long", 140), "yes");
  assert.equal(hedgeSide(moveUp, "long", 140), "no");
  // A short loses on a rise.
  assert.equal(hedgeSide(above, "short", 140), "yes");
  assert.equal(hedgeSide(below, "short", 140), "no");
  // The line on the losing side: below the mark for a long, above it for a short.
  assert.equal(lossSide(below, "long", 140), true);
  assert.equal(lossSide(above, "long", 140), false);
  assert.equal(lossSide(above, "short", 140), true);
  assert.equal(lossSide({ ...moveUp, threshold: { move: -0.05 } }, "long", 140), true);
  assert.equal(lossSide(moveUp, "long", 140), false);
});

const row = (id, title, extra = {}) => ({
  provider: "pm-amm",
  label: "pm-AMM",
  summary: { id, title, subtitle: null, image: null, status: "open", venue: "pm-amm", venues: ["pm-amm"], volume: null, endDate: "2099-01-01T00:00:00Z", categories: [], marketCount: 1, aggKey: null, structureType: null, arbReturn: null, leading: [{ id: "y", label: "Yes", probability: 0.4, venueMarketId: `${id}-market` }], ...extra },
});

test("the cover's market: an open one on the coin, its end ahead — a line on the losing side, Ryntra's, then the soonest", () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  const rows = [
    row("btc", "BTC above $100k by Friday"),
    row("rain", "Will it rain in Kyiv?"),
    row("late", "SOL above $160 by March", { endDate: "2027-03-01T00:00:00Z" }),
    row("soon", "SOL below $120 by Friday", { endDate: "2026-12-05T16:00:00Z" }),
    row("gone", "SOL above $150 yesterday", { endDate: "2026-12-02T00:00:00Z" }),
    row("shut", "SOL above $150 today", { status: "closed" }),
  ];
  const pick = pickHedge(rows, "SOL", "long", 140, now);
  assert.equal(pick.event, "soon");
  assert.equal(pick.market, "soon-market");
  assert.equal(pick.side, "yes", "a long is covered by «SOL below» winning");
  const far = pickHedge([...rows, row("far", "SOL above $150 by March", { endDate: "2027-03-02T00:00:00Z", pool: { ryntra: true } })], "sol", "long", 140, now);
  assert.equal(far.event, "soon", "a line on the losing side before Ryntra's own above the mark");
  const ours = pickHedge([...rows, row("ours", "SOL above $130 by March", { endDate: "2027-03-02T00:00:00Z", pool: { ryntra: true } })], "sol", "long", 140, now);
  assert.equal(ours.event, "ours", "among the lines on the losing side, Ryntra's own first");
  assert.equal(ours.side, "no", "«above $130» covers a long with «No»");
  assert.equal(pickHedge(rows, "SOL", "short", 140, now).event, "late", "a short is covered above the mark");
  assert.equal(pickHedge(rows, "ETH", "long", 3_000, now), null);
});

test("the way to the market carries the side, the stake and the loss to its ticket", () => {
  assert.equal(hedgeHref({ provider: "pm-amm", event: "ev 1", market: "Mkt", side: "no" }, "4.21", 30), "/predictions/pm-amm/ev%201?market=Mkt&side=no&amount=4.21&cover=30.00");
  assert.equal(stakeText(4_201_000n, 6), "4.21");
  assert.equal(stakeText(4_201_001n, 6), "4.21");
  assert.equal(stakeText(4_210_001n, 6), "4.22", "a stake is rounded up, never short of the cover");
  assert.equal(hedgeSize("1,250.50"), 1250.5);
  assert.equal(hedgeSize(""), null);
  assert.equal(hedgeSize("0"), null);
});

test("the cover's words: both languages, the same keys, and no promise", () => {
  assert.deepEqual(Object.keys(HEDGE.uk), Object.keys(HEDGE.en));
  assert.match(HEDGE.en.text1("Q"), /only if/);
  assert.match(HEDGE.uk.text1("Q"), /лише якщо/);
});

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label ?? ""} ${actual} ≠ ${expected}`);
const rowsOf = (list) => list.map((one) => [one.kind, one.price, one.edge, one.closed]);

test("where a position closes against itself: its stop, or the liquidation that comes first", () => {
  assert.deepEqual(exitOf("long", 95, 80), { price: 95, kind: "stop" });
  assert.deepEqual(exitOf("long", 95, 97), { price: 97, kind: "liquidation" }, "a long's liquidation above its stop comes first");
  assert.deepEqual(exitOf("short", 106, 104), { price: 104, kind: "liquidation" }, "a short's liquidation below its stop comes first");
  assert.deepEqual(exitOf("short", 106, 120), { price: 106, kind: "stop" });
  assert.deepEqual(exitOf("long", null, 80), { price: 80, kind: "liquidation" });
  assert.equal(exitOf("long", null, null), null);
  assert.equal(exitOf("long", 0, Number.NaN), null);
});

test("a position for the two legs: a size, an entry, an exit on its losing side and the fee rate", () => {
  const base = { position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10 };
  assert.deepEqual(perpLeg(base), { position: "long", sizeUsd: 1_000, entry: 100, exit: 95, exitKind: "stop", target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10, closeBps: 0 });
  assert.equal(perpLeg({ ...base, exitRate: null }), null, "without the market's fee rates there is no count");
  assert.equal(perpLeg({ ...base, entryRate: -0.0001, builderBps: 0 }).entryRate, -0.0001, "a maker's rebate is a rate too");
  assert.equal(perpLeg({ ...base, stop: 105, liquidation: null }), null, "a long's exit above its entry is no exit");
  assert.equal(perpLeg({ ...base, sizeUsd: 0 }), null);
  assert.equal(perpLeg({ ...base, position: null }), null);
  assert.equal(perpLeg({ ...base, target: 90 }).target, null, "a long's target below its entry is no target");
  assert.equal(perpLeg({ ...base, position: "short", stop: 106, liquidation: 120, target: 110 }).target, null, "a short's target above its entry is no target");
  assert.equal(perpLeg({ ...base, builderBps: null }).builderBps, 0, "no wallet, no Ryntra fee counted");
  assert.equal(perpLeg({ ...base, closeBps: 10 }).closeBps, 10);
  assert.equal(perpLeg({ ...base, closeBps: 5_000 }).closeBps, 0, "a fee no market has is not counted");
});

test("the position at the market's end: fees in and out, closed at its stop, liquidation or target on the way", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10 });
  // 10 coins; in: 1,000 × (0.05 % + 0.10 %) = 1.50; out: 0.05 % of what they are worth at the exit.
  near(perpAt(long, 100).usd, -2, "flat: only the fees");
  assert.equal(perpAt(long, 100).closed, null);
  near(perpAt(long, 110).usd, 100 - 1.5 - 0.55, "at the target");
  assert.deepEqual(perpAt(long, 130), perpAt(long, 110), "past the target it was closed at the target");
  assert.equal(perpAt(long, 130).closed, "target");
  near(perpAt(long, 95).usd, -50 - 1.5 - 0.475, "at the stop");
  assert.deepEqual(perpAt(long, 70), perpAt(long, 95), "past the stop it was closed at the stop, not at the end's price");
  assert.equal(perpAt(long, 70).closed, "stop");
  near(perpAt(long, 103).usd, 30 - 1.5 - 0.515, "between, counted closed at the end's price");
  const resting = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: null, entryRate: 0.0001, exitRate: 0.0005, builderBps: 0 });
  near(perpAt(resting, 100).usd, -0.1 - 0.5, "a resting entry pays the maker's rate, no Ryntra fee; the way out, the taker's");
  const closing = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10, closeBps: 10 });
  near(perpAt(closing, 103).usd, 30 - 1.5 - 0.515 - 1.03, "open at the end: closed through Ryntra, its fee on the way out too");
  near(perpAt(closing, 110).usd, perpAt(long, 110).usd, "the target's leg pays Ryntra nothing");
  near(perpAt(closing, 95).usd, perpAt(long, 95).usd, "nor the stop's");
});

const below97 = { asset: "SOL", kind: "below", threshold: { usd: 97 }, touch: false };
const above103 = { asset: "SOL", kind: "above", threshold: { usd: 103 }, touch: false };

test("whether a bet wins at the end's price, and the side of the line it wins on", () => {
  assert.equal(betWins(below97, "yes", 96, 100), true);
  assert.equal(betWins(below97, "yes", 97, 100), false, "below is strictly below");
  assert.equal(betWins(below97, "no", 97, 100), true);
  assert.equal(edgeOf(below97, "yes", 100), "<");
  assert.equal(edgeOf(below97, "no", 100), "≥");
  assert.equal(edgeOf(above103, "yes", 100), ">");
  assert.equal(edgeOf(above103, "no", 100), "≤");
  const reachDown = { asset: "SOL", kind: "reach", threshold: { usd: 90 }, touch: true };
  assert.equal(betWins(reachDown, "yes", 90, 100), true, "reaching is touching");
  assert.equal(betWins(reachDown, "yes", 95, 100), false);
  assert.equal(edgeOf(reachDown, "yes", 100), "≤");
  const touchUp = { asset: "SOL", kind: "above", threshold: { usd: 110 }, touch: true };
  assert.equal(betWins(touchUp, "yes", 105, 100), false);
  assert.equal(betWins(touchUp, "yes", 111, 100), true);
  assert.equal(edgeOf(touchUp, "yes", 115), null, "a line touched already decides nothing from here");
  const move = { asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true };
  assert.equal(betWins(move, "yes", 120, 100), null, "a move from the opening has no line here");
  assert.equal(edgeOf(move, "yes", 100), null);
});

test("a long covered by «Yes» on «below»: target, entry, the line and the stop, highest first", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10 });
  const rows = scenariosOf(long, { question: below97, side: "yes", mark: 100, stake: 20, wins: 50, approx: false });
  assert.deepEqual(rowsOf(rows), [["target", 110, null, "target"], ["entry", 100, null, null], ["line", 97, "<", null], ["stop", 95, null, "stop"]]);
  const [target, entry, line, stop] = rows;
  near(target.perp, 97.95); assert.equal(target.bet, -20); near(target.total, 77.95);
  near(entry.perp, -2); assert.equal(entry.bet, -20); near(entry.total, -22);
  near(line.perp, -30 - 1.5 - 0.485); assert.equal(line.bet, 30, "just under the line the bet pays 50 for 20"); near(line.total, -1.985);
  near(stop.perp, -51.975); assert.equal(stop.bet, 30); near(stop.total, -21.975);
});

test("the same long covered the other way — «No» on «below» — wins above the line and loses below it", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: 110, entryRate: 0.0005, exitRate: 0.0005, builderBps: 10 });
  const rows = scenariosOf(long, { question: below97, side: "no", mark: 100, stake: 20, wins: 40, approx: true });
  assert.deepEqual(rows.map((one) => [one.kind, one.edge, one.bet]), [["target", null, 20], ["entry", null, 20], ["line", "≥", 20], ["stop", null, -20]]);
});

test("a short liquidated before the market ends: its loss stops at the liquidation, the bet still pays", () => {
  const short = perpLeg({ position: "short", sizeUsd: 500, entry: 100, stop: 106, liquidation: 104, target: 90, entryRate: 0.0004, exitRate: 0.0004, builderBps: null });
  assert.equal(short.exitKind, "liquidation");
  const bet = { question: above103, side: "yes", mark: 100, stake: 10, wins: 30, approx: false };
  const rows = scenariosOf(short, bet);
  assert.deepEqual(rowsOf(rows), [["liquidation", 104, null, "liquidation"], ["line", 103, ">", null], ["entry", 100, null, null], ["target", 90, null, "target"]]);
  const [liq, line, entry, target] = rows;
  near(liq.perp, -20 - 0.2 - 0.208); assert.equal(liq.bet, 20); near(liq.total, -0.408);
  near(line.perp, -15 - 0.2 - 0.206); near(line.total, 4.594);
  near(entry.total, -10.4);
  near(target.perp, 50 - 0.2 - 0.18); assert.equal(target.bet, -10); near(target.total, 39.62);
  // The price runs on to 120 by the end: the position was gone at 104 — the end's price changes nothing for it.
  assert.deepEqual(perpAt(short, 120), perpAt(short, 104));
});

test("a short covered by «No» on «above»: the bet wins on the fall the short already wins on", () => {
  const short = perpLeg({ position: "short", sizeUsd: 500, entry: 100, stop: 106, liquidation: 120, target: null, entryRate: 0.0004, exitRate: 0.0004, builderBps: 0 });
  const rows = scenariosOf(short, { question: above103, side: "no", mark: 100, stake: 10, wins: 25, approx: false });
  assert.deepEqual(rows.map((one) => [one.kind, one.edge, one.bet]), [["stop", null, -10], ["line", "≤", 15], ["entry", null, 15]]);
});

test("a zero stake keeps every row, the bet at zero; no bet — the position alone, no line", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: null, entryRate: 0.0005, exitRate: 0.0005, builderBps: 0 });
  const zero = scenariosOf(long, { question: below97, side: "yes", mark: 100, stake: 0, wins: 0, approx: false });
  assert.deepEqual(zero.map((one) => one.kind), ["entry", "line", "stop"]);
  for (const one of zero) {
    assert.ok(Object.is(one.bet, 0), "a plain zero, not a minus zero");
    near(one.total, one.perp);
  }
  const none = scenariosOf(long, null);
  assert.deepEqual(none.map((one) => [one.kind, one.bet]), [["entry", null], ["stop", null]]);
  for (const one of none) assert.equal(one.total, one.perp);
  const moved = scenariosOf(long, { question: { asset: "SOL", kind: "below", threshold: { move: -0.05 }, touch: false }, side: "yes", mark: 100, stake: 10, wins: 20, approx: false });
  assert.deepEqual(moved.map((one) => one.bet), [null, null], "a bet whose line is not known here is not counted at all");
});

test("a line at the stop with the same figures gets no row of its own", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_000, entry: 100, stop: 95, liquidation: 80, target: null, entryRate: 0.0005, exitRate: 0.0005, builderBps: 0 });
  const atStop = { asset: "SOL", kind: "reach", threshold: { usd: 95 }, touch: true };
  const rows = scenariosOf(long, { question: atStop, side: "yes", mark: 100, stake: 10, wins: 30, approx: false });
  assert.deepEqual(rows.map((one) => one.kind), ["entry", "stop"]);
});

test("the position rides to the market's page and back whole", () => {
  const long = perpLeg({ position: "long", sizeUsd: 1_234.567, entry: 142.25, stop: null, liquidation: 120.5, target: 160, entryRate: 0.0004, exitRate: 0.0004, builderBps: 10 });
  const params = new URLSearchParams(perpParams(long));
  assert.equal(params.get("size"), "1234.57");
  assert.equal(params.get("by"), "liq");
  assert.deepEqual(perpAsked(params), { ...long, sizeUsd: 1234.57 });
  const href = hedgeHref({ provider: "pm-amm", event: "ev", market: "Mkt", side: "yes" }, "4.21", 30, long);
  assert.match(href, /^\/predictions\/pm-amm\/ev\?market=Mkt&side=yes&amount=4\.21&cover=30\.00&perp=long&size=1234\.57&entry=142\.25&exit=120\.5&by=liq&in=0\.0004&out=0\.0004&tp=160&bps=10$/);
  assert.equal(perpAsked(new URLSearchParams("perp=long&size=100&entry=100&exit=95&by=stop&in=0")), null, "no exit rate, no count");
  assert.equal(perpAsked(new URLSearchParams("perp=sideways&size=100&entry=100&exit=95&in=0&out=0")), null);
  assert.equal(perpAsked(new URLSearchParams("perp=long&size=100&entry=100&exit=105&in=0&out=0")), null, "an exit on the winning side");
  assert.equal(perpAsked(new URLSearchParams("perp=long&size=1e9&entry=100&exit=95&in=0&out=0.5")), null, "a fee rate no market has");
  assert.equal(perpAsked(new URLSearchParams("perp=long&size=100&entry=100&exit=95&in=-0.0001&out=0.0005")).entryRate, -0.0001);
  assert.equal(perpAsked(new URLSearchParams("market=Mkt&side=no")), null, "a page opened without a position");
});

test("the position's prices ride whole, its close fee and the mark too", () => {
  const leg = perpLeg({ position: "short", sizeUsd: 500, entry: 0.0123456789012, stop: 0.0131234567891, liquidation: null, target: 0.0109876543219, entryRate: 0.00035, exitRate: 0.00035, builderBps: 2, closeBps: 2 });
  const params = new URLSearchParams(perpParams(leg));
  assert.equal(params.get("cbps"), "2");
  assert.deepEqual(perpAsked(params), leg, "a small coin's prices keep their digits");
  const href = hedgeHref({ provider: "pm-amm", event: "ev", market: "Mkt", side: "no" }, "", 10, leg, 0.0124);
  const back = new URLSearchParams(href.split("?")[1]);
  assert.equal(markAsked(back), 0.0124);
  assert.equal(markAsked(new URLSearchParams("perp=long")), null, "no mark in the address: the entry stands for it");
  assert.doesNotMatch(hedgeHref({ provider: "pm-amm", event: "ev", market: "Mkt", side: "no" }, "", 10, null, 0.0124), /mark=/, "no position, no mark");
});

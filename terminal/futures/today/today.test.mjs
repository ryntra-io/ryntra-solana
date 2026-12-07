// Run from repo root: node --test terminal/futures/today/today.test.mjs
//
// «Today» on the Futures shelf: a plan becomes a filled ticket (never an order), the day's list holds one to three
// markets for the day, each answer of the brief has its own screen — «better not to trade» a full answer, «not
// everything was read» never a quiet market — and every sentence takes the engine's figures as they are.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { inputFrom } from "../../../lib/futures-brief/assemble.ts";
import { briefFrom } from "../../../lib/futures-brief/brief.ts";
import { FILL_WAIT_MS, NOTE_SHOW_MS, PLAN_FRESH_MS, draftOf, dropFill, fillOf, fillUnits, leaveFill, noteFor, orderOf, planAgeMinutes, planFresh, refuseFill, takeFill, usdField, useTicketFill } from "../prefill.ts";
import { FUTURES_VIEWS, JOURNAL_PATH, SCREENER_PATH, TODAY_PATH, viewAt } from "../views.ts";
import { FUT } from "../words.ts";
import { LABEL_GAP, labelsOf, pictureOf } from "./chart.ts";
import { DAY_MOST, dayOf, readDayList, toggled } from "./day-list.ts";
import { entryLine, placesOf, planLines, planPlaces, priceAt, reasonLine, riskLine, stopLine, targetLine, whyLine } from "./sentences.ts";
import { RISK_START, briefHref, isBrief, readAtOn, riskKept, riskOf, secondsLeft, viewOf } from "./state.ts";
import { TODAY } from "./words.ts";

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`../../../lib/futures-brief/fixtures/${name}.json.gz`, import.meta.url))));
const briefOf = (name, riskUsd = 100) => {
  const raw = load(name);
  return { ...briefFrom(inputFrom(raw, { sizeUsd: 10_000, riskUsd, builderBps: { bps: 2, at: raw.at } })), retryAfterSeconds: null };
};
const LIVE = briefOf("snapshot");
const QUIET = briefOf("quiet");

/** The moment the plans below are read at, and a minute after it. */
const READ = Date.UTC(2026, 11, 2, 9, 0, 0);
const SOON = READ + 60_000;

/** A long as the engine drafts one: zone 140–141, wrong at 138, target 147, $100 at the stop from the zone's high. */
const LONG = { side: "long", entry: { low: 140, high: 141, mid: 140.5 }, riskUsd: 100, suggestedLeverage: 7, stop: 138, target: 147, priceVsZone: { where: "in", price: { value: 140.5, source: "phoenix.stats", at: 1 }, distanceUsd: 0 } };
/** Its mirror: zone 140–141, wrong at 143, target 134, $100 at the stop from the zone's low. */
const SHORT = { side: "short", entry: { low: 140, high: 141, mid: 140.5 }, riskUsd: 100, suggestedLeverage: null, stop: 143, target: 134, priceVsZone: { where: "in", price: { value: 140.5, source: "phoenix.stats", at: 1 }, distanceUsd: 0 } };
const plan = (base, over = {}) => ({ ...base, ...over });

/**
 * What a filled ticket loses at the stop: its dollars become a size at the price the ticket counts the order at — a
 * long's market order at the mark or above, a limit at its own price, a short never under the mark — and the order
 * fills at `fillAt`.
 */
const lossAtStop = (fill, order, countedAt, fillAt) => (Number(order.sizeUsd) / countedAt) * Math.abs(fillAt - fill.stop);

/* ---------------------------------------------------------------------------------------------- the ticket's fill */

test("a plan hands the ticket what it was counted from — its time, its zone, its stop, its risk — and no order", () => {
  const fill = fillOf("sol", LONG, READ);
  assert.deepEqual(fill, { symbol: "SOL", side: "long", readAt: READ, zone: { low: 140, high: 141 }, stop: 138, target: 147, riskUsd: 100, leverage: 7 });
  assert.ok(!("type" in fill) && !("sizeUsd" in fill), "the order is decided when the desk takes it");
  assert.equal(fillOf("JUP", SHORT, READ).leverage, null, "no suggestion — the ticket keeps its own leverage");
  assert.ok(Math.abs(fillUnits(fill) - 100 / 3) < 1e-9, "the size: the risk over the distance from the zone's worst edge to the stop");
  assert.ok(Math.abs(fillUnits(fillOf("JUP", SHORT, READ)) - 100 / 3) < 1e-9);
});

test("the price in the zone: a market order, sized so no fill inside the zone loses more than the risk — long and short", () => {
  const long = fillOf("SOL", LONG, READ);
  const order = orderOf(long, 140.5, SOON);
  assert.deepEqual(order, { kind: "order", type: "market", price: null, sizeUsd: "4683.33" });
  assert.deepEqual(draftOf(long, order, 0.01), { side: "long", type: "market", price: "", leverage: 7, size: { kind: "usd", text: "4683.33" }, tpsl: true, tp: "147.00", sl: "138.00", tpPercent: 100, slPercent: 100 });
  for (const mark of [140, 140.5, 141]) {
    const at = orderOf(long, mark, SOON);
    assert.equal(at.type, "market");
    /* The ticket counts a long's market order at the mark or above it; the worst fill of the zone is its high. */
    assert.ok(lossAtStop(long, at, mark, 141) <= 100 + 1e-6, `long at ${mark}`);
  }
  const short = fillOf("SOL", SHORT, READ);
  for (const mark of [140, 140.5, 141]) {
    const at = orderOf(short, mark, SOON);
    assert.equal(at.type, "market");
    assert.equal(at.sizeUsd, "4666.66", "a short's dollars are written at the zone's low, whatever the mark");
    /* The ticket counts a short at the mark; the mark may fall to the zone's low before the person signs — the worst. */
    assert.ok(lossAtStop(short, at, 140, 140) <= 100 + 1e-6, `short at ${mark}`);
    assert.ok(lossAtStop(short, at, mark, mark) <= 100 + 1e-6);
  }
  const draft = draftOf(short, orderOf(short, 140.5, SOON), 0.1);
  assert.equal(draft.side, "short");
  assert.equal(draft.sl, "143.0");
  assert.ok(!("leverage" in draft));
});

test("the dollars a short was given before — its size at the mark — passed the risk by the zone's width; now they do not", () => {
  const short = fillOf("SOL", SHORT, READ);
  const before = fillUnits(short) * 141;
  assert.ok((before / 140) * 3 > 100.5, "at the zone's high the old dollars bought more than the plan's size once the mark fell to the low");
  const now = Number(orderOf(short, 141, SOON).sizeUsd);
  assert.ok((now / 140) * 3 <= 100 + 1e-6);
});

test("the price past the zone the plan's way: a limit at the zone's edge, never a market order — the size from the risk and that limit", () => {
  /* The reviewer's case: two hours on the mark is 146. Within the plan's life the same mark makes a limit at 141. */
  const long = fillOf("SOL", LONG, READ);
  const order = orderOf(long, 146, SOON);
  assert.deepEqual(order, { kind: "order", type: "limit", price: 141, sizeUsd: "4700" });
  assert.ok(lossAtStop(long, order, 141, 141) <= 100 + 1e-6, "a limit at 141 loses the $100 at 138, not $255");
  const marketAt146 = (4683.33 / 146) * (146 - 138);
  assert.ok(marketAt146 > 250, "what a market order at 146 would have lost");
  assert.equal(draftOf(long, order, 0.01).price, "141.00");
  const short = fillOf("SOL", SHORT, READ);
  const below = orderOf(short, 135, SOON);
  assert.deepEqual(below, { kind: "order", type: "limit", price: 140, sizeUsd: "4666.66" });
  assert.ok(lossAtStop(short, below, 140, 140) <= 100 + 1e-6);
  assert.equal(draftOf(short, below, 0.01).price, "140.00");
});

test("a plan older than its life fills nothing, long or short: the reading is old", () => {
  assert.equal(PLAN_FRESH_MS, 10 * 60_000);
  for (const base of [LONG, SHORT]) {
    const fill = fillOf("SOL", base, READ);
    assert.equal(orderOf(fill, 140.5, READ + PLAN_FRESH_MS).kind, "order", "still the plan's market");
    assert.deepEqual(orderOf(fill, 140.5, READ + PLAN_FRESH_MS + 1), { kind: "old", minutes: 10 });
    assert.deepEqual(orderOf(fill, 146, READ + 2 * 3_600_000), { kind: "old", minutes: 120 }, "two hours later nothing is filled at all");
  }
  assert.equal(planFresh(READ, READ + PLAN_FRESH_MS), true);
  assert.equal(planFresh(READ, READ + PLAN_FRESH_MS + 1), false);
  assert.equal(planAgeMinutes(READ, READ + 12 * 60_000 + 5), 12);
  assert.equal(planAgeMinutes(READ, READ + 5), 1);
});

test("the price gone through the zone toward the stop, or no price at all, fills nothing", () => {
  const long = fillOf("SOL", LONG, READ);
  assert.deepEqual(orderOf(long, 139.5, SOON), { kind: "moved" });
  assert.deepEqual(orderOf(long, 137, SOON), { kind: "moved" }, "past the stop itself");
  assert.deepEqual(orderOf(long, null, SOON), { kind: "moved" });
  const short = fillOf("SOL", SHORT, READ);
  assert.deepEqual(orderOf(short, 141.5, SOON), { kind: "moved" });
  assert.deepEqual(orderOf(short, 144, SOON), { kind: "moved" });
  /* Half a tick of slack: a mark that close to an edge is at it. */
  assert.equal(orderOf(long, 139.996, SOON, 0.005).type, "market");
  assert.equal(orderOf(short, 141.004, SOON, 0.005).type, "market");
});

test("a plan the price had already passed toward the stop, or one with no risk or no zone, hands nothing over", () => {
  assert.equal(fillOf("SOL", plan(LONG, { priceVsZone: { where: "stop_side", price: { value: 139, source: "phoenix.stats", at: 1 }, distanceUsd: 1 } }), READ), null);
  assert.equal(fillOf("SOL", plan(LONG, { riskUsd: 0 }), READ), null);
  assert.equal(fillOf("SOL", plan(LONG, { stop: 140.5 }), READ), null, "a long's stop inside its zone is no plan");
  assert.equal(fillOf("SOL", plan(SHORT, { stop: 140.5 }), READ), null);
  assert.equal(usdField(0.004), null);
  assert.equal(usdField(12.5), "12.5");
  assert.equal(usdField(12), "12");
});

test("the fill waits for its own market's desk only, is taken once, and is never kept for a later visit", () => {
  const fill = fillOf("SOL", LONG, READ);
  leaveFill(fill, SOON);
  assert.equal(takeFill("BTC", SOON), null, "another market's desk takes nothing");
  assert.deepEqual(takeFill("sol", SOON + 1_000), fill);
  assert.equal(takeFill("SOL", SOON + 1_000), null, "taken once");
  leaveFill(fill, SOON);
  dropFill();
  assert.equal(takeFill("SOL", SOON), null, "another market opened: the fill is gone");
  leaveFill(fill, SOON);
  assert.equal(takeFill("SOL", SOON + FILL_WAIT_MS + 1), null, "a desk that opens later takes nothing");
  assert.equal(useTicketFill.getState().fill, null, "and the fill does not wait for the next one");
});

test("a plan the desk did not take is dropped with one line said to that market's desk, for a minute", () => {
  const fill = fillOf("SOL", LONG, READ);
  leaveFill(fill, SOON);
  refuseFill("SOL", { kind: "busy" }, SOON);
  const held = useTicketFill.getState();
  assert.equal(held.fill, null, "a desk under a signature keeps no fill for later");
  assert.equal(noteFor(held.note, "sol", SOON)?.kind, "busy");
  assert.equal(noteFor(held.note, "BTC", SOON), null, "another market's desk says nothing");
  assert.equal(noteFor(held.note, "SOL", SOON + NOTE_SHOW_MS + 1), null, "and not for ever");
  refuseFill("SOL", orderOf(fill, 139, SOON), SOON);
  assert.equal(noteFor(useTicketFill.getState().note, "SOL", SOON)?.kind, "moved");
  refuseFill("SOL", orderOf(fill, 140.5, READ + 3_600_000), READ + 3_600_000);
  assert.deepEqual(noteFor(useTicketFill.getState().note, "SOL", READ + 3_600_000), { kind: "old", minutes: 60, symbol: "SOL", at: READ + 3_600_000 });
  leaveFill(fill, SOON);
  assert.equal(useTicketFill.getState().note, null, "a new plan sent clears the old line");
  dropFill();
});

test("every candidate the engine gives today makes an order the ticket can read while it is fresh, or waits by its own rule", () => {
  assert.ok(LIVE.candidates.length > 0);
  for (const candidate of LIVE.candidates) {
    const fill = fillOf(candidate.symbol, candidate.plan, READ);
    const p = candidate.plan;
    if (p.priceVsZone.where === "stop_side") {
      assert.equal(fill, null);
      continue;
    }
    assert.equal(fill.side, p.side);
    assert.ok(Math.abs(fillUnits(fill) - p.sizeUnits) <= p.sizeUnits * 1e-9, "the size counted again is the engine's own");
    const order = orderOf(fill, p.priceVsZone.price.value, SOON);
    assert.equal(order.kind, "order");
    assert.equal(order.type, p.entryOrder === "market" ? "market" : "limit");
    const worst = p.side === "long" ? p.entry.high : p.entry.low;
    assert.ok(Number(order.sizeUsd) <= p.sizeUnits * (p.side === "long" ? p.entry.high : p.entry.low) + 1e-6);
    assert.ok((Number(order.sizeUsd) / worst) * Math.abs(worst - p.stop) <= p.riskUsd + 1e-6, `${candidate.symbol}: no more than the risk from the zone's worst edge`);
    if (order.type === "limit") assert.equal(order.price, worst);
    assert.equal(orderOf(fill, p.priceVsZone.price.value, READ + PLAN_FRESH_MS + 1).kind, "old");
  }
});

/* ------------------------------------------------------------------------------------------------ the day's list */

test("the day's list holds one to three markets for the day; another day starts it empty", () => {
  const today = dayOf(new Date(2026, 11, 1, 9).getTime());
  assert.equal(today, "2026-12-01");
  let list = readDayList(null, today);
  assert.deepEqual(list.symbols, []);
  for (const symbol of ["sol", "JUP", "btc"]) {
    const next = toggled(list, symbol);
    assert.equal(next.on, true);
    list = next.list;
  }
  assert.deepEqual(list.symbols, ["SOL", "JUP", "BTC"]);
  const full = toggled(list, "ETH");
  assert.equal(full.full, true);
  assert.equal(full.list, list, "full: nothing changes");
  const off = toggled(list, "jup");
  assert.equal(off.on, false);
  assert.deepEqual(off.list.symbols, ["SOL", "BTC"]);
  assert.equal(DAY_MOST, 3);
  assert.deepEqual(readDayList(JSON.stringify({ day: today, symbols: ["SOL", "sol", "bad symbol!", "JUP", "BTC", "ETH"] }), today).symbols, ["SOL", "JUP", "BTC"]);
  assert.deepEqual(readDayList(JSON.stringify({ day: "2026-11-30", symbols: ["SOL"] }), today).symbols, [], "yesterday's list is not today's");
  assert.deepEqual(readDayList("{not json", today).symbols, []);
});

/* ------------------------------------------------------------------------------------------ each answer, its view */

test("candidates, «better not to trade», «not everything read» and a failed read are each their own view", () => {
  assert.equal(viewOf(LIVE, 0).kind, "candidates");
  const stand = viewOf(QUIET, 0);
  assert.equal(stand.kind, "stand");
  assert.equal(stand.checked, QUIET.verdict.checked);
  assert.equal(stand.moved, QUIET.verdict.withSignals);
  const short = viewOf({ ...QUIET, verdict: { code: "NOT_ENOUGH_READ", checked: 10, withSignals: 2 }, coverage: { ...QUIET.coverage, enough: false }, retryAfterSeconds: 18 }, 1_000);
  assert.equal(short.kind, "short", "too little read is never a quiet market");
  assert.equal(short.retryAt, 19_000);
  assert.equal(secondsLeft(short.retryAt, 1_000), 18);
  assert.equal(secondsLeft(short.retryAt, 25_000), 0);
  assert.equal(viewOf({ ...LIVE, coverage: { ...LIVE.coverage, enough: false } }, 0).kind, "short", "a sliver of the market is never shown as candidates");
  assert.equal(isBrief({ error: { code: "PHOENIX_UNAVAILABLE" } }), false, "a failure is no brief: the failed view");
  assert.equal(isBrief(LIVE), true);
});

test("the risk is any positive amount the person names, read as their language writes it; nothing else is sent", () => {
  assert.equal(riskOf("250"), 250);
  assert.equal(riskOf("12,5"), 12.5);
  assert.equal(riskOf("12.5", "uk"), 12.5);
  assert.equal(riskOf("$ 1 000"), 1000);
  assert.equal(riskOf("1000000"), 1_000_000, "no ceiling of ours");
  /* A thousand, in each language's own hand. */
  assert.equal(riskOf("1,000", "en"), 1000, "an English comma before three digits groups thousands");
  assert.equal(riskOf("1,000.50", "en"), 1000.5);
  assert.equal(riskOf("1,000,000", "en"), 1_000_000);
  for (const lang of ["en", "uk"]) {
    assert.equal(riskOf("1 000", lang), 1000, `1 000 ${lang}`);
    assert.equal(riskOf("1\u00a0000", lang), 1000);
    assert.equal(riskOf("1000,50", lang), 1000.5, `1000,50 ${lang}`);
    assert.equal(riskOf("1 000,50", lang), 1000.5);
    assert.equal(riskOf("1000.50", lang), 1000.5);
    assert.equal(riskOf("1.000,50", lang), 1000.5, "both marks: the last is the decimal one");
  }
  assert.equal(riskOf("1,000", "uk"), 1, "a Ukrainian comma is the decimal mark: one, to three places");
  for (const bad of ["", "0", "-5", "abc", "1.2.3", "1,2,3", "1,00,000", ",5", "5,"]) for (const lang of ["en", "uk"]) assert.equal(riskOf(bad, lang), null, `${bad} ${lang}`);
  assert.equal(riskOf(RISK_START), 100);
  assert.equal(riskOf(riskKept(riskOf("1,000", "en")), "uk"), 1000, "what the device keeps reads the same in either language");
  assert.equal(riskOf(riskKept(1000.5), "en"), 1000.5);
  assert.equal(briefHref(250), "/api/solana/futures/brief?risk=250");
});

test("a plan's age is counted on the server's side of the clock, from the moment the answer came", () => {
  const computedAt = Date.UTC(2026, 11, 2, 9, 0, 0);
  const date = (ms) => new Date(ms).toUTCString();
  /* The device's clock runs seven minutes ahead: the plan is as old as the server says, not seven minutes older. */
  const received = computedAt + 7 * 60_000 + 20_000;
  assert.equal(readAtOn(computedAt, received, { date: date(computedAt + 20_000), age: null }), received - 20_000);
  assert.equal(readAtOn(computedAt, received, { date: date(computedAt + 20_000), age: "90" }), received - 110_000, "the time it waited in a cache counts");
  assert.equal(readAtOn(computedAt, computedAt + 30_000, { date: null, age: null }), computedAt, "no headers: the clocks as they are");
  assert.equal(readAtOn(computedAt, computedAt - 60_000, { date: null, age: null }), computedAt - 60_000, "never later than the answer came");
  const view = viewOf(LIVE, 5_000, 9_000);
  assert.equal(view.readAt, 5_000, "a reading is never from the future");
  assert.equal(viewOf(LIVE, 5_000, 1_000).readAt, 1_000);
});

/* ------------------------------------------------------------------------------------------------- the sentences */

test("every reason and risk of the day's candidates is said in both languages, with the engine's own figures", () => {
  for (const lang of ["en", "uk"]) {
    const w = TODAY[lang];
    for (const candidate of LIVE.candidates) {
      const places = planPlaces(candidate.plan);
      for (const reason of candidate.reasons) assert.ok(reasonLine(reason, places, w, lang), `${candidate.symbol} ${reason.code} ${lang}`);
      for (const risk of candidate.risks) assert.ok(riskLine(risk, places, LIVE.computedAt, w, lang), `${candidate.symbol} ${risk.code} ${lang}`);
      const lines = planLines(candidate, w, lang);
      for (const part of [lines.why, lines.wrong, lines.risk]) assert.equal(part.length, 2, "a figure and one line under it");
      assert.ok(lines.wrong[0].includes(priceAt(candidate.plan.stop, places, lang)), "the stop as the engine set it");
      assert.ok(lines.wrong[1].includes(priceAt(candidate.plan.target, places, lang)));
      assert.ok(lines.risk[0].startsWith("≈"), "what is lost at the stop is said as about");
      assert.ok(stopLine(candidate.plan, places, w, lang).includes(priceAt(candidate.plan.stop, places, lang)));
      assert.ok(targetLine(candidate.plan, places, w, lang).includes(priceAt(candidate.plan.target, places, lang)));
      assert.ok(whyLine(candidate, w, lang).length > 0);
    }
  }
  const jup = LIVE.candidates.find((candidate) => candidate.symbol === "JUP");
  if (jup) assert.equal(reasonLine(jup.reasons[0], planPlaces(jup.plan), TODAY.en, "en"), "Near $0.24869, a level the price turned at 8 times.");
});

test("the entry is said by where the price stands: in the zone now, a limit waiting, or wait", () => {
  const w = TODAY.en;
  const zone = { entry: { low: 1.5, high: 1.6, mid: 1.55 }, entryPrice: 1.5 };
  assert.match(entryLine({ ...zone, priceVsZone: { where: "in" } }, 2, w, "en"), /at the market now/);
  assert.match(entryLine({ ...zone, priceVsZone: { where: "target_side" } }, 2, w, "en"), /^A limit at \$1\.50 waits/);
  assert.match(entryLine({ ...zone, priceVsZone: { where: "stop_side" } }, 2, w, "en"), /^Wait:/);
  assert.equal(priceAt(1744.8, 2, "uk"), "$1 744,80");
  assert.equal(placesOf([0.24777, 0.2]), 5);
});

test("the three parts of a plan are short, level and never wrap their heads; fees are a figure of their own", () => {
  for (const lang of ["en", "uk"]) {
    const w = TODAY[lang];
    for (const title of [w.planWhy, w.planWrong, w.planRisk]) assert.ok(title.length <= 15, `${title}: a head of one line`);
    const lines = planLines({ symbol: "SOL", plan: { ...LIVE.candidates[0].plan, feesUsd: 4.52, riskUsd: 100 } }, w, lang);
    assert.match(lines.risk[0], /^≈ \$100[.,]00/);
    assert.match(lines.risk[1], /≈ \$4[.,]52/);
    assert.ok(!lines.risk[0].includes("4"), "the fees are not folded into the risk's line");
    assert.equal(planLines({ symbol: "SOL", plan: { ...LIVE.candidates[0].plan, feesUsd: null } }, w, lang).risk[1], w.feesUnknown);
    assert.match(w.explainStop, lang === "en" ? /about the amount/ : /приблизно та сума/);
    assert.match(w.explainZone, lang === "en" ? /about your risk/ : /приблизно ваш ризик/);
  }
});

test("the words never command, never promise and never name a chance of success", () => {
  const banned = /\b(buy now|sell now|you will|will rise|will fall|profit guaranteed|chance|probability)\b|купуйте|продавайте|гарант|ймовірн|шанс/i;
  for (const lang of ["en", "uk"]) {
    for (const value of Object.values(TODAY[lang])) {
      const said = typeof value === "string" ? value : value(...Array.from({ length: value.length }, () => "1"));
      assert.doesNotMatch(said, banned, said);
    }
  }
});

/* ----------------------------------------------------------------------------------------------- the picture, views */

test("a plan's picture holds its zone, its stop and its target inside the frame", () => {
  const candidate = LIVE.candidates[0];
  const picture = pictureOf(candidate.bars.bars, candidate.plan, candidate.levels);
  assert.ok(picture);
  for (const line of picture.lines) assert.ok(line.y > 0 && line.y < 100, `${line.kind} inside`);
  assert.ok(picture.zone.top <= picture.zone.bottom);
  assert.equal(pictureOf([], candidate.plan, []), null, "no bars, no picture");
});

test("a plan's price scale names the target, the zone, the stop and the price now, each readable and inside the frame", () => {
  for (const candidate of LIVE.candidates) {
    const picture = pictureOf(candidate.bars.bars, candidate.plan, candidate.levels);
    const labels = labelsOf(picture);
    assert.deepEqual([...labels.map((label) => label.kind)].sort(), ["now", "stop", "target", "zone"]);
    for (let i = 0; i < labels.length; i += 1) {
      assert.ok(labels[i].at >= 0 && labels[i].at <= 100, "inside the frame");
      if (i > 0) assert.ok(labels[i].at - labels[i - 1].at >= LABEL_GAP - 1e-6, `${candidate.symbol}: two names never stand on each other`);
    }
    assert.equal(labels.find((label) => label.kind === "stop").price, candidate.plan.stop);
    assert.equal(labels.find((label) => label.kind === "target").price, candidate.plan.target);
    assert.equal(labels.find((label) => label.kind === "zone").price, null, "the zone is named; its prices stand in the plan");
  }
});

test("the shelf has one switch: Desk, Today, Screener, Journal — each its address and its name in both languages", () => {
  assert.deepEqual(FUTURES_VIEWS.map((view) => view.id), ["desk", "today", "screener", "journal"]);
  assert.deepEqual(FUTURES_VIEWS.map((view) => view.href), ["/futures", "/futures/today", "/futures/screener", "/futures/journal"]);
  assert.deepEqual(FUTURES_VIEWS.map((view) => FUT.en[view.word]), ["Desk", "Today", "Screener", "Journal"]);
  assert.deepEqual(FUTURES_VIEWS.map((view) => FUT.uk[view.word]), ["Стіл", "Сьогодні", "Скринер", "Журнал"]);
  assert.equal(FUT.en.title, "Perps");
  assert.equal(FUT.uk.title, "Перпи");
  assert.equal(TODAY_PATH, "/futures/today");
  assert.equal(SCREENER_PATH, "/futures/screener");
  assert.equal(viewAt("/futures/screener"), "screener");
  assert.equal(JOURNAL_PATH, "/futures/journal");
  assert.equal(viewAt("/futures"), "desk");
  assert.equal(viewAt("/futures/SOL"), "desk");
  assert.equal(viewAt("/futures/today"), "today");
  assert.equal(viewAt("/futures/today/"), "today");
  assert.equal(viewAt("/futures/today?again=1"), "today");
  assert.equal(viewAt("/futures/journal"), "journal");
  assert.equal(viewAt("/futures/journal/8x…wallet"), "journal");
});

test("the switch stands in the head of all four views, and nowhere is there a second one", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  for (const file of ["../FuturesScreen.tsx", "./TodayScreen.tsx", "../screener/ScreenerScreen.tsx", "../journal/JournalScreen.tsx"]) assert.match(read(file), /<FuturesViews\b/, file);
  assert.ok(!existsSync(new URL("../screener/ShelfSwitch.tsx", import.meta.url)), "the screener keeps no switch of its own");
  assert.doesNotMatch(read("../journal/JournalScreen.tsx"), /JournalTabs/);
  assert.doesNotMatch(read("../FuturesUnder.tsx"), /futures\/journal|fw\.journal/, "the desk's bottom panel keeps no door of its own to the journal");
  assert.match(read("../FuturesScreen.tsx"), /<FuturesHead views=\{narrow \? undefined : <FuturesViews inHead \/>\}/, "on a desk the switch stands in the head's own row");
});

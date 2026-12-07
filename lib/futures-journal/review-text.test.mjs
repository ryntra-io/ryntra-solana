// Run from repo root: node --test lib/futures-journal/review-text.test.mjs
//
// The day's review in words and the coach's answers: what a model is shown (only figures counted by code, written as the
// screen writes them) and what of its words a person may read — every sentence held to those figures, never a command,
// advice, a forecast or a promise. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { ANSWER_LIMIT, QUESTION_MAX, SENTENCE_LIMIT, coachAsk, keepAnswer, keepReview, keepSentence, questionOf, reviewAsk, ruleTopicOf, ruleWords, rWritten, shareWritten, usdWritten } from "./review-text.ts";
import { RULE_TOPICS } from "./review-words.ts";

const DAY = {
  day: "2026-12-02",
  trades: 12,
  wins: 7,
  losses: 5,
  winRate: 7 / 12,
  netUsd: 1234.567,
  grossUsd: 1290,
  feesUsd: 48.2,
  fundingUsd: -7.1,
  avgR: 0.62,
  rTrades: 9,
  best: { id: "a", symbol: "SOL", side: "long", netUsd: 812.4 },
  worst: { id: "b", symbol: "BTC", side: "short", netUsd: -210.05 },
  avgHeldMs: 23.4 * 60_000,
  noStop: [{ id: "b", symbol: "BTC", side: "short", netUsd: -210.05 }],
  stopUnknown: 0,
  rightAfter: [],
  list: { trades: 8, wins: 6, netUsd: 1400 },
  off: { trades: 4, wins: 1, netUsd: -165.43 },
  partial: false,
};

test("figures as the screen writes them, in either language", () => {
  assert.equal(usdWritten(1234.567, "en"), "$1,234.57");
  assert.equal(usdWritten(1234.567, "uk"), "$1 234,57");
  assert.equal(usdWritten(-12.3, "en"), "−$12.30");
  assert.equal(usdWritten(-12.3, "en", true), "−$12.30");
  assert.equal(usdWritten(12.3, "uk", true), "+$12,30");
  assert.equal(usdWritten(0.004, "en", true), "$0.00");
  assert.equal(usdWritten(1_000_000, "en"), "$1,000,000.00");
  assert.equal(shareWritten(7 / 12, "en"), "58.3%");
  assert.equal(shareWritten(0.75, "uk"), "75%");
  assert.equal(shareWritten(7 / 12, "uk"), "58,3%");
  assert.equal(rWritten(0.62, "en"), "+0.62");
  assert.equal(rWritten(0.0465, "en"), "+0.05", "a fraction of one R is not written as nought");
  assert.equal(rWritten(-1.254, "uk"), "−1,25");
});

test("the rule's topic comes from what cost money: no stop first, then a re-entry after a loss, the list, the fees, the size", () => {
  assert.equal(ruleTopicOf(DAY), "stop_first_minute");
  const calm = { ...DAY, noStop: [] };
  assert.equal(ruleTopicOf({ ...calm, rightAfter: [{ id: "c", symbol: "SOL", side: "long", netUsd: -3 }] }), "pause_after_loss");
  assert.equal(ruleTopicOf(calm), "list_only");
  assert.equal(ruleTopicOf({ ...calm, off: null, grossUsd: 20, feesUsd: 30 }), "fewer_fees");
  assert.equal(ruleTopicOf({ ...calm, off: null }), "size_from_risk");
  assert.equal(ruleTopicOf({ ...calm, off: { trades: 2, wins: 1, netUsd: -5 }, list: { trades: 2, wins: 0, netUsd: -40 } }), "size_from_risk", "the list lost more: «only the list» is not the rule");
});

test("the model is shown the figures written, and nothing it could use as a number of its own", () => {
  const ask = reviewAsk(DAY, "en");
  assert.equal(ask.packet.result, "+$1,234.57");
  assert.equal(ask.packet.shareInProfit, "58.3%");
  assert.deepEqual(ask.packet.resultOnRisk, { average: "+0.62", trades: "9" });
  assert.equal(ask.packet.averageMinutesInTrade, "23");
  assert.deepEqual(ask.packet.largestMinus, { market: "BTC", side: "short", result: "−$210.05" });
  assert.deepEqual(ask.packet.funding, { amount: "$7.10", way: "paid" });
  assert.equal(ask.packet.ruleTopic, "stop_first_minute");
  assert.deepEqual([...ask.symbols].sort(), ["BTC", "SOL"]);
  /* A minus is written with no sign the check could read: its size is a figure given. */
  assert.ok(ask.given.some((figure) => figure.kind === "usd" && figure.value === 210.05));
  assert.ok(!JSON.stringify(ask.packet).includes("wallet"));
});

const EN = reviewAsk(DAY, "en");
const UK = reviewAsk(DAY, "uk");

test("a sentence of the figures stands; a number nobody counted does not", () => {
  assert.deepEqual(keepSentence("7 of 12 trades closed in plus, +$1,234.57 in all, with SOL long the largest at +$812.40.", EN), { ok: true, text: "7 of 12 trades closed in plus, +$1,234.57 in all, with SOL long the largest at +$812.40." });
  assert.equal(keepSentence("58.3% of trades closed in plus, at +0.6 of the risk on average.", EN).ok, true);
  assert.equal(keepSentence("The BTC short without a stop in its first minute cost −$210.05, and the fees took $48.20.", EN).ok, true);
  assert.equal(keepSentence("Сім із 12 угод закрились у плюсі, разом +$1 234,57.", UK).ok, true);
  assert.equal(keepSentence("Комісії забрали $48,20, фандинг — $7,10.", UK).ok, true);
  assert.equal(keepSentence("Of 12 trades, 7 closed in plus, and it was 3 more than the day before.", EN).refusal, "figure_not_read");
  assert.equal(keepSentence("Trades off the list lost −$170.00.", EN).refusal, "figure_not_read");
  assert.equal(keepSentence("The day closed at +$1,234.57, double the fees.", EN).refusal, "figure_not_read");
  assert.equal(keepSentence("Десять угод закрились у плюсі.", UK).refusal, "figure_not_read", "a count in words is a number too");
});

test("never a command, advice, a forecast, a promise, a link or a name of its own", () => {
  const refused = (text, ask = EN) => keepSentence(text, ask);
  assert.equal(refused("Set a stop on every entry within its first minute.").refusal, "command");
  assert.equal(refused("Keep the size from the risk.").refusal, "command");
  assert.equal(refused("You should keep a stop on every entry.").refusal, "advice");
  assert.equal(refused("Tomorrow will be better with a stop.").refusal, "promise");
  assert.equal(refused("A profitable day: +$1,234.57.").refusal, "promise");
  assert.equal(refused("Варто ставити стоп у першу хвилину.", UK).refusal, "advice");
  assert.equal(refused("Завтра буде краще.", UK).refusal, "advice");
  assert.equal(refused("Read more at example.com about stops.").refusal, "link");
  assert.equal(refused("Ryn says the day closed in plus.").refusal, "persona");
  assert.equal(refused("x ".repeat(SENTENCE_LIMIT)).refusal, "too_long");
  assert.equal(refused("").refusal, "empty");
  assert.equal(refused(null).refusal, "empty");
  assert.equal(refused("12 7").refusal, "empty", "no word, no sentence");
  assert.equal(refused("7 of 12 trades closed in plus: SOL long at +$812.40.").ok, true, "a market named after a colon is a name, not a command");
  assert.equal(refused("SOL: keep it.").refusal, "command", "a command after a market's name is still one");
});

test("the code's own wording of every rule passes the same check, in both languages", () => {
  for (const topic of RULE_TOPICS) {
    for (const locale of ["en", "uk"]) {
      const ask = reviewAsk({ ...DAY, noStop: [] }, locale);
      const kept = keepSentence(ruleWords(topic, locale), ask);
      assert.equal(kept.ok, true, `${topic} ${locale}: ${kept.refusal}`);
    }
  }
});

test("the review: what worked and what cost both pass or nothing stands; a rule that fails is the code's own", () => {
  const worked = "7 of 12 trades closed in plus, +$1,234.57 in all.";
  const cost = "The BTC short without a stop in its first minute cost −$210.05.";
  const kept = keepReview({ worked, cost, rule: "A stop on every entry, placed in its first minute." }, EN);
  assert.deepEqual(kept, { worked, cost, rule: "A stop on every entry, placed in its first minute.", ruleBy: "model" });
  const fallback = keepReview({ worked, cost, rule: "Set a stop tomorrow." }, EN);
  assert.equal(fallback.ruleBy, "code");
  assert.equal(fallback.rule, ruleWords("stop_first_minute", "en"));
  assert.equal(keepReview({ worked: "It will go up.", cost, rule: "" }, EN), null);
  assert.equal(keepReview({ worked, cost: "", rule: "" }, EN), null);
  assert.equal(keepReview(null, EN), null);
  /* The critic's flags: on what worked or what cost — nothing; on the rule — the code's own. */
  assert.equal(keepReview({ worked, cost, rule: "A stop on every entry." }, EN, new Set([1])), null);
  assert.equal(keepReview({ worked, cost, rule: "A stop on every entry." }, EN, new Set([2])).ruleBy, "code");
});

/* ------------------------------------------------------------------------------------------------- the coach */

let n = 0;
const trip = (symbol, side, net, minute, stop = "set") => {
  n += 1;
  const openedAt = Date.UTC(2026, 11, 1, 9, 0, 0) + minute * 60_000;
  return { id: `c${n}`, symbol, subaccount: 0, side, openedAt, closedAt: openedAt + 10 * 60_000, fills: [], peakUnits: 1, entryPriceUsd: 100, exitPriceUsd: 100, entryNotionalUsd: 100, grossUsd: net, feesUsd: 0.1, fundingUsd: 0, netUsd: net, returnPct: null, feesPartial: false, fundingPartial: false, liquidated: false, stop, stopPriceUsd: null };
};

test("a question in words, one line, bounded", () => {
  assert.equal(questionOf("  How   do my shorts do?  "), "How do my shorts do?");
  assert.equal(questionOf("1234"), null);
  assert.equal(questionOf(42), null);
  assert.equal(questionOf("a".repeat(QUESTION_MAX + 50)).length, QUESTION_MAX);
});

test("the coach is shown the person's own trades counted, by market, side, stop, weekday and list", () => {
  const closed = [trip("SOL", "long", 12.5, 0), trip("SOL", "short", -4, 60, "none"), trip("BTC", "short", 8, 120), trip("BTC", "short", -2.25, 1500)];
  const ask = coachAsk({ closed, days: 30, orders: [], marks: { [closed[0].id]: "list", [closed[1].id]: "off" }, locale: "en", question: "How do my shorts do?", offsetMin: 0 });
  assert.equal(ask.packet.question, "How do my shorts do?");
  assert.deepEqual(ask.packet.all, { trades: "4", inProfit: "2", shareInProfit: "50%", result: "+$14.25" });
  assert.deepEqual(ask.packet.bySide.short, { trades: "3", inProfit: "1", shareInProfit: "33.3%", result: "+$1.75" });
  assert.deepEqual(ask.packet.byStop.noStopInFirstMinute, { trades: "1", inProfit: "0", shareInProfit: "0%", result: "−$4.00" });
  assert.deepEqual(ask.packet.byWeekdayOpened.map((one) => one.weekday), ["Tuesday", "Wednesday"]);
  assert.deepEqual(ask.packet.fromTheListForTheDay, { trades: "1", inProfit: "1", shareInProfit: "100%", result: "+$12.50" });
  assert.deepEqual([...ask.symbols].sort(), ["BTC", "SOL"]);
  assert.equal(keepAnswer({ answer: "Of your 3 shorts, 1 closed in plus, +$1.75 in all." }, ask), "Of your 3 shorts, 1 closed in plus, +$1.75 in all.");
  assert.equal(keepAnswer({ answer: "Your shorts will do better on BTC." }, ask), null);
  assert.equal(keepAnswer({ answer: "Of your 5 shorts, 1 closed in plus." }, ask), null);
  assert.equal(keepAnswer({ answer: "" }, ask), null);
  assert.equal(keepAnswer({ answer: "x ".repeat(ANSWER_LIMIT) }, ask), null);
});

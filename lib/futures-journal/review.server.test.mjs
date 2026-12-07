// Run from repo root: node --test lib/futures-journal/review.server.test.mjs
//
// The day's review and the coach on the server: the trades read here (a page read of our own, never the network), the
// figures counted by code, the words of an author held by the code's checks and a critic's verdicts, kept per wallet and
// day beside the figures they were written for — and the person's credits held at the price, kept only once words
// passed. The provider is a stub: nothing leaves the machine.
import assert from "node:assert/strict";
import test from "node:test";

import { resolveAgentBudgetConfig } from "../agent/budget.ts";
import { readCredits } from "../assistant/credits/ledger.ts";
import { resolveCreditsConfig } from "../assistant/credits/prices.ts";
import { createMemoryGuardStore } from "../guard/store.ts";
import { tradesFrom } from "../phoenix/history.ts";
import { figuresKey } from "./review.ts";
import { REVIEWS_COLLECTION, askCoach, cleanMarks, dayReviewable, dayStart, reviewKey, reviewOnServer, reviewPrices, storedReview, writeReview } from "./review.server.ts";

const WALLET = "EibQ2VYpzj18qSdEBkmxWVzde7FzamTxVG9rZyY689Yj";
const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 2, 20, 0, 0);

let n = 0;
function row(symbol, minute, before, after, price, { fees = "0", realized = "0" } = {}) {
  n += 1;
  return {
    marketSymbol: symbol,
    subaccountIndex: 0,
    fillId: `f${n}`,
    signature: `s${n}`,
    timestamp: new Date(T0 + minute * MIN).toISOString(),
    instructionType: "PlaceMarketOrder",
    baseLotsBefore: String(before),
    baseLotsAfter: String(after),
    baseLotsDelta: String(after - before),
    price: String(price),
    fees,
    realizedPnl: realized,
    liquidity: "taker",
    tradeType: "market",
  };
}

/* The day: SOL long +$12.40 after fees, BTC short −$5.20 after fees. Phoenix answers newest first. */
const FILLS = tradesFrom(
  { data: [row("SOL", 0, 0, 2, 100, { fees: "0.3" }), row("SOL", 30, 2, 0, 106.5, { fees: "0.3", realized: "13" }), row("BTC", 60, 0, -1, 50_000, { fees: "0.1" }), row("BTC", 70, -1, 0, 50_005, { fees: "0.1", realized: "-5" })].reverse() },
  WALLET,
  null,
  0,
).trades;

/** The server's page read, of our own: the fills above, no funding, no orders. */
function pages(fills = FILLS, { fail = false } = {}) {
  const asked = [];
  const read = async (kind) => {
    asked.push(kind);
    if (fail) return { ok: false, limited: false };
    return { ok: true, rows: kind === "trades" ? fills : [], next: null };
  };
  return { read, asked };
}

const GOOD_WORDS = {
  worked: "1 of 2 trades closed in plus: SOL long at +$12.40.",
  cost: "The BTC short cost −$5.20, and the fees took $0.80.",
  rule: "The size of every entry counted from the risk at its stop.",
};
const ALL_OK = { verdicts: [0, 1, 2].map((index) => ({ index, verdict: "ok" })) };

/** A provider that answers each format with what it is told, and counts the calls. */
function provider({ words = GOOD_WORDS, verdicts = ALL_OK, answer = { answer: "Of your 2 trades, 1 closed in plus, +$7.20 in all." }, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    client: {
      responses: {
        async parse(body) {
          calls.push(body.text.format.name);
          if (fail) throw Object.assign(new Error("down"), { code: "ECONNREFUSED" });
          const parsed = body.text.format.name.includes("check") ? verdicts : body.text.format.name.includes("coach") ? answer : typeof words === "function" ? words(calls.length) : words;
          return { id: "r", output_parsed: parsed, usage: { input_tokens: 100, output_tokens: 40, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
        },
      },
    },
  };
}

const ON = { RYNTRA_AGENT_MODEL_ENABLED: "1", OPENAI_API_KEY: "test-key" };

function deployment(options = {}) {
  const { client, calls } = provider(options);
  const store = createMemoryGuardStore();
  const credits = options.credits === null ? null : { holder: `wallet:${WALLET}`, config: resolveCreditsConfig({}) };
  const { read, asked } = pages(options.fills, { fail: options.phoenixDown });
  const deps = { store, budget: resolveAgentBudgetConfig(options.env ?? ON), credits, read, client, env: options.env ?? ON, canWrite: true, now: () => NOW };
  return { deps, calls, store, asked, credits };
}

const spent = async (store, credits) => (await readCredits(store, credits.holder, credits.config, NOW)).free.used;

test("a person's day: the day starts on their own clock and is reviewed only back two weeks", () => {
  assert.equal(dayStart("2026-12-02", 0), Date.UTC(2026, 11, 2));
  assert.equal(dayStart("2026-12-02", 120), Date.UTC(2026, 11, 2) - 120 * MIN);
  assert.equal(dayStart("2026-02-30", 0), null);
  assert.equal(dayStart("yesterday", 0), null);
  assert.equal(dayStart("2026-12-02", 2000), null);
  assert.equal(dayReviewable("2026-12-02", 0, NOW), true);
  assert.equal(dayReviewable("2026-12-03", 0, NOW), false, "a day not begun");
  assert.equal(dayReviewable("2026-11-10", 0, NOW), false, "older than two weeks");
});

test("the marks the browser sends are kept only for trades read here, each of the two kinds", () => {
  assert.deepEqual(cleanMarks({ a: "list", b: "off", c: "maybe", d: "list" }, new Set(["a", "b", "c"])), { a: "list", b: "off" });
  assert.deepEqual(cleanMarks(["list"], new Set(["0"])), {});
  assert.deepEqual(cleanMarks(null, new Set()), {});
});

test("the figures are counted from Phoenix here, the same way the journal counts them", async () => {
  const { read } = pages();
  const review = await reviewOnServer(read, "2026-12-02", 0, {});
  assert.equal(review.trades, 2);
  assert.equal(review.wins, 1);
  assert.equal(Math.round(review.netUsd * 100), 720);
  assert.equal(Math.round(review.feesUsd * 100), 80);
  assert.equal(await reviewOnServer(read, "2026-12-01", 0, {}), null, "a day with no closed trade");
  assert.equal(await reviewOnServer(pages(FILLS, { fail: true }).read, "2026-12-02", 0, {}), "unavailable");
});

test("words are offered only where a model is on, credits are served and the stop is off", () => {
  assert.deepEqual(reviewPrices(deployment().deps), { review: 5, question: 2 });
  assert.equal(reviewPrices(deployment({ env: {} }).deps), null);
  assert.equal(reviewPrices(deployment({ credits: null }).deps), null);
  assert.equal(reviewPrices(deployment({ env: { ...ON, RYNTRA_FUTURES_REVIEW: "closed" } }).deps), null);
});

test("a review: author and critic, kept beside its figures, paid once — asked again for the same figures, free", async () => {
  const { deps, calls, store, credits } = deployment();
  const first = await writeReview(deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.spent, 5);
  assert.deepEqual({ worked: first.review.worked, cost: first.review.cost, rule: first.review.rule, ruleBy: first.review.ruleBy }, { ...GOOD_WORDS, ruleBy: "model" });
  assert.deepEqual(calls, ["ryntra_futures_day_review_v1", "ryntra_futures_day_review_check_v1"]);
  assert.equal(await spent(store, credits), 5);
  const kept = await storedReview(store, WALLET, "2026-12-02", 0, "en");
  assert.equal(kept.worked, GOOD_WORDS.worked);
  const review = await reviewOnServer(deps.read, "2026-12-02", 0, {});
  assert.equal(kept.figures, figuresKey(review));
  const again = await writeReview(deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} });
  assert.equal(again.ok, true);
  assert.equal(again.spent, 0);
  assert.equal(calls.length, 2, "the same figures: no new call");
  assert.equal(await spent(store, credits), 5);
  /* Another wallet, or another language, is its own row. */
  assert.equal(await storedReview(store, "AnotherWallet1111111111111111111111111111111", "2026-12-02", 0, "en"), null);
  assert.equal(await storedReview(store, WALLET, "2026-12-02", 0, "uk"), null);
  assert.ok(await store.versioned(REVIEWS_COLLECTION).get(reviewKey(WALLET, "2026-12-02", 0, "en")));
});

test("words that do not pass are not shown and not paid for; the author is asked once more with what it broke", async () => {
  const bad = { worked: "Tomorrow will be better.", cost: "You should set stops.", rule: "" };
  const { deps, calls, store, credits } = deployment({ words: bad });
  const answer = await writeReview(deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "NOT_WRITTEN");
  assert.deepEqual(calls, ["ryntra_futures_day_review_v1", "ryntra_futures_day_review_v1"]);
  assert.equal(await spent(store, credits), 0);
  assert.equal(await storedReview(store, WALLET, "2026-12-02", 0, "en"), null);
  /* The second draft passes: the review stands. */
  const second = deployment({ words: (count) => (count === 1 ? bad : GOOD_WORDS) });
  assert.equal((await writeReview(second.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).ok, true);
});

test("the critic: a flag on what worked or what cost — nothing stands; on the rule — the code's own rule; silence — a flag", async () => {
  const flagged = deployment({ verdicts: { verdicts: [{ index: 0, verdict: "tone" }, { index: 1, verdict: "ok" }, { index: 2, verdict: "ok" }] } });
  const none = await writeReview(flagged.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} });
  assert.equal(none.code, "NOT_WRITTEN");
  assert.equal(await spent(flagged.store, flagged.credits), 0);
  const rule = deployment({ verdicts: { verdicts: [{ index: 0, verdict: "ok" }, { index: 1, verdict: "ok" }] } });
  const answer = await writeReview(rule.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} });
  assert.equal(answer.ok, true);
  assert.equal(answer.review.ruleBy, "code");
});

test("nothing is charged when the provider is down, the price was not shown, Phoenix did not answer or the day is too old", async () => {
  const down = deployment({ fail: true });
  assert.equal((await writeReview(down.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).code, "NOT_WRITTEN");
  assert.equal(await spent(down.store, down.credits), 0);
  const phoenix = deployment({ phoenixDown: true });
  assert.equal((await writeReview(phoenix.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).code, "PHOENIX_UNAVAILABLE");
  const old = deployment();
  assert.equal((await writeReview(old.deps, WALLET, { day: "2026-11-01", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).code, "DAY_REFUSED");
  assert.equal((await writeReview(old.deps, WALLET, { day: "2026-12-01", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).code, "NOTHING_TO_REVIEW");
  assert.equal(old.calls.length, 0);
  const off = deployment({ env: {} });
  assert.equal((await writeReview(off.deps, WALLET, { day: "2026-12-02", offset: 0, locale: "en", acceptCredits: 5, marks: {} })).code, "MODEL_OFF");
});

test("the coach answers from the journal only; an answer that does not pass is «not in the journal», free", async () => {
  const { deps, calls, store, credits } = deployment();
  const answer = await askCoach(deps, WALLET, { question: "How did my trades go?", offset: 0, locale: "en", acceptCredits: 2, marks: {} });
  assert.deepEqual(answer, { ok: true, answer: "Of your 2 trades, 1 closed in plus, +$7.20 in all.", empty: false, spent: 2 });
  assert.deepEqual(calls, ["ryntra_futures_coach_v1"]);
  assert.equal(await spent(store, credits), 2);
  const made = deployment({ answer: { answer: "BTC will rise tomorrow." } });
  const refused = await askCoach(made.deps, WALLET, { question: "Where is BTC going?", offset: 0, locale: "en", acceptCredits: 2, marks: {} });
  assert.deepEqual(refused, { ok: true, answer: null, empty: false, spent: 0 });
  assert.equal(await spent(made.store, made.credits), 0);
  const empty = deployment({ fills: [] });
  assert.deepEqual(await askCoach(empty.deps, WALLET, { question: "How did my trades go?", offset: 0, locale: "en", acceptCredits: 2, marks: {} }), { ok: true, answer: null, empty: true, spent: 0 });
  assert.equal(empty.calls.length, 0);
  assert.equal((await askCoach(deps, WALLET, { question: "   ", offset: 0, locale: "en", acceptCredits: 2, marks: {} })).code, "QUESTION_REFUSED");
});

// Run from repo root: node --test lib/predictions/calls/calls.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { END_BEFORE_MINUTE_SECONDS as PARI_END } from "../pm-amm/bet/action.server.ts";
import { judgeReads } from "../rule/rule.ts";
import { callDay, callFor, chanceAbove, CHANCE_RANGE, DEFAULT_STAKE_RAW, END_BEFORE_MINUTE_SECONDS, normalCdf, openingStakes, pickCall, roundStep, thresholdText } from "./engine.ts";
import { allowedNumbers, templateWords, wordsKeep, wordsProblem } from "./words.ts";

const morning = Date.UTC(2026, 11, 8, 8, 0, 0) / 1000;
const sol = { symbol: "SOL", price: 71.86, volatilityDay: 0.045, move24h: -0.012, fundingAnnualPercent: 9.5, levels: [70.4, 74.1], volume24hUsd: 9e6, aroundTheClock: true, candidate: true };

test("the call's market ends three minutes before its minute, as the pari engine's does", () => {
  assert.equal(END_BEFORE_MINUTE_SECONDS, PARI_END);
});

test("the normal distribution and the chance read sensibly", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-3);
  const at = chanceAbove({ ...sol, move24h: 0, fundingAnnualPercent: 0 }, sol.price, 0.5);
  assert.ok(Math.abs(at - 0.5) < 0.01);
  assert.ok(chanceAbove(sol, sol.price * 1.1, 0.5) < 0.1);
});

test("a call: a level with an open chance, the rule's minute at 22:00 UTC, the fund's stakes at its own odds", () => {
  const plan = callFor(sol, morning);
  assert.ok(plan);
  const chance = plan.chanceBps / 10_000;
  assert.ok(chance >= CHANCE_RANGE[0] && chance <= CHANCE_RANGE[1]);
  assert.equal(new Date(plan.rule.at * 1000).toISOString().slice(11, 16), "22:00");
  assert.equal(plan.rule.pick, "close_at");
  assert.equal(plan.stakes.yes + plan.stakes.no, DEFAULT_STAKE_RAW);
  assert.equal(plan.minTotal, DEFAULT_STAKE_RAW + 1_000_000n);
  const end = morning + plan.commitSeconds + plan.marketSeconds;
  assert.equal(end, plan.rule.at - 180);
  assert.ok(judgeReads(plan.rule, end));
  assert.equal(plan.inputs.levelFrom, "level");
});

test("no call too late in the day, for a market whose price sleeps, or without a price", () => {
  assert.equal(callDay(Date.UTC(2026, 11, 8, 13, 30) / 1000), null);
  assert.equal(callFor({ ...sol, aroundTheClock: false }, morning), null);
  assert.equal(callFor({ ...sol, price: 0 }, morning), null);
  assert.equal(callFor({ ...sol, symbol: "sol.x" }, morning), null);
});

test("the day's call takes the candidates first, then the busiest market — any market, no list", () => {
  const other = { ...sol, symbol: "ZZZ", candidate: false, volume24hUsd: 9e9 };
  assert.equal(pickCall([other, sol], morning).rule.asset, "SOL");
  assert.equal(pickCall([{ ...sol, candidate: false, volume24hUsd: 1 }, other], morning).rule.asset, "ZZZ");
});

test("thresholds and stakes", () => {
  assert.equal(roundStep(71.86), 0.5);
  assert.equal(roundStep(150), 1);
  assert.equal(roundStep(250), 2);
  assert.equal(roundStep(0.0123), 0.0001);
  assert.equal(roundStep(98_000), 500);
  assert.equal(thresholdText(74.1, 0.1), "74.1");
  assert.equal(thresholdText(98_500, 500), "98500");
  assert.deepEqual(openingStakes(5400, 20_000_000n), { yes: 10_800_000n, no: 9_200_000n });
  assert.equal(openingStakes(9_990, 20_000_000n), null);
});

test("words: the template says only the call's numbers; a model's stray number or promise is thrown away", () => {
  const plan = callFor(sol, morning);
  const words = templateWords(plan);
  assert.equal(wordsProblem(words.en, plan), null);
  assert.equal(wordsProblem(words.uk, plan), null);
  assert.ok(allowedNumbers(plan).has(plan.rule.threshold));
  assert.match(wordsProblem({ title: "SOL to 90 soon", why: "x" }, plan), /90/);
  assert.equal(wordsProblem({ title: `SOL above $${plan.rule.threshold}? Guaranteed`, why: "ok" }, plan), "a promise");
  const kept = wordsKeep({ en: { title: "SOL to 999", why: "nope" }, uk: words.uk }, plan);
  assert.deepEqual(kept.en, words.en);
});

test("words: no model key — the template stands, and the call does not wait", async (t) => {
  /* The model's module pulls the providers' SDKs; a checkout without them installed skips only this case. */
  const loaded = await import("./words.server.ts").catch((error) => (error?.code === "ERR_MODULE_NOT_FOUND" ? null : Promise.reject(error)));
  if (!loaded) return t.skip("the providers' SDKs are not installed here");
  const plan = callFor(sol, morning);
  const words = await loaded.callWords(plan, 1, { store: null, env: {}, client: null });
  assert.equal(words.by, "template");
  assert.equal(words.en.title, templateWords(plan).en.title);
});

test("the public reads share one read of the calls' rows: numbers with no call are answered from it and push nothing out", async () => {
  const { createMemoryGuardStore } = await import("../../guard/store.ts");
  const { callOneAnswer, callsListAnswer } = await import("./routes.server.ts");
  const inner = createMemoryGuardStore();
  let reads = 0;
  const store = {
    ...inner,
    collection(name) {
      const rows = inner.collection(name);
      return { ...rows, valuesWithPrefix: (...args) => ((reads += 1), rows.valuesWithPrefix(...args)) };
    },
  };
  const deps = { store: () => store, connection: () => ({}), now: () => 1_800_000_000 };
  const { answerKeep } = await import("./routes.server.ts");
  const shared = { ...deps, answers: answerKeep() };
  assert.equal((await callsListAnswer(shared)).status, 200);
  for (let n = 1; n <= 50; n += 1) assert.equal((await callOneAnswer(String(n * 7919), shared)).status, 404);
  assert.equal((await callsListAnswer(shared)).status, 200);
  assert.equal(reads, 1, "one read of the rows for the list, fifty unknown numbers and the list again");
});

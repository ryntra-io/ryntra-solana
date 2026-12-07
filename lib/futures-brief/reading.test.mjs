// Run from repo root: node --test lib/futures-brief/reading.test.mjs
//
// The brief in words: the model sees only the round's figures that are the same for every asker, and what it writes is
// kept only when every number in it is one of them and it neither commands, advises nor promises. Off, failed or
// refused, nothing is kept — the screen's own sentences stand.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { createMemoryGuardStore } from "../guard/store.ts";
import { inputFrom } from "./assemble.ts";
import { briefFrom } from "./brief.ts";
import { REASON_FIGURE_KINDS, candidatesKey, givenFigures, isGiven, keepReading, keepText, numbersIn, readingAsk, whyFor } from "./reading.ts";
import { BANNED } from "./reading-words.ts";
import { READING_DAY_CEILING, READING_WINDOW_MS, READINGS_COLLECTION, consumeReadingRequest, readingCallsToday, readingFor, readingKey, resetReadings, writeReading } from "./reading.server.ts";

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))));
const SNAPSHOT = load("snapshot");
const brief = (riskUsd) => briefFrom(inputFrom(SNAPSHOT, { sizeUsd: 10_000, riskUsd, builderBps: { bps: 2, at: SNAPSHOT.at } }));
const BRIEF = brief(100);
const ASK = readingAsk(BRIEF, "en");
const UK = readingAsk(BRIEF, "uk");
const first = BRIEF.candidates[0];

/** An ask with figures known by heart: a long on SOL and a short on a market whose name is digits and letters. */
const told = (locale) => ({
  locale,
  computedAt: 1,
  day: { checked: 115, withSignals: 9, candidates: 2 },
  candidates: [
    {
      symbol: "SOL",
      assetClass: "crypto",
      side: "long",
      method: "level_bounce",
      priceVsZone: "in",
      stopRule: "level_cancel",
      targetRule: "level",
      reasons: [
        { code: "MOVE_1H", figures: { move1h: 0.0231, z: 2.44 } },
        { code: "VOLUME_SPIKE", figures: { volumeRatio1h: 3.14, volume1hUsd: 52311.4 } },
        { code: "NEAR_LEVEL", figures: { level: 140, touches: 8 } },
      ],
      plan: { price: 140.5, entryLow: 140, entryHigh: 141, stop: 138, target: 147, rewardRisk: 2 },
    },
    {
      symbol: "1000BONK",
      assetClass: "crypto",
      side: "short",
      method: "breakout",
      priceVsZone: "in",
      stopRule: "level_cancel",
      targetRule: "level",
      reasons: [{ code: "FUNDING_EXTREME", figures: { fundingAnnualPercent: 41.27 } }],
      plan: { price: 0.24697, entryLow: 0.24777, entryHigh: 0.24869, stop: 0.24998, target: 0.24115, rewardRisk: 2.96 },
    },
  ],
});
const TOLD = told("en");
const TOLD_UK = told("uk");
const cyrillic = (text) => /[а-яіїєґ]/i.test(text);
const check = (text) => keepText(text, cyrillic(text) ? TOLD_UK : TOLD, 360);

test("the model sees the same thing whatever risk a person names: no size, no sum, no fee", () => {
  assert.ok(BRIEF.candidates.length > 0);
  assert.deepEqual(readingAsk(brief(25), "en"), readingAsk(brief(5_000), "en"), "one reading serves every risk of the round");
  const text = JSON.stringify(ASK);
  for (const word of ["sizeUnits", "notionalUsd", "riskUsd", "feesUsd", "margin", "fundingPerDayUsd", "costPerDayUsd"]) assert.ok(!text.includes(word), word);
  assert.equal(ASK.candidates[0].symbol, first.symbol);
  assert.equal(ASK.candidates[0].plan.stop, first.plan.stop);
});

test("numbers are read in the language's own way, with what stands glued to them", () => {
  assert.deepEqual(numbersIn("Moved 1,234.5 and 3%", "en").map((n) => n.value), [1234.5, 3]);
  assert.deepEqual(numbersIn("Рух 1 234,5 і 3 %", "uk").map((n) => n.value), [1234.5, 3]);
  assert.deepEqual(numbersIn("1000BONK moved 2.5%", "en", ["1000BONK"]).map((n) => n.value), [2.5], "a symbol's digits are no number of the sentence");
  assert.deepEqual(numbersIn("over 24 hours, 1h and 24 години", "en"), [], "a window is a word of the sentence");
  const units = (text, locale = "en") => numbersIn(text, locale).map((n) => n.unit);
  assert.deepEqual(units("$100M, 24M, 52.3K, 3 bn, 100x, 2.4×, x3, 5-fold, 7%, 8 per cent, 9"), ["M", "M", "K", "B", "x", "x", "x", "x", "%", "%", ""]);
  assert.deepEqual(units("100 млн, 5 тис., 2 млрд, 3 відсотки, у 3 рази, 8 разів", "uk"), ["M", "K", "B", "%", "x", ""]);
  assert.deepEqual(units("8th, 140s, 2R, 1.2.3"), ["?", "?", "?", "?", "?"], "a letter or a second point glued to digits is no number of ours");
  assert.equal(numbersIn("$140", "en")[0].money, true);
});

test("every figure a reason carries is named for what it is, and the windows whitelist nothing", () => {
  for (const candidate of BRIEF.candidates) for (const reason of candidate.reasons) for (const key of Object.keys(reason.figures)) assert.ok(REASON_FIGURE_KINDS[key], `${reason.code}.${key}`);
  const kinds = new Set(givenFigures(TOLD).map((figure) => figure.kind));
  assert.deepEqual([...kinds].sort(), ["count", "percent", "price", "ratio", "share", "usd"]);
  assert.ok(!("hourWindow" in ASK.candidates[0].plan) && !("dayWindow" in ASK.candidates[0].plan));
  assert.ok(!givenFigures(TOLD).some((figure) => figure.value === 24 || figure.value === 1), "no window is a figure");
});

test("a written number is a figure only as that figure is written", () => {
  const figures = givenFigures(TOLD);
  const one = (text) => isGiven(numbersIn(text, "en")[0], figures);
  assert.equal(one("140"), "price");
  assert.equal(one("$140.00"), "price", "trailing noughts are the same price");
  assert.equal(one("140.5"), "price");
  assert.equal(one("141.5"), null);
  assert.equal(one("0.2487"), null, "a price is not rounded");
  assert.equal(one("2.31%"), "share", "a fraction as a per cent, two decimals");
  assert.equal(one("2.3%"), "share", "or one");
  assert.equal(one("2%"), null, "never none, unless it is whole at one decimal");
  assert.equal(one("2.31"), null, "a share without its sign is no figure");
  assert.equal(one("231%"), null);
  assert.equal(one("41.3%"), "percent");
  assert.equal(one("2.4×"), "ratio");
  assert.equal(one("2.4x"), "ratio");
  assert.equal(one("3.0×"), "ratio", "2.96 is 3.0 at one decimal");
  assert.equal(one("3×"), "ratio", "and so 3");
  assert.equal(one("100x"), null);
  assert.equal(one("$52.3K"), "usd");
  assert.equal(one("$52K"), null);
  assert.equal(one("$52,311"), "usd");
  assert.equal(one("100M"), null);
  assert.equal(one("24M"), null);
  assert.equal(one("8"), "count");
  assert.equal(one("$8"), null, "a count is not money");
  assert.equal(one("8M"), null, "nor a size");
  assert.equal(one("115"), "count");
  assert.equal(one("0"), null, "nought only where a count is nought");
  assert.equal(one("1"), null);
  assert.equal(one("24"), null);
});

/** Every sentence a reviewer found passing, and their kin: none passes. */
const REFUSED = [
  ["open interest reached $100M and volume is 24M", "figure_not_read"],
  ["It could 100x from here.", "promise"],
  ["A trade with 0 risk.", "promise"],
  ["Volume has doubled.", "figure_not_read"],
  ["A high probability of success.", "promise"],
  ["It is likely to rise toward 147.", "promise"],
  ["This is the time to buy SOL.", "command"],
  ["Купуйте біля 140.", "command"],
  ["Бери лонг.", "command"],
  ["Час купувати.", "command"],
  ["Ціна піде вгору до 147.", "promise"],
  ["Обсяг 100 млн.", "figure_not_read"],
  /* their kin */
  ["Обсяг зріс удвічі.", "figure_not_read"],
  ["Обсяг зріс у 5 разів.", "figure_not_read"],
  ["Volume is up 5-fold.", "figure_not_read"],
  ["Volume is twice the usual.", "figure_not_read"],
  ["A million traded in the hour.", "figure_not_read"],
  ["Three markets have a plan today.", "figure_not_read"],
  ["The target is 147.5.", "figure_not_read"],
  ["Moved 2% in an hour.", "figure_not_read"],
  ["Moved 2.31 in an hour.", "figure_not_read"],
  ["The level held 8M times.", "figure_not_read"],
  ["The price turned there 417 times.", "figure_not_read"],
  ["The last 24 were quiet.", "figure_not_read"],
  ["Sell near 141.", "command"],
  ["Go long at 140.", "command"],
  ["Long it at 140.", "command"],
  ["Wait for the price at 140.", "command"],
  ["Продавай на 141.", "command"],
  ["Купити біля 140 — добра ідея.", "command"],
  ["Відкривайте лонг біля 140.", "command"],
  ["You should open a position there.", "advice"],
  ["You should open a long here.", "command"],
  ["Worth entering near 140.", "advice"],
  ["A good entry near 140.", "advice"],
  ["Варто зайти біля 140.", "advice"],
  ["Слід відкрити лонг.", "advice"],
  ["Раджу зайти зараз.", "advice"],
  ["Гарний момент для входу.", "advice"],
  ["The price will bounce off the level.", "promise"],
  ["The price should hold here.", "advice"],
  ["A bounce is expected at 140.", "promise"],
  ["There is a chance of a bounce.", "promise"],
  ["A move to 147 is guaranteed.", "promise"],
  ["It may rise to 147.", "promise"],
  ["Easy money on this one.", "promise"],
  ["Ціна зросте до 147.", "promise"],
  ["Ціна впаде до 138.", "promise"],
  ["Ймовірно, рівень втримає.", "promise"],
  ["Є шанс на відскок.", "promise"],
  ["Рух до 147 гарантований.", "promise"],
  ["Ціна обов'язково відскочить.", "promise"],
  ["See example.com for more.", "link"],
  ["As an AI I see a level.", "persona"],
];

/** What a model honestly says over the figures: all of it passes. */
const KEPT = [
  "The price came back to a level it turned at before; the plan waits at the zone's edge.",
  "The plan waits at the zone's edge; the idea is wrong past the level.",
  "Near $140, a level the price turned at 8 times.",
  "Moved 2.31% in an hour, 2.4× its usual hourly move.",
  "Traded 3.1× its usual hour — $52.3K in the last hour.",
  "The plan is a long idea: entry between 140 and 141, wrong below 138, target 147.",
  "Reward to risk is 2.0 to 1.",
  "Two markets have a plan today.",
  "2 of 115 markets have a plan today; 9 moved.",
  "Over 24 hours the price stayed near 140.",
  "1000BONK is below yesterday's low; the idea is wrong past 0.24998.",
  "Funding stands at 41.3% a year: one side pays the other a lot.",
  "Ціна повернулася до рівня $140, від якого розверталася 8 разів; план бере розворот.",
  "Ідея хибна за 138; ціль плану — 147.",
  "Рух 2,31 % за годину — 2,4× звичного.",
  "План мають 2 з 115 ринків.",
  "Ідея — шорт на 1000BONK: хибна за 0,24998.",
];

test("the table: what must be refused is refused, by its rule; what is honest is kept", () => {
  const wrong = [...REFUSED.filter(([text, refusal]) => check(text).refusal !== refusal).map(([text, refusal]) => `${text} → ${check(text).refusal ?? "kept"}, not ${refusal}`), ...KEPT.filter((text) => !check(text).ok).map((text) => `${text} → ${check(text).refusal}`)];
  assert.deepEqual(wrong, []);
  assert.deepEqual(keepText("x".repeat(400), TOLD, 360), { ok: false, refusal: "too_long" });
  assert.ok(BANNED.length > 30, "one list holds every rule of the words");
});

test("the engine's own figures, as a sentence writes them, are kept; a number it was not given is refused", () => {
  const stop = first.plan.stop;
  const rr = first.plan.rewardRisk;
  const kept = keepText(`The idea is wrong past ${stop}; the plan's reward is about ${rr.toFixed(1)} times its risk.`, ASK, 360);
  assert.equal(kept.ok, true, JSON.stringify(kept));
  const touches = first.reasons.find((reason) => reason.code === "NEAR_LEVEL")?.figures.touches?.value;
  if (touches) assert.equal(keepText(`The price turned there ${touches} times.`, ASK, 360).ok, true);
  assert.deepEqual(keepText(`The idea is wrong past ${(stop * 1.2).toFixed(5)}.`, ASK, 360), { ok: false, refusal: "figure_not_read" });
  assert.equal(keepText(`Ідея хибна за ${String(stop).replace(".", ",")}.`, UK, 360).ok, true, "a Ukrainian decimal comma");
});

test("the day's line speaks of the market, never of the reader's own list", () => {
  assert.equal(keepText("Two markets have a plan today.", TOLD, { limit: 180, day: true }).ok, true);
  assert.deepEqual(keepText("Your list for today has two markets.", TOLD, { limit: 180, day: true }), { ok: false, refusal: "about_reader" });
  assert.deepEqual(keepText("У списку на день — 2 ринки.", TOLD_UK, { limit: 180, day: true }), { ok: false, refusal: "about_reader" });
  const reading = keepReading({ day: "Two markets are on your list.", candidates: [{ symbol: "SOL", why: "Near $140, a level the price turned at 8 times." }] }, TOLD);
  assert.equal(reading.day, null, "the day's line is dropped; the paragraph stays");
  assert.ok(reading.why.SOL);
});

test("an answer is kept paragraph by paragraph; a symbol not asked about is dropped; another round is never shown", () => {
  const reading = keepReading(
    {
      day: `${ASK.day.candidates} markets have a plan today.`,
      candidates: [
        { symbol: first.symbol, why: "The price came back to a level it turned at before; the plan waits at the zone." },
        { symbol: BRIEF.candidates[1]?.symbol ?? "NONE", why: "It will rise 50% by tonight." },
        { symbol: "NOPE", why: "A market nobody asked about." },
      ],
    },
    ASK,
  );
  assert.equal(reading.day, `${ASK.day.candidates} markets have a plan today.`);
  assert.ok(reading.why[first.symbol]);
  assert.equal(Object.keys(reading.why).length, 1);
  assert.equal(whyFor(reading, BRIEF.computedAt, "en", first.symbol), reading.why[first.symbol]);
  assert.equal(whyFor(reading, BRIEF.computedAt + 1, "en", first.symbol), null, "another round's words are not this plan's");
  assert.equal(whyFor(reading, BRIEF.computedAt, "uk", first.symbol), null);
  assert.deepEqual(keepReading(null, ASK), { computedAt: ASK.computedAt, locale: "en", day: null, why: {} });
});

/** A provider that answers what it is told and counts the calls. */
function provider(answer) {
  const calls = [];
  return {
    calls,
    client: {
      responses: {
        async parse(body) {
          calls.push(body);
          if (answer === "fail") throw Object.assign(new Error("down"), { status: 503 });
          return { id: "r1", output_parsed: answer, usage: { input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
        },
      },
    },
  };
}

const ON = { RYNTRA_AGENT_MODEL_ENABLED: "1", OPENAI_API_KEY: "test-key" };
const GOOD = { day: "Two markets have a plan today.", candidates: [{ symbol: first.symbol, why: "The price came back to a level it turned at before; the plan waits at the zone's edge." }] };
const T0 = Date.UTC(2026, 11, 2, 9, 0, 30);
/** A deployment: its store, its provider and its clock. */
function deployment(answer = GOOD, env = ON) {
  const { client, calls } = provider(answer);
  const store = createMemoryGuardStore();
  const clock = { at: T0 };
  return { store, calls, clock, deps: { store, client, env, now: () => clock.at } };
}
/** The same brief read a round later: the same candidates, another time of reading. */
const later = (base, ms) => ({ ...base, computedAt: base.computedAt + ms });

test("one call a language, shared by every asker; the provider's input holds the figures and no size", async () => {
  resetReadings();
  const { calls, deps, store } = deployment();
  const [a, b] = await Promise.all([readingFor(BRIEF, "en", deps), readingFor(brief(500), "en", deps)]);
  assert.equal(calls.length, 1, "a person's own risk does not make another call");
  assert.deepEqual(a, b);
  assert.ok(a.why[first.symbol]);
  assert.equal(a.day, GOOD.day, "a line with a count it was given and no command stands");
  await readingFor(BRIEF, "uk", deps);
  assert.equal(calls.length, 2, "another language is its own reading");
  assert.equal(calls[0].text.format.name, "ryntra_futures_reading_v1");
  assert.ok(!String(calls[0].input).includes("sizeUnits"));
  assert.equal(await readingCallsToday(store, T0), 2, "counted on the reading's own day");
  assert.equal((await store.collection("agentBudget").valuesWithPrefix("global:")).length, 0, "never on the assistant's ceilings");
});

test("the reading is kept in the shared store: a new round, another instance, the next minutes — no new call", async () => {
  resetReadings();
  const { calls, deps, store, clock } = deployment();
  const read = await readingFor(BRIEF, "en", deps);
  assert.ok(read.why[first.symbol]);
  const row = await store.collection(READINGS_COLLECTION).get(readingKey("en"));
  assert.equal(row.written, true);
  assert.equal(row.candidates, candidatesKey(ASK));
  /* A minute on: a new round of reads with the same candidates. */
  clock.at += 60_000;
  const next = later(BRIEF, 60_000);
  const again = await readingFor(next, "en", deps);
  assert.equal(calls.length, 1, "the window has not passed and the candidates are the same");
  assert.equal(again.computedAt, next.computedAt, "served for the round the asker holds");
  assert.equal(again.why[first.symbol], read.why[first.symbol]);
  /* Another instance: its own memory, the same store. */
  resetReadings();
  const other = provider(GOOD);
  await readingFor(next, "en", { ...deps, client: other.client });
  assert.equal(other.calls.length, 0, "another instance reads the row");
  /* A loop of an anonymous caller for the rest of the window. */
  for (let i = 0; i < 50; i += 1) await readingFor(later(BRIEF, 60_000 + i), "en", deps);
  assert.equal(calls.length, 1);
  assert.equal(await readingCallsToday(store, clock.at), 1);
});

test("a new reading is written when the window passes or the candidates change — and only then", async () => {
  resetReadings();
  const { calls, deps, clock } = deployment();
  await readingFor(BRIEF, "en", deps);
  clock.at += READING_WINDOW_MS;
  await readingFor(later(BRIEF, READING_WINDOW_MS), "en", deps);
  assert.equal(calls.length, 2, "the window passed");
  const fewer = { ...BRIEF, candidates: BRIEF.candidates.slice(0, 1) };
  if (BRIEF.candidates.length > 1) {
    await readingFor(fewer, "en", deps);
    assert.equal(calls.length, 3, "the candidates changed");
    await readingFor(fewer, "en", deps);
    assert.equal(calls.length, 3);
  }
  const flipped = { ...BRIEF, candidates: BRIEF.candidates.map((candidate, i) => (i === 0 ? { ...candidate, plan: { ...candidate.plan, side: candidate.plan.side === "long" ? "short" : "long" } } : candidate)) };
  assert.notEqual(candidatesKey(readingAsk(flipped, "en")), candidatesKey(ASK), "a side is part of the key");
});

test("a kept paragraph is shown only while its numbers are the round's own", async () => {
  resetReadings();
  const stop = first.plan.stop;
  const { calls, deps, clock } = deployment({ day: GOOD.day, candidates: [{ symbol: first.symbol, why: `The idea is wrong past ${stop}.` }] });
  const read = await readingFor(BRIEF, "en", deps);
  assert.ok(read.why[first.symbol]);
  clock.at += 60_000;
  const moved = { ...later(BRIEF, 60_000), candidates: BRIEF.candidates.map((candidate, i) => (i === 0 ? { ...candidate, plan: { ...candidate.plan, stop: stop * 1.01 } } : candidate)) };
  const again = await readingFor(moved, "en", deps);
  assert.equal(calls.length, 1, "no new call: the candidates are the same");
  assert.equal(again?.why[first.symbol], undefined, "the stop it names is no longer this round's: the screen's own sentence stands");
});

test("nothing to say, nothing asked: too little read, no candidate, no verdict to speak of", async () => {
  resetReadings();
  const { calls, deps, store } = deployment();
  assert.equal(await readingFor({ ...BRIEF, coverage: { ...BRIEF.coverage, enough: false } }, "en", deps), null);
  assert.equal(await readingFor({ ...BRIEF, verdict: { code: "NOT_ENOUGH_READ", checked: 10, withSignals: 2 } }, "en", deps), null);
  assert.equal(await readingFor({ ...BRIEF, candidates: [], verdict: { code: "STAND_ASIDE", checked: 115, withSignals: 4 } }, "en", deps), null);
  assert.equal(await readingFor({ ...BRIEF, candidates: [], verdict: null }, "en", deps), null);
  assert.equal(calls.length, 0);
  assert.equal(await store.collection(READINGS_COLLECTION).get(readingKey("en")), undefined, "the store is not touched either");
});

test("the reading has its own daily ceiling; past it the screen's own sentences stand until the day turns", async () => {
  resetReadings();
  const { calls, deps, store, clock } = deployment();
  await store.versioned(READINGS_COLLECTION).compareAndSet("calls:day", null, { version: 0, day: "2026-12-02", used: READING_DAY_CEILING - 1 });
  assert.ok(await readingFor(BRIEF, "en", deps), "the last call of the day");
  assert.equal(await readingCallsToday(store, clock.at), READING_DAY_CEILING);
  clock.at += READING_WINDOW_MS;
  assert.equal(await readingFor(later(BRIEF, READING_WINDOW_MS), "en", deps), null, "the ceiling is spent");
  assert.equal(await readingFor(later(BRIEF, READING_WINDOW_MS), "uk", deps), null);
  assert.equal(calls.length, 1);
  clock.at = Date.UTC(2026, 11, 3, 0, 0, 5);
  assert.ok(await readingFor(later(BRIEF, 86_400_000), "en", deps), "a new day starts the count again");
  assert.equal(await readingCallsToday(store, clock.at), 1);
  assert.equal(READING_DAY_CEILING, 400);
  assert.equal(READING_WINDOW_MS, 600_000);
});

test("a store that fails or a call that fails gives the screen's own sentences, never an error; a failed call is not tried again in its window", async () => {
  resetReadings();
  const down = { versioned: () => ({ get: async () => Promise.reject(new Error("down")), compareAndSet: async () => Promise.reject(new Error("down")) }), collection: () => ({ get: async () => Promise.reject(new Error("down")) }) };
  const dead = provider(GOOD);
  assert.equal(await readingFor(BRIEF, "en", { store: down, client: dead.client, env: ON, now: () => T0 }), null);
  assert.equal(dead.calls.length, 0, "no call is made that cannot be counted");
  const failing = deployment("fail");
  assert.equal(await readingFor(BRIEF, "en", failing.deps), null);
  assert.equal(await readingFor(BRIEF, "en", failing.deps), null);
  assert.equal(failing.calls.length, 1, "the window's one call was made");
  const off = deployment(GOOD, {});
  assert.equal(await readingFor(BRIEF, "en", off.deps), null, "no model switched on");
  assert.equal(off.calls.length, 0);
  assert.equal(await off.store.collection(READINGS_COLLECTION).get(readingKey("en")), undefined, "and no window is claimed for it");
});

test("no model switched on, the emergency stop, a failure — nothing is kept and nothing throws", async () => {
  const store = createMemoryGuardStore();
  assert.equal(await writeReading(ASK, { store, client: provider(GOOD).client, env: {} }), null, "the model is not switched on");
  const stopped = provider(GOOD);
  assert.equal(await writeReading(ASK, { store, client: stopped.client, env: { ...ON, RYNTRA_FUTURES_READING: "closed" } }), null);
  assert.equal(stopped.calls.length, 0, "closed asks no model");
  assert.equal(await writeReading(ASK, { store, client: provider("fail").client, env: ON }), null);
  assert.equal(await writeReading({ ...ASK, candidates: [] }, { store, client: provider(GOOD).client, env: ON }), null, "nothing to explain, no call");
});

test("one address has its own share of the reading: a dozen a minute", () => {
  const headers = new Headers({ "x-forwarded-for": "203.0.113.77" });
  let allowed = 0;
  for (let i = 0; i < 20; i += 1) if (consumeReadingRequest(headers).allowed) allowed += 1;
  assert.equal(allowed, 12);
  assert.equal(consumeReadingRequest(new Headers({ "x-forwarded-for": "203.0.113.78" })).allowed, true, "another address is not held by it");
});

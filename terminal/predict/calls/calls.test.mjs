import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CALLS_PATH,
  agentChance,
  agentSide,
  bankChance,
  callHref,
  callOf,
  chartPrice,
  clockOf,
  detailOf,
  dollarText,
  hitShare,
  isCallNumber,
  lastDecided,
  leftText,
  listOf,
  nextLook,
  peopleOf,
  percentText,
  pickHref,
  presetOf,
  scoreOf,
  sideOf,
  signedUsdc,
  stageOf,
  stanceOf,
  todayOf,
  usdcText,
  verdictOf,
} from "./model.ts";
import { readCallSay } from "./say.ts";
import { CALLS, CALL_CARD } from "./words.ts";
import { digits } from "../../../city/lib/i18n/dict.ts";
import { askRows, callRow, modelWanted } from "../../shell/ask-route.ts";
import { rowLabel } from "../../shell/ask-label.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..");

/** 3 Dec 2026, 10:00 UTC. */
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0) / 1000;
const DAY = 86_400;

/** A call as the reads give it: SOL above $140 at 22:00 UTC today, the agent at 62 % «Yes», stakes taken. */
function call(over = {}) {
  return {
    n: 42,
    title: { en: "SOL above $140 at 22:00 UTC?", uk: "SOL вище 140 $ о 22:00 UTC?" },
    why: { en: "Funding is positive.", uk: "Фандинг додатний." },
    asset: "SOL",
    kind: "price_above",
    threshold: "140",
    at: Date.UTC(2026, 11, 3, 22, 0, 0) / 1000,
    chanceBps: 6200,
    vault: "Vau1t1111111111111111111111111111111111111",
    state: "collecting",
    commitEndTs: Date.UTC(2026, 11, 3, 14, 0, 0) / 1000,
    marketEndTs: Date.UTC(2026, 11, 3, 21, 30, 0) / 1000,
    fund: { yes: "6200000", no: "3800000" },
    totals: { yes: "26200000", no: "8800000" },
    outcome: "pending",
    hit: null,
    decided: null,
    openSignature: "5ig1111111111111111111111111111111111111111111",
    resultSignature: null,
    ...over,
  };
}

test("a read that is not a call is a failed read, never a zero", () => {
  assert.ok(callOf(call()));
  assert.equal(callOf({ ...call(), n: 0 }), null);
  assert.equal(callOf({ ...call(), state: "dancing" }), null);
  assert.equal(callOf({ ...call(), totals: { yes: "1.5", no: "0" } }), null);
  assert.equal(listOf({ calls: [call(), { n: 1 }] }), null);
  assert.equal(listOf({ calls: [call()], observedAt: 5 }).calls.length, 1);
  assert.equal(detailOf({ call: call() }), null, "a detail carries its rule, its fingerprint and its figures");
  assert.ok(detailOf({ call: { ...call(), rule: {}, ruleHash: "ab", inputs: {}, wordsBy: "template" } }));
  assert.equal(scoreOf({ score: { calls: 1 } }), null);
  assert.ok(scoreOf({ score: { calls: 3, decided: 2, hits: 1, misses: 1, voided: 0, brier: 0.2, fund: { staked: "1", back: "1", pnl: "0", settled: 1 } } }));
});

test("today's call: the newest while its result is to come, or while its minute is today; else none", () => {
  const old = call({ n: 41, at: NOW - DAY, outcome: "yes", hit: true, state: "settled" });
  assert.equal(todayOf([old, call()], NOW).n, 42);
  // Decided today: it stays on the page until the day is over.
  const decidedToday = call({ outcome: "no", hit: false, state: "resolved", at: NOW - 60 });
  assert.equal(todayOf([old, decidedToday], NOW).n, 42);
  // Decided yesterday: no call today.
  assert.equal(todayOf([old], NOW), null);
  assert.equal(todayOf([], NOW), null);
  assert.equal(lastDecided([old, call()]).n, 41);
});

test("a call's stage as its page draws it", () => {
  assert.equal(stageOf(call({ state: "opening" })), "opening");
  assert.equal(stageOf(call()), "collect");
  assert.equal(stageOf(call({ state: "ready" })), "starting");
  assert.equal(stageOf(call({ state: "live" })), "live");
  assert.equal(stageOf(call({ state: "awaiting" })), "deciding");
  assert.equal(stageOf(call({ state: "resolved", outcome: "yes" })), "result");
  assert.equal(stageOf(call({ state: "voided", outcome: "void" })), "void");
  assert.equal(stageOf(call({ state: "stuck", outcome: "void" })), "void");
});

test("the agent's side and chance; «back» is its side and «against» the other", () => {
  assert.equal(agentSide(call()), "yes");
  assert.equal(agentChance(call()), 0.62);
  const no = call({ chanceBps: 4200 });
  assert.equal(agentSide(no), "no");
  assert.equal(agentChance(no), 0.58);
  assert.equal(sideOf("for", no), "no");
  assert.equal(sideOf("against", no), "yes");
  assert.equal(stanceOf("yes", no), "against");
});

test("the fund's opening is never counted as people's stakes", () => {
  const people = peopleOf(call());
  assert.equal(people.yes, 20_000_000n);
  assert.equal(people.no, 5_000_000n);
  assert.equal(people.total, 25_000_000n);
  assert.equal(peopleOf(call({ totals: { yes: "6200000", no: "3800000" } })).total, 0n);
  assert.equal(bankChance(call({ totals: { yes: "0", no: "0" } })), null);
  assert.equal(bankChance(call({ totals: { yes: "3", no: "1" } })), 0.75);
});

test("figures as people read them", () => {
  assert.equal(percentText(0.004), "<1");
  assert.equal(percentText(0.999), ">99");
  assert.equal(percentText(0.62), "62");
  assert.equal(dollarText("1400.50"), "1,400.5");
  assert.equal(usdcText(1_240_000_000n), "1,240");
  assert.equal(usdcText("8460000"), "8.46");
  assert.equal(signedUsdc("2400000"), "+2.4");
  assert.equal(signedUsdc("-1050000"), "−1.05");
  assert.equal(signedUsdc("0"), "0");
  assert.equal(leftText(5 * 3600 + 12 * 60, { h: "h", m: "min", s: "s" }), "5 h 12 min");
  assert.equal(leftText(38, { h: "h", m: "min", s: "s" }), "38 s");
  assert.equal(leftText(0, { h: "h", m: "min", s: "s" }), null);
});

test("the one clock a call has now", () => {
  assert.deepEqual(clockOf(call(), NOW), { to: "stakes", at: call().commitEndTs });
  assert.deepEqual(clockOf(call({ state: "live" }), NOW), { to: "market", at: call().marketEndTs });
  assert.deepEqual(clockOf(call({ state: "awaiting" }), NOW), { to: "decides", at: call().at });
  assert.equal(clockOf(call({ outcome: "yes", state: "resolved" }), NOW), null);
});

test("when the agent looks again: 08:00–13:00 UTC", () => {
  const morning = Date.UTC(2026, 11, 3, 6, 0) / 1000;
  assert.deepEqual(nextLook(morning), { looking: false, at: Date.UTC(2026, 11, 3, 8, 0) / 1000 });
  assert.deepEqual(nextLook(NOW), { looking: true, at: Date.UTC(2026, 11, 3, 13, 0) / 1000 });
  assert.deepEqual(nextLook(Date.UTC(2026, 11, 3, 15, 0) / 1000), { looking: false, at: Date.UTC(2026, 11, 4, 8, 0) / 1000 });
});

test("the score: hit, missed, cancelled, waiting", () => {
  assert.equal(verdictOf(call()), "pending");
  assert.equal(verdictOf(call({ outcome: "yes", hit: true })), "hit");
  assert.equal(verdictOf(call({ outcome: "no", hit: false })), "miss");
  assert.equal(verdictOf(call({ outcome: "void" })), "void");
  assert.equal(verdictOf(call({ outcome: "yes", hit: null })), "even");
  assert.equal(hitShare({ hits: 7, misses: 3 }), 0.7);
  assert.equal(hitShare({ hits: 0, misses: 0 }), null);
});

test("a pick as an address, and the address read back", () => {
  assert.equal(pickHref("for"), `${CALLS_PATH}?side=for`);
  assert.equal(pickHref("against", 42, "20"), `${callHref(42)}?side=against&stake=20`);
  assert.deepEqual(presetOf("?side=against&stake=20"), { side: null, stance: "against", amount: "20" });
  assert.deepEqual(presetOf("?side=yes&stake=0"), { side: "yes", stance: null, amount: null });
  assert.deepEqual(presetOf("?side=everything&stake=1e9"), { side: null, stance: null, amount: null });
  assert.ok(isCallNumber("42"));
  assert.ok(!isCallNumber("042"));
  assert.ok(!isCallNumber("abc"));
});

test("a call said to the agent: the side or the stance and the stake — filled, never signed", () => {
  assert.deepEqual(readCallSay("стань за виклик на 20"), { stance: "for", side: null, amount: "20", n: null });
  assert.deepEqual(readCallSay("стань проти виклику №42 на 10"), { stance: "against", side: null, amount: "10", n: 42 });
  assert.deepEqual(readCallSay("постав 12,5 на «так» у виклику"), { stance: null, side: "yes", amount: "12.5", n: null });
  assert.deepEqual(readCallSay("back the call with 20"), { stance: "for", side: null, amount: "20", n: null });
  assert.deepEqual(readCallSay("bet against today's call 15"), { stance: "against", side: null, amount: "15", n: null });
  assert.deepEqual(readCallSay("stake 20 on no in call #42"), { stance: null, side: "no", amount: "20", n: 42 });
  // A question, or no call at all, is not a stake.
  assert.equal(readCallSay("what is today's call?"), null);
  assert.equal(readCallSay("який сьогодні виклик?"), null);
  assert.equal(readCallSay("купи SOL на 20"), null);
  assert.equal(readCallSay("call mom"), null);
});

test("the agent's line opens the call's page with the ticket filled; no model is asked for it", () => {
  const on = () => true;
  const row = callRow("стань за виклик на 20", on);
  assert.equal(row.target.shelf, "predict");
  assert.equal(row.target.path, CALLS_PATH);
  assert.equal(callRow("stake 20 on no in call #42", on).target.path, callHref(42));
  assert.equal(callRow("стань за виклик на 20", (id) => id !== "predict"), null, "a shelf that is off opens nothing");
  const rows = askRows("стань за виклик на 20", { coins: [] }, {}, on, {});
  assert.equal(rows.length, 1);
  assert.ok(rows[0].call);
  assert.equal(modelWanted("стань за виклик на 20", rows[0]), false);
  assert.equal(rowLabel(row, "uk"), "Виклик дня · за агента · 20 USDC");
  assert.equal(rowLabel(callRow("stake 20 on no in call #42", on), "en"), "Call #42 · No · 20 USDC");
});

test("the words: the same keys in both languages; the fund's opening is the agent's, never people's", () => {
  for (const dict of [CALLS, CALL_CARD]) assert.deepEqual(Object.keys(dict.uk).sort(), Object.keys(dict.en).sort());
  assert.match(CALLS.uk.openedBy, /агент/u);
  assert.match(CALLS.en.openedBy, /agent/u);
  for (const lang of ["en", "uk"]) {
    const all = Object.values(CALLS[lang]).filter((v) => typeof v === "string").join(" ");
    assert.doesNotMatch(all, /guarantee|risk-free|100x|x1000|гарант|без ризику|!/iu, "no promise of profit, no exclamation");
  }
});

test("the calls' screens read only the calls' own reads and the bets' ticket — nothing new in the engine", () => {
  const files = readdirSync(HERE).filter((f) => /\.(ts|tsx)$/.test(f));
  for (const file of files) {
    const text = readFileSync(join(HERE, file), "utf8");
    for (const m of text.matchAll(/from ['"](@\/lib\/[^'"]+|\.\.\/\.\.\/\.\.\/lib\/[^'"]+)['"]/g)) {
      assert.match(m[1], /lib\/predictions\/calls\/|lib\/solana\/explorer/, `${file} reads ${m[1]}`);
    }
  }
  assert.ok(REPO);
});

test("the chart's «now» price is written the person's way once: SOL at 67 never reads 67 thousand", () => {
  assert.equal(chartPrice(67.02), "67.020");
  assert.equal(chartPrice(1234.5), "1234.50");
  assert.equal(chartPrice(0.51234), "0.5123");
  assert.equal(digits(CALLS.uk.now(chartPrice(67.02)), "uk"), "Зараз 67,020 $");
  assert.equal(digits(CALLS.en.now(chartPrice(67.02)), "en"), "Now $67.020");
  const parts = readFileSync(fileURLToPath(new URL("./parts.tsx", import.meta.url)), "utf8");
  assert.match(parts, /digits\(w\.now\(chartPrice\(drawn\.last\)\), lang\)/);
  assert.doesNotMatch(parts, /digits\(value >= 100/);
});

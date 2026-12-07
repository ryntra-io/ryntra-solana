// Run from repo root: node --test lib/predictions/pm-amm/morning.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { endSeconds } from "./catalog.ts";
import { RYNTRA_MARKETS } from "./catalog.ts";
import { checkCreatorTransaction } from "./check.ts";
import { batchProblem, creatorTicket, creatorTickets, proposalsOfRows, relaySignedMany } from "./creator.server.ts";
import { ladderCoin, ladderEndOn, ladderRecord, ladderRecordOf } from "./ladder.ts";
import { decodeMarket, marketAddress } from "./market.ts";
import { collectBatch, PER_APPROVAL, resultBatch, splitTicked, withProposal } from "./morning.ts";
import { phoenixBarUrl, proposePhoenix } from "./phoenix-result.ts";
import { phoenixRuleOf } from "./phoenix-rule.ts";
import { forgetPythAnswers, pythProposalFor, readPythAround } from "./pyth-archive.server.ts";
import { parsePythUpdate, parsePythUpdates, proposeResult, PYTH_STALE_SECONDS, scaled } from "./pyth-result.ts";
import { PYTH_SOL_USD, pythRule, readPythRule } from "./pyth-rule.ts";
import { phoenixProposalFor, ruleProposals } from "./rule-proposal.server.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/markets-mainnet.json", import.meta.url), "utf8"));
const OPEN_ADDRESS = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const MARKET = decodeMarket(OPEN_ADDRESS, Buffer.from(fixture.accounts[OPEN_ADDRESS], "base64"));
const CREATOR = "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho";
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
/** A key for the fake archive only; the real one lives in the server's environment. */
const KEYED = { PYTH_HERMES_API_KEY: "test-key-not-real" };

/* ------------------------------------------------------------------ Pyth's archive, as Hermes writes it */

const RULE = pythRule("SOL/USD", PYTH_SOL_USD, "2026-12-06 20:00:00 UTC", "$61.50");
const T = Date.parse("2026-12-06T20:00:00Z") / 1000;

/** One parsed update: the feed's price (dollars, expo −8), its publish time and the one before it. */
const entry = (price, publishTime, prev, feed = PYTH_SOL_USD) => ({
  id: feed,
  price: { price: String(Math.round(price * 1e8)), conf: "4210000", expo: -8, publish_time: publishTime },
  ema_price: { price: String(Math.round(price * 1e8)), conf: "4210000", expo: -8, publish_time: publishTime },
  metadata: { slot: 300_000_000, proof_available_time: publishTime + 1, prev_publish_time: prev },
});
const answer = (price, publishTime, prev, feed = PYTH_SOL_USD) => ({ binary: { encoding: "hex", data: ["504e4155"] }, parsed: [entry(price, publishTime, prev, feed)] });

/**
 * A fake archive: the updates it holds (several may share a second), answering Hermes' two routes the way Pyth does —
 * `/v2/updates/price/{t}`: the earliest update at or after t; `/v2/updates/price/{t}/{interval}`: every update from t
 * through t + interval, repeated stamps kept only with `unique=false`. `status` — what every request answers instead;
 * `second` — what the interval route answers instead. Records every request.
 */
function archive(updates, { status = 200, second = null, feed = PYTH_SOL_USD } = {}) {
  const asked = [];
  const sorted = updates.map((u, i) => ({ ...u, i })).sort((a, b) => a.t - b.t || a.i - b.i);
  const prevOf = (t) => sorted.filter((u) => u.t < t).at(-1)?.t ?? null;
  const fetchImpl = async (url, init) => {
    asked.push({ url, headers: init?.headers ?? {} });
    if (status !== 200) return new Response("{}", { status });
    const match = /\/v2\/updates\/price\/(\d+)(?:\/(\d+))?\?/.exec(url);
    const t = Number(match[1]);
    if (match[2] !== undefined) {
      if (second) return second(url);
      const unique = !url.includes("unique=false");
      const inside = sorted.filter((u) => u.t >= t && u.t <= t + Number(match[2])).filter((u, k, all) => !unique || all.findIndex((v) => v.t === u.t) === k);
      return new Response(JSON.stringify(inside.map((u) => answer(u.p, u.t, prevOf(u.t), feed))), { status: 200 });
    }
    const first = sorted.find((u) => u.t >= t);
    if (!first) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(answer(first.p, first.t, prevOf(first.t))), { status: 200 });
  };
  return { fetchImpl, asked };
}

const read = async (updates, options = {}) => {
  forgetPythAnswers();
  const a = archive(updates, options);
  return { proposal: await pythProposalFor(RULE, { fetchImpl: a.fetchImpl, env: options.env ?? KEYED, nowMs: options.nowMs ?? (T + 60) * 1000 }), asked: a.asked };
};

test("the rule is read back word for word: feed, moment, threshold", () => {
  assert.deepEqual(readPythRule(RULE), { pair: "SOL/USD", feed: PYTH_SOL_USD, atSeconds: T, threshold: 61.5, thresholdText: "$61.50" });
  const jup = readPythRule(RYNTRA_MARKETS.find((m) => m.question.startsWith("JUP")).rule);
  assert.equal(jup.threshold, 0.2);
  assert.equal(jup.atSeconds, Date.parse("2026-12-15T00:00:00Z") / 1000);
  assert.equal(readPythRule(RULE.replace("above", "below")), null, "another wording");
  assert.equal(readPythRule(RULE.replace("ef0d8b", "ef0d8c")), null, "a feed off the list");
  assert.equal(readPythRule(RULE.replace("SOL/USD", "BTC/USD")), null, "a pair that is not the feed's");
  assert.equal(readPythRule("Yes if the official statement says so."), null);
});

test("an archive answer reads exactly: integer price and exponent, the previous publish time", () => {
  assert.equal(scaled("6150000000", -8), 61.5);
  assert.equal(scaled("4700012345678", -8), 47_000.12345678);
  assert.equal(scaled("12", -8), 0.00000012);
  assert.equal(scaled("1.5", -8), null);
  const update = parsePythUpdate(answer(61.42, T - 3, T - 4), `0x${PYTH_SOL_USD}`);
  assert.deepEqual(update, { feed: PYTH_SOL_USD, price: 61.42, conf: 0.0421, publishTime: T - 3, prevPublishTime: T - 4 });
  assert.equal(parsePythUpdate([answer(61.42, T, T - 1)], PYTH_SOL_USD).publishTime, T, "a list of answers");
  assert.equal(parsePythUpdate(answer(61.42, T, T - 1, "ab".repeat(32)), PYTH_SOL_USD), null, "another feed");
  assert.equal(parsePythUpdate({ parsed: [] }, PYTH_SOL_USD), null, "empty");
  assert.equal(parsePythUpdate({ parsed: [{ id: PYTH_SOL_USD, price: { price: "x", expo: -8, publish_time: T } }] }, PYTH_SOL_USD), null);

  assert.equal(parsePythUpdates([answer(61.4, T, T - 1), answer(61.5, T, T - 1)], PYTH_SOL_USD).length, 2, "an interval's list");
  assert.equal(parsePythUpdates([answer(61.4, T, T - 1), answer(61.5, T, T - 1, "ab".repeat(32))], PYTH_SOL_USD), null, "a foreign feed in the list");
  assert.equal(parsePythUpdates([], PYTH_SOL_USD), null, "an empty list");
});

test("without a key nothing is asked; a refused key is said as such", async () => {
  const none = await read([{ t: T, p: 70 }], { env: {} });
  assert.equal(none.proposal.reason, "key");
  assert.equal(none.asked.length, 0, "no request without a key");

  const refused = await read([{ t: T, p: 70 }], { status: 401 });
  assert.equal(refused.proposal.reason, "key");
  const forbidden = await read([{ t: T, p: 70 }], { status: 403 });
  assert.equal(forbidden.proposal.reason, "key");

  const down = await read([{ t: T, p: 70 }], { status: 503 });
  assert.equal(down.proposal.reason, "archive");
  assert.equal(down.asked[0].headers.Authorization, "Bearer test-key-not-real", "the key travels as Ryntra's other Pyth reads send it");
});

test("the archive answers «at or after»: an update exactly at the moment is the rule's own", async () => {
  const { proposal, asked } = await read([
    { t: T - 1, p: 60 },
    { t: T, p: 61.6 },
    { t: T + 1, p: 61.7 },
  ]);
  assert.equal(proposal.kind, "pyth");
  assert.equal(proposal.side, "yes");
  assert.equal(proposal.price, 61.6);
  assert.equal(proposal.publishTime, T);
  assert.equal(proposal.ageSeconds, 0);
  assert.equal(proposal.inSecond, 1);
  assert.deepEqual(proposal.next, { price: 61.7, publishTime: T + 1 });
  assert.equal(proposal.source, "Pyth Hermes");
  assert.equal(asked[0].url, `https://hermes.pyth.network/v2/updates/price/${T}?ids[]=${PYTH_SOL_USD}&parsed=true&encoding=hex`);
  assert.ok(asked.some((a) => a.url === `https://hermes.pyth.network/v2/updates/price/${T}/1?ids[]=${PYTH_SOL_USD}&parsed=true&encoding=hex&unique=false`), "every update of the second");
});

test("an update before the moment: the rule's update is the one before the archive's answer, by its own stamp", async () => {
  const { proposal, asked } = await read([
    { t: T - 40, p: 61.9 },
    { t: T - 7, p: 61.4 },
    { t: T + 2, p: 61.45 },
  ]);
  assert.equal(proposal.side, "no", "61.40 is not above $61.50");
  assert.equal(proposal.price, 61.4);
  assert.equal(proposal.publishTime, T - 7);
  assert.equal(proposal.ageSeconds, 7);
  assert.equal(proposal.next.publishTime, T + 2);
  assert.ok(asked.some((a) => a.url.includes(`/price/${T - 7}?`)), "asked for exactly the previous publish time");
});

test("several updates in the deciding second: proposed only when all of them agree, with the last one's price", async () => {
  const agree = await read([
    { t: T - 2, p: 61.6 },
    { t: T - 2, p: 61.7 },
    { t: T - 2, p: 61.65 },
    { t: T + 1, p: 61.8 },
  ]);
  assert.equal(agree.proposal.side, "yes");
  assert.equal(agree.proposal.inSecond, 3);
  assert.equal(agree.proposal.price, 61.65, "the last published in that second");
  assert.equal(agree.proposal.publishTime, T - 2);

  const split = await read([
    { t: T - 2, p: 61.6 },
    { t: T - 2, p: 61.4 },
    { t: T + 1, p: 61.8 },
  ]);
  assert.equal(split.proposal.side, null, "the first says Yes, the last says No");
  assert.equal(split.proposal.reason, "split");
  assert.equal(split.proposal.price, 61.4);

  const onLine = await read([
    { t: T, p: 61.6 },
    { t: T, p: 61.5 },
    { t: T + 1, p: 61.8 },
  ]);
  assert.equal(onLine.proposal.reason, "equal");

  const unreadable = await read(
    [
      { t: T - 2, p: 61.6 },
      { t: T + 1, p: 61.8 },
    ],
    { second: () => new Response("{}", { status: 500 }) },
  );
  assert.equal(unreadable.proposal.side, null);
  assert.equal(unreadable.proposal.reason, "archive");

  const empty = await read(
    [
      { t: T - 2, p: 61.6 },
      { t: T + 1, p: 61.8 },
    ],
    { second: () => new Response("[]", { status: 200 }) },
  );
  assert.equal(empty.proposal.reason, "archive");

  const otherSecond = await read(
    [
      { t: T - 2, p: 61.6 },
      { t: T + 1, p: 61.8 },
    ],
    { second: () => new Response(JSON.stringify([answer(61.6, T - 1, T - 2)]), { status: 200 }) },
  );
  assert.equal(otherSecond.proposal.reason, "archive", "no update with exactly that stamp");

  const foreign = await read(
    [
      { t: T - 2, p: 61.6 },
      { t: T + 1, p: 61.8 },
    ],
    { second: () => new Response(JSON.stringify([answer(61.6, T - 2, T - 3), answer(61.6, T - 2, T - 3, "ab".repeat(32))]), { status: 200 }) },
  );
  assert.equal(foreign.proposal.reason, "archive", "a foreign feed in the list");
});

test("a deciding second read before it settled is never asked for a proposal, never kept: a late update counts", async () => {
  /* At the moment itself: nothing asked, nothing kept. */
  const atMoment = await read([{ t: T, p: 61.6 }], { nowMs: T * 1000 });
  assert.equal(atMoment.proposal.reason, "early");
  assert.equal(atMoment.asked.length, 0);
  assert.equal((await read([{ t: T, p: 61.6 }], { nowMs: (T + 29) * 1000 })).asked.length, 0, "not before 30 s either");

  const halfRead = async () => {
    forgetPythAnswers();
    const partial = archive([
      { t: T, p: 61.6 },
      { t: T, p: 61.7 },
    ]);
    const around = await readPythAround(PYTH_SOL_USD, T, { fetchImpl: partial.fetchImpl, env: KEYED, nowMs: (T + 1) * 1000 });
    assert.equal(around.second.length, 2, "two updates of the second so far");
  };

  /* A third update of the second lands after the half read, on the other side: the proposal sees all three. */
  await halfRead();
  const late = archive([
    { t: T, p: 61.6 },
    { t: T, p: 61.7 },
    { t: T, p: 61.4 },
    { t: T + 1, p: 61.8 },
  ]);
  const split = await pythProposalFor(RULE, { fetchImpl: late.fetchImpl, env: KEYED, nowMs: (T + 60) * 1000 });
  assert.equal(split.reason, "split", "the half read was not kept");
  assert.equal(split.inSecond, 3);
  assert.equal(split.price, 61.4, "the late update is the second's last");
  assert.ok(late.asked.some((a) => a.url.includes(`/price/${T}/1?`)), "the second was asked again");

  /* The same with a late update on the same side: the proposal takes its price. */
  await halfRead();
  const agree = archive([
    { t: T, p: 61.6 },
    { t: T, p: 61.7 },
    { t: T, p: 61.9 },
    { t: T + 1, p: 61.8 },
  ]);
  const yes = await pythProposalFor(RULE, { fetchImpl: agree.fetchImpl, env: KEYED, nowMs: (T + 60) * 1000 });
  assert.equal(yes.side, "yes");
  assert.equal(yes.price, 61.9);
  assert.equal(yes.inSecond, 3);

  /* A settled read is kept: the next one asks nothing. */
  const again = archive([]);
  const kept = await pythProposalFor(RULE, { fetchImpl: again.fetchImpl, env: KEYED, nowMs: (T + 90) * 1000 });
  assert.equal(kept.price, 61.9);
  assert.equal(again.asked.length, 0);
});

test("only an update after the moment: nothing proposed", async () => {
  const { proposal } = await read([{ t: T + 5, p: 62 }]);
  assert.equal(proposal.side, null);
  assert.equal(proposal.reason, "late");
  assert.equal(proposal.price, null);
});

test("an empty archive: nothing proposed", async () => {
  const empty = await read([]);
  assert.equal(empty.proposal.side, null);
  assert.equal(empty.proposal.reason, "archive");
});

test("a price on the threshold, a stale price, a threshold between the neighbours: nothing proposed", async () => {
  const equal = await read([
    { t: T - 1, p: 61.5 },
    { t: T + 1, p: 61.6 },
  ]);
  assert.equal(equal.proposal.reason, "equal");
  assert.equal(equal.proposal.price, 61.5);

  const stale = await read([
    { t: T - PYTH_STALE_SECONDS - 1, p: 63 },
    { t: T + 1, p: 63 },
  ]);
  assert.equal(stale.proposal.reason, "stale");
  assert.equal(stale.proposal.ageSeconds, PYTH_STALE_SECONDS + 1, "its age is shown");

  const minute = await read([
    { t: T - PYTH_STALE_SECONDS, p: 63 },
    { t: T + 1, p: 63 },
  ]);
  assert.equal(minute.proposal.side, "yes", "a minute old is still fresh");

  const straddle = await read([
    { t: T - 1, p: 61.49 },
    { t: T + 1, p: 61.51 },
  ]);
  assert.equal(straddle.proposal.reason, "straddle");
  assert.equal(straddle.proposal.side, null);

  const nextOnLine = await read([
    { t: T - 1, p: 61.6 },
    { t: T + 1, p: 61.5 },
  ]);
  assert.equal(nextOnLine.proposal.reason, "straddle", "the next update on the line is a doubt too");
});

test("an archive whose answer before the moment is not the stamped one: nothing proposed", async () => {
  forgetPythAnswers();
  const fetchImpl = async (url) => {
    const t = Number(/\/updates\/price\/(\d+)\?/.exec(url)[1]);
    /* Claims a previous update at T−3, but at T−3 answers with one from T+1. */
    return new Response(JSON.stringify(t <= T - 3 && t !== T - 3 ? answer(61, T - 3, T - 4) : answer(61.7, T + 1, T - 3)), { status: 200 });
  };
  const around = await readPythAround(PYTH_SOL_USD, T, { fetchImpl, env: KEYED });
  assert.equal(around.at, null);
  assert.equal(proposeResult(PYTH_SOL_USD, T, 61.5, around).reason, "late");
});

test("the choice at the line, pure", () => {
  const u = (price, publishTime) => ({ feed: PYTH_SOL_USD, price, conf: 0, publishTime, prevPublishTime: null });
  const at = (p, after = 61.9) => proposeResult(PYTH_SOL_USD, T, 61.5, { at: u(p, T), second: [u(p, T)], after: u(after, T + 1), source: "x" });
  assert.equal(at(61.500001).side, "yes");
  assert.equal(at(61.499999, 61.4).side, "no");
  assert.equal(at(61.5).reason, "equal");
  assert.equal(proposeResult(PYTH_SOL_USD, T, 61.5, { at: u(62, T + 1), second: [u(62, T + 1)], after: u(62, T + 2), source: "x" }).reason, "late", "an update after the moment is never the rule's");
  assert.equal(proposeResult(PYTH_SOL_USD, T, 61.5, { at: u(62, T), second: [u(62, T)], after: null, source: "x" }).reason, "archive", "no next update: no doubt check, no proposal");
  assert.equal(proposeResult(PYTH_SOL_USD, T, 61.5, { at: u(62, T), after: u(62, T + 1), source: "x" }).reason, "archive", "the second not read: no proposal");
});

/* ------------------------------------------------------------------ Phoenix's bar, for the day's ladder */

const LADDER = ladderRecord({ asset: "SOL", threshold: "$56.00", endsAt: "2026-12-06T20:00:00Z" });
const TERMS = phoenixRuleOf(LADDER.rule);
const BAR_URL = `https://perp-api.phoenix.trade/v1/candles_v2/SOL?timeframe=1m&from=${(T - 60) * 1000}&to=${T * 1000}&limit=2&includePartial=false`;

/** Phoenix's answer for the minute before T, as the live service writes it. */
const candles = (bar = {}, over = {}) => ({
  symbol: "SOL",
  timeframe: "1m",
  from: (T - 60) * 1000,
  to: T * 1000,
  bars: [{ time: (T - 60) * 1000, open: 56.33, high: 56.36, low: 56.23, close: 56.25, markOpen: 56.31, markHigh: 56.35, markLow: 56.21, markClose: 56.23, volume: 168.88, volumeQuote: 9516.207, tradeCount: 21, isFinal: true, ...bar }],
  page: { hasMore: false },
  ...over,
});

/** A fake Phoenix: one answer for every request (or a thrown error), and the requests made. */
function phoenix(body, { status = 200, error = null, never = false } = {}) {
  const asked = [];
  const fetchImpl = (url) => {
    asked.push(url);
    if (never) return new Promise(() => {});
    if (error) return Promise.reject(error);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { fetchImpl, asked };
}

const bar = async (body, options = {}, nowMs = (T + 45) * 1000) => {
  const p = phoenix(body, options);
  return { proposal: await phoenixProposalFor(TERMS, { fetchImpl: p.fetchImpl, nowMs }), asked: p.asked };
};

test("the ladder's rule reads back to the bar it names", () => {
  assert.deepEqual(TERMS, { symbol: "SOL", atSeconds: T, threshold: 56, thresholdText: "$56.00" });
  assert.equal(phoenixBarUrl(TERMS), BAR_URL);
});

test("Phoenix's final bar of the minute before the moment proposes a side", async () => {
  const yes = await bar(candles());
  assert.equal(yes.proposal.kind, "phoenix");
  assert.equal(yes.proposal.side, "yes", "56.23 is above $56.00");
  assert.equal(yes.proposal.price, 56.23, "the mark close, not the traded close");
  assert.equal(yes.proposal.barOpenSeconds, T - 60);
  assert.equal(yes.proposal.source, "Phoenix");
  assert.deepEqual(yes.asked, [BAR_URL], "one request, for exactly that bar");

  const no = await bar(candles({ markClose: "55.97" }));
  assert.equal(no.proposal.side, "no", "a numeric string reads too");
  assert.equal(no.proposal.price, 55.97);
});

test("no proposal from Phoenix: equal, missing, not final, too early, not what was asked, silent", async () => {
  const equal = await bar(candles({ markClose: 56 }));
  assert.equal(equal.proposal.side, null);
  assert.equal(equal.proposal.reason, "equal", "«No» by the rule, named by hand");

  assert.equal((await bar(candles({}, { bars: [] }))).proposal.reason, "missing", "no bar that minute: never an earlier one by itself");
  assert.equal((await bar(candles({ time: (T - 120) * 1000 }))).proposal.reason, "missing", "a bar of another minute");
  assert.equal((await bar(candles({ markClose: null }))).proposal.reason, "unreadable", "a bar without its price is not a missing bar");
  assert.equal((await bar(candles({ markClose: -1 }))).proposal.reason, "unreadable");
  assert.equal((await bar(candles({ markClose: "56.2.3" }))).proposal.reason, "unreadable");
  const doubled = candles();
  doubled.bars.push({ ...doubled.bars[0], markClose: 55.9 });
  assert.equal((await bar(doubled)).proposal.reason, "unreadable", "two bars claim the deciding minute: neither is taken");
  assert.equal((await bar(doubled)).proposal.side, null);
  assert.equal((await bar(candles({ isFinal: false }))).proposal.reason, "early");

  const early = await bar(candles(), {}, (T + 10) * 1000);
  assert.equal(early.proposal.reason, "early");
  assert.equal(early.asked.length, 0, "nothing is asked before the bar can be final");

  assert.equal((await bar(candles({}, { symbol: "BTC" }))).proposal.reason, "unanswered", "another perpetual");
  assert.equal((await bar(candles({}, { timeframe: "5m" }))).proposal.reason, "unanswered", "another timeframe");
  assert.equal((await bar(candles(), { status: 503 })).proposal.reason, "unanswered");
  assert.equal((await bar(null, { error: Object.assign(new Error("slow"), { name: "TimeoutError" }) })).proposal.reason, "timeout");
  assert.equal(proposePhoenix(TERMS, { ok: true, body: "<html>" }, T + 60).reason, "unanswered");
});

test("one overall deadline: a source that never answers leaves the pult loading", async () => {
  forgetPythAnswers();
  const p = phoenix(null, { never: true });
  const started = Date.now();
  const out = await ruleProposals([LADDER.rule, RULE, "Yes if the official statement says so."], { fetchImpl: p.fetchImpl, env: KEYED, nowMs: (T + 45) * 1000, deadlineMs: 60 });
  assert.ok(Date.now() - started < 2_000, "answered at the deadline");
  assert.equal(out[0].kind, "phoenix");
  assert.equal(out[0].reason, "timeout");
  assert.equal(out[1].kind, "pyth");
  assert.equal(out[1].reason, "timeout");
  assert.equal(out[2], null, "a rule of neither template");

  const keyless = await ruleProposals([RULE], { fetchImpl: p.fetchImpl, env: {}, nowMs: (T + 45) * 1000, deadlineMs: 60 });
  assert.equal(keyless[0].reason, "key", "no key: said at once, nothing asked");
});

/* ------------------------------------------------------------------ the batch under one approval */

const records = ["$56.00", "$56.50", "$57.00"].map((threshold) => ladderRecord({ asset: "SOL", threshold, endsAt: "2026-12-06T20:00:00Z" }));
const awaitingMarket = (record) => ({ ...MARKET, address: marketAddress(record.marketId), authority: CREATOR, name: record.question, endTs: endSeconds(record), resolved: false, winningSide: 0, group: null });
const resolvedMarket = (id) => ({ ...MARKET, address: marketAddress(id), authority: CREATOR, resolved: true, winningSide: 1, group: null });
const markets = new Map([...records.map((r) => [marketAddress(r.marketId), awaitingMarket(r)]), ...[111n, 112n, 113n].map((id) => [marketAddress(id), resolvedMarket(id)])]);
/** A market at an address with no record of Ryntra's: nothing proves a result for it. */
const stranger = awaitingMarket({ ...records[0], marketId: 999n });
markets.set(marketAddress(999n), { ...stranger, name: "Will it rain?" });

/** The chain, faked; the proposals read through the real reader from a fake Phoenix whose bar closed at `markClose`. */
const chainWith = (markClose) => {
  const p = phoenix(candles({ markClose }));
  return {
    intent: async (request) => {
      const market = markets.get(request.market);
      if (request.action === "resolve") return { ok: true, value: { kind: "resolve", creator: CREATOR, market, side: request.side } };
      return { ok: true, value: { kind: "collect", creator: CREATOR, market, residuals: true } };
    },
    latestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }),
    simulate: async () => ({ ok: true, error: null, logs: [], unitsConsumed: 41_000, balances: [0n], lamports: [0, 1_000_000_000] }),
    lamportsOf: async () => 1_000_000_000,
    readTokenBalances: async (addresses) => addresses.map(() => 0n),
    accountsExist: async (addresses) => addresses.map(() => true),
    proposals: (rules) => ruleProposals(rules, { fetchImpl: p.fetchImpl, nowMs: (T + 45) * 1000, deadlineMs: 2_000 }),
  };
};
/** The bar closed at 56.80: above $56.00 and $56.50, below $57.00. */
const fakeChain = chainWith(56.8);

const proposed = (side) => ({ side });
const rows = [
  { marketId: String(records[0].marketId), question: records[0].question, address: marketAddress(records[0].marketId), stage: "awaiting", collectable: false, proposal: proposed("yes") },
  { marketId: String(records[1].marketId), question: records[1].question, address: marketAddress(records[1].marketId), stage: "awaiting", collectable: false, proposal: proposed("yes") },
  { marketId: String(records[2].marketId), question: records[2].question, address: marketAddress(records[2].marketId), stage: "awaiting", collectable: false, proposal: proposed("no") },
  { marketId: "13", address: marketAddress(13n), stage: "awaiting", collectable: false, proposal: proposed(null) },
  { marketId: "111", address: marketAddress(111n), stage: "resolved", collectable: true, proposal: null },
  { marketId: "112", address: marketAddress(112n), stage: "resolved", collectable: false, proposal: null },
  { marketId: "113", address: marketAddress(113n), stage: "resolved", collectable: true, proposal: null },
  { marketId: "9", address: marketAddress(9n), stage: "open", collectable: false, proposal: null },
];

test("the morning's batches: proposed results and collectable markets, less the unticked rows", () => {
  const [a, b, c] = records.map((r) => marketAddress(r.marketId));
  assert.deepEqual(resultBatch(rows, new Set()), [
    { action: "resolve", market: a, side: "yes" },
    { action: "resolve", market: b, side: "yes" },
    { action: "resolve", market: c, side: "no" },
  ]);
  assert.deepEqual(resultBatch(rows, new Set([String(records[0].marketId)])).map((r) => r.market), [b, c], "an unticked row does not go");
  assert.deepEqual(collectBatch(rows, new Set()), [
    { action: "collect", market: marketAddress(111n) },
    { action: "collect", market: marketAddress(113n) },
  ]);
  assert.deepEqual(collectBatch(rows, new Set(["111", "113"])), []);
  const many = Array.from({ length: PER_APPROVAL + 3 }, (_, i) => ({ marketId: String(i), address: marketAddress(BigInt(i + 1)), stage: "awaiting", collectable: false, proposal: proposed("yes") }));
  assert.equal(resultBatch(many, new Set()).length, PER_APPROVAL, "the rest go under the next approval");
  const split = splitTicked(withProposal(many), new Set(["0"]));
  assert.equal(split.now.length, PER_APPROVAL);
  assert.equal(split.later, 2, "the ticked rows past one approval are counted, not dropped");
});

test("a batch is one kind of action, each market once", () => {
  assert.equal(batchProblem([]), "Choose the markets.");
  assert.equal(batchProblem([{ action: "resolve", market: "a", side: "yes" }, { action: "collect", market: "b" }]), "Only one kind of action signs together.");
  assert.equal(batchProblem([{ action: "resolve", market: "a", side: "yes" }, { action: "resolve", market: "a", side: "no" }]), "The same market is asked twice.");
  assert.equal(batchProblem([{ action: "collect", market: "a" }, { action: "collect", market: "b" }]), null);
});

test("the bytes of each transaction in a batch are the bytes of its single action", async () => {
  for (const batch of [resultBatch(rows, new Set()), collectBatch(rows, new Set())]) {
    const built = await creatorTickets(batch, fakeChain);
    assert.equal(built.ok, true, JSON.stringify(built));
    assert.equal(built.value.tickets.length, batch.length);
    for (const [i, request] of batch.entries()) {
      const single = await creatorTicket(request, fakeChain);
      assert.equal(single.ok, true);
      assert.equal(built.value.tickets[i].transaction, single.value.transaction, `${request.action} ${request.market}`);
      assert.equal(built.value.tickets[i].market, request.market);
      const intent = (await fakeChain.intent(request)).value;
      assert.deepEqual(checkCreatorTransaction(Buffer.from(built.value.tickets[i].transaction, "base64"), intent), { ok: true });
    }
  }
  const unticked = await creatorTickets(resultBatch(rows, new Set([String(records[1].marketId), String(records[2].marketId)])), fakeChain);
  assert.deepEqual(unticked.value.tickets.map((t) => t.market), [marketAddress(records[0].marketId)], "the unticked markets are not built");
});

test("a batch of results is proven on the server: a side the bar does not give is refused at the build", async () => {
  const [a, b, c] = records.map((r) => marketAddress(r.marketId));
  const wrong = await creatorTickets(
    [
      { action: "resolve", market: a, side: "yes" },
      { action: "resolve", market: c, side: "yes" },
    ],
    fakeChain,
  );
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "ORDER_REFUSED");
  assert.match(wrong.message, new RegExp(`«${records[2].question.replace(/[$?.]/g, "\\$&")}»: its rule's price gives No, not Yes`), "names the market");

  const twoWrong = await creatorTickets(
    [
      { action: "resolve", market: a, side: "no" },
      { action: "resolve", market: b, side: "no" },
    ],
    fakeChain,
  );
  assert.match(twoWrong.message, /\(\+1 more\)$/);

  const unproven = await creatorTickets([{ action: "resolve", market: marketAddress(999n), side: "yes" }], fakeChain);
  assert.equal(unproven.ok, false);
  assert.match(unproven.message, /^«Will it rain\?»: its rule's price source proposes no result \(no source\) — name this one by hand\.$/);

  const equal = await creatorTickets([{ action: "resolve", market: a, side: "no" }], chainWith(56));
  assert.match(equal.message, /proposes no result/, "a price on the threshold is named by hand");

  const honest = await creatorTickets(
    [
      { action: "resolve", market: a, side: "yes" },
      { action: "resolve", market: b, side: "yes" },
      { action: "resolve", market: c, side: "no" },
    ],
    fakeChain,
  );
  assert.equal(honest.ok, true, JSON.stringify(honest));
  assert.equal(honest.value.tickets.length, 3);

  const single = await creatorTicket({ action: "resolve", market: c, side: "yes" }, fakeChain);
  assert.equal(single.ok, true, "a single result by hand stays free");
});

test("a batch of results is proven again at the send: a wrong row is refused and never sent, the others go on", async () => {
  const [a, , c] = records.map((r) => marketAddress(r.marketId));
  const sent = [];
  const answer = await relaySignedMany(
    [
      { action: "resolve", market: a, side: "yes" },
      { action: "resolve", market: c, side: "yes" },
      { action: "resolve", market: marketAddress(999n), side: "no" },
    ],
    ["AAAA", "AAAA", "AAAA"],
    async (signature) => {
      sent.push(signature);
    },
    fakeChain,
  );
  assert.equal(answer.ok, true);
  const [first, second, third] = answer.value;
  assert.equal(first.code, "VALIDATION_ERROR", "the proven row went on to its own checks (these bytes are not a transaction)");
  assert.equal(first.message, "The signed transaction does not read.");
  assert.equal(second.code, "ORDER_REFUSED");
  assert.match(second.message, /its rule's price gives No, not Yes/);
  assert.ok(second.message.includes(records[2].question), "names the market");
  assert.equal(third.code, "ORDER_REFUSED");
  assert.match(third.message, /^«Will it rain\?»/);
  assert.deepEqual(sent, [], "nothing reached the network");
});

/* A market on record, resolved by Pyth's archive: «SOL above $60 at 18:00 UTC on 8 Dec 2026?». */
const CATALOG = RYNTRA_MARKETS.find((m) => m.question === "SOL above $60 at 18:00 UTC on 8 Dec 2026?");
const TC = endSeconds(CATALOG);
markets.set(marketAddress(CATALOG.marketId), awaitingMarket(CATALOG));

/** A chain whose proofs read Phoenix (the ladder's bar at 56.80) and Pyth (SOL at 61.20 before 18:00 on 8 Dec). */
const mixedChain = ({ pythNever = false } = {}) => {
  const p = phoenix(candles({ markClose: 56.8 }));
  const a = archive([
    { t: TC - 2, p: 61.2 },
    { t: TC + 1, p: 61.3 },
  ]);
  const fetchImpl = (url, init) => (url.includes("perp-api.phoenix.trade") ? p.fetchImpl(url, init) : pythNever ? new Promise(() => {}) : a.fetchImpl(url, init));
  return { ...fakeChain, proposals: (rules) => ruleProposals(rules, { fetchImpl, env: KEYED, nowMs: (TC + 60) * 1000, deadlineMs: 300 }) };
};

test("a batch with a market on record is proven by its own source, Pyth's archive, at the build and at the send", async () => {
  forgetPythAnswers();
  const ladderYes = { action: "resolve", market: marketAddress(records[0].marketId), side: "yes" };
  const catalogYes = { action: "resolve", market: marketAddress(CATALOG.marketId), side: "yes" };
  const catalogNo = { ...catalogYes, side: "no" };

  const built = await creatorTickets([ladderYes, catalogYes], mixedChain());
  assert.equal(built.ok, true, JSON.stringify(built));

  forgetPythAnswers();
  const wrong = await creatorTickets([ladderYes, catalogNo], mixedChain());
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /^«SOL above \$60 at 18:00 UTC on 8 Dec 2026\?»: its rule's price gives Yes, not No/);

  forgetPythAnswers();
  const sent = [];
  const answer = await relaySignedMany([ladderYes, catalogNo], ["AAAA", "AAAA"], async (s) => void sent.push(s), mixedChain());
  assert.equal(answer.value[0].message, "The signed transaction does not read.", "the ladder row went on");
  assert.equal(answer.value[1].code, "ORDER_REFUSED");
  assert.ok(answer.value[1].message.includes(CATALOG.question));
  assert.deepEqual(sent, []);
});

test("a proof that times out at the send holds its row, with why; the others go on", async () => {
  forgetPythAnswers();
  const sent = [];
  const answer = await relaySignedMany(
    [
      { action: "resolve", market: marketAddress(records[0].marketId), side: "yes" },
      { action: "resolve", market: marketAddress(CATALOG.marketId), side: "yes" },
    ],
    ["AAAA", "AAAA"],
    async (s) => void sent.push(s),
    mixedChain({ pythNever: true }),
  );
  assert.equal(answer.ok, true);
  assert.equal(answer.value[0].message, "The signed transaction does not read.", "the proven row went on");
  assert.equal(answer.value[1].code, "ORDER_REFUSED");
  assert.match(answer.value[1].message, /^«SOL above \$60 at 18:00 UTC on 8 Dec 2026\?»: its rule's price source proposes no result \(timeout\)/);
  assert.deepEqual(sent, []);
});

test("signed bytes swapped between two rows: each is refused by the byte check, nothing is sent", async () => {
  const requests = [
    { action: "resolve", market: marketAddress(records[0].marketId), side: "yes" },
    { action: "resolve", market: marketAddress(records[2].marketId), side: "no" },
  ];
  const built = await creatorTickets(requests, fakeChain);
  assert.equal(built.ok, true, JSON.stringify(built));
  const [first, second] = built.value.tickets.map((t) => t.transaction);
  const sent = [];
  const swapped = await relaySignedMany(requests, [second, first], async (s) => void sent.push(s), fakeChain);
  for (const row of swapped.value) {
    assert.equal(row.code, "ORDER_REFUSED");
    assert.match(row.message, /^The signed transaction is not the one built/);
  }
  const inPlace = await relaySignedMany(requests, [first, second], async (s) => void sent.push(s), fakeChain);
  for (const row of inPlace.value) assert.equal(row.code, "SIGNATURE_INVALID", "in place, the bytes pass and only the missing signature stops them");
  assert.deepEqual(sent, []);
});

test("each row gets its own proposal when awaiting and other rows are mixed", () => {
  const p = (side) => ({ kind: "phoenix", side });
  assert.deepEqual(proposalsOfRows([false, true, false, true, true], [p("yes"), p("no"), null]), [null, p("yes"), null, p("no"), null]);
  assert.deepEqual(proposalsOfRows([true, false, true], [p("no")]), [p("no"), null, null], "a short read leaves the rest without one");
  assert.deepEqual(proposalsOfRows([false, false], []), [null, null]);
});

/* ------------------------------------------------------------------ the ladder on a chosen day */

test("a ladder on a chosen day: its end, its levels and chances with the hours to it, its record read back", () => {
  assert.equal(ladderEndOn("2026-12-09"), "2026-12-09T20:00:00Z");
  assert.equal(ladderEndOn("2027-02-28"), "2027-02-28T20:00:00Z");
  assert.equal(ladderEndOn("2026-02-30"), null);
  assert.equal(ladderEndOn("9.12.2026"), null);

  const now = Date.parse("2026-12-06T14:40:00Z");
  const endsAt = ladderEndOn("2026-12-09");
  const coin = ladderCoin("SOL", 61.25, 0.008, endsAt, now);
  assert.ok(Math.abs(coin.hours - (Date.parse(endsAt) - now) / 3_600_000) < 1e-9, "hours to the chosen end");
  const today = ladderCoin("SOL", 61.25, 0.008, "2026-12-06T20:00:00Z", now);
  assert.ok(coin.step > today.step, "a farther end spreads the levels wider");
  for (const row of coin.rows) {
    assert.equal(row.record.question, `SOL above ${row.threshold} at 20:00 UTC on 9 Dec 2026?`);
    const back = ladderRecordOf(row.record.question, endSeconds(row.record));
    assert.equal(back.marketId, row.record.marketId);
    assert.equal(phoenixRuleOf(back.rule).atSeconds, Date.parse(endsAt) / 1000, "Phoenix is asked for that day's moment");
  }
  assert.equal(ladderCoin("SOL", 61.25, 0.008, ladderEndOn("2026-12-05"), now), null, "a day already past");
});

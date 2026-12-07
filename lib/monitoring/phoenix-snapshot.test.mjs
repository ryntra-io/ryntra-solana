import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import {
  decideSnapshotWatch,
  judgeExchangeSnapshot,
  marketsLoudAt,
  readExchangeSnapshotRaw,
  SNAPSHOT_URL,
  UNREACHABLE_ALERT_RUNS,
  UNREACHABLE_RUNS,
  watchPhoenixSnapshot,
  WATCH_KEY,
} from "./phoenix-snapshot.ts";

/* Phoenix's own snapshot of 06.12.2026, cut to two markets (SOL, BTC) and every spot collateral. */
const LIVE = JSON.parse(readFileSync(new URL("../phoenix/fixtures/exchange-snapshot-2026-12-06.json", import.meta.url), "utf8"));
const copy = () => structuredClone(LIVE);
const indexOf = (snapshot, list, symbol) => snapshot[list].findIndex((entry) => entry.symbol === symbol);
const read = (raw) => ({ ok: true, raw });
const OFFLINE = { ok: false, reason: "getaddrinfo ENOTFOUND perp-api.phoenix.trade" };

/** The SOL market copied into `count` markets of their own names: a snapshot the size Phoenix serves today. */
function wide(count) {
  const raw = copy();
  const sol = raw.markets[indexOf(raw, "markets", "SOL")];
  raw.markets = Array.from({ length: count }, (_, index) => ({ ...structuredClone(sol), symbol: `M${index}` }));
  return raw;
}

function recorder() {
  const told = [];
  return {
    told,
    notify: {
      alert: async (text) => void told.push({ level: "alert", text }),
      note: async (text) => void told.push({ level: "note", text }),
    },
  };
}

async function run(store, raw, notify, minute) {
  const source = raw === OFFLINE ? OFFLINE : read(raw);
  return watchPhoenixSnapshot(store, Date.parse("2026-12-06T12:00:00Z") + minute * 300_000, { notify, read: async () => source });
}

test("a whole snapshot is quiet: counted, nothing set aside, nothing told", async () => {
  const verdict = judgeExchangeSnapshot(read(copy()));
  assert.equal(verdict.kind, "ok");
  assert.deepEqual(verdict.sent, { markets: 2, collaterals: LIVE.spotCollaterals.length });
  assert.deepEqual(verdict.parsed, verdict.sent);
  assert.deepEqual(verdict.drift, []);

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, copy(), notify, 0);
  await run(store, copy(), notify, 1);
  assert.deepEqual(told, []);
});

test("an unknown exchange-wide field is one alert naming its path; the same failure again tells nothing more", async () => {
  const broken = () => {
    const raw = copy();
    raw.slot = null;
    raw.exchange.usdcMint = 42;
    return raw;
  };
  const verdict = judgeExchangeSnapshot(read(broken()));
  assert.equal(verdict.kind, "refused");
  assert.ok(verdict.paths.includes("slot"));
  assert.ok(verdict.paths.includes("exchange.usdcMint"));

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, copy(), notify, 0);
  await run(store, broken(), notify, 1);
  await run(store, broken(), notify, 2);
  await run(store, broken(), notify, 3);
  assert.equal(told.length, 1);
  assert.equal(told[0].level, "alert");
  assert.match(told[0].text, /no longer fits the SDK/);
  assert.match(told[0].text, /slot/);
  assert.match(told[0].text, /exchange\.usdcMint/);
});

test("when the snapshot parses again, one note says it passed", async () => {
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const broken = copy();
  broken.slot = null;
  await run(store, broken, notify, 0);
  await run(store, copy(), notify, 1);
  await run(store, copy(), notify, 2);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note"]);
  assert.match(told[1].text, /parses again/);
  assert.match(told[1].text, /slot/);
  assert.equal((await store.collection("monitoringTriggers").get(WATCH_KEY)).format, "ok");
});

test("one market other than the main ones set aside is quiet", async () => {
  const raw = copy();
  const other = raw.markets[indexOf(raw, "markets", "BTC")];
  other.symbol = "HYPE";
  other.openInterestCapBaseLots = 1.5e30;
  const verdict = judgeExchangeSnapshot(read(raw));
  assert.equal(verdict.kind, "ok");
  assert.equal(verdict.marketsSetAside, 1);
  assert.equal(verdict.parsed.markets, 1);
  assert.deepEqual(verdict.mainSetAside, []);
  assert.match(verdict.drift[0], /^market HYPE left out/);

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, raw, notify, 0);
  assert.deepEqual(told, []);
});

test("one or two collaterals set aside are quiet; three are an alert", () => {
  const raw = copy();
  const symbols = raw.spotCollaterals.filter((entry) => entry.spot).map((entry) => entry.symbol);
  assert.ok(symbols.length >= 3, "the fixture holds three spot collaterals at least");
  const breakSome = (count) => {
    const next = copy();
    for (const symbol of symbols.slice(0, count)) next.spotCollaterals[indexOf(next, "spotCollaterals", symbol)].spot.currGlobalBalance = "12.5";
    return judgeExchangeSnapshot(read(next));
  };
  assert.equal(breakSome(1).kind, "ok");
  assert.equal(breakSome(2).kind, "ok");
  const three = breakSome(3);
  assert.equal(three.kind, "drift");
  assert.equal(three.collateralsSetAside, 3);
});

test("a noticeable share of markets set aside is one alert with what was set aside", async () => {
  assert.equal(marketsLoudAt(2), 2);
  assert.equal(marketsLoudAt(115), 6);
  const raw = wide(115);
  for (const index of [3, 7, 11, 19, 23, 42]) raw.markets[index].openInterestCapBaseLots = 1.5e30;
  const verdict = judgeExchangeSnapshot(read(raw));
  assert.equal(verdict.kind, "drift");
  assert.equal(verdict.marketsSetAside, 6);
  assert.equal(verdict.parsed.markets, 109);

  const fewer = wide(115);
  for (const index of [3, 7, 11, 19, 23]) fewer.markets[index].openInterestCapBaseLots = 1.5e30;
  assert.equal(judgeExchangeSnapshot(read(fewer)).kind, "ok");

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, raw, notify, 0);
  await run(store, raw, notify, 1);
  assert.equal(told.length, 1);
  assert.equal(told[0].level, "alert");
  assert.match(told[0].text, /6 of 115 markets/);
  assert.match(told[0].text, /market M3 left out/);
});

test("Phoenix not answering is its own quiet note, after several checks, once; it never clears a format alert", async () => {
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const broken = copy();
  broken.slot = null;
  await run(store, broken, notify, 0);
  for (let minute = 1; minute <= UNREACHABLE_RUNS + 2; minute += 1) await run(store, OFFLINE, notify, minute);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note"]);
  assert.match(told[1].text, /has not answered for 3 checks/);
  assert.doesNotMatch(told[1].text, /SDK/);
  /* It answers, still broken: no new alert, one line that it answers again. */
  await run(store, broken, notify, 10);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note", "note"]);
  assert.match(told[2].text, /answers again/);
  assert.equal((await store.collection("monitoringTriggers").get(WATCH_KEY)).format, "refused");
});

test("a short network blip tells nothing", async () => {
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, copy(), notify, 0);
  for (let minute = 1; minute < UNREACHABLE_RUNS; minute += 1) await run(store, OFFLINE, notify, minute);
  await run(store, copy(), notify, UNREACHABLE_RUNS);
  assert.deepEqual(told, []);
});

test("decideSnapshotWatch writes only when something changed", () => {
  const ok = judgeExchangeSnapshot(read(copy()));
  const first = decideSnapshotWatch(undefined, ok, "2026-12-06T12:00:00.000Z");
  assert.equal(first.changed, true);
  const again = decideSnapshotWatch(first.next, ok, "2026-12-06T12:05:00.000Z");
  assert.equal(again.changed, false);
  assert.deepEqual(again.notices, []);
});

test("the read asks the order ticket's address and never throws", async () => {
  const asked = [];
  const answered = await readExchangeSnapshotRaw(async (url) => {
    asked.push(url);
    return new Response(JSON.stringify({ slot: "1" }), { status: 200 });
  });
  assert.deepEqual(asked, [SNAPSHOT_URL]);
  assert.equal(SNAPSHOT_URL, "https://perp-api.phoenix.trade/v1/exchange/snapshot");
  assert.deepEqual(answered, { ok: true, raw: { slot: "1" } });

  let calls = 0;
  const failed = await readExchangeSnapshotRaw(async () => {
    calls += 1;
    throw new Error("fetch failed");
  });
  assert.equal(calls, 2, "asked twice, as the order ticket does");
  assert.deepEqual(failed, { ok: false, reason: "fetch failed" });
  assert.deepEqual(await readExchangeSnapshotRaw(async () => new Response("", { status: 502 })), { ok: false, reason: "HTTP 502" });
});

const answering = (status, body = "") => async () => new Response(body, { status });
const at = (minute) => Date.parse("2026-12-06T12:00:00Z") + minute * 300_000;

test("a lasting refusal is told apart from a passing one", async () => {
  for (const status of [400, 403, 404, 410]) {
    assert.deepEqual(await readExchangeSnapshotRaw(answering(status)), { ok: false, reason: `HTTP ${status}`, refused: true });
  }
  for (const status of [408, 429, 500, 503]) {
    assert.deepEqual(await readExchangeSnapshotRaw(answering(status)), { ok: false, reason: `HTTP ${status}` });
  }
  assert.deepEqual(await readExchangeSnapshotRaw(answering(200, "<html>moved</html>")), { ok: false, reason: "not JSON", refused: true });
});

test("a snapshot address that answers 404 is a refused verdict and one real alert", async () => {
  let asks = 0;
  const gone = async () => {
    asks += 1;
    return new Response("Not Found", { status: 404 });
  };
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const verdict = await watchPhoenixSnapshot(store, at(0), { notify, read: () => readExchangeSnapshotRaw(gone) });
  assert.equal(verdict.kind, "refused");
  assert.deepEqual(verdict.paths, ["HTTP 404"]);
  assert.equal(asks, 4, "two reads of two attempts, as the order ticket retries");
  await watchPhoenixSnapshot(store, at(1), { notify, read: () => readExchangeSnapshotRaw(gone) });
  assert.equal(told.length, 1);
  assert.equal(told[0].level, "alert");
  assert.match(told[0].text, /HTTP 404/);
  assert.match(told[0].text, /futures orders are refused/);

  await run(store, copy(), notify, 2);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note"]);
  assert.match(told[1].text, /parses again/);
  assert.match(told[1].text, /answered HTTP 404/);
});

test("a 200 whose body is not JSON is a refused verdict and an alert", async () => {
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const verdict = await watchPhoenixSnapshot(store, at(0), {
    notify,
    read: () => readExchangeSnapshotRaw(answering(200, "<!doctype html><title>Just a moment</title>")),
  });
  assert.equal(verdict.kind, "refused");
  assert.deepEqual(verdict.paths, ["not JSON"]);
  assert.deepEqual(told.map((notice) => notice.level), ["alert"]);
  assert.match(told[0].text, /not JSON/);
});

test("503 for an hour is one note, then one alert — not twelve — and one line when it answers", async () => {
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const unavailable = () => readExchangeSnapshotRaw(answering(503));
  await run(store, copy(), notify, 0);
  for (let minute = 1; minute <= UNREACHABLE_ALERT_RUNS * 2; minute += 1) {
    const verdict = await watchPhoenixSnapshot(store, at(minute), { notify, read: unavailable });
    assert.equal(verdict.kind, "unreachable");
  }
  assert.deepEqual(told.map((notice) => notice.level), ["note", "alert"]);
  assert.match(told[0].text, /has not answered for 3 checks/);
  assert.match(told[1].text, /has not answered for 12 checks/);
  assert.match(told[1].text, /HTTP 503/);

  await run(store, copy(), notify, 100);
  assert.deepEqual(told.map((notice) => notice.level), ["note", "alert", "note"]);
  assert.match(told[2].text, /answers again/);
  const state = await store.collection("monitoringTriggers").get(WATCH_KEY);
  assert.equal(state.unreachableRuns, 0);
  assert.equal(state.unreachableAlerted, false);

  /* A second outage is told again. */
  for (let minute = 101; minute <= 100 + UNREACHABLE_ALERT_RUNS; minute += 1) {
    await watchPhoenixSnapshot(store, at(minute), { notify, read: unavailable });
  }
  assert.deepEqual(told.map((notice) => notice.level), ["note", "alert", "note", "note", "alert"]);
});

test("a failed parse followed by a good second read is no alert, as the order ticket passes on its retry", async () => {
  const broken = copy();
  broken.slot = null;
  const sources = [read(broken), read(copy())];
  let reads = 0;
  const flapping = async () => sources[Math.min(reads++, sources.length - 1)];
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const verdict = await watchPhoenixSnapshot(store, at(0), { notify, read: flapping });
  assert.equal(verdict.kind, "ok");
  assert.equal(reads, 2);
  assert.deepEqual(told, []);

  /* A good first read is not read again. */
  reads = 1;
  await watchPhoenixSnapshot(store, at(1), { notify, read: flapping });
  assert.equal(reads, 2);
});

test("a failed parse followed by no answer keeps the refusal", async () => {
  const broken = copy();
  broken.slot = null;
  const sources = [read(broken), OFFLINE];
  let reads = 0;
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  const verdict = await watchPhoenixSnapshot(store, at(0), { notify, read: async () => sources[reads++] });
  assert.equal(verdict.kind, "refused");
  assert.ok(verdict.paths.includes("slot"));
  assert.deepEqual(told.map((notice) => notice.level), ["alert"]);
});

test("zero markets is an alert, not ok", async () => {
  const raw = copy();
  raw.markets = [];
  const verdict = judgeExchangeSnapshot(read(raw));
  assert.equal(verdict.kind, "drift");
  assert.equal(verdict.parsed.markets, 0);

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, copy(), notify, 0);
  await run(store, raw, notify, 1);
  await run(store, raw, notify, 2);
  assert.deepEqual(told.map((notice) => notice.level), ["alert"]);
  assert.match(told[0].text, /no market the SDK can read/);
});

test("SOL set aside alone is an alert whatever the share", async () => {
  const raw = wide(115);
  raw.markets[0].symbol = "SOL";
  raw.markets[0].openInterestCapBaseLots = 1.5e30;
  const verdict = judgeExchangeSnapshot(read(raw));
  assert.equal(verdict.marketsSetAside, 1);
  assert.ok(verdict.marketsSetAside < marketsLoudAt(115));
  assert.equal(verdict.kind, "drift");
  assert.deepEqual(verdict.mainSetAside, ["SOL"]);

  const fixture = copy();
  fixture.markets[indexOf(fixture, "markets", "BTC")].openInterestCapBaseLots = 1.5e30;
  assert.deepEqual(judgeExchangeSnapshot(read(fixture)).mainSetAside, ["BTC"]);

  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, raw, notify, 0);
  await run(store, raw, notify, 1);
  assert.deepEqual(told.map((notice) => notice.level), ["alert"]);
  assert.match(told[0].text, /Main markets set aside: SOL/);
});

test("a drift that widens is told again: twice as many set aside, or a main market newly gone", async () => {
  const setAside = (indexes, solToo = false) => {
    const raw = wide(115);
    raw.markets[100].symbol = "SOL";
    for (const index of indexes) raw.markets[index].openInterestCapBaseLots = 1.5e30;
    if (solToo) raw.markets[100].openInterestCapBaseLots = 1.5e30;
    return raw;
  };
  const six = [3, 7, 11, 19, 23, 42];
  const nine = [...six, 50, 51, 52];
  const twelve = [...nine, 53, 54, 55];
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, setAside(six), notify, 0);
  await run(store, setAside(nine), notify, 1);
  assert.equal(told.length, 1);
  await run(store, setAside(twelve), notify, 2);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "alert"]);
  assert.match(told[1].text, /wider than last told/);
  assert.match(told[1].text, /12 of 115 markets/);
  await run(store, setAside(twelve), notify, 3);
  await run(store, setAside([...twelve, 56]), notify, 4);
  assert.equal(told.length, 2);
  await run(store, setAside([...twelve, 56], true), notify, 5);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "alert", "alert"]);
  assert.match(told[2].text, /Main markets set aside: SOL/);
  await run(store, setAside([...twelve, 56], true), notify, 6);
  assert.equal(told.length, 3);
});

test("a drift that passes is one note, and the next drift is told from the start", async () => {
  const raw = wide(115);
  for (const index of [3, 7, 11, 19, 23, 42]) raw.markets[index].openInterestCapBaseLots = 1.5e30;
  const store = createMemoryGuardStore();
  const { told, notify } = recorder();
  await run(store, raw, notify, 0);
  await run(store, wide(115), notify, 1);
  await run(store, wide(115), notify, 2);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note"]);
  assert.match(told[1].text, /parses again/);
  assert.match(told[1].text, /6 of 115 markets/);
  const state = await store.collection("monitoringTriggers").get(WATCH_KEY);
  assert.equal(state.format, "ok");
  assert.equal(state.toldSetAside, 0);
  await run(store, raw, notify, 3);
  assert.deepEqual(told.map((notice) => notice.level), ["alert", "note", "alert"]);
});

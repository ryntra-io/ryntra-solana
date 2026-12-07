// The shelf's one read of the brief: what an ask and an answer make of what is on screen, and that the day's analysis
// and the screener hold the same read through the same hook.
//   node --test terminal/futures/brief/brief.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { inputFrom } from "../../../lib/futures-brief/assemble.ts";
import { briefFrom } from "../../../lib/futures-brief/brief.ts";
import { restUntil, staleSince, tableStateOf } from "../screener/view.ts";
import { viewOfRead } from "../today/state.ts";
import { NOTHING_READ, RISK_DEFAULT_USD, answered, asking, briefHref } from "./answer.ts";

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`../../../lib/futures-brief/fixtures/${name}.json.gz`, import.meta.url))));
const SNAPSHOT = load("snapshot");
const LIVE = { ...briefFrom(inputFrom(SNAPSHOT, { sizeUsd: 10_000, riskUsd: 100 })), retryAfterSeconds: null };
const SHORT = { ...briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, { sizeUsd: 10_000, riskUsd: 100 })), retryAfterSeconds: 20 };
const NO_HEADERS = { date: null, age: null };
const source = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("nothing asked is nothing read: the day's analysis waits for its press, the screener holds its bones", () => {
  assert.equal(NOTHING_READ.status, "idle");
  assert.deepEqual(viewOfRead(NOTHING_READ), { kind: "before" });
  assert.deepEqual(tableStateOf(NOTHING_READ), { kind: "loading" });
  const first = asking(NOTHING_READ);
  assert.deepEqual([first.status, first.busy], ["reading", true]);
  assert.deepEqual(viewOfRead(first), { kind: "before" }, "the first read under way: what was shown stays");
  assert.deepEqual(tableStateOf(first), { kind: "loading" });
});

test("one answer serves both views: the day's candidates and the screener's rows are the same read", () => {
  const now = LIVE.computedAt + 5_000;
  const read = answered(asking(NOTHING_READ), LIVE, 250, now, NO_HEADERS);
  assert.deepEqual([read.status, read.busy, read.riskUsd, read.receivedAt], ["ready", false, 250, now]);
  assert.equal(read.readAt, LIVE.computedAt, "the reading's own time, on this clock");
  const view = viewOfRead(read);
  assert.equal(view.kind, LIVE.candidates.length ? "candidates" : "stand");
  assert.equal(view.brief, read.brief);
  assert.deepEqual(tableStateOf(read), { kind: "live" });
  assert.equal(staleSince(read), null);
});

test("an ask over an answer keeps the answer on screen; a failed one keeps it too and says so", () => {
  const now = LIVE.computedAt + 5_000;
  const had = answered(asking(NOTHING_READ), LIVE, 100, now, NO_HEADERS);
  const again = asking(had);
  assert.deepEqual([again.status, again.busy, again.brief], ["ready", true, had.brief]);
  const failed = answered(again, { error: { code: "PHOENIX_UNAVAILABLE" } }, 100, now + 60_000, NO_HEADERS);
  assert.deepEqual([failed.status, failed.busy, failed.brief, failed.receivedAt], ["failed", false, had.brief, now]);
  assert.equal(staleSince(failed), LIVE.computedAt, "the screener keeps the rows and says since when");
  assert.deepEqual(viewOfRead(failed), { kind: "failed" }, "the day's analysis says the answer did not come");
  assert.deepEqual(tableStateOf(answered(asking(NOTHING_READ), null, 100, now, NO_HEADERS)), { kind: "failed" });
});

test("too little read rests the same seconds on both views", () => {
  const now = SHORT.computedAt + 1_000;
  const read = answered(asking(NOTHING_READ), SHORT, 100, now, NO_HEADERS);
  const view = viewOfRead(read);
  assert.equal(view.kind, "short");
  assert.equal(view.retryAt, now + 20_000);
  assert.equal(restUntil(read), now + 20_000);
});

test("a reading is never dated later than its answer came, whatever the clocks say", () => {
  const read = answered(NOTHING_READ, LIVE, 100, LIVE.computedAt - 30_000, NO_HEADERS);
  assert.equal(read.readAt, LIVE.computedAt - 30_000);
});

test("both views ask through the one hook, for the risk the device keeps", () => {
  assert.equal(RISK_DEFAULT_USD, 100);
  assert.equal(briefHref(RISK_DEFAULT_USD), "/api/solana/futures/brief?risk=100");
  const hook = source("./useBrief.ts");
  assert.match(hook, /if \(inflight && inflight\.riskUsd === riskUsd\) return inflight\.done;/, "the same ask under way is joined, not sent twice");
  assert.match(hook, /startRefresh\(/, "a view that keeps itself fresh goes by the one rule");
  assert.equal((hook.match(/fetch\(/g) ?? []).length, 1, "one place asks the route");
  for (const file of ["../today/TodayScreen.tsx", "../screener/ScreenerScreen.tsx"]) assert.match(source(file), /from '\.\.\/brief\/useBrief'/, file);
  assert.match(source("../screener/ScreenerScreen.tsx"), /useBrief\(\{ auto: true \}\)/, "the screener keeps itself fresh while seen");
  assert.match(source("../today/TodayScreen.tsx"), /const read = useBrief\(\);/, "the day's analysis asks on a press");
  for (const gone of ["../today/useBrief.ts", "../screener/useBrief.ts", "../screener/refresh.ts"]) assert.ok(!existsSync(new URL(gone, import.meta.url)), `${gone} is the shared one now`);
  for (const file of ["../today/TodayScreen.tsx", "../today/useReading.ts", "../screener/ScreenerScreen.tsx"]) assert.doesNotMatch(source(file), /futures\/brief['"`?]/, `${file} asks the route nowhere else`);
});

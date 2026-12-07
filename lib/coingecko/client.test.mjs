import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { COINGECKO_API_KEY_ENV } from "./access.ts";
import { createCallBudget } from "./budget.ts";
import { coingeckoGet, coingeckoRead, readOnchainPro, resetCoingeckoClient, restKey } from "./client.server.ts";
import { createSharedCallBudget } from "./shared-budget.server.ts";

const KEY = "CG-test0key0value0000";
const KEYED = { [COINGECKO_API_KEY_ENV]: KEY };

/** A fetch that answers from `answers` by URL prefix and writes down every call. */
function fakeFetch(answers) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    for (const [prefix, answer] of answers) {
      if (String(url).startsWith(prefix)) {
        const a = typeof answer === "function" ? answer() : answer;
        if (a instanceof Error) throw a;
        return new Response(a.body === undefined ? "{}" : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers ?? {} });
      }
    }
    return new Response("{}", { status: 500 });
  };
  return { fetcher, calls };
}

const PRO = "https://pro-api.coingecko.com/api/v3";
const PUB = "https://api.coingecko.com/api/v3";

beforeEach(() => resetCoingeckoClient());
afterEach(() => resetCoingeckoClient());

test("with the key a read goes to the paid API with the key header; without it, to the public API with none", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { body: [1] }], [PUB, { body: [2] }]]);
  const paid = await coingeckoGet("/derivatives", { env: KEYED, fetcher });
  assert.deepEqual(paid, { ok: true, body: [1], plan: "pro" });
  assert.equal(calls[0].url, `${PRO}/derivatives`);
  assert.equal(calls[0].headers["x-cg-pro-api-key"], KEY);
  const free = await coingeckoGet("/derivatives", { env: {}, fetcher });
  assert.deepEqual(free, { ok: true, body: [2], plan: "public" });
  assert.equal(calls[1].url, `${PUB}/derivatives`);
  assert.equal(calls[1].headers["x-cg-pro-api-key"], undefined);
});

test("an on-chain path on the keyless way goes to GeckoTerminal's public API", async () => {
  const { fetcher, calls } = fakeFetch([["https://api.geckoterminal.com/api/v2/", { body: { data: [] } }]]);
  const answer = await coingeckoGet("/onchain/networks/solana/trending_pools", { env: {}, fetcher });
  assert.equal(answer.ok, true);
  assert.equal(calls[0].url, "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools");
});

test("a paid-only read without the key is a quiet NEEDS_KEY, asked of nobody", async () => {
  const { fetcher, calls } = fakeFetch([]);
  const answer = await coingeckoGet("/news", { env: {}, fetcher, needsKey: true });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "NEEDS_KEY");
  assert.equal(calls.length, 0);
});

test("a 429 on the paid way: its Retry-After pauses the paid way, the read takes the keyless spare", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { status: 429, headers: { "retry-after": "20" } }], [PUB, { body: ["spare"] }]]);
  const first = await coingeckoGet("/derivatives", { env: KEYED, fetcher });
  assert.deepEqual(first, { ok: true, body: ["spare"], plan: "public" });
  assert.deepEqual(calls.map((c) => c.url), [`${PRO}/derivatives`, `${PUB}/derivatives`]);
  await coingeckoGet("/derivatives/exchanges/phoenix", { env: KEYED, fetcher });
  assert.equal(calls[2].url, `${PUB}/derivatives/exchanges/phoenix`, "inside the pause the paid way is not asked");
});

test("a refused key rests the paid way and its reason never carries the key", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { status: 401 }], [PUB, { status: 500 }]]);
  const answer = await coingeckoGet("/derivatives", { env: KEYED, fetcher });
  assert.equal(answer.ok, false);
  assert.ok(!JSON.stringify(answer).includes(KEY));
  await coingeckoGet("/derivatives", { env: KEYED, fetcher });
  assert.ok(!calls.slice(2).some((c) => c.url.startsWith(PRO)), "the refused key is not asked again at once");
});

test("the paid budget spent: the keyless spare answers; a paid-only read says how long to wait", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { body: ["paid"] }], [PUB, { body: ["spare"] }]]);
  const budget = createCallBudget({ perMinute: 1, perDay: 100, reserve: 0 });
  assert.equal((await coingeckoGet("/a", { env: KEYED, fetcher, budget })).plan, "pro");
  assert.equal((await coingeckoGet("/b", { env: KEYED, fetcher, budget })).plan, "public");
  const only = await coingeckoGet("/news", { env: KEYED, fetcher, budget, needsKey: true });
  assert.equal(only.code, "RATE_LIMITED");
  assert.ok(only.retryAfterMs > 0);
  assert.equal(calls.length, 2);
});

test("one read per question: many asking at once are one call, and a fresh value is answered from memory", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let count = 0;
  const fetcher = async () => {
    count += 1;
    await gate;
    return new Response(JSON.stringify({ n: 7 }), { status: 200 });
  };
  const parse = (body) => body.n;
  const reads = Array.from({ length: 5 }, () => coingeckoRead("/one", { ttlMs: 60_000, heldMs: 60_000, parse, env: KEYED, fetcher }));
  release();
  const answers = await Promise.all(reads);
  assert.equal(count, 1);
  for (const answer of answers) assert.equal(answer.value, 7);
  const again = await coingeckoRead("/one", { ttlMs: 60_000, heldMs: 60_000, parse, env: KEYED, fetcher });
  assert.equal(again.stale, false);
  assert.equal(count, 1);
});

test("a failed fresh read answers the last good value, stated stale with its own time; unknown never becomes zero", async () => {
  let fail = false;
  const fetcher = async () => (fail ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ n: 3 }), { status: 200 }));
  const parse = (body) => (typeof body.n === "number" ? body.n : null);
  const first = await coingeckoRead("/held", { ttlMs: 1, heldMs: 60_000, parse, env: KEYED, fetcher });
  assert.equal(first.value, 3);
  await new Promise((resolve) => setTimeout(resolve, 5));
  fail = true;
  const second = await coingeckoRead("/held", { ttlMs: 1, heldMs: 60_000, parse, env: KEYED, fetcher });
  assert.equal(second.ok, true);
  assert.equal(second.value, 3);
  assert.equal(second.stale, true);
  assert.equal(second.readAt, first.readAt);
  const unread = await coingeckoRead("/never", { ttlMs: 1, heldMs: 60_000, parse, env: KEYED, fetcher });
  assert.equal(unread.ok, false);
});

test("a record CoinGecko does not have is not asked again for an hour", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { status: 404 }]]);
  const parse = () => 1;
  const a = await coingeckoRead("/derivatives/exchanges/drift_protocol?include_tickers=unexpired", { ttlMs: 1, heldMs: 1, parse, env: KEYED, fetcher });
  const b = await coingeckoRead("/derivatives/exchanges/drift_protocol?include_tickers=unexpired", { ttlMs: 1, heldMs: 1, parse, env: KEYED, fetcher });
  assert.equal(a.code, "NOT_FOUND");
  assert.equal(b.code, "NOT_FOUND");
  assert.equal(calls.length, 1);
});

test("the paid on-chain read: none without the key (the caller's own keyless way), the paid answer with it", async () => {
  const url = "https://api.geckoterminal.com/api/v2/networks/solana/tokens/M/pools?page=1";
  const { fetcher, calls } = fakeFetch([[PRO, { body: { data: ["paid"] } }]]);
  assert.equal(await readOnchainPro(url, { env: {}, fetcher }), null);
  assert.equal(calls.length, 0);
  const paid = await readOnchainPro(url, { env: KEYED, fetcher });
  assert.deepEqual(paid, { ok: true, body: { data: ["paid"] } });
  assert.equal(calls[0].url, "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/M/pools?page=1");
  resetCoingeckoClient();
  const down = fakeFetch([[PRO, { status: 502 }]]);
  assert.equal(await readOnchainPro(url, { env: KEYED, fetcher: down.fetcher }), null, "a failing paid way hands the read back to the keyless one");
});

/* ------------------------------------------------------------------ the budget inside the read; the shared count */

/** The memory store, said to be the one every instance shares — as the deployment's Postgres store is. */
function sharedStore() {
  return { ...createMemoryGuardStore(), durability: "DURABLE_MULTI_WRITER" };
}

test("many asking the same address at once spend one call of the budget between them", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let count = 0;
  const fetcher = async () => {
    count += 1;
    await gate;
    return new Response(JSON.stringify(["paid"]), { status: 200 });
  };
  const budget = createCallBudget({ perMinute: 1, perDay: 100, reserve: 0 });
  const store = sharedStore();
  const shared = createSharedCallBudget(() => store, { perMinute: 100, perDay: 100, perMonth: 100, reserve: 0 });
  const reads = Array.from({ length: 5 }, () => coingeckoGet("/joined", { env: KEYED, fetcher, budget, shared }));
  release();
  const answers = await Promise.all(reads);
  assert.equal(count, 1);
  for (const answer of answers) assert.equal(answer.plan, "pro", "a budget of one call a minute served all five");
  assert.equal(budget.state().minute, 1);
  assert.deepEqual(await shared.state(), { minute: 1, day: 1, month: 1 }, "and one call in the count every instance shares");
});

test("the count every instance shares is spent: the keyless spare answers, and the paid way is not asked", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { body: ["paid"] }], [PUB, { body: ["spare"] }]]);
  const store = sharedStore();
  /* Two instances, each with room of its own in memory, one shared minute of two calls. */
  const one = { budget: createCallBudget({ perMinute: 100, perDay: 1_000, reserve: 0 }), shared: createSharedCallBudget(() => store, { perMinute: 2, perDay: 100, perMonth: 100, reserve: 0 }) };
  const two = { budget: createCallBudget({ perMinute: 100, perDay: 1_000, reserve: 0 }), shared: createSharedCallBudget(() => store, { perMinute: 2, perDay: 100, perMonth: 100, reserve: 0 }) };
  assert.equal((await coingeckoGet("/a", { env: KEYED, fetcher, ...one })).plan, "pro");
  assert.equal((await coingeckoGet("/b", { env: KEYED, fetcher, ...two })).plan, "pro");
  assert.equal((await coingeckoGet("/c", { env: KEYED, fetcher, ...one })).plan, "public", "the third call of the minute, whichever instance asks");
  assert.equal((await coingeckoGet("/d", { env: KEYED, fetcher, ...two })).plan, "public");
  const only = await coingeckoGet("/news", { env: KEYED, fetcher, needsKey: true, ...one });
  assert.equal(only.code, "RATE_LIMITED");
  assert.ok(only.retryAfterMs > 0 && only.retryAfterMs <= 60_000);
  assert.deepEqual(calls.map((c) => c.url), [`${PRO}/a`, `${PRO}/b`, `${PUB}/c`, `${PUB}/d`]);
});

test("a shared count that fails never blocks a read: the paid way answers on the instance's own count", async () => {
  const { fetcher, calls } = fakeFetch([[PRO, { body: ["paid"] }]]);
  const shared = createSharedCallBudget(() => {
    throw new Error("the store is down");
  });
  const answer = await coingeckoGet("/derivatives", { env: KEYED, fetcher, shared });
  assert.deepEqual(answer, { ok: true, body: ["paid"], plan: "pro" });
  assert.equal(calls.length, 1);
  const none = await coingeckoGet("/derivatives/exchanges/phoenix", { env: KEYED, fetcher, shared: null });
  assert.equal(none.plan, "pro", "no shared count at all — the instance's own");
});

/* ------------------------------------------------------------------ a path rests on its own */

test("the kind of a path: its query and its identifiers left out", () => {
  const pool = "Pool111111111111111111111111111111111111111";
  const other = "Pool222222222222222222222222222222222222222";
  assert.equal(restKey(`${PRO}/onchain/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5`), "/api/v3/onchain/networks/solana/pools/*/ohlcv/minute");
  assert.equal(restKey(`${PRO}/onchain/networks/solana/pools/${pool}/ohlcv/minute`), restKey(`${PRO}/onchain/networks/solana/pools/${other}/ohlcv/minute?x=1`));
  assert.equal(restKey(`${PRO}/onchain/networks/solana/pools/multi/${pool},${other}`), "/api/v3/onchain/networks/solana/pools/multi/*");
  assert.notEqual(restKey(`${PRO}/onchain/networks/solana/pools/${pool}/trades`), restKey(`${PRO}/onchain/networks/solana/pools/${pool}/ohlcv/minute`));
  assert.equal(restKey(`${PRO}/news?page=2`), "/api/v3/news");
  assert.notEqual(restKey(`${PRO}/derivatives/exchanges/phoenix`), restKey(`${PRO}/derivatives/exchanges/pacifica`));
});

test("a refusal of one kind of read rests that kind only: the charts keep the paid way", async () => {
  const pool = "Pool111111111111111111111111111111111111111";
  const other = "Pool222222222222222222222222222222222222222";
  const chart = (address) => `https://api.geckoterminal.com/api/v2/networks/solana/pools/${address}/ohlcv/minute?aggregate=5`;
  const { fetcher, calls } = fakeFetch([[`${PRO}/news`, { status: 401 }], [`${PRO}/onchain/networks/solana/pools/${pool}/trades`, { status: 403 }], [PRO, { body: { data: ["paid"] } }]]);
  const news = await coingeckoGet("/news", { env: KEYED, fetcher, needsKey: true });
  assert.equal(news.code, "REFUSED");
  assert.ok(!JSON.stringify(news).includes(KEY));
  assert.deepEqual(await readOnchainPro(chart(pool), { env: KEYED, fetcher, priority: "chart" }), { ok: true, body: { data: ["paid"] } }, "a plan that does not serve the news still serves the chart");
  const again = await coingeckoGet("/news?page=2", { env: KEYED, fetcher, needsKey: true });
  assert.equal(again.code, "REFUSED");
  assert.equal(calls.filter((c) => c.url.startsWith(`${PRO}/news`)).length, 1, "the refused kind is not asked again at once");
  /* The same on the on-chain side: the trades refused for every pool, the bars of every pool still paid. */
  const trades = (address) => `https://api.geckoterminal.com/api/v2/networks/solana/pools/${address}/trades`;
  assert.equal(await readOnchainPro(trades(pool), { env: KEYED, fetcher }), null);
  const before = calls.length;
  assert.equal(await readOnchainPro(trades(other), { env: KEYED, fetcher }), null, "the same kind of read, another pool — resting");
  assert.equal(calls.length, before);
  assert.equal((await readOnchainPro(chart(other), { env: KEYED, fetcher, priority: "chart" })).ok, true);
});

test("a paid 5xx or an answer that did not come rests that path: the next read goes keyless at once", async () => {
  const { fetcher, calls } = fakeFetch([[`${PRO}/slow`, new Error("timeout")], [`${PRO}/broken`, { status: 503 }], [PRO, { body: ["paid"] }], [PUB, { body: ["spare"] }]]);
  assert.equal((await coingeckoGet("/broken?page=1", { env: KEYED, fetcher })).plan, "public");
  assert.equal((await coingeckoGet("/broken?page=2", { env: KEYED, fetcher })).plan, "public");
  assert.equal(calls.filter((c) => c.url.startsWith(`${PRO}/broken`)).length, 1, "the failed path is asked of the paid way once");
  assert.equal((await coingeckoGet("/slow", { env: KEYED, fetcher })).plan, "public");
  assert.equal((await coingeckoGet("/slow", { env: KEYED, fetcher })).plan, "public");
  assert.equal(calls.filter((c) => c.url.startsWith(`${PRO}/slow`)).length, 1);
  assert.equal((await coingeckoGet("/fine", { env: KEYED, fetcher })).plan, "pro", "another path is not resting");
  const only = await coingeckoGet("/broken", { env: KEYED, fetcher, needsKey: true });
  assert.equal(only.code, "UNREACHABLE", "a paid-only read of a resting path says so, and asks nobody");
  assert.equal(calls.filter((c) => c.url.startsWith(`${PRO}/broken`)).length, 1);
});

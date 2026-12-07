import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { getJson, resetSpotCandleCaches } from "../spot/candles.server.ts";
import { readGeckoProDays, resetGeckoProDaysCache } from "../pro-pools/gecko-fallback.server.ts";
import { COINGECKO_API_KEY_ENV } from "./access.ts";
import { resetCoingeckoClient } from "./client.server.ts";

/* The server's GeckoTerminal reads go to the paid on-chain API with Ryntra's key; the keyless way stays the
   spare and stays as it was without the key. */

const KEY = "CG-test0key0value0000";
const PUBLIC = "https://api.geckoterminal.com/api/v2/networks/solana";
const PAID = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
const realFetch = globalThis.fetch;
let calls = [];
let paidStatus = 200;

beforeEach(() => {
  calls = [];
  paidStatus = 200;
  resetCoingeckoClient();
  resetSpotCandleCaches();
  resetGeckoProDaysCache();
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    calls.push({ url: href, key: init?.headers?.["x-cg-pro-api-key"] ?? null });
    if (href.startsWith(PAID)) return new Response(JSON.stringify({ data: [{ way: "paid" }] }), { status: paidStatus });
    return new Response(JSON.stringify({ data: [{ way: "public" }] }), { status: 200 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env[COINGECKO_API_KEY_ENV];
  resetCoingeckoClient();
  resetSpotCandleCaches();
  resetGeckoProDaysCache();
});

test("without the key the chart's read is the keyless one, unchanged", async () => {
  const answer = await getJson(`${PUBLIC}/pools/P/trades`);
  assert.deepEqual(answer, { ok: true, body: { data: [{ way: "public" }] } });
  assert.deepEqual(calls, [{ url: `${PUBLIC}/pools/P/trades`, key: null }]);
});

test("with the key the chart's read goes to the paid on-chain API with the key", async () => {
  process.env[COINGECKO_API_KEY_ENV] = KEY;
  const answer = await getJson(`${PUBLIC}/pools/P/ohlcv/minute?aggregate=5`);
  assert.deepEqual(answer, { ok: true, body: { data: [{ way: "paid" }] } });
  assert.deepEqual(calls, [{ url: `${PAID}/pools/P/ohlcv/minute?aggregate=5`, key: KEY }]);
});

test("the paid way failing, the keyless way answers the same read", async () => {
  process.env[COINGECKO_API_KEY_ENV] = KEY;
  paidStatus = 503;
  const answer = await getJson(`${PUBLIC}/tokens/M/pools?page=1`, "page");
  assert.deepEqual(answer, { ok: true, body: { data: [{ way: "public" }] } });
  assert.deepEqual(calls.map((c) => c.url), [`${PAID}/tokens/M/pools?page=1`, `${PUBLIC}/tokens/M/pools?page=1`]);
  assert.equal(calls[1].key, null, "the key never goes to the public API");
});

test("the DLMM Pro tail pools' day volumes: the paid batch with the key, the keyless batch without", async () => {
  const pool = "Pool111111111111111111111111111111111111111";
  const fetcher = (url, init) => globalThis.fetch(url, init);
  await readGeckoProDays([{ address: pool }], Date.now(), fetcher);
  assert.equal(calls[0].url, `${PUBLIC}/pools/multi/${pool}`);
  resetGeckoProDaysCache();
  calls = [];
  process.env[COINGECKO_API_KEY_ENV] = KEY;
  await readGeckoProDays([{ address: pool }], Date.now(), fetcher);
  assert.deepEqual(calls, [{ url: `${PAID}/pools/multi/${pool}`, key: KEY }]);
});

test("a paid batch the source has no record for keeps the day figures already held, as the keyless read does", async () => {
  const pool = "Pool111111111111111111111111111111111111111";
  const item = { attributes: { address: pool, volume_usd: { h24: "18420.55" }, transactions: { h24: { buys: 14, sells: 9, buyers: 11, sellers: 7 } } } };
  process.env[COINGECKO_API_KEY_ENV] = KEY;
  let status = 200;
  const asked = [];
  const fetcher = async (url) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ data: [item] }), { status });
  };
  const t0 = Date.now();
  const first = await readGeckoProDays([{ address: pool }], t0, fetcher);
  assert.equal(first.get(pool).stats.volume.usd, 18420.55);
  status = 404;
  const minute = 60_000;
  const second = await readGeckoProDays([{ address: pool }], t0 + 4 * minute, fetcher);
  assert.equal(second.get(pool).stats.volume.usd, 18420.55, "the refused refresh answers what is held");
  const third = await readGeckoProDays([{ address: pool }], t0 + 5 * minute, fetcher);
  assert.equal(third.get(pool)?.stats.volume.usd, 18420.55, "and does not put an empty entry over it");
  assert.equal(asked.length, 3, "each refresh asked the paid way once and nothing else");
  assert.ok(asked.every((url) => url.startsWith(PAID)));
});

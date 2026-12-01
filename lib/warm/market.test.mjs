import assert from "node:assert/strict";
import test from "node:test";

import { answered, askWarmQuote, warmMarket, warmOrigin, warmReads, WARM_COINS, WARM_FACTS, WARM_QUOTE, WARM_TIMEFRAME } from "./market.server.ts";
import { HOME_PULSE } from "../spot/pulse.ts";
import { SOLANA_MAINNET_USDC_MINT } from "../solana/send-kinds.ts";
import { warmTokenTrades } from "../spot/warm-reads.server.ts";

/* The warmer of the first screens' reads: every read at once, never a throw, never past its deadline. */

function reads(overrides = {}) {
  const asked = [];
  const ok = async (what) => {
    asked.push(what);
    return { ok: true, observedAt: new Date().toISOString() };
  };
  return {
    asked,
    reads: {
      pulse: (feed, mode) => ok(`pulse:${feed}:${mode}`),
      candles: (mint, timeframe) => ok(`candles:${mint}:${timeframe}`),
      trades: (mint) => ok(`trades:${mint}`),
      pools: async () => (asked.push("pools"), { pools: [{ address: "P" }], lend: [] }),
      stocks: async () => (asked.push("stocks"), { ok: true, universe: { rows: [] } }),
      facts: (mint) => ok(`facts:${mint}`),
      quote: () => ok("quote"),
      ...overrides,
    },
  };
}

test("a pass reads Home's Pulse, the main coins' candles and trades, the pools and the stocks — and the swap's facts and quote", async () => {
  const { asked, reads: r } = reads();
  const report = await warmMarket(r, 5_000);
  assert.equal(report.asked, HOME_PULSE.length + WARM_COINS.length * 2 + 2 + WARM_FACTS.length + 1);
  assert.equal(report.warm, report.asked);
  assert.equal(report.skipped, 0);
  for (const { feed, mode } of HOME_PULSE) assert.ok(asked.includes(`pulse:${feed}:${mode}`), feed);
  for (const mint of WARM_COINS) {
    assert.ok(asked.includes(`candles:${mint}:${WARM_TIMEFRAME}`));
    assert.ok(asked.includes(`trades:${mint}`));
  }
  for (const mint of WARM_FACTS) assert.ok(asked.includes(`facts:${mint}`));
  assert.ok(asked.includes("quote"));
  assert.ok(HOME_PULSE.every(({ mode }) => mode === "meme"), "Home asks meme mode (terminal/market/pulse-store.ts)");
  assert.equal(WARM_TIMEFRAME, "15m", "the interval a chart opens on");
});

test("a read that throws or is refused is counted, never thrown; a skipped one is said apart", async () => {
  const { reads: r } = reads({
    pulse: async () => {
      throw new Error("down");
    },
    candles: async () => ({ ok: false, code: "RATE_LIMITED" }),
    trades: () => null,
  });
  const report = await warmMarket(r, 5_000);
  assert.equal(report.skipped, WARM_COINS.length);
  assert.equal(report.warm, 2 + WARM_FACTS.length + 1, "the pools, the stocks, the facts and the quote");
  assert.equal(report.asked, HOME_PULSE.length + WARM_COINS.length + 2 + WARM_FACTS.length + 1);
});

/* The swap's exact price: the main pairs' facts kept warm, and one quote of the deployment's own. */

test("the swap's facts are kept warm for what the main pairs buy — SOL by the warm quote, JUP by its own read, once each", () => {
  assert.deepEqual([...WARM_FACTS], ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]);
  assert.ok(!WARM_FACTS.includes(WARM_QUOTE.outputMint), "the warm quote already reads its own coin's facts");
  assert.equal(WARM_QUOTE.inputMint, SOLANA_MAINNET_USDC_MINT);
  assert.equal(WARM_QUOTE.outputMint, "So11111111111111111111111111111111111111112");
  assert.equal(WARM_QUOTE.amountRaw, "1000000", "1 USDC");
});

test("without an address of its own the warm quote is skipped, not failed", async () => {
  assert.equal(warmReads(null).quote(), null);
  const { reads: r } = reads({ quote: () => null });
  const report = await warmMarket(r, 5_000);
  assert.equal(report.skipped, 1);
});

test("the warm quote is asked of the production domain on Vercel, else of the cron's own address", () => {
  assert.equal(warmOrigin("https://ryntra-abc.vercel.app/api/cron/city-beacons", { VERCEL_PROJECT_PRODUCTION_URL: "ryntra.io" }), "https://ryntra.io");
  assert.equal(warmOrigin("https://x.vercel.app/api/cron/city-beacons", { VERCEL_PROJECT_PRODUCTION_URL: "https://ryntra.io/" }), "https://ryntra.io");
  assert.equal(warmOrigin("http://localhost:3000/api/cron/city-beacons", {}), "http://localhost:3000");
  assert.equal(warmOrigin("not a url", {}), null);
});

test("the warm quote is the card's own ask: POST, 1 USDC into SOL, nothing signed", async () => {
  const seen = [];
  const answer = await askWarmQuote("https://ryntra.example", async (url, init) => (seen.push({ url, init }), new Response("{}", { status: 200 })), 1_000);
  assert.deepEqual(answer, { ok: true });
  assert.equal(seen[0].url, "https://ryntra.example/api/solana/swap/quote");
  assert.equal(seen[0].init.method, "POST");
  assert.deepEqual(JSON.parse(seen[0].init.body), WARM_QUOTE);
  const refused = await askWarmQuote("https://ryntra.example", async () => new Response("{}", { status: 429 }), 1_000);
  assert.deepEqual(refused, { ok: false });
});

test("a pass ends at its deadline; what did not answer keeps reading behind", async () => {
  const { reads: r } = reads({ stocks: () => new Promise(() => {}) });
  const started = Date.now();
  const report = await warmMarket(r, 50);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(report.warm, report.asked - 1);
});

test("what counts as warm: a read `ok`, the pools' catalogue with pools in it, the universe", () => {
  assert.equal(answered({ ok: true }), true);
  assert.equal(answered({ ok: false }), false);
  assert.equal(answered({ pools: [] }), false);
  assert.equal(answered({ pools: [{}] }), true);
  assert.equal(answered(null), false);
});

test("a coin's trades are warmed only where they cost no Helius credit", async () => {
  /* No network in a test: the reads started here are refused at once. */
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  const SOL = "So11111111111111111111111111111111111111112";
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const scan = () => "https://mainnet.helius-rpc.example/scan";
  const shut = () => null;
  const no = () => false;
  assert.equal(warmTokenTrades(JUP, { events: scan, ages: no }), null, "the chain's events open: JUP's tape is read by its visitors");
  assert.equal(warmTokenTrades(SOL, { events: shut, ages: () => true }), null, "wallets aged for the marks: not around the clock");
  const sol = warmTokenTrades(SOL, { events: scan, ages: no });
  assert.notEqual(sol, null, "SOL's tape never reads the events");
  const jup = warmTokenTrades(JUP, { events: shut, ages: no });
  assert.notEqual(jup, null, "both closed: GeckoTerminal, nothing of the node's");
  await Promise.allSettled([sol, jup]);
  globalThis.fetch = realFetch;
});

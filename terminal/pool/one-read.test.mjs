// The pools a page reads one by one: a DLMM pool of SOL against any coin, a DLMM Pro pier past the list's 200.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { holdNow, oneCoinOf, onePierOf, solPair } = await import("./one-pier.ts");
const { oneProOf } = await import("./one-pro.ts");

const SOL = "So11111111111111111111111111111111111111112";
const HYPE = "HYPEhypehypehypehypehypehypehypehypehypehype";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
const pool = { kind: "dlmm", address: POOL, pair: "SOL-HYPE", x: { mint: SOL, symbol: "SOL", decimals: 9, priceUsd: 140 }, y: { mint: HYPE, symbol: "HYPE", decimals: 6, priceUsd: 30 }, price: 4.6, tvlUsd: 900, volume24hUsd: null, fees24hUsd: null, lpFees24hUsd: null, feePct: 0.3, binStepBps: 25, band: null };

test("SOL against any other coin is a pair a deposit from SOL builds on; no SOL side, or SOL on both, is not", () => {
  assert.equal(solPair({ x: { mint: SOL }, y: { mint: HYPE } }), true);
  assert.equal(solPair({ x: { mint: HYPE }, y: { mint: SOL } }), true);
  assert.equal(solPair({ x: { mint: USDC }, y: { mint: HYPE } }), false);
  assert.equal(solPair({ x: { mint: SOL }, y: { mint: SOL } }), false);
});

test("the one-pool read of a DLMM pool: ready with its coin's program, none for no pool of SOL, an error for anything else", () => {
  assert.deepEqual(onePierOf(POOL, 200, { pools: [pool], at: null, zap: "token" }), { status: "ready", pool, zap: "token", coin: null });
  assert.equal(onePierOf(POOL, 200, { pools: [pool], zap: "token-2022" }).zap, "token-2022");
  assert.equal(onePierOf(POOL, 200, { pools: [pool], zap: null }).zap, null, "the coin's program not read: the engine's Zap says it");
  assert.deepEqual(onePierOf(POOL, 404, { error: { code: "NOT_A_PIER" } }), { status: "none" });
  assert.deepEqual(onePierOf(POOL, 503, null), { status: "error" });
  assert.deepEqual(onePierOf(POOL, 200, { pools: [{ ...pool, address: HYPE }] }), { status: "error" }, "another pool's answer is no answer");
  assert.deepEqual(onePierOf(POOL, 200, { pools: [{ ...pool, kind: "damm-v2" }] }), { status: "error" });
});

test("the coin's own word in the one-pool read: its fee on a transfer and what holds new money back, field by field", () => {
  const read = onePierOf(POOL, 200, { pools: [pool], zap: "token-2022", coin: { feeBps: 300, hold: null, issuer: true } });
  assert.deepEqual([read.zap, read.coin], ["token-2022", { feeBps: 300, hold: null, issuer: true }]);
  assert.deepEqual(oneCoinOf({ feeBps: null, hold: { code: "COIN_HOOK", until: null } }), { feeBps: null, hold: { code: "COIN_HOOK", until: null }, issuer: false });
  const stepping = oneCoinOf({ feeBps: 0, hold: { code: "COIN_STEP_HOLD", until: "2026-12-01T12:15:00.000Z" } });
  assert.deepEqual(stepping, { feeBps: null, hold: { code: "COIN_STEP_HOLD", until: "2026-12-01T12:15:00.000Z" }, issuer: false });
  assert.deepEqual(oneCoinOf({ feeBps: "300", hold: { code: "SOMETHING_ELSE" }, issuer: "yes" }), { feeBps: null, hold: null, issuer: false }, "a figure that is no rate, a code that is no hold of the coin's: nothing is said");
  assert.deepEqual(oneCoinOf({ feeBps: 10_001 }), { feeBps: null, hold: null, issuer: false });
  assert.equal(oneCoinOf(null), null);
  /* A step's window that has passed holds nothing more, with no new read; a pause or a program holds until the pool is read again. */
  assert.equal(holdNow(stepping, Date.parse("2026-12-01T12:14:59Z")), "COIN_STEP_HOLD");
  assert.equal(holdNow(stepping, Date.parse("2026-12-01T12:15:00Z")), null);
  assert.equal(holdNow(oneCoinOf({ hold: { code: "COIN_PAUSED", until: null } }), Date.parse("2030-01-01T00:00:00Z")), "COIN_PAUSED");
  assert.equal(holdNow(null, 0), null);
});

test("a Token-2022 coin's pool takes the form from SOL: the line that refused it is gone, a stock keeps its two-coin ticket", () => {
  const side = readFileSync(new URL("./PoolSide.tsx", import.meta.url), "utf8");
  const words = readFileSync(new URL("./words.ts", import.meta.url), "utf8");
  assert.doesNotMatch(`${side}${words}`, /noZapTitle|soonToken2022/u, "«A deposit from SOL alone doesn’t take this coin» is said nowhere");
  assert.match(side, /if \(zap === 'token-2022'\) \{\s+if \(stock\.read\) return <DlmmStockTicket/u, "a checked stock's pool keeps its two coins");
  assert.match(side, /<PoolTicket [^>]*coin=\{coin\}/u, "the form is handed the coin's own word");
  const ticket = readFileSync(new URL("../earn/PoolTicket.tsx", import.meta.url), "utf8");
  assert.match(ticket, /disabled=\{[^}]*\(coinHeld !== null && connection !== null\)/u, "a coin that holds new money back holds the one action — a guest may still connect");
  assert.match(side, /setInterval\(\(\) => void useOnePier\.getState\(\)\.reread\(pool\.address\), HOLD_REREAD_MS\)/u, "a hold is asked again while the page stands");
  assert.match(ticket, /coinFeeLine \? \(\s+<OneLine/u, "the coin's own fee is one line before the signature");
});

test("the one-pier read of DLMM Pro: the pier where new money may go in, none where the answer carries none", () => {
  const pier = { address: POOL, x: { mint: SOL, symbol: "SOL", decimals: 9 }, y: { mint: HYPE, symbol: "MET", decimals: 6 }, takesDeposits: true };
  assert.deepEqual(oneProOf(POOL, 200, { network: "mainnet", piers: [pier] }), { status: "ready", pier });
  assert.deepEqual(oneProOf(POOL, 200, { network: "mainnet", piers: [] }), { status: "none" });
  assert.deepEqual(oneProOf(POOL, 404, { error: { code: "CAPABILITY_UNAVAILABLE" } }), { status: "error" });
});

test("Earn's table: every DLMM and DAMM v2 pool says «Add» and leads to its own page — no page at the venue beside it", () => {
  const chooser = readFileSync(new URL("../earn/Chooser.tsx", import.meta.url), "utf8");
  assert.match(chooser, /if \(EARN_OPEN && \(row\.type === 'dlmm' \|\| row\.type === 'damm-v2'\)\) return true;/u, "SOL or none");
  const view = readFileSync(new URL("../earn/ViewTicket.tsx", import.meta.url), "utf8");
  assert.match(view, /\{row\.page && !adds \? \(/u, "the venue's page only where the deposit does not open here");
});

test("a stock's two-coin ticket says the door's guards in words, never «nothing was sent»", async () => {
  const { noticeWord } = await import("../stocks/dlmm/notice.ts");
  assert.deepEqual(noticeWord("PIER_MARKET_UNREAD"), { book: "earn", key: "marketUnread" });
  assert.deepEqual(noticeWord("PIER_MARKET_UNPRICED"), { book: "earn", key: "marketUnpriced" });
  assert.deepEqual(noticeWord("PIER_PRICE_STALE"), { book: "earn", key: "fPriceStale" });
  assert.deepEqual(noticeWord("COIN_STEP_HOLD"), { book: "earn", key: "holdStep" });
  assert.deepEqual(noticeWord("COIN_HOOK"), { book: "earn", key: "holdHook" });
});

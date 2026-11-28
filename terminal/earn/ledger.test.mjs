// An opening in one transaction through Meteora's Zap is kept on the device: what went in, what it cost, the
// rent — so «Put in» and «vs holding» stand under the position, not «opened elsewhere». What went in is what the position
// holds once it landed: the Zap lands anywhere in its band, so the Review's `goesIn` is no record of it.
import { test } from "node:test";
import assert from "node:assert/strict";

/* DLMM Pro open in the city's store, so the positions are read after a landing as on the site. */
process.env.NEXT_PUBLIC_RYNTRA_CITY_EARN_PRO = "open";

/* The device's own storage, as a browser gives it. */
const kept = new Map();
globalThis.window = {
  localStorage: { getItem: (key) => (kept.has(key) ? kept.get(key) : null), setItem: (key, value) => void kept.set(key, String(value)), removeItem: (key) => void kept.delete(key) },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { clock, ok, scriptedEngine, wire } = await import("../../city/lib/districts/harbor/test-fixtures.mjs");
const { setProEnv, useProPier } = await import("../../city/lib/earn/pro-store.ts");
const { useWallet } = await import("../../city/lib/trade/wallet.ts");
const { ledgersOf, watchLedger } = await import("./ledger.ts");

const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
const NFT = "9vSjhyXNLVEFbHkCbSnHMDavHZ4bXfZbfVcM9fM9Vkss";
const connection = { wallet: "Phantom", address: OWNER };
const rich = { owner: OWNER, sol: { spendableRaw: "12000000000", decimals: 9 }, tokens: new Map(), complete: true, at: 1 };
const pier = { address: POOL, x: { mint: SOL, symbol: "SOL", decimals: 9 }, y: { mint: USDC, symbol: "USDC", decimals: 6 }, solIsX: true, price: 150.4, feeBps: 25, tickSpacing: 10, tickId: -18_934, depthLamports: "869400000000", rewards: [], takesDeposits: true };
/* The Zap's Review: ONE transaction, what goes in at the price now, and the least anywhere in the band. */
const zapReview = {
  network: "devnet",
  action: "open",
  ticket: "t".repeat(64),
  transactions: [wire(1)],
  expiresAt: new Date(1_000_000 + 30_000).toISOString(),
  summary: {
    action: "open",
    goesIn: { xRaw: "985000000", yRaw: "147000000", lamports: "1962000000" },
    leastIn: { xRaw: "650000000", yRaw: "97000000", lamports: "1295000000" },
    staysLamports: "33000000",
    bandBps: 48,
    lowerPrice: 148,
    upperPrice: 152.9,
    ranges: 1,
    swap: { lamports: "990000000", feeBps: 25, referral: true },
    networkLamports: 10_000,
    depositLamports: 24_000_000,
    position: POOL,
    nftMint: NFT,
  },
};

/* The position as the chain holds it once the Zap landed at the band's edge: less than `goesIn` — the rest stayed in the wallet. */
const landedWorth = { xRaw: "720000000", yRaw: "108000000", lamports: "1438000000" };
const boatOf = (nftMint, worth) => ({ nftMint, pool: POOL, inRange: true, ranges: 1, lowerPrice: 148, upperPrice: 152.9, worth, fees: { xRaw: "0", yRaw: "0", lamports: "0" }, rewards: [], empty: false, cared: false, care: null });
const settled = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** One Zap opening through the store; `held` — what the engine's positions read answers once it landed. */
async function openThroughZap(nftMint, held) {
  let landed = false;
  const review = { ...zapReview, summary: { ...zapReview.summary, nftMint } };
  const harness = scriptedEngine({ review: [ok(review)], submit: [ok({ results: [{ signature: "sig0", state: "LANDED", reason: null }], settled: true })] });
  harness.engine.positions = () => Promise.resolve(ok({ network: "devnet", owner: OWNER, positions: landed ? held : [], care: false }));
  harness.engine.piers = () => Promise.resolve(ok({ network: "devnet", piers: [pier], at: "2026-11-25T12:00:00.000Z", care: false }));
  const time = clock();
  const sign = () => async (unsigned) => {
    landed = true;
    return { ok: true, signed: unsigned.map((_, i) => wire(i + 10)) };
  };
  setProEnv({ engine: harness.engine, now: time.now, sleep: time.sleep, sign, after: () => {} });
  useWallet.setState({ connection });
  watchLedger();

  await useProPier.getState().loadPiers();
  useProPier.getState().openPier(pier);
  await useProPier.getState().prepare(connection, { kind: "open" }, rich);
  await useProPier.getState().confirm(connection, rich);
  assert.equal(useProPier.getState().outcome?.kind, "done");
  await settled();
  useProPier.getState().again?.();
  return time;
}

test("an opening through the Zap, landed whole, is kept on the device with what the position holds once it landed — never `goesIn`", async () => {
  await openThroughZap(NFT, [boatOf(NFT, landedWorth)]);

  const ledger = ledgersOf(OWNER).get(NFT);
  assert.ok(ledger, "the opening is kept");
  /*
   * The review's review: the Zap lands anywhere in its band, down to `leastIn` — `goesIn` kept as what went in showed
   * «vs holding» 18–30 % down on a position that lost nothing. What went in is what the position holds once it landed.
   */
  assert.deepEqual(ledger.in, landedWorth);
  assert.notDeepEqual(ledger.in, zapReview.summary.goesIn);
  assert.equal(ledger.pool, POOL);
  assert.equal(ledger.rentLamports, "24000000");
  assert.equal(ledger.lost, false);
});

test("a Zap opening whose position is not read keeps no entry — the result is not known, never a guess", async () => {
  const OTHER = "7Kq3xYbV8n2wJ5sT1rM9cF4hD6gA3eZ8uP2kL5vN1qWs";
  await openThroughZap(OTHER, []);
  assert.equal(ledgersOf(OWNER).get(OTHER), undefined, "no entry from `goesIn`");
});

test("a Zap opening whose position is read only past the wait keeps no entry — what it holds an hour on carries the price's move", async () => {
  const LATE = "3Hc8wQe5rZt9mVb2nKp7sXy4uJd6gFa1LhN8qWr5TzBv";
  const realNow = Date.now;
  Date.now = () => 1_000_000;
  try {
    const held = [];
    const time = await openThroughZap(LATE, held);
    assert.equal(ledgersOf(OWNER).get(LATE), undefined, "not read yet — no entry");
    time.advance(11 * 60_000);
    held.push(boatOf(LATE, landedWorth));
    await useProPier.getState().loadBoats(OWNER, true);
    await settled();
    assert.equal(ledgersOf(OWNER).get(LATE), undefined, "read past the wait — still no entry");
  } finally {
    Date.now = realNow;
  }
});

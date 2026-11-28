// Run from repo root: node --test lib/earn/entries.test.mjs
//
// What went into a pool position, folded from its history on the chain — the same entry the device keeps,
// so any device says the same result. The cases that decide whether the figure is honest: a deposit in SOL at the
// pool's own price of that block, a fee added back against one taken to the wallet, the opening's swap as a cost, a
// withdrawal of a part (never guessed — `changed`), a move inside the position (nothing changes), a history read in
// two steps (the same as in one), and a history that holds no deposit (`unknown`, never a zero).
import assert from "node:assert/strict";
import test from "node:test";

import { ledgerOfOpen, proResult } from "../portfolio/pool-result.ts";
import { dlmmEventsOf, entriesAsked, ENTRY_STANDARD, foldDlmm, foldPro, foldProPreSwap, isDlmmEntry, isProFold, lamportsAt, MOVE_PAIR_SLOTS, MOVE_SETTLE_MS, proEntryOf, proFoldStart, readEntriesAnswer, settleProMove } from "./entries.ts";
import { isProLedger } from "../portfolio/pool-result.ts";

const isqrt = (value) => {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
};
/** SOL (9) against USDC (6) at $180: 0.18 base units of USDC per lamport, as Q64.64's square root. */
const SQRT_180 = isqrt((18n << 128n) / 100n).toString();
const SQRT_200 = isqrt((20n << 128n) / 100n).toString();

const NFT = "Nft1111111111111111111111111111111111111111";
const POOL = "Pier1111111111111111111111111111111111111111";
const ME = "Me11111111111111111111111111111111111111111";
const AGENT = "Agent111111111111111111111111111111111111111";

const add = (xRaw, yRaw, sqrtPrice = SQRT_180) => ({ name: "add", xRaw, yRaw, sqrtPrice });
const remove = (xRaw, yRaw, sqrtPrice = SQRT_180) => ({ name: "remove", xRaw, yRaw, sqrtPrice });
const claim = (xRaw, yRaw, sqrtPrice = SQRT_180) => ({ name: "claim", xRaw, yRaw, sqrtPrice });
const tx = (slot, events, extra = {}) => ({ signature: `sig${slot}`, slot, blockTime: 1_795_000_000 + slot, feeLamports: 5_000, feePayer: ME, events, ...extra });

const near = (actual, expected, within = 2n) => {
  const gap = BigInt(actual) - BigInt(expected);
  assert.ok(gap <= within && gap >= -within, `${actual} ≈ ${expected}`);
};

test("two coins in SOL at the pool's price of that block: exact integer arithmetic, either side SOL", () => {
  // 100 USDC at $180 = 0.5555… SOL.
  near(lamportsAt(true, 500_000_000n, 100_000_000n, BigInt(SQRT_180)), 500_000_000n + 555_555_555n, 2n);
  // SOL as Y: X is the other coin, the price is SOL per coin.
  near(lamportsAt(false, 100_000_000n, 500_000_000n, BigInt(SQRT_180)), 500_000_000n + 18_000_000n, 2n);
  assert.equal(lamportsAt(true, 1n, 1n, 0n), null);
});

test("an opening seen on the chain: what went in, the network's fees, the deposit — the device's own entry and result", () => {
  const fold = foldPro(proFoldStart(NFT, POOL, true), [tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000", feeLamports: 10_000 })]);
  const { status, ledger } = proEntryOf(fold);
  assert.equal(status, "known");
  assert.equal(ledger.nftMint, NFT);
  assert.equal(ledger.openedAt, (1_795_000_000 + 10) * 1000);
  assert.deepEqual([ledger.in.xRaw, ledger.in.yRaw], ["500000000", "100000000"]);
  near(ledger.in.lamports, 1_055_555_555n);
  assert.equal(ledger.costsLamports, "10000");
  assert.equal(ledger.rentLamports, "57000000");
  assert.ok(isProLedger(ledger), "the device's own shape");
  // The same opening as the device saw it gives the same result, but for the price the Review rounded.
  const device = ledgerOfOpen({ action: "open", goesIn: { xRaw: "500000000", yRaw: "100000000", lamports: ledger.in.lamports }, swap: { lamports: "0", feeBps: 0 }, networkLamports: 10_000, depositLamports: 57_000_000, nftMint: NFT }, POOL, ledger.openedAt);
  const pier = { solIsX: true, price: 180, x: { decimals: 9 }, y: { decimals: 6 } };
  const boat = { worth: { xRaw: "560000000", yRaw: "86000000", lamports: "1037777777" }, fees: { xRaw: "0", yRaw: "540000", lamports: "3000000" }, rewards: [] };
  assert.deepEqual(proResult(ledger, boat, pier), proResult(device, boat, pier));
});

test("an opening in two transactions and its swap sent before it: both deposits, both fees, the swap's pool fee", () => {
  let fold = foldPro(proFoldStart(NFT, POOL, true), [tx(10, [{ name: "open", owner: ME }], { rentLamports: "57000000" }), tx(11, [add("500000000", "0"), add("0", "100000000")])]);
  assert.equal(fold.costsLamports, "10000");
  assert.equal(fold.acted, false);
  // The swap before it: 500 000 000 lamports in, a 0.04 % fee in SOL — 200 000 lamports — and its network fee.
  fold = foldProPreSwap(fold, { feeLamports: 5_000, feePayer: ME, events: [{ name: "swap", user: ME, feeRaw: "200000", feeOnX: true, sqrtPrice: SQRT_180 }] });
  assert.equal(fold.costsLamports, String(10_000 + 5_000 + 200_000));
  // Another wallet's swap is never the person's cost.
  assert.equal(foldProPreSwap(fold, { feeLamports: 5_000, feePayer: AGENT, events: [{ name: "swap", user: AGENT, feeRaw: "1", feeOnX: true, sqrtPrice: SQRT_180 }] }), fold);
  // A swap's fee in the other coin is valued in SOL at its price, rounded up.
  const usdcFee = foldProPreSwap(proFoldStart(NFT, POOL, true), { feeLamports: 0, feePayer: null, events: [] });
  assert.equal(usdcFee.costsLamports, "0");
  const zap = foldPro(proFoldStart(NFT, POOL, true), [tx(10, [{ name: "swap", user: ME, feeRaw: "18000", feeOnX: false, sqrtPrice: SQRT_180 }, { name: "open", owner: ME }, add("500000000", "100000000")], { feeLamports: 0 })]);
  near(zap.costsLamports, 100_000n, 2n);
  assert.equal(proEntryOf(zap).status, "known");
});

test("fees added back are «added», fees taken are «collected», and the agent's own fees are not the person's costs", () => {
  const open = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });
  const compound = tx(20, [claim("1000000", "180000"), add("1000000", "180000")]);
  const collect = tx(30, [claim("2000000", "0")], { feePayer: AGENT, feeLamports: 7_000 });
  const fold = foldPro(proFoldStart(NFT, POOL, true), [collect, open, compound]);
  const { status, ledger } = proEntryOf(fold);
  assert.equal(status, "known");
  near(ledger.addedLamports, 2_000_000n);
  assert.equal(ledger.collectedLamports, "2000000");
  assert.equal(ledger.costsLamports, String(5_000 + 5_000), "the opening's and the compound's own fees; the agent's is its own");
  near(ledger.in.lamports, 1_055_555_555n, 2n);
  // A swap after the opening is no longer the opening's cost.
  const later = foldPro(fold, [tx(40, [{ name: "swap", user: ME, feeRaw: "999", feeOnX: true, sqrtPrice: SQRT_180 }])]);
  assert.equal(later.costsLamports, String(BigInt(ledger.costsLamports) + 5_000n));
});

test("a part taken out is never guessed: the entry is changed and the result not counted; a move inside it changes nothing", () => {
  const open = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")]);
  // A part taken out: held for a move's «in» — not known — and past its window, changed.
  const partial = foldPro(proFoldStart(NFT, POOL, true), [open, tx(20, [remove("100000000", "20000000")])]);
  assert.equal(proEntryOf(partial).status, "unknown");
  assert.equal(proEntryOf(settleProMove(partial, (1_795_000_000 + 20) * 1000 + MOVE_SETTLE_MS + 1)).status, "changed");
  assert.equal(proEntryOf(foldPro(partial, [tx(20 + MOVE_PAIR_SLOTS + 1, [])])).status, "changed");
  // Taken out and put back in one transaction, at a new price, within a sliver: a move of the range.
  const moved = foldPro(proFoldStart(NFT, POOL, true), [open, tx(20, [remove("500000000", "100000000", SQRT_200), add("520000000", "96000000", SQRT_200)])]);
  assert.equal(proEntryOf(moved).status, "known");
  assert.deepEqual(proEntryOf(moved).ledger.in, proEntryOf(foldPro(proFoldStart(NFT, POOL, true), [open])).ledger.in);
  // Put back much less than was taken: a withdrawal after all.
  const short = foldPro(proFoldStart(NFT, POOL, true), [open, tx(20, [remove("500000000", "100000000"), add("100000000", "0")])]);
  assert.equal(proEntryOf(short).status, "changed");
  // An amount without a price cannot be counted.
  const unpriced = foldPro(proFoldStart(NFT, POOL, true), [open, tx(20, [claim("1", "1", "0")])]);
  assert.equal(proEntryOf(unpriced).status, "changed");
});

test("a keeper's move in two transactions — «out», then «in» within the window — changes nothing of what went in", () => {
  const open = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });
  const start = foldPro(proFoldStart(NFT, POOL, true), [open]);
  // «out»: the fees to the wallet and the liquidity of the old range, paid by the agent; «in»: the same back, at a new price.
  const out = tx(20, [claim("2000000", "0"), remove("500000000", "100000000", SQRT_200)], { feePayer: AGENT });
  const into = tx(24, [add("520000000", "96000000", SQRT_200)], { feePayer: AGENT });
  const held = foldPro(start, [out]);
  assert.deepEqual(proEntryOf(held), { status: "unknown", ledger: null }, "the «out» alone: not known yet, never «changed»");
  assert.equal(held.changed, false);
  const moved = foldPro(start, [out, into]);
  assert.equal(proEntryOf(moved).status, "known");
  assert.deepEqual(proEntryOf(moved).ledger.in, proEntryOf(start).ledger.in, "what went in stands");
  assert.equal(moved.collectedLamports, "2000000", "the fees the «out» took went to the wallet");
  assert.equal(moved.costsLamports, start.costsLamports, "the agent's network fees are its own");
  assert.equal(moved.moving, null);
  // The same, read over two reads: the «out» kept in the database, the «in» folded on the next read.
  assert.deepEqual(foldPro(JSON.parse(JSON.stringify(held)), [into]), moved);
  assert.ok(isProFold(JSON.parse(JSON.stringify(held)), NFT));
  // A transaction with no events in between does not part them; the fees of a claim in between join the move's.
  assert.equal(proEntryOf(foldPro(start, [out, tx(22, []), into])).status, "known");
  const withClaim = foldPro(start, [out, tx(22, [claim("1000", "0")]), into]);
  assert.deepEqual([proEntryOf(withClaim).status, withClaim.collectedLamports], ["known", "2001000"]);
  // Put back much less than was taken: a withdrawal after all.
  assert.equal(proEntryOf(foldPro(start, [out, tx(24, [add("100000000", "0")])])).status, "changed");
  // The «in» past the window, or anything past it: the «out» was a withdrawal.
  assert.equal(proEntryOf(foldPro(start, [out, tx(20 + MOVE_PAIR_SLOTS + 1, [add("520000000", "96000000", SQRT_200)])])).status, "changed");
  assert.equal(proEntryOf(foldPro(start, [out, tx(20 + MOVE_PAIR_SLOTS + 1, [claim("1000", "0")])])).status, "changed");
  // A read that went through well after the «out» and saw no «in»: settled as a withdrawal; a read soon after: held.
  const outAt = held.moving.at;
  assert.equal(outAt, (1_795_000_000 + 20) * 1000);
  assert.equal(settleProMove(held, outAt + 30_000), held);
  const settled = settleProMove(held, outAt + MOVE_SETTLE_MS + 1);
  assert.deepEqual([proEntryOf(settled).status, settled.moving], ["changed", null]);
  assert.equal(settleProMove(moved, outAt + MOVE_SETTLE_MS + 1), moved, "nothing held: nothing to settle");
  const { moving: _gone, ...old } = JSON.parse(JSON.stringify(start));
  assert.ok(isProFold(old, NFT));
  assert.equal(proEntryOf(foldPro(old, [out, into])).status, "known");
});

/** The pool's price `pct` per cent off $180, as Q64.64's square root. */
const priceAt = (pct) => isqrt(((18n * BigInt(100 + pct)) << 128n) / 10_000n).toString();

test("a keeper's move is weighed in one price — the price moving between «out» and «in» is no money in and no loss", () => {
  const open = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")]);
  const start = foldPro(proFoldStart(NFT, POOL, true), [open]);
  assert.equal(start.in.lamports, "1055555555");
  for (const [outPct, inPct] of [[2, -2], [-2, 2], [6, -6], [-6, 6], [0, 6]]) {
    const out = tx(20, [claim("1000000", "180000", priceAt(outPct)), remove("500000000", "100000000", priceAt(outPct))], { feePayer: AGENT });
    const into = tx(24, [add("500000000", "100000000", priceAt(inPct))], { feePayer: AGENT });
    const moved = foldPro(start, [out, into]);
    assert.equal(proEntryOf(moved).status, "known", `out ${outPct} %, in ${inPct} %`);
    assert.deepEqual(moved.in, start.in, `out ${outPct} %, in ${inPct} %: what went in stands`);
    assert.equal(moved.addedLamports, "0");
    // The fees the «out» took went to the wallet — in SOL at the «in»'s price, the move's one price.
    assert.equal(moved.collectedLamports, String(lamportsAt(true, 1_000_000n, 180_000n, BigInt(priceAt(inPct)))));
    // The same over two reads: the «out» kept in the database with its coins.
    assert.deepEqual(foldPro(JSON.parse(JSON.stringify(foldPro(start, [out]))), [into]), moved);
  }
  // A real top-up in the «in»: half as much again of each coin — new money, valued at the «in»'s price.
  const out = tx(20, [remove("500000000", "100000000", priceAt(2))], { feePayer: AGENT });
  const topped = foldPro(start, [out, tx(24, [add("750000000", "150000000", priceAt(-2))], { feePayer: AGENT })]);
  assert.equal(proEntryOf(topped).status, "known");
  near(topped.in.xRaw, 750_000_000n, 2n);
  near(topped.in.yRaw, 150_000_000n, 2n);
  near(topped.in.lamports, BigInt(start.in.lamports) + lamportsAt(true, 250_000_000n, 50_000_000n, BigInt(priceAt(-2))), 2n);
  // Put back a fifth of the coins at a higher price: still a withdrawal.
  assert.equal(proEntryOf(foldPro(start, [out, tx(24, [add("100000000", "20000000", priceAt(6))])])).status, "changed");
  // An «out» held before its coins were kept: its lamports stand — the move at one price still changes nothing.
  const { outRaw: _x, feesRaw: _y, ...bare } = foldPro(start, [tx(20, [remove("500000000", "100000000")])]).moving;
  const old = { ...foldPro(start, [tx(20, [remove("500000000", "100000000")])]), moving: bare };
  assert.ok(isProFold(JSON.parse(JSON.stringify(old)), NFT));
  assert.deepEqual(foldPro(old, [tx(24, [add("500000000", "100000000")])]).in, start.in);
  assert.equal(isProFold({ ...old, moving: { ...bare, outRaw: { x: "1", y: -1 } } }, NFT), false);
});

test("an «out» the node kept no block time for is settled from the first read that saw it", () => {
  const open = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")]);
  const held = foldPro(proFoldStart(NFT, POOL, true), [open, tx(20, [remove("500000000", "100000000")], { blockTime: null })]);
  assert.equal(held.moving.at, null);
  const seen = settleProMove(held, 1_800_000_000_000);
  assert.deepEqual([proEntryOf(seen).status, seen.moving.at], ["unknown", 1_800_000_000_000], "the read's time stands for the «out»'s");
  assert.equal(settleProMove(seen, 1_800_000_000_000 + MOVE_SETTLE_MS), seen, "within the window: still held");
  assert.equal(proEntryOf(settleProMove(seen, 1_800_000_000_000 + MOVE_SETTLE_MS + 1)).status, "changed");
});

test("more money later is more of what went in, in its own coins; a history read in two steps is the same as in one", () => {
  const steps = [tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" }), tx(20, [claim("1000000", "0"), add("1000000", "0")]), tx(30, [add("250000000", "0")]), tx(40, [claim("0", "360000")])];
  const whole = foldPro(proFoldStart(NFT, POOL, true), steps);
  assert.equal(whole.in.xRaw, "750000000");
  near(whole.in.lamports, 1_305_555_555n, 2n);
  const half = foldPro(proFoldStart(NFT, POOL, true), steps.slice(0, 2));
  assert.deepEqual(foldPro(half, steps.slice(2)), whole);
  // A transaction already folded changes nothing.
  assert.deepEqual(foldPro(whole, steps.slice(1)), whole);
  assert.ok(isProFold(JSON.parse(JSON.stringify(whole)), NFT));
  assert.equal(isProFold(whole, "Other111111111111111111111111111111111111111"), false);
});

test("a history without a deposit says nothing: unknown, never a zero", () => {
  assert.deepEqual(proEntryOf(proFoldStart(NFT, POOL, true)), { status: "unknown", ledger: null });
  assert.deepEqual(proEntryOf(foldPro(proFoldStart(NFT, POOL, true), [tx(10, [{ name: "open", owner: ME }])])), { status: "unknown", ledger: null });
});

/* ── DLMM ── */

// Meteora's own answer for a real position (`/positions/{address}/historical`, 25.11.2026), as it came.
const HISTORICAL = {
  events: [
    {
      signature: "5DzPRsSCs6gUQLefD2wmBqWEMqh4YF1FS32MxrvGjCy6yfC6CYaBuKpez2y58u1f6q3TgJF622PKYSpNhShXTdNC",
      ixIndex: 11,
      eventType: "add",
      positionAddress: "E7RTPndwi1EeVpu8NgSFxcuDMj3Sij9tpD7esWsy8Ha8",
      blockTime: 1795447655000,
      slot: 472992631,
      poolAddress: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
      userAddress: "6mch5rCLBtZ9DCnM2mx18Ud1XXhXAip7otw9LkrTXwTD",
      tokenX: "So11111111111111111111111111111111111111112",
      tokenY: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amountX: "0.659999962",
      amountY: "0.0",
      amountXUsd: "50.603189294489812992",
      amountYUsd: "0.0",
      totalUsd: "50.603189294489809297",
      createdAt: "2026-11-23T15:27:38.081Z",
    },
  ],
};

test("a DLMM position from Meteora's index: the coins that went in and their dollars at that block", () => {
  const events = dlmmEventsOf(HISTORICAL);
  assert.equal(events.length, 1);
  const { status, entry } = foldDlmm(events);
  assert.equal(status, "known");
  assert.equal(entry.x, 0.659999962);
  assert.equal(entry.y, 0);
  assert.ok(Math.abs(entry.usd - 50.6031892944898) < 1e-9);
  assert.equal(entry.at, 1795447655000);
  assert.ok(isDlmmEntry(entry));
  assert.equal(dlmmEventsOf({ nope: 1 }), null);
  assert.equal(dlmmEventsOf({ events: [{ eventType: "add", amountX: "x" }] }), null);
});

test("a DLMM history: deposits add up, fees taken are counted, a part taken out and a lopsided move are changed", () => {
  const e = (signature, at, type, x, y, usd) => ({ signature, at, type, x, y, usd });
  const base = [e("a", 1, "add", 1, 0, 180), e("b", 2, "add", 0, 90, 90), e("c", 3, "claim_fee", 0.01, 1, 2.8), e("d", 4, "claim_reward", 0, 0, 5)];
  assert.deepEqual(foldDlmm(base), { status: "known", entry: { x: 1, y: 90, usd: 270, claimedUsd: 2.8, at: 1 } });
  assert.equal(foldDlmm([...base, e("f", 5, "remove", 0.5, 45, 135)]).status, "changed");
  assert.equal(foldDlmm([...base, e("g", 5, "remove", 1, 90, 270), e("g", 5, "add", 1.2, 54, 270.5)]).status, "known", "a move of the range");
  assert.equal(foldDlmm([...base, e("g", 5, "remove", 1, 90, 270), e("g", 5, "add", 0.5, 20, 110)]).status, "changed");
  assert.equal(foldDlmm([e("a", 1, "add", 1, 0, null)]).entry.usd, null, "an unpriced deposit: the coins are known, their dollars are not");
  assert.deepEqual(foldDlmm([e("c", 3, "claim_fee", 0.01, 1, 2.8)]), { status: "unknown", entry: null });
});

/* ── the request and the answer ── */

test("what a request may ask: pairs of a Pro position and its pool, DLMM positions, at most 24 of each", () => {
  const asked = entriesAsked(new URLSearchParams(`pro=${NFT}:${POOL},${NFT}:${POOL}&dlmm=${POOL}`));
  assert.deepEqual(asked, { pro: [{ nftMint: NFT, pool: POOL }], dlmm: [POOL] });
  assert.equal(entriesAsked(new URLSearchParams("pro=bad:pool")), null);
  assert.equal(entriesAsked(new URLSearchParams(`pro=${NFT}`)), null);
  assert.equal(entriesAsked(new URLSearchParams("")), null);
  assert.equal(entriesAsked(new URLSearchParams(`dlmm=${Array.from({ length: 25 }, (_, i) => `${POOL.slice(0, 43)}${"abcdefghijkmnopqrstuvwxyz"[i]}`).join(",")}`)), null);
});

test("an answer read back on the device: every row checked, a ledger of another position refused", () => {
  const ledger = proEntryOf(foldPro(proFoldStart(NFT, POOL, true), [tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")])])).ledger;
  const good = { standard: ENTRY_STANDARD, at: "2026-11-25T00:00:00.000Z", pro: [{ nftMint: NFT, status: "known", source: "chain", ledger }], dlmm: [{ position: POOL, status: "unknown", source: null, entry: null }] };
  assert.deepEqual(readEntriesAnswer(JSON.parse(JSON.stringify(good)), isProLedger), good);
  assert.equal(readEntriesAnswer({ ...good, pro: [{ ...good.pro[0], nftMint: POOL }] }, isProLedger), null);
  assert.equal(readEntriesAnswer({ ...good, standard: "x" }, isProLedger), null);
  assert.equal(readEntriesAnswer({ ...good, dlmm: [{ position: POOL, status: "maybe", source: null, entry: null }] }, isProLedger), null);
});

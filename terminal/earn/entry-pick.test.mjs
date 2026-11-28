// «My positions», a position's ticket and a pool's page count the result from what the engine read of the
// position's opening on the chain — on any device, for a position opened anywhere — and from this device's own entry
// only where the engine says nothing. A part taken out is said, never counted; an empty position counts nothing; and
// the line under the table no longer sends a person to «the device it was opened on».
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ledgerOfOpen } from "../../lib/portfolio/pool-result.ts";
import { entriesToHand, handOnce, NO_ENGINE_ENTRIES, poolEntryFor, proEntryFor } from "./entry-pick.ts";
import { positionRows, proPositionRow } from "./rows.ts";
import { EARN } from "./words.ts";

const PIER = {
  address: "Pier1111111111111111111111111111111111111111",
  x: { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9 },
  y: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 },
  solIsX: true,
  price: 180,
  feeBps: 4,
  tickSpacing: 1,
  tickId: 0,
  depthLamports: null,
  rewards: [],
  takesDeposits: true,
};
const NFT = "Nft1111111111111111111111111111111111111111";
const BOAT = {
  nftMint: NFT,
  pool: PIER.address,
  inRange: true,
  ranges: 9,
  lowerPrice: 170,
  upperPrice: 190,
  worth: { xRaw: "560000000", yRaw: "86000000", lamports: "1040000000" },
  fees: { xRaw: "0", yRaw: "540000", lamports: "3000000" },
  rewards: [],
  empty: false,
  cared: false,
  care: null,
};
const OPEN = { action: "open", goesIn: { xRaw: "500000000", yRaw: "100000000", lamports: "1000000000" }, swap: { lamports: "0", feeBps: 0 }, networkLamports: 10_000, depositLamports: 57_000_000, nftMint: NFT };
const CHAIN = ledgerOfOpen({ ...OPEN, goesIn: { ...OPEN.goesIn, lamports: "1055555555" } }, PIER.address, Date.parse("2026-11-18T10:00:00Z"));
const DEVICE = ledgerOfOpen(OPEN, PIER.address, Date.parse("2026-11-18T10:00:00Z"));
const engineOf = (pro = [], dlmm = []) => ({ pro: new Map(pro.map((row) => [row.nftMint, row])), dlmm: new Map(dlmm.map((row) => [row.position, row])) });
const VIEW = {
  kind: "dlmm",
  address: "Pos1111111111111111111111111111111111111111",
  pool: "Pool111111111111111111111111111111111111111",
  name: "SOL-USDC",
  x: { mint: PIER.x.mint, symbol: "SOL", amount: 1, unclaimed: 0, priceUsd: 180 },
  y: { mint: PIER.y.mint, symbol: "USDC", amount: 90, unclaimed: 1, priceUsd: 1 },
  rangeState: "in_range",
  lower: 170,
  upper: 190,
  price: 180,
  valueUsd: 270,
  unclaimedUsd: 1,
  lockedBps: 0,
  feesElsewhere: false,
  hasRewards: false,
  slot: 1,
  at: 1,
  pricesAt: null,
};
const input = (over) => ({ views: [], entries: new Map(), staked: [], lent: [], markets: {}, proBoats: [BOAT], proPiers: [PIER], solPriceUsd: 150, ...over });

test("a Pro position opened elsewhere: the engine's entry from the chain counts the result, on any device", () => {
  const [row] = positionRows(input({ engine: engineOf([{ nftMint: NFT, status: "known", source: "chain", ledger: CHAIN }]) }));
  assert.equal(row.result.unknown, null);
  assert.ok(Math.abs(row.investedUsd - 1.055555555 * 150) < 1e-6);
  assert.notEqual(row.vsHoldUsd, null);
});

test("this device first — it moves with every action taken here, at once; the engine where the device keeps nothing", () => {
  const device = new Map([[NFT, DEVICE]]);
  /* The fourth review: the engine's read may stand behind an action just taken here; the device's never does. */
  assert.deepEqual(proEntryFor(NFT, engineOf([{ nftMint: NFT, status: "known", source: "chain", ledger: CHAIN }]), device), { ledger: DEVICE, status: null });
  assert.equal(proEntryFor(NFT, engineOf([{ nftMint: NFT, status: "unknown", source: null, ledger: null }]), device).ledger, DEVICE);
  assert.deepEqual(proEntryFor(NFT, engineOf([{ nftMint: NFT, status: "known", source: "chain", ledger: CHAIN }]), new Map()), { ledger: CHAIN, status: "known" });
  assert.equal(proEntryFor(NFT, NO_ENGINE_ENTRIES, device).ledger, DEVICE);
  assert.deepEqual(proEntryFor(NFT, NO_ENGINE_ENTRIES, new Map()), { ledger: null, status: null });
  const [spare] = positionRows(input({ ledgers: device, engine: engineOf([{ nftMint: NFT, status: "known", source: "chain", ledger: CHAIN }]) }));
  assert.equal(spare.investedUsd, 150, "the device's own figure");
});

test("a part taken out is said and not counted; an empty position counts nothing and asks nothing of the line", () => {
  const [changed] = positionRows(input({ engine: engineOf([{ nftMint: NFT, status: "changed", source: "chain", ledger: CHAIN }]) }));
  assert.equal(changed.result.unknown, "changed");
  assert.equal(changed.vsHoldUsd, null);
  const empty = proPositionRow({ ...BOAT, empty: true, worth: { xRaw: "0", yRaw: "0", lamports: "0" } }, PIER, 150, CHAIN, "changed");
  assert.equal(empty.result, undefined);
  assert.equal(empty.vsHoldUsd, undefined);
});

test("a DLMM position: the engine's entry from Meteora's index counts the result; DAMM v2 keeps the device's alone", () => {
  const entry = { x: 1, y: 90, usd: 270, claimedUsd: 0.5, at: 1 };
  const engine = engineOf([], [{ position: VIEW.address, status: "known", source: "chain", entry }]);
  const [row] = positionRows(input({ proBoats: [], views: [VIEW], engine }));
  assert.equal(row.investedUsd, 270);
  assert.equal(row.unknown, null);
  assert.ok(Math.abs(row.vsHoldUsd - 1.5) < 1e-9, "worth 270 against holding 270, plus the fees: 1 to take and 0.5 taken");
  assert.equal(poolEntryFor(VIEW.address, engine, new Map()).entry.source, "ryntra");
  const [damm] = positionRows(input({ proBoats: [], views: [{ ...VIEW, kind: "damm-v2" }], engine }));
  assert.deepEqual([damm.investedUsd, damm.unknown], [null, "entry"]);
  const [changed] = positionRows(input({ proBoats: [], views: [VIEW], engine: engineOf([], [{ position: VIEW.address, status: "changed", source: "chain", entry }]) }));
  assert.deepEqual([changed.vsHoldUsd, changed.unknown], [null, "changed"]);
  const [noPrice] = positionRows(input({ proBoats: [], views: [{ ...VIEW, valueUsd: null }], engine }));
  assert.equal(noPrice.unknown, "price");
});

test("the words: what went in is read from the opening — no «on this device», no technical word, both languages", () => {
  for (const lang of ["en", "uk"]) {
    for (const key of ["resultEntry", "vsHoldWhy", "totalsText"]) assert.doesNotMatch(EARN[lang][key], /device|пристр|chain|ланцюг|engine|двигун|api/i, `${lang}.${key}`);
    assert.doesNotMatch(EARN[lang].since("18 Nov"), /device|пристр/);
  }
  const screen = readFileSync(new URL("./EarnScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /row\.result \? row\.result\.unknown : \(row\.unknown \?\? null\)/, "the line under the table says why, row by row");
});

test("the device hands its entry again when it moved since the engine kept its word — never over the chain's, never the same twice", () => {
  const ME = "Me11111111111111111111111111111111111111111";
  const taken = { ...DEVICE, collectedLamports: "2000000", costsLamports: String(BigInt(DEVICE.costsLamports) + 5_000n) };
  const device = new Map([[NFT, taken]]);
  const none = new Set();
  /* The engine kept this device's first word; a take since moved the entry here: handed again. */
  const kept = engineOf([{ nftMint: NFT, status: "known", source: "device", ledger: DEVICE }]);
  const hand = entriesToHand(ME, kept, device, new Map(), none);
  assert.deepEqual(hand.pro, [taken]);
  assert.equal(hand.keys.length, 1);
  /* Once handed, not again until it changes; the engine keeping the same figures: nothing to hand. */
  assert.deepEqual(entriesToHand(ME, kept, device, new Map(), new Set(hand.keys)).pro, []);
  assert.deepEqual(entriesToHand(ME, engineOf([{ nftMint: NFT, status: "known", source: "device", ledger: JSON.parse(JSON.stringify(taken)) }]), device, new Map(), none).pro, []);
  /* The engine answers from the chain: never written over. Unknown: handed. A lost entry: never. */
  assert.deepEqual(entriesToHand(ME, engineOf([{ nftMint: NFT, status: "known", source: "chain", ledger: CHAIN }]), device, new Map(), none).pro, []);
  assert.deepEqual(entriesToHand(ME, engineOf([{ nftMint: NFT, status: "unknown", source: null, ledger: null }]), device, new Map(), none).pro, [taken]);
  assert.deepEqual(entriesToHand(ME, kept, new Map([[NFT, { ...taken, lost: true }]]), new Map(), none).pro, []);
  /* DLMM alike: the device's entry moved since the engine kept it (a fee claimed here). */
  const entry = { x: 1, y: 90, usd: 270, claimedUsd: 0, at: 1 };
  const here = new Map([[VIEW.address, { ...entry, claimedUsd: 0.5, source: "ryntra" }]]);
  const dlmmKept = engineOf([], [{ position: VIEW.address, status: "known", source: "device", entry }]);
  assert.deepEqual(entriesToHand(ME, dlmmKept, new Map(), here, none).dlmm, [{ position: VIEW.address, entry: { ...entry, claimedUsd: 0.5 } }]);
  assert.deepEqual(entriesToHand(ME, engineOf([], [{ position: VIEW.address, status: "known", source: "device", entry: { ...entry, claimedUsd: 0.5 } }]), new Map(), here, none).dlmm, []);
  assert.deepEqual(entriesToHand(ME, engineOf([], [{ position: VIEW.address, status: "known", source: "chain", entry }]), new Map(), here, none).dlmm, []);
  assert.deepEqual(entriesToHand(ME, dlmmKept, new Map(), new Map([[VIEW.address, { ...entry, claimedUsd: 0.5, source: "ryntra", pending: { at: 1 } }]]), none).dlmm, [], "a deposit the chain has not settled yet waits");
});

test("an entry is handed only once the engine took it — a 429, a 503 or no proof lets it go for the next turn", async () => {
  const handed = new Set();
  const keys = ["me:nft:a", "me:pos:b"];
  /* While in flight, the same keys stand as handed: the same entry is not sent twice at once. */
  let release;
  const flight = handOnce(keys, handed, () => new Promise((resolve) => { release = resolve; }));
  assert.deepEqual([...handed], keys);
  release(false);
  assert.equal(await flight, false);
  assert.deepEqual([...handed], [], "not taken (429, 503, no proof): let go, handed next turn");
  assert.equal(await handOnce(keys, handed, async () => { throw new Error("offline"); }), false);
  assert.deepEqual([...handed], [], "no network: let go");
  assert.equal(await handOnce(keys, handed, async () => true), true);
  assert.deepEqual([...handed], keys, "taken: not handed again until its figures change");
  /* A failure of other keys leaves what was taken before as it was. */
  assert.equal(await handOnce(["me:nft:c"], handed, async () => false), false);
  assert.deepEqual([...handed], keys);
  /* The device's own hand goes through it. */
  const source = readFileSync(new URL("./entries.ts", import.meta.url), "utf8");
  assert.match(source, /await handOnce\(keys, handed,/);
  assert.doesNotMatch(source, /for \(const key of keys\) handed\.add\(key\)/);
});

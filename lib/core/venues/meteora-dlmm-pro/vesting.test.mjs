/**
 * A position's vesting lock, with no network: the schedule's checks before anything is signed, the release
 * the program makes at a moment — Meteora's own worked example — and the venue's build of the lock, of a withdrawal
 * after the cliff and of a read, on the rehearsal's recorded state with the position's account rewritten to hold a
 * schedule.
 *
 * The lock itself, the refusal of a second schedule and a withdrawal after the cliff landed on the program's mainnet
 * bytes in `scripts/launch-qa/conviction-lock-vesting-rehearsal.mjs`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MAX_VESTING_DURATION, MAX_VESTING_DURATION_SLOT, PoolErrorCode, derivePosition } from "@meteora-ag/dlmm-pro-sdk";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";

import { readFixture, rpcConnection, snapshotSource } from "./fixture-kit.mjs";

const { MAX_VESTING_SPAN, POSITION_ALREADY_HAD_VESTING, VestingRefusal, nextReleaseAt, releasableAt, releasedBpsAt, scheduleOfAccount, vestingEndOf, vestingFailureWords, vestingTermsOf } = await import("./vesting.ts");
const { createDlmmProVenue } = await import("./venue.server.ts");
const { DlmmProRefusal, dlmmProClientOf } = await import("./sdk.server.ts");
const { DLMM_PRO_UNITS } = await import("./tx.server.ts");

const DAY = 86_400;
const WEEK = 7 * DAY;

/* ------------------------------------------------------------------ the checks before signing */

const refusedTerms = (request, context = { unit: "timestamp", now: 1_000n }) => {
  try {
    vestingTermsOf(request, context);
    return null;
  } catch (error) {
    assert.ok(error instanceof VestingRefusal, `not a refusal: ${error}`);
    return error.message;
  }
};
const fourMonths = { cliffPoint: 1_000 + 90 * DAY, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 };

test("the ten years are the program's own: 315 360 000 seconds, 1 261 440 000 slots", () => {
  assert.equal(MAX_VESTING_SPAN.timestamp, BigInt(MAX_VESTING_DURATION.toString()));
  assert.equal(MAX_VESTING_SPAN.slot, BigInt(MAX_VESTING_DURATION_SLOT.toString()));
  assert.equal(MAX_VESTING_SPAN.timestamp, 315_360_000n);
  assert.equal(MAX_VESTING_SPAN.slot, 1_261_440_000n);
  assert.equal(POSITION_ALREADY_HAD_VESTING, PoolErrorCode.PositionAlreadyHadVesting);
});

test("a schedule passes when the cliff is ahead, the shares make 100% and it ends within ten years", () => {
  assert.deepEqual(vestingTermsOf(fourMonths, { unit: "timestamp", now: 1_000n }), { cliffPoint: 1_000n + 90n * 86_400n, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 2_592_000n, numberOfPeriod: 4, bps: 10_000 });
  /* No cliff point — the cliff is the moment the lock lands; one cliff that releases everything, no periods. */
  assert.deepEqual(vestingTermsOf({ cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: 0, numberOfPeriod: 0, bps: 4_000 }, { unit: "slot", now: 5n }), { cliffPoint: null, cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: 0n, numberOfPeriod: 0, bps: 4_000 });
  /* A named cliff two minutes ahead is still ahead when the lock lands; sooner, it is asked for as «at landing». */
  assert.equal(refusedTerms({ ...fourMonths, cliffPoint: 1_120 }), null);
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: 1_119 }), /too soon/);
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: 1_000 }), /too soon/, "exactly now at the build is in the past by the landing");
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: 1_299 }, { unit: "slot", now: 1_000n }), /too soon/, "300 slots on a slot pool");
  assert.equal(refusedTerms({ ...fourMonths, cliffPoint: 1_300 }, { unit: "slot", now: 1_000n }), null);
  /* Exactly ten years from now to the last release. */
  assert.equal(refusedTerms({ cliffPoint: 1_000 + 315_360_000 - 4 * 30 * DAY, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 }), null);
});

test("what the program would refuse is refused here, before any bytes", () => {
  assert.match(refusedTerms({ ...fourMonths, bpsPerPeriod: 2_400 }), /add up to exactly 100%/);
  assert.match(refusedTerms({ ...fourMonths, cliffUnlockBps: 100 }), /add up to exactly 100%/);
  /* A sum past 16 bits — the program's MathOverflow — is just not 100%. */
  assert.match(refusedTerms({ ...fourMonths, bpsPerPeriod: 10_000, numberOfPeriod: 65_535 }), /add up to exactly 100%/);
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: 999 }), /in the past/);
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: 1_000 + 315_360_000 - 4 * 30 * DAY + 1 }), /10 years/);
  assert.equal(refusedTerms({ ...fourMonths, cliffPoint: null, periodFrequency: 315_360_000, numberOfPeriod: 1, bpsPerPeriod: 10_000 }), null, "ten years of one period passes");
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: null, periodFrequency: 315_360_001, numberOfPeriod: 1, bpsPerPeriod: 10_000 }), /10 years/);
  /* Slots: the same ten years are four times as many points. */
  assert.equal(refusedTerms({ cliffPoint: null, cliffUnlockBps: 0, bpsPerPeriod: 10_000, periodFrequency: 1_261_440_000, numberOfPeriod: 1 }, { unit: "slot", now: 0n }), null);
  assert.match(refusedTerms({ cliffPoint: null, cliffUnlockBps: 0, bpsPerPeriod: 10_000, periodFrequency: 1_261_440_001, numberOfPeriod: 1 }, { unit: "slot", now: 0n }), /10 years/);
  /* Periods: all three or none. */
  assert.match(refusedTerms({ ...fourMonths, periodFrequency: 0 }), /all three/);
  assert.match(refusedTerms({ cliffPoint: null, cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: DAY, numberOfPeriod: 0 }), /all three/);
  assert.match(refusedTerms({ ...fourMonths, bps: 0 }), /at least one basis point/);
  assert.match(refusedTerms({ ...fourMonths, bps: 10_001 }), /0 to 10,000/);
  assert.match(refusedTerms({ ...fourMonths, cliffUnlockBps: 1.5 }), /whole number/);
  assert.match(refusedTerms({ ...fourMonths, numberOfPeriod: 65_536 }), /whole number/);
  assert.match(refusedTerms({ ...fourMonths, cliffPoint: -1 }), /whole number/);
  assert.match(refusedTerms({ ...fourMonths, periodFrequency: "30" }), /whole number/);
  assert.match(refusedTerms(null), /names its cliff/);
});

/* ------------------------------------------------------------------ the release, as the program makes it */

test("the release follows Meteora's own example: 20% at the cliff, then 20% a week", () => {
  const schedule = { cliffPoint: 1_000_000n, cliffUnlockBps: 2_000, bpsPerPeriod: 2_000, periodFrequency: BigInt(WEEK), numberOfPeriod: 4 };
  const total = 1_000_000_007n;
  const at = (seconds) => schedule.cliffPoint + BigInt(seconds);
  const released = (seconds) => (BigInt(releasedBpsAt(schedule, at(seconds))) * total) / 10_000n;
  /* positions.mdx, «Vesting Schedule»: the table of a slot of 1 000 000 007 locked at 10 000 bps. */
  assert.equal((BigInt(releasedBpsAt(schedule, schedule.cliffPoint - 1n)) * total) / 10_000n, 0n, "before the cliff");
  assert.equal(released(0), 200_000_001n, "at the cliff");
  assert.equal(released(6 * DAY), 200_000_001n, "six days");
  assert.equal(released(WEEK), 400_000_002n, "one week");
  assert.equal(released(10 * DAY), 400_000_002n, "ten days");
  assert.equal(released(2 * WEEK), 600_000_004n, "two weeks");
  assert.equal(released(3 * WEEK), 800_000_005n, "three weeks");
  assert.equal(released(4 * WEEK), total, "four weeks: everything");
  assert.equal(released(40 * WEEK), total, "the periods are capped");
  /* What a slot still counts as vesting and the schedule has made due: the program's next touch frees it. */
  assert.equal(releasableAt(schedule, { vesting: total, released: 0n }, at(WEEK)), 400_000_002n);
  assert.equal(releasableAt(schedule, { vesting: total - 200_000_001n, released: 200_000_001n }, at(WEEK)), 200_000_001n, "the cliff's share was freed already");
  assert.equal(releasableAt(schedule, { vesting: total - 400_000_002n, released: 400_000_002n }, at(10 * DAY)), 0n, "nothing new until the next period");
  assert.equal(releasableAt(schedule, { vesting: 0n, released: total }, at(40 * WEEK)), 0n, "all released");
  assert.equal(releasableAt(null, { vesting: 5n, released: 0n }, at(0)), 0n, "no schedule, nothing releases");
});

test("the next release and the end of a schedule", () => {
  const fromCliff = { cliffPoint: 1_000n, cliffUnlockBps: 2_000, bpsPerPeriod: 2_000, periodFrequency: 100n, numberOfPeriod: 4 };
  assert.equal(nextReleaseAt(fromCliff, 0n), 1_000n, "the cliff releases its share");
  assert.equal(nextReleaseAt(fromCliff, 1_000n), 1_100n);
  assert.equal(nextReleaseAt(fromCliff, 1_399n), 1_400n);
  assert.equal(nextReleaseAt(fromCliff, 1_400n), null, "everything is out");
  assert.equal(vestingEndOf(fromCliff), 1_400n);
  const noCliffShare = { ...fromCliff, cliffUnlockBps: 0, bpsPerPeriod: 2_500 };
  assert.equal(nextReleaseAt(noCliffShare, 0n), 1_100n, "a cliff that releases nothing is not a release");
  const oneCliff = { cliffPoint: 50n, cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: 0n, numberOfPeriod: 0 };
  assert.equal(nextReleaseAt(oneCliff, 10n), 50n);
  assert.equal(nextReleaseAt(oneCliff, 50n), null);
  assert.equal(releasedBpsAt(oneCliff, 50n), 10_000);
  assert.equal(vestingEndOf(oneCliff), 50n);
});

test("a position's account says whether it ever had a schedule; the program's refusals read as a person's words", () => {
  assert.equal(scheduleOfAccount({ cliffPoint: 0, periodFrequency: 0, cliffUnlockBps: 0, bpsPerPeriod: 0, numberOfPeriod: 0, initialize: 0 }), null);
  assert.deepEqual(scheduleOfAccount({ cliffPoint: 7, periodFrequency: 3, cliffUnlockBps: 1, bpsPerPeriod: 2, numberOfPeriod: 3, initialize: 1 }), { cliffPoint: 7n, periodFrequency: 3n, cliffUnlockBps: 1, bpsPerPeriod: 2, numberOfPeriod: 3 });
  assert.match(vestingFailureWords(6042), /already has its lock schedule/);
  assert.ok(vestingFailureWords(6037));
  assert.ok(vestingFailureWords(PoolErrorCode.LiquidityIsZero));
  assert.equal(vestingFailureWords(6000), null);
});

/* ------------------------------------------------------------------ the venue, on recorded state */

const fixture = readFixture(new URL("./fixtures/rehearsal.json.gz", import.meta.url));
const { who, addresses, terms } = fixture;
const key = (address) => new PublicKey(address);
const refusal = (work) => work().then(() => null, (error) => (error instanceof DlmmProRefusal ? error : new Error(`not a refusal: ${error}`)));

/** The rehearsal's state at a moment, with the accounts named rewritten. */
function at(moment, changes = {}) {
  const snapshot = fixture.snapshots[moment];
  const accounts = { ...snapshot.accounts, ...changes };
  const connection = rpcConnection(snapshotSource({ ...snapshot, accounts }, {}));
  return { connection, venue: createDlmmProVenue({ connection, referralOwner: who.referral }), clock: snapshot.clock };
}

const HEAD = 144;
const writeU128 = (data, offset, value) => {
  data.writeBigUInt64LE(value & ((1n << 64n) - 1n), offset);
  data.writeBigUInt64LE(value >> 64n, offset + 8);
};
const readU128 = (data, offset) => data.readBigUInt64LE(offset) + (data.readBigUInt64LE(offset + 8) << 64n);
/**
 * A position's account as the program would leave it under a schedule: the head's `vesting` (offset 120 of the
 * bytemuck head) and each slot's four liquidities (the first 64 bytes of a slot; 192-byte slots on a pool with rewards,
 * as pool B is). `split` gives, of a slot's whole liquidity as recorded, what is unlocked, vesting and released — a
 * released share that was taken out is in neither of the first two. The builds read the position, not the ticks.
 */
function withSchedule(moment, nftMint, schedule, split, slotBytes = 192) {
  const address = derivePosition(key(nftMint)).toBase58();
  const entry = fixture.snapshots[moment].accounts[address];
  const data = Buffer.from(entry.data, "base64");
  if (schedule) {
    data.writeBigUInt64LE(BigInt(schedule.cliffPoint), 120);
    data.writeBigUInt64LE(BigInt(schedule.periodFrequency), 128);
    data.writeUInt16LE(schedule.cliffUnlockBps, 136);
    data.writeUInt16LE(schedule.bpsPerPeriod, 138);
    data.writeUInt16LE(schedule.numberOfPeriod, 140);
    data.writeUInt8(1, 142);
  }
  assert.equal((data.length - HEAD) % slotBytes, 0, "whole slots");
  const totals = [];
  for (let offset = HEAD; offset < data.length; offset += slotBytes) {
    const total = readU128(data, offset) + readU128(data, offset + 16) + readU128(data, offset + 32);
    const { unlocked, vesting, released } = split(total);
    assert.ok(unlocked + vesting <= total);
    writeU128(data, offset, unlocked);
    writeU128(data, offset + 16, 0n);
    writeU128(data, offset + 32, vesting);
    writeU128(data, offset + 48, released);
    totals.push(total);
  }
  return { changes: { [address]: { ...entry, data: data.toString("base64") } }, totals };
}

/* The one-slot position of pool B, the creator's, unlocked at the rehearsal's end. */
const B = { pool: addresses.poolB, nftMint: addresses.positionB, owner: who.creator };
const NOW = BigInt(fixture.snapshots.theEnd.clock.unix);

test("a lock with a schedule on a position that is there: one program call, the holder alone, the terms as checked", async () => {
  const { venue, connection } = at("theEnd");
  const schedule = { cliffPoint: Number(NOW) + 90 * DAY, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 };
  const build = await venue.positions.lockVesting({ ...B, schedule });
  const message = VersionedTransaction.deserialize(Buffer.from(build.wireBase64, "base64")).message;
  const keys = message.staticAccountKeys.map((entry) => entry.toBase58());
  assert.deepEqual(keys.slice(0, message.header.numRequiredSignatures), [who.creator], "nobody signs beside the holder");
  const calls = message.compiledInstructions.filter((ix) => keys[ix.programIdIndex] !== "ComputeBudget111111111111111111111111111111");
  assert.equal(calls.length, 1);
  const decoded = dlmmProClientOf(connection).program.coder.instruction.decode(Buffer.from(calls[0].data));
  assert.equal(decoded.name, "lockVestingPosition");
  const parameters = decoded.data.parameters;
  assert.equal(parameters.cliffPoint.toString(), String(schedule.cliffPoint));
  assert.equal(parameters.cliffUnlockBps, 0);
  assert.equal(parameters.bpsPerPeriod, 2_500);
  assert.equal(parameters.periodFrequency.toString(), String(30 * DAY));
  assert.equal(parameters.numberOfPeriod, 4);
  assert.equal(parameters.bps, 10_000);
  assert.equal(typeof parameters.expectedLayoutVersion, "number", "a position that is there names its layout: a delegate's reorder in between refuses the lock");
  assert.equal(build.units, DLMM_PRO_UNITS.lockVesting.base + DLMM_PRO_UNITS.lockVesting.perRange);
  assert.deepEqual(build.vesting, { unit: "timestamp", ...schedule, bps: 10_000 });
});

test("a lock with a schedule is refused before any bytes: a second schedule, terms the program refuses, another's position", async () => {
  const schedule = { cliffPoint: Number(NOW) + DAY, cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: 0, numberOfPeriod: 0 };
  const had = withSchedule("theEnd", B.nftMint, { cliffPoint: Number(NOW) - 400 * DAY, cliffUnlockBps: 10_000, bpsPerPeriod: 0, periodFrequency: 0, numberOfPeriod: 0 }, (total) => ({ unlocked: total, vesting: 0n, released: total }));
  const second = await refusal(() => at("theEnd", had.changes).venue.positions.lockVesting({ ...B, schedule }));
  assert.equal(second?.code, "BAD_INPUT");
  assert.equal(second?.program, 6042, "the program's own number, for whoever tells it");
  assert.match(second?.message ?? "", /already has its lock schedule/, "even after the first released everything");
  const { venue } = at("theEnd");
  for (const [why, bad] of [
    ["the cliff in the past", { ...schedule, cliffPoint: Number(NOW) - 1 }],
    ["shares that miss 100%", { ...schedule, cliffUnlockBps: 9_999 }],
    ["past ten years", { ...schedule, cliffPoint: Number(NOW) + 315_360_001 }],
  ]) {
    const refused = await refusal(() => venue.positions.lockVesting({ ...B, schedule: bad }));
    assert.equal(refused?.code, "BAD_INPUT", why);
  }
  assert.equal((await refusal(() => venue.positions.lockVesting({ ...B, owner: who.stranger, schedule })))?.code, "BAD_INPUT", "only the holder of the NFT");
});

test("before the cliff nothing comes out, and the refusal says when it will", async () => {
  const cliff = Number(NOW) + 10 * DAY;
  const locked = withSchedule("theEnd", B.nftMint, { cliffPoint: cliff, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 }, (total) => ({ unlocked: 0n, vesting: total, released: 0n }));
  const { venue } = at("theEnd", locked.changes);
  const refused = await refusal(() => venue.positions.remove({ ...B, bps: 10_000, slippageBps: 100 }));
  assert.equal(refused?.code, "NOTHING_TO_DO");
  assert.match(refused?.message ?? "", new RegExp(`next release is at ${new Date((cliff + 30 * DAY) * 1000).toISOString().slice(0, 10)}`), "a cliff that releases nothing: the first period's end");
  const view = await venue.positions.read(B);
  assert.equal(view.slots[0].free, "0");
  assert.equal(view.slots[0].releasable, "0");
  assert.equal(view.vesting.releasedBps, 0);
  assert.equal(view.vesting.nextReleasePoint, cliff + 30 * DAY);
  assert.equal(view.vesting.lockedLiquidity, locked.totals[0].toString());
  assert.equal((await refusal(() => venue.positions.lockPermanently({ ...B, bps: 10_000 })))?.code, "NOTHING_TO_DO", "nothing to lock for ever either");
});

test("after the cliff a withdrawal takes exactly what vested — what the program releases first", async () => {
  const cliff = Number(NOW) - 30 * DAY - 60;
  const schedule = { cliffPoint: cliff, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 };
  const locked = withSchedule("theEnd", B.nftMint, schedule, (total) => ({ unlocked: 0n, vesting: total, released: 0n }));
  const { venue } = at("theEnd", locked.changes);
  const total = locked.totals[0];
  const due = (total * 2_500n) / 10_000n;
  const view = await venue.positions.read(B);
  assert.equal(view.slots[0].releasable, due.toString(), "one period after the cliff: a quarter, not yet moved by the program");
  assert.equal(view.slots[0].free, due.toString());
  assert.equal(view.slots[0].unlocked, "0", "the account itself still counts it as vesting");
  assert.deepEqual(
    { ...view.vesting },
    {
      unit: "timestamp",
      at: Number(NOW),
      cliffPoint: cliff,
      cliffUnlockBps: 0,
      bpsPerPeriod: 2_500,
      periodFrequency: 30 * DAY,
      numberOfPeriod: 4,
      endPoint: cliff + 120 * DAY,
      nextReleasePoint: cliff + 60 * DAY,
      cliffAt: new Date(cliff * 1000).toISOString(),
      endsAt: new Date((cliff + 120 * DAY) * 1000).toISOString(),
      nextReleaseAt: new Date((cliff + 60 * DAY) * 1000).toISOString(),
      releasedBps: 2_500,
      scheduledLiquidity: total.toString(),
      releasedLiquidity: "0",
      releasableLiquidity: due.toString(),
      lockedLiquidity: (total - due).toString(),
    },
  );
  const all = await venue.positions.remove({ ...B, bps: 10_000, slippageBps: 100 });
  assert.equal(all.liquidity, due.toString(), "all of what vested");
  assert.equal(all.releasing, due.toString());
  assert.ok(BigInt(all.expected.xRaw) + BigInt(all.expected.yRaw) > 0n);
  const half = await venue.positions.remove({ ...B, bps: 5_000, slippageBps: 100 });
  assert.equal(half.liquidity, ((due * 5_000n) / 10_000n).toString(), "a share is of what is free once the program has released");

  /* The quarter taken already: nothing new until the second period ends. */
  const taken = withSchedule("theEnd", B.nftMint, schedule, (whole) => ({ unlocked: 0n, vesting: whole - (whole * 2_500n) / 10_000n, released: (whole * 2_500n) / 10_000n }));
  const again = await refusal(() => at("theEnd", taken.changes).venue.positions.remove({ ...B, bps: 10_000, slippageBps: 100 }));
  assert.equal(again?.code, "NOTHING_TO_DO");
  assert.match(again?.message ?? "", /Nothing more has released/);
  /* Something free, a share too small to take any of it: said as it is. */
  const dust = withSchedule("theEnd", B.nftMint, schedule, (whole) => ({ unlocked: 1n, vesting: whole - 1n - (whole * 2_500n) / 10_000n, released: (whole * 2_500n) / 10_000n }));
  assert.match((await refusal(() => at("theEnd", dust.changes).venue.positions.remove({ ...B, bps: 1, slippageBps: 100 })))?.message ?? "", /too small/);
  /* With unlocked liquidity beside the schedule, both come out. */
  const beside = withSchedule("theEnd", B.nftMint, schedule, (whole) => ({ unlocked: whole / 2n, vesting: whole - whole / 2n, released: 0n }));
  const both = await at("theEnd", beside.changes).venue.positions.remove({ ...B, bps: 10_000, slippageBps: 100 });
  const besideTotal = beside.totals[0];
  assert.equal(both.releasing, (((besideTotal - besideTotal / 2n) * 2_500n) / 10_000n).toString());
  assert.equal(both.liquidity, (besideTotal / 2n + BigInt(both.releasing)).toString());
});

test("an opening locks under a schedule as its own step, packed with the opening where it fits", async () => {
  const { venue } = at("opened");
  const nftMint = Keypair.generate().publicKey.toBase58();
  const now = fixture.snapshots.opened.clock.unix;
  const shape = { strategy: "curve", minTickId: terms.firstTick, maxTickId: terms.firstTick + 460 * terms.tickSpacing };
  const request = { pool: addresses.pool, wallet: who.creator, nftMint, shape, amountXRaw: "50000000000000", amountYRaw: "0", slippageBps: 0, maxRanges: 10 };
  const vesting = { cliffPoint: now + 90 * DAY, cliffUnlockBps: 0, bpsPerPeriod: 2_500, periodFrequency: 30 * DAY, numberOfPeriod: 4 };
  const plain = await venue.positions.open(request);
  const vested = await venue.positions.open({ ...request, vesting });
  assert.equal(plain.vesting, null);
  assert.deepEqual(vested.vesting, { unit: "timestamp", ...vesting, bps: 10_000 });
  assert.deepEqual(vested.steps.map((step) => step.role), ["OPEN", "DEPOSIT", "LOCK_VESTING"]);
  assert.deepEqual(vested.packed.map((tx) => tx.roles), [["OPEN", "DEPOSIT", "LOCK_VESTING"]], "ten ranges open, fill and lock in one message");
  assert.equal(vested.steps[2].units, DLMM_PRO_UNITS.lockVesting.base + 10 * DLMM_PRO_UNITS.lockVesting.perRange);
  assert.deepEqual(vested.deposit, plain.deposit, "a lock changes nothing of what is deposited");
  /* The lock signed by the wallet that opens: the same position, no layout to guard. */
  const message = VersionedTransaction.deserialize(Buffer.from(vested.steps[2].wireBase64, "base64")).message;
  const keys = message.staticAccountKeys.map((entry) => entry.toBase58());
  assert.deepEqual(keys.slice(0, message.header.numRequiredSignatures), [who.creator]);
  assert.ok(keys.includes(vested.position));
  const both = await venue.positions.open({ ...request, lockBps: 2_000, vesting });
  assert.deepEqual(both.steps.map((step) => step.role), ["OPEN", "DEPOSIT", "LOCK", "LOCK_VESTING"], "for ever first: the schedule holds what is left");
  const handed = await venue.positions.open({ ...request, vesting, handOverTo: who.referral });
  assert.deepEqual(handed.steps.map((step) => step.role), ["OPEN", "DEPOSIT", "LOCK_VESTING", "HANDOVER"], "locked by the opener, then handed over");
  for (const [why, bad] of [
    ["everything for ever leaves nothing to schedule", { ...request, lockBps: 10_000, vesting }],
    ["a cliff in the past", { ...request, vesting: { ...vesting, cliffPoint: now - 1 } }],
    ["shares that miss 100%", { ...request, vesting: { ...vesting, bpsPerPeriod: 2_000 } }],
    ["past ten years", { ...request, vesting: { ...vesting, periodFrequency: 3_000 * DAY } }],
  ]) {
    assert.equal((await refusal(() => venue.positions.open(bad)))?.code, "BAD_INPUT", why);
  }
});

test("a read of a position that never had a schedule tells none, and frees nothing more than unlocked", async () => {
  const view = await at("theEnd").venue.positions.read(B);
  assert.equal(view.vesting, null);
  assert.equal(view.slots[0].free, view.slots[0].unlocked);
  assert.equal(view.slots[0].released, "0");
  assert.equal(view.slots[0].releasable, "0");
});

/**
 * The Conviction Pool's ladder put in by the agent — «after the launch reaches its pool, the agent puts the ladder in by
 * itself»: the terms a person gives once, and the policy of their smart account they become, so that the agent makes
 * the coin's DLMM Pro pool where it is not there yet, opens the ladder — a position above the price, from the person's
 * own coins — and locks it on its schedule, with no signature of theirs at the moment the curve graduates.
 *
 * The same primitive as the grid (`../grid-auto/terms.ts`), the budget and the care (`../mandate/**`, `../care/**`):
 * the coins wait in a vault of the person's Squads smart account — index `CONVICTION_VAULT_BASE` and up, apart from the
 * budget's (0), the cares' (1, 2, …) and the grids' (200–254) — and one ProgramInteraction policy on it names the one
 * key that may act (the agent's, in Google Cloud KMS) and what it may do. The program holds the bounds:
 *
 * - `initialize_pool_with_static_config` (or, where the static config is not on the cluster, `initialize_launch_pool`)
 *   of the one pool the coin's ladder stands in — its address pinned, the person its creator. The agent's round has the
 *   vault pay its rent, from the SOL the person put there for it;
 * - `open_position` of **the ladder's one position** — its NFT made at the approval, its key sealed on the server and
 *   never the agent's — on that pool, the vault its owner, and **every range no lower than the person's floor**: ×X of
 *   the price the curve graduates at, which the curve's own config fixes before the launch. The program does not keep a
 *   position's ranges in order, so the policy pins how many there are and each one's lower tick
 *   (`openFloorConstraints`). A tick is a signed number the program's byte rules compare unsigned: the floor is written
 *   as the one interval of its unsigned bytes (`floorConstraints`);
 * - `add_liquidity_by_weight` **into that position alone** — never one somebody else opened and gave the vault — from
 *   the vault's own account of the coin, signed by the vault, with none of the quote coin, so only ranges above the
 *   pool's price take anything;
 * - `lock_vesting_position` over that position, signed by the vault, with a cliff no later than `lockBound`, the person's
 *   period and parts, and the whole position in it (`bps` = 10 000) — a stolen key cannot lock the coins for ever.
 *
 * No bound on the sum and no end date: the ladder's coins are what the
 * person put in the vault, the vault is the only bound, and «Stop» is always there. With no spending limit the program
 * tracks none of the vault's accounts, so the position's NFT may move and its account close. Nothing else: no swap, no
 * transfer, no remove, no other pool, no other program.
 *
 * What the policy cannot hold, and the agent's signer does (`./judge.ts`): the floor against the price now — ×X of the
 * main pool's price at the moment the ladder goes in, when that is above ×X of the graduation — the DLMM Pro pool held
 * to the main pool's price (anyone may make it, at any price), every range on the pool's spacing and above its price,
 * the split of the lock's shares exactly the person's, a new pool's first price at the main pool's.
 *
 * Pure: the program's discriminators and account places are written here and held to the SDK's IDL by
 * `./conviction-auto.test.mjs`.
 */

import { PublicKey } from "@solana/web3.js";
import { derivePosition } from "@meteora-ag/dlmm-pro-sdk";

import type { AccountConstraint, DataConstraint, InstructionConstraint, ProgramInteractionPolicy } from "../mandate/ssa.ts";
import { CONVICTION_LOCK_MONTHS, CONVICTION_TERMS, CONVICTION_X, DAY_SECONDS, convictionSchedule, tickOfRawPrice, type ConvictionLockMonths, type ConvictionX } from "../core/launch/conviction.ts";
import { MAX_TICK_ID, MIN_TICK_ID, alignTickDown } from "../core/venues/meteora-dlmm-pro/ticks.ts";
import { DLMM_PRO_PROGRAM_ID, LAMPORTS_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, vaultAccountOf } from "../grid-auto/terms.ts";

export { DLMM_PRO_PROGRAM_ID, LAMPORTS_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, vaultAccountOf };

/** The first vault a ladder's coins wait in; a person's next ladder takes the next index. Apart from the grids' 200–254. */
export const CONVICTION_VAULT_BASE = 100;
export const CONVICTION_VAULT_LAST = 199;
/** The latest end date a caller may still ask for; the terms the window writes have none. */
export const CONVICTION_MAX_DAYS = 365;
/**
 * How long after the approval the curve may still graduate for the agent to lock the ladder: the lock's latest cliff is
 * this far plus the lock's own cliff. Past it the agent cannot lock, and the person's coins wait in the vault for her.
 */
export const CONVICTION_WATCH_DAYS = 365;

/** Anchor discriminators of the calls, from the program's IDL (SDK 0.1.3). */
export const CONVICTION_DISC = Object.freeze({
  staticPool: Uint8Array.from(Buffer.from("1f89878b10ca84a5", "hex")),
  launchPool: Uint8Array.from(Buffer.from("5d0771d0cd928c56", "hex")),
  open: Uint8Array.from(Buffer.from("87802f4d0f98f031", "hex")),
  add: Uint8Array.from(Buffer.from("1c8cee63e7a21595", "hex")),
  lock: Uint8Array.from(Buffer.from("f985c284f38ab128", "hex")),
});

/** Where each call keeps what the policy and the judge pin (the IDL's account order). */
export const CONVICTION_LAYOUT = Object.freeze({
  staticPool: { pool: 0, mintX: 1, mintY: 2, config: 3, creator: 11, payer: 12, accounts: 19 },
  launchPool: { pool: 0, mintX: 1, mintY: 2, creator: 10, payer: 11, userTokenX: 15, userTokenY: 16, accounts: 19 },
  open: { pool: 0, nftMint: 2, nftAccount: 3, position: 4, owner: 5, payer: 6, accounts: 12 },
  add: { pool: 0, position: 1, nftAccount: 2, userTokenX: 4, userTokenY: 5, tokenXMint: 8, tokenYMint: 9, signer: 10, accounts: 15 },
  lock: { pool: 0, position: 1, nftAccount: 2, signer: 3, accounts: 6 },
});

/**
 * Byte places of the parameters the policy reads. `open_position`: `tick_ranges: Vec<{ tick_lower_id: i32,
 * tick_upper_id: i32 }>` — its length, then the first range's lower tick. `add_liquidity_by_weight`: `max_amount_x: u64`,
 * `max_amount_y: u64` first. `lock_vesting_position` with its cliff said (`cliff_point: Some(u64)`): the option's tag,
 * the cliff, then `cliff_unlock_bps: u16`, `bps_per_period: u16`, `period_frequency: u64`, `number_of_period: u16`,
 * `bps: u16`. `initialize_pool_with_static_config`: `initial_sqrt_price: u128`.
 */
export const OPEN_DATA = Object.freeze({ ranges: 8, firstLower: 12, rangeSize: 8 });
export const ADD_DATA = Object.freeze({ maxX: 8, maxY: 16 });
export const LOCK_DATA = Object.freeze({ cliffTag: 8, cliff: 9, cliffUnlockBps: 17, bpsPerPeriod: 19, periodFrequency: 21, numberOfPeriod: 29, bps: 31 });
export const STATIC_POOL_DATA = Object.freeze({ sqrtPrice: 8 });

export type ConvictionPool = Readonly<{
  address: PublicKey;
  mintX: PublicKey;
  mintY: PublicKey;
  programX: PublicKey;
  programY: PublicKey;
  /**
   * How the agent makes the pool where it is not there yet: from the public static config (`config` names it), or —
   * where the cluster has no static config (the devnet stand) — as the pair's launch pool.
   */
  kind: "static" | "launch";
  config: PublicKey | null;
  /** The pool's spacing in ticks, as its config makes it. */
  tickSpacing: number;
}>;

export type ConvictionAutoTerms = Readonly<{
  human: PublicKey;
  agent: PublicKey;
  /** The launch's coin: the ladder is of it. */
  coin: PublicKey;
  /**
   * The ladder's one position NFT, made at the approval: its key is sealed on the server (never the agent's), and the
   * policy lets the coins into that position alone — not into one somebody else opened and gave the vault.
   */
  nftMint: PublicKey;
  /** The DLMM Pro pool the ladder stands in — its address known before it is made. */
  pool: ConvictionPool;
  /** The multiple the ladder starts at and the lock's length, as the person said them — the engine's. */
  x: ConvictionX;
  lockMonths: ConvictionLockMonths;
  /**
   * The lowest tick the ladder's first range may start at, on the pool's spacing: ×X of the price the curve graduates
   * at — fixed by the curve's config before the launch, so nobody moves it.
   */
  floorTick: number;
  /** Unix seconds when the agent's rule ends; null — it does not: the person stops it when she wants. */
  expiresAt: bigint | null;
  /**
   * The longest schedule the lock may set, in the pool's own points (seconds): the latest cliff, the longest period and
   * the most periods (`ladderLockBound`).
   */
  lockBound: Readonly<{ cliffLatest: bigint; periodMost: bigint; periodsMost: number }>;
}>;

const U64_MAX = (1n << 64n) - 1n;
const isTokenProgram = (program: PublicKey) => program.equals(TOKEN_PROGRAM) || program.equals(TOKEN_2022_PROGRAM);

/** The side of the pool the coin is: a DLMM Pro position above the price takes only it. */
export const coinIsX = (terms: Pick<ConvictionAutoTerms, "coin" | "pool">) => terms.pool.mintX.equals(terms.coin);

/** A raw price (pair atoms per coin atom) of a square-root price in Q64.64. */
export const rawPriceOfSqrtX64 = (sqrtPriceX64: bigint): number => {
  const root = Number(sqrtPriceX64) / 2 ** 64;
  return root * root;
};

/**
 * The first tick of the spacing strictly above ×X of a price — what the engine's plan starts a ladder at
 * (`convictionPlan`): the floor of the first range is at or above ×X.
 */
export function floorTickOf(rawPrice: number, x: number, tickSpacing: number): number {
  if (!(rawPrice > 0) || !Number.isFinite(rawPrice)) throw new Error("A floor needs a price above nothing.");
  return alignTickDown(tickOfRawPrice(rawPrice * x), tickSpacing) + tickSpacing;
}

/**
 * The lock's bound for terms written at `nowSeconds`: the latest cliff — the watch's whole window and then the person's
 * own cliff — the period of the engine and the parts of the person's lock. A stolen key locks for no longer.
 */
export function ladderLockBound(lockMonths: ConvictionLockMonths, nowSeconds: bigint): ConvictionAutoTerms["lockBound"] {
  const schedule = convictionSchedule(lockMonths);
  return {
    cliffLatest: nowSeconds + BigInt(CONVICTION_WATCH_DAYS * DAY_SECONDS) + BigInt(schedule.cliffSeconds),
    periodMost: BigInt(CONVICTION_TERMS.periodDays * DAY_SECONDS),
    periodsMost: schedule.periods,
  };
}

/** Why the terms are not a ladder the agent puts in; null when they are. */
export function convictionTermsRefusal(terms: ConvictionAutoTerms, nowSeconds: bigint): string | null {
  if (terms.human.equals(terms.agent)) return "the agent's key is not the person's wallet";
  const pool = terms.pool;
  if (pool.mintX.equals(pool.mintY)) return "the pool trades two coins";
  if (!pool.mintX.equals(terms.coin) && !pool.mintY.equals(terms.coin)) return "the pool trades the launch's coin";
  if (!pool.mintX.equals(terms.coin)) return "the launch's coin is the pool's token X";
  if (!isTokenProgram(pool.programX) || !isTokenProgram(pool.programY)) return "the pool's coins are SPL tokens";
  if (pool.kind === "static" ? pool.config === null : pool.kind !== "launch") return "the pool is made from a static config, or as the pair's launch pool";
  if (!Number.isInteger(pool.tickSpacing) || pool.tickSpacing < 1 || pool.tickSpacing > 256) return "the pool's spacing is 1 to 256 ticks";
  if (!(CONVICTION_X as readonly number[]).includes(terms.x)) return "the multiple is one of the engine's";
  if (!(CONVICTION_LOCK_MONTHS as readonly number[]).includes(terms.lockMonths)) return "the lock is one of the engine's";
  if (!Number.isInteger(terms.floorTick) || terms.floorTick % pool.tickSpacing !== 0 || terms.floorTick < MIN_TICK_ID || terms.floorTick > MAX_TICK_ID) return "the floor is a tick on the pool's spacing";
  if (terms.lockBound.cliffLatest <= 0n || terms.lockBound.cliffLatest > U64_MAX || terms.lockBound.periodMost < 0n || terms.lockBound.periodMost > U64_MAX) return "the lock's schedule has an end";
  if (!Number.isInteger(terms.lockBound.periodsMost) || terms.lockBound.periodsMost < 0 || terms.lockBound.periodsMost > 65_535) return "the lock's periods are counted";
  if (terms.expiresAt != null && terms.expiresAt <= nowSeconds) return "the terms end in the future";
  if (terms.expiresAt != null && terms.expiresAt - nowSeconds > BigInt(CONVICTION_MAX_DAYS) * 86_400n) return `an end date is at most ${CONVICTION_MAX_DAYS} days away`;
  return null;
}

/* ------------------------------------------------------------------ the policy */

const keys = (index: number, ...pinned: PublicKey[]): AccountConstraint => ({ index, rule: { kind: "keys", keys: pinned }, owner: null });
const slice = (offset: number, bytes: Uint8Array): DataConstraint => ({ offset, value: { kind: "bytes", value: bytes }, operator: "equals" });
const u8 = (offset: number, value: number): DataConstraint => ({ offset, value: { kind: "u8", value }, operator: "equals" });
const u16 = (offset: number, value: number): DataConstraint => ({ offset, value: { kind: "u16", value }, operator: "equals" });
const u64 = (offset: number, value: bigint): DataConstraint => ({ offset, value: { kind: "u64", value }, operator: "equals" });
const u64AtMost = (offset: number, value: bigint): DataConstraint => ({ offset, value: { kind: "u64", value }, operator: "lessThanOrEqualTo" });

const I32_SIGN = 0x8000_0000;
const U32 = 0x1_0000_0000;

/**
 * The bytes of a signed tick at or above `floor`, compared as the program's rules compare them — unsigned, little-endian:
 * a negative floor — the coin's ladder below a raw price of one, as a launch's is — is the one interval from its bytes
 * to the top of the unsigned range (every tick from it up to −1); a floor at or above zero is the interval from it to the
 * largest positive tick. Under a floor below zero no range may start at or above zero: a ladder that would cross a raw
 * price of one — a coin whose price ×X has run that far since the approval — is refused, and the coins wait for the Stop.
 */
export function floorConstraints(offset: number, floor: number): readonly DataConstraint[] {
  if (!Number.isInteger(floor) || floor < -I32_SIGN || floor >= I32_SIGN) throw new Error("A tick is a 32-bit signed number.");
  if (floor < 0) return [{ offset, value: { kind: "u32", value: U32 + floor }, operator: "greaterThanOrEqualTo" }];
  return [
    { offset, value: { kind: "u32", value: floor }, operator: "greaterThanOrEqualTo" },
    { offset, value: { kind: "u32", value: I32_SIGN - 1 }, operator: "lessThanOrEqualTo" },
  ];
}

/**
 * How many ranges the agent's ladder is held in — every one of them pinned at or above the floor by the policy itself:
 * the program does not keep a position's ranges in order (a stolen key could put the first at the floor and the next
 * below it), so the policy pins their count and each range's lower tick. The person's one transaction holds that many
 * with room for a wallet's own compute-budget calls: five for a floor below a raw price of one — a launch's — at one
 * rule a range, two above it, at two.
 */
export const LADDER_RANGES = Object.freeze({ belowOne: 5, aboveOne: 2 });
export const ladderRangesFor = (floorTick: number): number => (floorTick < 0 ? LADDER_RANGES.belowOne : LADDER_RANGES.aboveOne);

/** The opening's rules on its bytes: exactly the ladder's ranges, each starting at or above the floor. */
export function openFloorConstraints(floor: number): readonly DataConstraint[] {
  const ranges = ladderRangesFor(floor);
  const count: DataConstraint = { offset: OPEN_DATA.ranges, value: { kind: "u32", value: ranges }, operator: "equals" };
  return [count, ...Array.from({ length: ranges }, (_, index) => floorConstraints(OPEN_DATA.firstLower + index * OPEN_DATA.rangeSize, floor)).flat()];
}

/** The rule names, in the order the policy holds them — what the agent names when it acts. */
export const CONVICTION_RULES = Object.freeze(["makePool", "openInVault", "addCoinAbove", "lockWhole"] as const);
export type ConvictionRule = (typeof CONVICTION_RULES)[number];

/** The one policy the terms become, for the vault that holds the coins. */
export function convictionPolicy(terms: ConvictionAutoTerms, vault: PublicKey, accountIndex: number): ProgramInteractionPolicy {
  const { pool } = terms;
  const P = pool.address;
  const onX = coinIsX(terms);
  const vaultCoin = vaultAccountOf(vault, onX ? pool.mintX : pool.mintY, onX ? pool.programX : pool.programY);
  const s = CONVICTION_LAYOUT.staticPool;
  const lp = CONVICTION_LAYOUT.launchPool;
  const o = CONVICTION_LAYOUT.open;
  const a = CONVICTION_LAYOUT.add;
  const l = CONVICTION_LAYOUT.lock;
  const schedule = convictionSchedule(terms.lockMonths);
  const position = derivePosition(terms.nftMint, DLMM_PRO_PROGRAM_ID);
  /*
   * The pool the ladder stands in, made where it is not there: its address, and the person as its creator — whatever a
   * creator may do in it is hers. Whoever pays its rent is the payer's own: the agent's round has the vault pay it, from
   * the SOL the person put there for it.
   */
  const make: InstructionConstraint =
    pool.kind === "static"
      ? { programId: DLMM_PRO_PROGRAM_ID, accounts: [keys(s.pool, P), keys(s.creator, terms.human)], data: [slice(0, CONVICTION_DISC.staticPool)] }
      : { programId: DLMM_PRO_PROGRAM_ID, accounts: [keys(lp.pool, P), keys(lp.creator, terms.human)], data: [slice(0, CONVICTION_DISC.launchPool)] };
  /*
   * The ladder's one position: its NFT the one made at the approval (its key sealed on the server, never the agent's), the
   * vault its owner, exactly the ladder's ranges and every one no lower than ×X of the graduation — the program does not
   * keep them in order. The pool is the NFT's position's own; whoever pays its rent, it is the vault's.
   */
  const open: InstructionConstraint = {
    programId: DLMM_PRO_PROGRAM_ID,
    accounts: [keys(o.pool, P), keys(o.nftMint, terms.nftMint), keys(o.owner, vault)],
    data: [slice(0, CONVICTION_DISC.open), ...openFloorConstraints(terms.floorTick)],
  };
  /* The coins go only into that position — not into one somebody else opened and gave the vault — from the vault's own account, none of the quote coin. No bound on how much. */
  const add: InstructionConstraint = {
    programId: DLMM_PRO_PROGRAM_ID,
    accounts: [keys(a.position, position), keys(onX ? a.userTokenX : a.userTokenY, vaultCoin), keys(a.signer, vault)],
    data: [slice(0, CONVICTION_DISC.add), u64(onX ? ADD_DATA.maxY : ADD_DATA.maxX, 0n)],
  };
  /*
   * The lock: over that position, the whole of it, its cliff no later than the watch allows, its period and its parts
   * the person's. How the shares fall between the cliff and the parts is the program's to hold (they add up to 10 000):
   * any split of them frees the coins no later than the person's last part.
   */
  const lock: InstructionConstraint = {
    programId: DLMM_PRO_PROGRAM_ID,
    accounts: [keys(l.position, position), keys(l.signer, vault)],
    data: [
      slice(0, CONVICTION_DISC.lock),
      u8(LOCK_DATA.cliffTag, 1),
      u64AtMost(LOCK_DATA.cliff, terms.lockBound.cliffLatest),
      u64(LOCK_DATA.periodFrequency, BigInt(schedule.periodSeconds)),
      u16(LOCK_DATA.numberOfPeriod, schedule.periods),
      u16(LOCK_DATA.bps, 10_000),
    ],
  };
  /* No cap on a sum, so no spending limit — and so no tracking of the vault's accounts. */
  return { accountIndex, constraints: [make, open, add, lock], spendingLimits: [] };
}

const head = (data: Uint8Array, disc: Uint8Array) => disc.length <= data.length && disc.every((byte, index) => data[index] === byte);

/** Which rule an inner instruction claims, by its program and discriminator; null for any other. */
export function convictionRuleOf(programId: PublicKey, data: Uint8Array): Readonly<{ index: number; rule: ConvictionRule }> | null {
  if (!programId.equals(DLMM_PRO_PROGRAM_ID)) return null;
  if (head(data, CONVICTION_DISC.staticPool) || head(data, CONVICTION_DISC.launchPool)) return { index: 0, rule: "makePool" };
  if (head(data, CONVICTION_DISC.open)) return { index: 1, rule: "openInVault" };
  if (head(data, CONVICTION_DISC.add)) return { index: 2, rule: "addCoinAbove" };
  if (head(data, CONVICTION_DISC.lock)) return { index: 3, rule: "lockWhole" };
  return null;
}

/** `open_position`'s ranges as its bytes hold them; null when the bytes do not read as one. */
export function readOpenRanges(data: Uint8Array): readonly Readonly<{ lower: number; upper: number }>[] | null {
  if (!head(data, CONVICTION_DISC.open) || data.length < OPEN_DATA.firstLower) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = view.getUint32(OPEN_DATA.ranges, true);
  if (data.length !== OPEN_DATA.firstLower + count * OPEN_DATA.rangeSize) return null;
  const out: { lower: number; upper: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = OPEN_DATA.firstLower + i * OPEN_DATA.rangeSize;
    out.push({ lower: view.getInt32(at, true), upper: view.getInt32(at + 4, true) });
  }
  return out;
}

/** `lock_vesting_position`'s schedule as its bytes hold it, with its cliff said; null otherwise. */
export function readLockSchedule(data: Uint8Array): Readonly<{ cliff: bigint; cliffUnlockBps: number; bpsPerPeriod: number; periodFrequency: bigint; numberOfPeriod: number; bps: number }> | null {
  if (!head(data, CONVICTION_DISC.lock) || data.length < LOCK_DATA.bps + 2 || data[LOCK_DATA.cliffTag] !== 1) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    cliff: view.getBigUint64(LOCK_DATA.cliff, true),
    cliffUnlockBps: view.getUint16(LOCK_DATA.cliffUnlockBps, true),
    bpsPerPeriod: view.getUint16(LOCK_DATA.bpsPerPeriod, true),
    periodFrequency: view.getBigUint64(LOCK_DATA.periodFrequency, true),
    numberOfPeriod: view.getUint16(LOCK_DATA.numberOfPeriod, true),
    bps: view.getUint16(LOCK_DATA.bps, true),
  };
}

/** `initialize_pool_with_static_config`'s first price, Q64.64; null for any other call. */
export function readStaticPoolPrice(data: Uint8Array): bigint | null {
  if (!head(data, CONVICTION_DISC.staticPool) || data.length !== STATIC_POOL_DATA.sqrtPrice + 16) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(STATIC_POOL_DATA.sqrtPrice, true) | (view.getBigUint64(STATIC_POOL_DATA.sqrtPrice + 8, true) << 64n);
}

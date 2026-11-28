/**
 * «the grid by itself»: the terms a person gives once, and the two policies of their smart account they
 * become, so that the agent places, collects and places again a grid of DLMM Pro limit orders with no signature of
 * theirs on each round.
 *
 * The same primitive as the agent's budget and the care (`../mandate/**`, `../care/**`, decision 95): their Squads smart
 * account holds the grid's money in a vault of its own — index `GRID_VAULT_BASE` and up, apart from the budget's (0)
 * and the cares' (1, 2, …) — and ProgramInteraction policies on it name the one key that may act (the agent's, in Google
 * Cloud KMS) and what it may do. The program holds the bounds, not our code:
 *
 * - **place** — `open_limit_order` on the one pool, the vault its owner, the coin taken only from the vault's own
 *   account of it, the ticks absolute (never relative to a price someone moves). No bound on an order's or a day's
 *   sum and no end date: the grid's money is what the person put in the
 *   vault, the vault is the only bound, and «Stop» and «Revoke» are always there. A grid approved before then carries
 *   `caps` — an order's bound and the day's spending limits of both coins and of the rent — and its `expiresAt`, and is
 *   read and recognised by them as it was written;
 * - **tend** — `cancel_limit_order` paying what filled, what rests and the maker's bonus only into the vault's own two
 *   accounts (the referral's fifth only to Ryntra's referral accounts), and `close_limit_order` returning the order's
 *   rent only to the vault. No spending limit — nothing in it can make the vault poorer — and so no account tracking,
 *   which would refuse the close: the order's NFT account is the vault's, and the program forbids a tracked account to
 *   close (`account_tracking.rs`).
 *
 * Nothing else: no swap, no transfer, no other pool, no other program, no order owned by anyone but the vault. A stolen
 * agent key can at most rest the vault's money on the one pool or bring it back into the vault; the levels it rests
 * on are held by the agent's signer (`./judge.ts`). Only the person — the settings signer — moves money out of it (`./enable.ts`).
 *
 * Pure: the window, the server and the agent share it. The program's discriminators and account places are written
 * here and held to the SDK's IDL by `./grid-auto.test.mjs`.
 */

import { PublicKey } from "@solana/web3.js";

import type { AccountConstraint, DataConstraint, InstructionConstraint, ProgramInteractionPolicy, SpendingLimit } from "../mandate/ssa.ts";

export const DLMM_PRO_PROGRAM_ID = new PublicKey("dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

/** The first vault a grid's money lives in; a person's next grid takes the next index. Far from the cares' 1, 2, …. */
export const GRID_VAULT_BASE = 200;
export const GRID_VAULT_LAST = 254;
/** The longest end date a caller may still ask for; a grid the window starts has none. */
export const GRID_MAX_DAYS = 90;
/** The most prices of one order: the program's own limit. */
export const GRID_ORDER_TICKS = 25;

/** Anchor discriminators of the three calls, from the program's IDL (SDK 0.1.3). */
export const GRID_DISC = Object.freeze({
  open: Uint8Array.from(Buffer.from("9d20dab7471d1293", "hex")),
  cancel: Uint8Array.from(Buffer.from("849c841f4328e861", "hex")),
  close: Uint8Array.from(Buffer.from("4c7c800fd55725fa", "hex")),
});

/** Where each call keeps what the policies pin (the IDL's account order). */
export const GRID_LAYOUT = Object.freeze({
  open: { pool: 0, nftMint: 2, nftAccount: 3, tokenMint: 6, limitOrder: 7, userToken: 8, referral: 9, payer: 10, owner: 11, accounts: 18 },
  cancel: { pool: 0, tokenXMint: 5, tokenYMint: 6, limitOrder: 7, nftAccount: 8, userTokenX: 9, userTokenY: 10, referralToken: 11, signer: 12, accounts: 18 },
  close: { pool: 0, limitOrder: 2, nftMint: 3, nftAccount: 4, owner: 5, rentReceiver: 6, accounts: 10 },
});

/**
 * `open_limit_order`'s parameters: `is_ask_side: bool`, `max_amount: u64`, `relative_tick: Option<RelativeTick>`, then
 * `ticks: Vec<{ id: i32, amount: u64 }>` — with an absolute order (no relative tick) the vector starts at byte 18.
 */
export const OPEN_DATA = Object.freeze({ isAsk: 8, maxAmount: 9, relative: 17, ticksLength: 18, ticks: 22, tickSize: 12 });

export type GridAutoPool = Readonly<{
  address: PublicKey;
  /** The pool's token X — the coin in Ryntra's pools — and token Y, the quote; each with its token program. */
  mintX: PublicKey;
  mintY: PublicKey;
  programX: PublicKey;
  programY: PublicKey;
}>;

/** Base units of the pool's two coins. */
export type Pair = Readonly<{ x: bigint; y: bigint }>;

/** The sums a grid approved before 27.11 was bounded by on the chain; kept only so its policies are read as written. */
export type GridCaps = Readonly<{ perOrder: Pair; daily: Pair; rentDaily: bigint }>;

export type GridAutoTerms = Readonly<{
  human: PublicKey;
  agent: PublicKey;
  pool: GridAutoPool;
  /** The wallet an order names as its referral (Ryntra's, D-M3), and its token accounts a collect may pay; null — none. */
  referral: Readonly<{ owner: PublicKey; accounts: readonly PublicKey[] }> | null;
  /**
   * Only on a grid approved before 27.11, when the policy still bounded the sums: the most of a coin one order rested,
   * the most of each coin and of the rent that left the vault in a day. A new grid has none (null or absent): no cap.
   */
  caps?: GridCaps | null;
  /** The grid's levels as the pool's ticks, lowest first: the only prices the agent rests on. */
  levels: readonly number[];
  /** Unix seconds when the agent's rules end; null — they do not end: the person stops or revokes them when she wants. */
  expiresAt: bigint | null;
}>;

const isTokenProgram = (program: PublicKey) => program.equals(TOKEN_PROGRAM) || program.equals(TOKEN_2022_PROGRAM);
const U64_MAX = (1n << 64n) - 1n;

/** Why the terms are not a grid the engine writes; null when they are. */
export function gridTermsRefusal(terms: GridAutoTerms, nowSeconds: bigint): string | null {
  if (terms.human.equals(terms.agent)) return "the agent's key is not the person's wallet";
  const pool = terms.pool;
  if (pool.mintX.equals(pool.mintY)) return "the pool trades two coins";
  if (!isTokenProgram(pool.programX) || !isTokenProgram(pool.programY)) return "the pool's coins are SPL tokens";
  const caps = terms.caps;
  if (caps) {
    for (const value of [caps.perOrder.x, caps.perOrder.y, caps.daily.x, caps.daily.y, caps.rentDaily]) if (value < 0n || value > U64_MAX) return "a bound is a whole number of base units";
    if (caps.perOrder.x + caps.perOrder.y === 0n) return "an order may rest something";
    if (caps.perOrder.x > caps.daily.x || caps.perOrder.y > caps.daily.y) return "one order rests no more than a day may";
    if (caps.rentDaily <= 0n) return "the vault pays the rent of the orders it rests";
  }
  if (terms.levels.length < 2 || terms.levels.length > 50) return "a grid has 2 to 50 levels";
  if (terms.levels.some((tick, index) => !Number.isInteger(tick) || (index > 0 && tick <= terms.levels[index - 1]!))) return "the levels are distinct ticks, lowest first";
  if (terms.expiresAt != null && terms.expiresAt <= nowSeconds) return "the grid ends in the future";
  if (terms.expiresAt != null && terms.expiresAt - nowSeconds > BigInt(GRID_MAX_DAYS) * 86_400n) return `a grid runs at most ${GRID_MAX_DAYS} days`;
  return null;
}

/* ------------------------------------------------------------------ the policies */

const keys = (index: number, ...pinned: PublicKey[]): AccountConstraint => ({ index, rule: { kind: "keys", keys: pinned }, owner: null });
const slice = (offset: number, bytes: Uint8Array): DataConstraint => ({ offset, value: { kind: "bytes", value: bytes }, operator: "equals" });
const u8 = (offset: number, value: number): DataConstraint => ({ offset, value: { kind: "u8", value }, operator: "equals" });
const u64AtMost = (offset: number, value: bigint): DataConstraint => ({ offset, value: { kind: "u64", value }, operator: "lessThanOrEqualTo" });

/** The vault's own account of a coin: where every order takes from and every collect pays into. */
export const vaultAccountOf = (vault: PublicKey, mint: PublicKey, program: PublicKey) =>
  PublicKey.findProgramAddressSync([vault.toBytes(), program.toBytes(), mint.toBytes()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0];

export type GridAutoPolicies = Readonly<{ place: ProgramInteractionPolicy; tend: ProgramInteractionPolicy }>;

/** The rule names, in the order the policies hold them — what the agent names when it acts. */
export const GRID_RULES = Object.freeze({ place: ["askFromVault", "bidFromVault"], tend: ["collectToVault", "closeToVault"] } as const);
export type GridRule = (typeof GRID_RULES)["place" | "tend"][number];

/** SOL itself, as the program's spending limits name it: the vault's own lamports. */
export const LAMPORTS_MINT = PublicKey.default;

/** The two policies the terms become, for the vault that holds the grid. */
export function gridPolicies(terms: GridAutoTerms, vault: PublicKey, accountIndex: number): GridAutoPolicies {
  const { pool } = terms;
  const P = pool.address;
  const vaultX = vaultAccountOf(vault, pool.mintX, pool.programX);
  const vaultY = vaultAccountOf(vault, pool.mintY, pool.programY);
  const o = GRID_LAYOUT.open;
  /*
   * A policy must fit one transaction of the person's, so it pins what holds their money and nothing more: the pool,
   * the vault as the order's owner, the vault's own account of the side's coin. The coin's mint follows from that
   * account (the token program refuses another); a payer other than the vault spends only its own lamports; the
   * order's referral wallet is a name — what a collect pays it is pinned by «tend». The agent's builds name the vault
   * and Ryntra's referral (`./build.server.ts`); its signer holds them to that (`./judge.ts`).
   */
  /*
   * No cap on a sum: «place» pins where the money goes, not how much of it. With no spending
   * limit the program tracks none of the vault's accounts, as with «tend»; the vault holds only what the person put in.
   * A grid approved before carries `caps` and gets back the very bytes it was approved with — an order's bound in
   * `max_amount` and the day's three limits — so the chain's policy is still told the grid's own (`./chain.server.ts`).
   */
  const caps = terms.caps ?? null;
  const opening = (isAsk: boolean): InstructionConstraint => ({
    programId: DLMM_PRO_PROGRAM_ID,
    accounts: [keys(o.pool, P), keys(o.userToken, isAsk ? vaultX : vaultY), keys(o.owner, vault)],
    data: [slice(0, GRID_DISC.open), u8(OPEN_DATA.isAsk, isAsk ? 1 : 0), ...(caps ? [u64AtMost(OPEN_DATA.maxAmount, isAsk ? caps.perOrder.x : caps.perOrder.y)] : []), u8(OPEN_DATA.relative, 0)],
  });
  const limit = (mint: PublicKey, maxPerPeriod: bigint): SpendingLimit => ({ mint, start: 0n, expiration: terms.expiresAt, period: "daily", maxPerPeriod });
  const place: ProgramInteractionPolicy = {
    accountIndex,
    constraints: [opening(true), opening(false)],
    spendingLimits: caps ? [limit(pool.mintX, caps.daily.x), limit(pool.mintY, caps.daily.y), limit(LAMPORTS_MINT, caps.rentDaily)] : [],
  };
  const c = GRID_LAYOUT.cancel;
  const x = GRID_LAYOUT.close;
  const referralTokens = [...(terms.referral?.accounts ?? []), DLMM_PRO_PROGRAM_ID];
  const tend: ProgramInteractionPolicy = {
    accountIndex,
    constraints: [
      {
        programId: DLMM_PRO_PROGRAM_ID,
        accounts: [keys(c.pool, P), keys(c.tokenXMint, pool.mintX), keys(c.tokenYMint, pool.mintY), keys(c.userTokenX, vaultX), keys(c.userTokenY, vaultY), keys(c.referralToken, ...referralTokens), keys(c.signer, vault)],
        data: [slice(0, GRID_DISC.cancel)],
      },
      { programId: DLMM_PRO_PROGRAM_ID, accounts: [keys(x.pool, P), keys(x.owner, vault), keys(x.rentReceiver, vault)], data: [slice(0, GRID_DISC.close)] },
    ],
    /* No limit, so no tracking: nothing here pays anyone but the vault, and a tracked NFT account could not close. */
    spendingLimits: [],
  };
  return { place, tend };
}

/** Which policy and rule an inner instruction claims, by its program, discriminator and side; null for any other. */
export function gridRuleOf(programId: PublicKey, data: Uint8Array): Readonly<{ policy: "place" | "tend"; index: number; rule: GridRule }> | null {
  if (!programId.equals(DLMM_PRO_PROGRAM_ID)) return null;
  const head = (disc: Uint8Array) => disc.length <= data.length && disc.every((byte, index) => data[index] === byte);
  if (head(GRID_DISC.open)) return data[OPEN_DATA.isAsk] === 1 ? { policy: "place", index: 0, rule: "askFromVault" } : { policy: "place", index: 1, rule: "bidFromVault" };
  if (head(GRID_DISC.cancel)) return { policy: "tend", index: 0, rule: "collectToVault" };
  if (head(GRID_DISC.close)) return { policy: "tend", index: 1, rule: "closeToVault" };
  return null;
}

/* ------------------------------------------------------------------ reading an order's bytes */

export type OpenRead = Readonly<{ isAsk: boolean; maxAmount: bigint; relative: boolean; ticks: readonly Readonly<{ id: number; amount: bigint }>[] }>;

/** `open_limit_order`'s parameters, read from its bytes; null when they are not an absolute order's. */
export function readOpen(data: Uint8Array): OpenRead | null {
  if (data.length < OPEN_DATA.ticks || !GRID_DISC.open.every((byte, index) => data[index] === byte)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const side = data[OPEN_DATA.isAsk];
  if (side !== 0 && side !== 1) return null;
  if (data[OPEN_DATA.relative] !== 0) return { isAsk: side === 1, maxAmount: view.getBigUint64(OPEN_DATA.maxAmount, true), relative: true, ticks: [] };
  const count = view.getUint32(OPEN_DATA.ticksLength, true);
  if (count > GRID_ORDER_TICKS || OPEN_DATA.ticks + count * OPEN_DATA.tickSize > data.length) return null;
  const ticks = Array.from({ length: count }, (_, index) => {
    const at = OPEN_DATA.ticks + index * OPEN_DATA.tickSize;
    return { id: view.getInt32(at, true), amount: view.getBigUint64(at + 4, true) };
  });
  return { isAsk: side === 1, maxAmount: view.getBigUint64(OPEN_DATA.maxAmount, true), relative: false, ticks };
}

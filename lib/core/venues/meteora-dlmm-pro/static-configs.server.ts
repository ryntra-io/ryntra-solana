/**
 * DLMM Pro's public static configs on mainnet: the table read from the chain, and what a pool made from one
 * of them is.
 *
 * A static config is an account of the program that fixes a pool's terms before the pool exists: its tick spacing, its
 * fee schedule and volatility fee, the coin the fee is taken in, its extensions. A pool made from it takes those terms
 * for ever; the caller names only the pair and the first price. A config is public when the wallet it names as the
 * pools' creator is empty (`Pubkey::default`): then anyone may make a pool from it, one for each pair. The protocol's
 * share is not in the config but in the program — a tenth of what liquidity earns in any pool made from a config, a
 * fifth in a launch pool (`MM_PROTOCOL_FEE_BPS`, `MM_LAUNCH_POOL_PROTOCOL_FEE_BPS`; `FEE_SHARES` in `./fee.ts`).
 *
 * The table (`./static-configs.mainnet.ts`) is the chain's own bytes, every config, kept field by field so that each
 * account can be written again to the byte: `staticConfigBytes(row)` is what mainnet holds at `addressOf(row)`. It is
 * read and checked by `scripts/launch-qa/dlmm-pro-static-configs.mjs` (reads only): every address, every byte, nothing
 * new and nothing gone. An operator of Meteora can close a config and make another at the same index with other terms
 * — so a build never takes the table's word alone: it reads the config from the chain and refuses one that no longer
 * matches its row (`./pools.server.ts`, `buildStaticPool`).
 */

import { deriveStaticConfig, getBaseFeeNumerator, getSqrtPriceFromTickId } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";

import { BASE_FEE_MODES, FEE_SHARES, decodeBaseFee, feeBpsOf, variableFeeCeiling, type BaseFeeMode } from "./fee.ts";
import { STATIC_CONFIGS_MAINNET, STATIC_CONFIG_ROWS_MAINNET } from "./static-configs.mainnet.ts";

/** The account's eight-byte mark, as the IDL of the release on mainnet (0.1.0) names it. */
export const STATIC_CONFIG_DISCRIMINATOR = Object.freeze([224, 158, 109, 93, 248, 232, 193, 126] as const);
/** A static config is 128 bytes: the mark and the struct as the program lays it out. */
export const STATIC_CONFIG_BYTES = 128;

/**
 * One config as the chain holds it: index, the fee's coin (0 — the coin a swap pays out, 1 — token Y only), tick
 * spacing, extensions (bit 0 — liquidity mining), activation type (1 — seconds), the base fee's mode and its 31 bytes
 * (hex, the trailing zeros left off), and the volatility fee — null when off, else max volatility accumulator, variable
 * fee control, filter period, decay period, reduction factor, the least tick move that counts.
 */
export type StaticConfigRow = readonly [
  index: number,
  collectFeeMode: number,
  tickSpacing: number,
  extensions: number,
  activationType: number,
  baseFeeMode: number,
  baseFeeData: string,
  dynamicFee: readonly [number, number, number, number, number, number] | null,
];

export type StaticConfigRead = Readonly<{
  /** When and where the table was read: an ISO moment, the slot, the node's host. */
  readAt: string;
  slot: number;
  cluster: string;
  program: string;
  count: number;
  /** sha256 of every config's 128 bytes, in the order of their indices. */
  sha256: string;
}>;

export type StaticConfigBaseFee =
  | Readonly<{ kind: "fixed"; bps: number }>
  | Readonly<{ kind: "time" | "marketCap"; mode: BaseFeeMode; startBps: number; endBps: number; periods: number }>;

/** What a pool made from the config is — every term it takes for ever. */
export type StaticConfigTerms = Readonly<{
  address: string;
  index: number;
  /** The coin the fee is taken in: token Y only (USDC or wrapped SOL in a pool of ours), or the coin a swap pays out. */
  feeCoin: "tokenY" | "output";
  tickSpacing: number;
  /** One tick spacing as a price step, basis points: 1.0001 to the spacing, less one. */
  stepBps: number;
  baseFee: StaticConfigBaseFee;
  /** The volatility fee on top, and the most it adds, basis points; zero when it is off. */
  dynamicFee: boolean;
  dynamicCeilingBps: number;
  liquidityMining: boolean;
  activation: "timestamp" | "slot";
  /** The protocol's share of what liquidity earns in a pool made from a config — the program's constant. */
  protocolShareBps: number;
  /** What liquidity keeps of its fee: the rest. */
  liquidityShareBps: number;
}>;

const ZERO_KEY = new PublicKey(new Uint8Array(32));

/** The 31 bytes of a base fee from the table's hex. */
const baseFeeBytesOf = (hex: string): Buffer => {
  if (!/^(?:[0-9a-f]{2}){0,31}$/.test(hex)) throw new Error(`A base fee is at most 31 bytes of hex, not ${hex}.`);
  const out = Buffer.alloc(31);
  Buffer.from(hex, "hex").copy(out);
  return out;
};

/** The account's bytes, exactly as mainnet holds them (a public config: its creator wallet empty). */
export function staticConfigBytes(row: StaticConfigRow): Buffer {
  const [index, collectFeeMode, tickSpacing, extensions, activationType, baseFeeMode, baseFeeData, dynamic] = row;
  const data = Buffer.alloc(STATIC_CONFIG_BYTES);
  Buffer.from(STATIC_CONFIG_DISCRIMINATOR).copy(data, 0);
  data.writeBigUInt64LE(BigInt(index), 8);
  /* 16..24 padding, 24..56 the creator wallet — empty: a public config. */
  data.writeUInt8(collectFeeMode, 56);
  data.writeUInt8(activationType, 57);
  data.writeUInt8(extensions, 58);
  data.writeUInt16LE(tickSpacing, 62);
  data.writeUInt8(baseFeeMode, 64);
  baseFeeBytesOf(baseFeeData).copy(data, 65);
  if (dynamic) {
    const [maxVolatilityAccumulator, variableFeeControl, filterPeriod, decayPeriod, reductionFactor, minDeltaTick] = dynamic;
    data.writeUInt32LE(maxVolatilityAccumulator, 96);
    data.writeUInt32LE(variableFeeControl, 100);
    data.writeUInt16LE(filterPeriod, 104);
    data.writeUInt16LE(decayPeriod, 106);
    data.writeUInt16LE(reductionFactor, 108);
    data.writeUInt16LE(minDeltaTick, 110);
    data.writeUInt8(1, 112);
  }
  return data;
}

/**
 * A config's row from its bytes, and the wallet it names as the pools' creator. Bytes that are no static config, or
 * that carry anything in their padding — which the table could not write again — are refused, never guessed.
 */
export function staticConfigRowOf(bytes: Uint8Array): Readonly<{ row: StaticConfigRow; creatorAuthority: string }> {
  const data = Buffer.from(bytes);
  if (data.length !== STATIC_CONFIG_BYTES) throw new Error(`A static config is ${STATIC_CONFIG_BYTES} bytes, not ${data.length}.`);
  if (!STATIC_CONFIG_DISCRIMINATOR.every((byte, at) => data[at] === byte)) throw new Error("Not a static config of DLMM Pro.");
  const zero = (from: number, to: number) => data.subarray(from, to).every((byte) => byte === 0);
  if (!zero(16, 24) || !zero(59, 62) || !zero(113, 128)) throw new Error("A static config with bytes in its padding.");
  const baseFee = data.subarray(65, 96);
  let end = baseFee.length;
  while (end > 0 && baseFee[end - 1] === 0) end -= 1;
  const initialized = data.readUInt8(112);
  if (initialized > 1) throw new Error("A volatility fee is on or off.");
  /* The release's own values only: a fee coin, a clock or an extension it does not have is refused, never read as the nearest. */
  if (data.readUInt8(56) > 1) throw new Error(`A fee coin mode this release does not have (${data.readUInt8(56)}).`);
  if (data.readUInt8(57) > 1) throw new Error(`An activation type this release does not have (${data.readUInt8(57)}).`);
  if (data.readUInt8(58) > 3) throw new Error(`Extensions this release does not have (${data.readUInt8(58)}).`);
  const dynamic = initialized
    ? ([data.readUInt32LE(96), data.readUInt32LE(100), data.readUInt16LE(104), data.readUInt16LE(106), data.readUInt16LE(108), data.readUInt16LE(110)] as const)
    : null;
  if (!initialized && !zero(96, 113)) throw new Error("A volatility fee that is off with terms in it.");
  const row: StaticConfigRow = [Number(data.readBigUInt64LE(8)), data.readUInt8(56), data.readUInt16LE(62), data.readUInt8(58), data.readUInt8(57), data.readUInt8(64), baseFee.subarray(0, end).toString("hex"), dynamic];
  return { row, creatorAuthority: new PublicKey(data.subarray(24, 56)).toBase58() };
}

/** Where a config of this index lives. */
export const staticConfigAddress = (index: number): string => deriveStaticConfig(index).toBase58();

/** One tick spacing as a price step, basis points. */
export const stepBpsOfTickSpacing = (tickSpacing: number): number => (Math.pow(1.0001, tickSpacing) - 1) * 10_000;

/** What a pool from the config takes for ever, read off the row by the SDK's own arithmetic. */
export function staticConfigTermsOf(row: StaticConfigRow): StaticConfigTerms {
  const [index, collectFeeMode, tickSpacing, extensions, activationType, baseFeeMode, baseFeeData, dynamic] = row;
  const raw = baseFeeBytesOf(baseFeeData);
  const schedule = decodeBaseFee(baseFeeMode, raw);
  let baseFee: StaticConfigBaseFee;
  if (schedule.kind === "fixed") {
    baseFee = { kind: "fixed", bps: feeBpsOf(schedule.cliffNumerator) };
  } else {
    /* Past its end the price no longer matters: the settled fee at any price, the opening at zero. */
    const end = schedule.kind === "time" ? schedule.periodFrequency * BigInt(schedule.periods) : BigInt(schedule.expirationDuration) + 1n;
    const price = getSqrtPriceFromTickId(0);
    const settled = BigInt(getBaseFeeNumerator({ baseFeeMode, data: [...raw] }, new BN(end.toString()), new BN(0), price, price).toString());
    baseFee = { kind: schedule.kind, mode: BASE_FEE_MODES[baseFeeMode], startBps: feeBpsOf(schedule.cliffNumerator), endBps: feeBpsOf(settled), periods: schedule.periods };
  }
  const ceiling = dynamic
    ? feeBpsOf(variableFeeCeiling({ initialized: true, maxVolatilityAccumulator: dynamic[0], variableFeeControl: dynamic[1], filterPeriod: dynamic[2], decayPeriod: dynamic[3], reductionFactor: dynamic[4] }))
    : 0;
  return {
    address: staticConfigAddress(index),
    index,
    feeCoin: collectFeeMode === 1 ? "tokenY" : "output",
    tickSpacing,
    stepBps: stepBpsOfTickSpacing(tickSpacing),
    baseFee,
    dynamicFee: dynamic !== null,
    dynamicCeilingBps: ceiling,
    liquidityMining: (extensions & 1) !== 0,
    activation: activationType === 1 ? "timestamp" : "slot",
    protocolShareBps: FEE_SHARES.protocolOfLiquidityBps,
    liquidityShareBps: 10_000 - FEE_SHARES.protocolOfLiquidityBps,
  };
}

/** When and where the table was read. */
export const STATIC_CONFIGS_READ: StaticConfigRead = STATIC_CONFIGS_MAINNET;
/** Every public static config on mainnet, as read. */
export const STATIC_CONFIG_ROWS: readonly StaticConfigRow[] = STATIC_CONFIG_ROWS_MAINNET;

let byIndex: ReadonlyMap<number, StaticConfigRow> | null = null;
/** The table's row of a config's index; null — not in the table. No address is derived: a build looks up by the index its config's bytes name. */
export function staticConfigRowByIndex(index: number): StaticConfigRow | null {
  byIndex ??= new Map(STATIC_CONFIG_ROWS.map((row) => [row[0], row]));
  return byIndex.get(index) ?? null;
}

let byAddress: ReadonlyMap<string, StaticConfigRow> | null = null;
/** The table's row of a config's address; null — not in the table. The first call derives every address (seconds): for scripts and tests. */
export function staticConfigRow(address: string): StaticConfigRow | null {
  byAddress ??= new Map(STATIC_CONFIG_ROWS.map((row) => [staticConfigAddress(row[0]), row]));
  return byAddress.get(address) ?? null;
}

/**
 * The config a Conviction pool is made from unless the caller names another: a fixed
 * fee of 1 %, taken in token Y — USDC — only, no volatility fee on top, no liquidity mining; the protocol keeps 10 % of
 * what liquidity earns, liquidity 90 %. Its tick spacing is 128 — a step of 1.29 %: mainnet has no public config of
 * 1 % with a spacing of 100 (the spacings are 1, 2, 4 … 256), and a 1 % fee stands only at 128. Index 103, read
 * 27.11.2026: `G3fkRe4hqmkFbnChpJj2fUVhYATCzNb9MyYwkoLQJBZx`. The same terms with the volatility fee on are index 101
 * (`AgzuVZEPibPr7vxHkbkwzXd19eqVa5BWZ25dP1GQG9eu`).
 */
export const DEFAULT_STATIC_CONFIG = "G3fkRe4hqmkFbnChpJj2fUVhYATCzNb9MyYwkoLQJBZx";

let allTerms: readonly StaticConfigTerms[] | null = null;
/** The configs whose terms pass a test. The first call derives every config's address (seconds); later calls reuse it. */
export function staticConfigsWhere(keep: (terms: StaticConfigTerms) => boolean): readonly StaticConfigTerms[] {
  allTerms ??= STATIC_CONFIG_ROWS.map(staticConfigTermsOf);
  return allTerms.filter(keep);
}

/** Whether a config's creator wallet is empty — anyone may make a pool from it. */
export const isPublicAuthority = (authority: string): boolean => authority === ZERO_KEY.toBase58();

/**
 * Reads the live mainnet USDC balance of the markets & leagues fund wallet
 * (`RYNTRA_PARI_MARKETS`) and computes the weekly league pool allocation.
 *
 * Hard safety rule: the weekly pool never exceeds the actual USDC sitting in
 * the fund wallet. If the fund wallet is not configured or holds zero USDC,
 * the reported weekly pool is honestly 0 USDC.
 */

import { PublicKey, type Connection } from "@solana/web3.js";

import { pmAmmConnection } from "../predictions/pm-amm/chain.server.ts";
import { keep } from "../predictions/pm-amm/bet/chain.server.ts";
import { USDC_MINT } from "../predictions/pm-amm/constants.ts";
import { ata } from "../predictions/pm-amm/market.ts";
import { pariAddress } from "../predictions/signer/keys.server.ts";
import { LEAGUE_RULES, type FundSummary, type LeagueKind } from "./model.ts";
import { formatMicroUsdc, parseUsdcToMicro, splitWeeklyPoolAcrossLeagues } from "./payouts.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** Default share of the fund wallet allocated to a weekly league cycle (20 % = 2 000 bps). */
export const DEFAULT_POOL_BPS = 2_000;

export const LEAGUES_POOL_BPS_ENV = "RYNTRA_LEAGUES_POOL_BPS";
export const LEAGUES_WEEKLY_USDC_ENV = "RYNTRA_LEAGUES_WEEKLY_USDC";
export const LEAGUES_WALLET_CAP_BPS_ENV = "RYNTRA_LEAGUES_WALLET_CAP_BPS";
export const LEAGUES_WALLET_CAP_USDC_ENV = "RYNTRA_LEAGUES_WALLET_CAP_USDC";

export type FundConfig = Readonly<{
  wallet: string | null;
  poolBps: number;
  fixedWeeklyMicro: bigint | null;
  walletCapBps: number;
  maxWalletMicro: bigint | null;
}>;

function parseBps(raw: string | undefined, fallback: number, min = 0, max = 10_000): number {
  if (!raw || !/^\d{1,5}$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function readFundConfig(env: Env = process.env): FundConfig {
  return {
    wallet: pariAddress("markets", env),
    poolBps: parseBps(env[LEAGUES_POOL_BPS_ENV], DEFAULT_POOL_BPS, 0, 10_000),
    fixedWeeklyMicro: parseUsdcToMicro(env[LEAGUES_WEEKLY_USDC_ENV]),
    walletCapBps: parseBps(env[LEAGUES_WALLET_CAP_BPS_ENV], LEAGUE_RULES.maxWalletShareBps, 100, 10_000),
    maxWalletMicro: parseUsdcToMicro(env[LEAGUES_WALLET_CAP_USDC_ENV]),
  };
}

const FUND_BALANCE_TTL_MS = 60_000;
/* Never cache RPC failures (`null`): a transient network hiccup must recover immediately on retry. */
const balanceKeep = keep<bigint | null>((value) => (value === null ? 0 : FUND_BALANCE_TTL_MS), 8);

/** Read raw USDC (6 decimals) held by a Solana wallet's classic ATA; null on network failure. */
export async function readUsdcBalanceMicro(wallet: string, connection: Connection = pmAmmConnection()): Promise<bigint | null> {
  return balanceKeep(wallet, async () => {
    try {
      const account = new PublicKey(ata(USDC_MINT, wallet, true));
      const info = await connection.getAccountInfo(account, "confirmed");
      if (!info) return 0n;
      if (info.data.length < 72) return null;
      return new DataView(info.data.buffer, info.data.byteOffset, info.data.byteLength).getBigUint64(64, true);
    } catch {
      return null;
    }
  });
}

/** Pure calculation of weekly and per-league pool from fund balance and config. */
export function buildFundSummary(
  league: LeagueKind,
  config: FundConfig,
  balanceMicro: bigint | null,
  overrideWeeklyMicro: bigint | null = null,
): FundSummary {
  let weeklyMicro = 0n;
  if (overrideWeeklyMicro !== null && overrideWeeklyMicro >= 0n) {
    weeklyMicro = overrideWeeklyMicro;
  } else if (balanceMicro !== null && balanceMicro > 0n) {
    const byBps = (balanceMicro * BigInt(config.poolBps)) / 10_000n;
    if (config.fixedWeeklyMicro !== null) {
      /* Never allocate more than the actual USDC sitting in the fund wallet. */
      weeklyMicro = config.fixedWeeklyMicro < balanceMicro ? config.fixedWeeklyMicro : balanceMicro;
    } else {
      weeklyMicro = byBps;
    }
  }

  const byLeague = splitWeeklyPoolAcrossLeagues(weeklyMicro);
  const leagueMicro = byLeague[league];

  return {
    wallet: config.wallet,
    balanceMicro: balanceMicro === null ? null : balanceMicro.toString(),
    balanceUsdc: balanceMicro === null ? null : formatMicroUsdc(balanceMicro),
    weeklyPoolMicro: weeklyMicro.toString(),
    weeklyPoolUsdc: formatMicroUsdc(weeklyMicro),
    leaguePoolMicro: leagueMicro.toString(),
    leaguePoolUsdc: formatMicroUsdc(leagueMicro),
    poolBps: config.poolBps,
    walletCapBps: config.walletCapBps,
    configured: config.wallet !== null,
  };
}

export async function readFundSummary(
  league: LeagueKind,
  env: Env = process.env,
  connection?: Connection,
  overrideWeeklyMicro: bigint | null = null,
): Promise<Readonly<{ fund: FundSummary; config: FundConfig }>> {
  const config = readFundConfig(env);
  const balance = config.wallet ? await readUsdcBalanceMicro(config.wallet, connection) : null;
  return {
    fund: buildFundSummary(league, config, balance, overrideWeeklyMicro),
    config,
  };
}

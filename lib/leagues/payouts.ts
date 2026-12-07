/**
 * Weekly pool split and per-wallet capped proportional payouts.
 *
 * All money arithmetic uses exact integer micro-USDC (`bigint`, 6 decimals).
 * Guarantees:
 * - Total allocated payouts NEVER exceed the division or weekly pool.
 * - Unclaimed / unallocated share (empty upper division or lone capped wallet)
 *   stays safely in the fund — never spills down to lower divisions.
 * - Proportional to positive qualified score with iterative water-filling
 *   so no single wallet exceeds `maxWalletShareBps` (default 25 %) of its
 *   division pool (or an optional absolute USDC cap).
 */

import {
  DIVISION_IDS,
  DIVISION_POOL_BPS,
  LEAGUE_KINDS,
  LEAGUE_POOL_BPS,
  LEAGUE_RULES,
  type DivisionId,
  type LeagueKind,
  type LeagueScoreRow,
} from "./model.ts";

const BPS_DENOM = 10_000n;
const SCORE_SCALE = 1_000_000n;

/** Format integer micro-USDC (6 decimals) as a decimal USDC string (`"12.50"`). */
export function formatMicroUsdc(micro: bigint): string {
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0");
  /* Show 2 decimals for whole/standard amounts, up to 4 decimals for small micro-amounts. */
  const trimmed = frac.slice(2) === "0000" ? frac.slice(0, 2) : frac.replace(/0+$/, "").padEnd(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${trimmed}`;
}

/** Parse a human USDC amount string (e.g. "250" or "12.5") into integer micro-USDC. */
export function parseUsdcToMicro(raw: string | number | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

/** Split a weekly total pool (micro-USDC) across the three leagues without exceeding total. */
export function splitWeeklyPoolAcrossLeagues(weeklyPoolMicro: bigint): Readonly<Record<LeagueKind, bigint>> {
  if (weeklyPoolMicro <= 0n) {
    return { traders: 0n, predictors: 0n, agents: 0n };
  }
  const out = { traders: 0n, predictors: 0n, agents: 0n };
  let spent = 0n;
  for (const league of LEAGUE_KINDS) {
    const share = (weeklyPoolMicro * BigInt(LEAGUE_POOL_BPS[league])) / BPS_DENOM;
    out[league] = share;
    spent += share;
  }
  /* Any rounding dust (< 3 micro-USDC) goes to the first league so total matches exactly. */
  if (weeklyPoolMicro > spent) {
    out.traders += weeklyPoolMicro - spent;
  }
  return out;
}

/** Split one league's weekly pool across divisions using `DIVISION_POOL_BPS`. */
export function splitLeaguePoolAcrossDivisions(leaguePoolMicro: bigint): Readonly<Record<DivisionId, bigint>> {
  if (leaguePoolMicro <= 0n) {
    return { master: 0n, gold: 0n, silver: 0n, bronze: 0n };
  }
  const out = { master: 0n, gold: 0n, silver: 0n, bronze: 0n };
  let spent = 0n;
  for (const div of DIVISION_IDS) {
    const share = (leaguePoolMicro * BigInt(DIVISION_POOL_BPS[div])) / BPS_DENOM;
    out[div] = share;
    spent += share;
  }
  if (leaguePoolMicro > spent) {
    out.master += leaguePoolMicro - spent;
  }
  return out;
}

export type DivisionPayoutOptions = Readonly<{
  /** Max share of the division pool one wallet can receive, in bps (default 2500 = 25 %). */
  maxWalletShareBps?: number;
  /** Optional absolute cap per wallet in micro-USDC. */
  maxWalletMicro?: bigint | null;
}>;

export type DivisionPayoutResult = Readonly<{
  payoutsByWallet: ReadonlyMap<string, bigint>;
  distributedMicro: bigint;
  returnedToFundMicro: bigint;
}>;

/**
 * Distribute one division's pool proportionally to positive qualified scores
 * with iterative water-filling under the per-wallet ceiling.
 */
export function distributeDivisionPool(
  divisionPoolMicro: bigint,
  rows: readonly Pick<LeagueScoreRow, "wallet" | "qualified" | "score">[],
  options: DivisionPayoutOptions = {},
): DivisionPayoutResult {
  const payouts = new Map<string, bigint>();
  if (divisionPoolMicro <= 0n) {
    return { payoutsByWallet: payouts, distributedMicro: 0n, returnedToFundMicro: 0n };
  }

  const eligible = rows
    .filter((row) => row.qualified && Number.isFinite(row.score) && row.score > 0)
    .map((row) => {
      /* Clamp extreme finite scores before BigInt conversion so Math.round never overflows to Infinity. */
      const clampedScore = Math.min(row.score, 1_000_000_000);
      return {
        wallet: row.wallet,
        weight: BigInt(Math.max(1, Math.round(clampedScore * Number(SCORE_SCALE)))),
      };
    });

  if (eligible.length === 0) {
    return { payoutsByWallet: payouts, distributedMicro: 0n, returnedToFundMicro: divisionPoolMicro };
  }

  const capBps = Math.max(1, Math.min(10_000, Math.floor(options.maxWalletShareBps ?? LEAGUE_RULES.maxWalletShareBps)));
  const shareCapMicro = (divisionPoolMicro * BigInt(capBps)) / BPS_DENOM;
  const walletCapMicro =
    options.maxWalletMicro !== null && options.maxWalletMicro !== undefined && options.maxWalletMicro >= 0n
      ? shareCapMicro < options.maxWalletMicro
        ? shareCapMicro
        : options.maxWalletMicro
      : shareCapMicro;

  if (walletCapMicro <= 0n) {
    return { payoutsByWallet: payouts, distributedMicro: 0n, returnedToFundMicro: divisionPoolMicro };
  }

  /* Iterative water-filling: cap anyone whose proportional share exceeds `walletCapMicro`
     and redistribute remaining budget across uncapped winners. */
  let remainingBudget = divisionPoolMicro;
  let active = [...eligible];

  while (active.length > 0 && remainingBudget > 0n) {
    const totalWeight = active.reduce((acc, item) => acc + item.weight, 0n);
    if (totalWeight <= 0n) break;

    const capped: typeof active = [];
    const uncapped: typeof active = [];

    for (const item of active) {
      const share = (remainingBudget * item.weight) / totalWeight;
      if (share >= walletCapMicro) {
        capped.push(item);
      } else {
        uncapped.push(item);
      }
    }

    if (capped.length === 0) {
      for (const item of uncapped) {
        const share = (remainingBudget * item.weight) / totalWeight;
        if (share > 0n) payouts.set(item.wallet, share);
      }
      break;
    }

    for (const item of capped) {
      payouts.set(item.wallet, walletCapMicro);
      remainingBudget -= walletCapMicro;
    }
    active = uncapped;
  }

  let distributed = 0n;
  for (const amount of payouts.values()) {
    distributed += amount;
  }

  return {
    payoutsByWallet: payouts,
    distributedMicro: distributed,
    returnedToFundMicro: divisionPoolMicro > distributed ? divisionPoolMicro - distributed : 0n,
  };
}

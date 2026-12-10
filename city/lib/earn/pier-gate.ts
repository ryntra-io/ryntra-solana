/**
 * Who may act on a pool from the terminal and the city: the Harbor's own switch, on top of the
 * engine's gate (`lib/liquidity/studio/gate.ts`, which this file only reads alongside, never changes). Read «open,
 * until `closed`», from `NEXT_PUBLIC_RYNTRA_CITY_HARBOR`:
 *
 * - unset, `open`, or any value it does not know: everyone the engine admits;
 * - `closed` (exactly, any case): the emergency switch — the pools read and show, and offer nothing.
 *
 * The one-wallet `canary` of before is retired: «only the owner's wallet» is no state a function is left in. A deployment
 * that still says `canary` is open.
 *
 * Any pool of Meteora's two pool programs: DLMM and
 * DAMM v2, a pair of any two coins, not only SOL against another. A Zap from SOL alone still needs SOL on a side
 * (`isSolPair`); an add of the pool's own two coins needs nothing of the kind (`isPair`).
 *
 * No sum of Ryntra's on an add: the add is what the person asks
 * and holds.
 *
 * And one switch that needs no new build: `RYNTRA_CITY_HARBOR_STOP` set to anything stops new money going in at once.
 * It never traps money: taking fees and leaving a position stay open whenever the engine allows them.
 *
 * Pure: the environment is passed in.
 */

import { depositUsd } from '../../../lib/liquidity/studio/gate.ts';
import { SOLANA_MAINNET_USDC_MINT } from '../../../lib/solana/send-kinds.ts';
import { LST_BY_MINT, SOL_MINT } from './lst.ts';

export const PIER_MODE_ENV = 'NEXT_PUBLIC_RYNTRA_CITY_HARBOR';
export const PIER_STOP_ENV = 'RYNTRA_CITY_HARBOR_STOP';

export const PIER_MODES = ['closed', 'canary', 'open'] as const;
export type PierMode = (typeof PIER_MODES)[number];

/** The venues an add builds on: DLMM and DAMM v2; a venue not named here takes no add from the city. */
export const PIER_VENUES: ReadonlySet<string> = new Set(['meteora-dlmm', 'meteora-damm2']);

export type Env = Readonly<Record<string, string | undefined>>;

/** `closed` (exactly, any case) — the emergency switch; anything else, unset included — open. Never `canary` any more. */
export function pierMode(value: string | undefined): PierMode {
  return value?.trim().toLowerCase() === 'closed' ? 'closed' : 'open';
}

/** The mode this build was made with: what the window draws before it asks the server. */
export const PIER_MODE: PierMode = pierMode(process.env.NEXT_PUBLIC_RYNTRA_CITY_HARBOR);

export function pierStopped(env: Env): boolean {
  const v = env[PIER_STOP_ENV]?.trim().toLowerCase();
  return Boolean(v) && v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}

export type PierAdmission =
  | Readonly<{ ok: true; mode: Exclude<PierMode, 'closed'> }>
  | Readonly<{ ok: false; code: 'PIER_CLOSED' | 'PIER_STOPPED' | 'PIER_VENUE' }>;

/** Whether this wallet may put new money in on this venue through the city now: no sum of Ryntra's on it. */
export function admitPierAdd(_owner: string | null, venue: string, env: Env): PierAdmission {
  if (pierMode(env[PIER_MODE_ENV]) === 'closed') return { ok: false, code: 'PIER_CLOSED' };
  if (pierStopped(env)) return { ok: false, code: 'PIER_STOPPED' };
  if (!PIER_VENUES.has(venue)) return { ok: false, code: 'PIER_VENUE' };
  return { ok: true, mode: 'open' };
}

/**
 * Whether the city path may take fees from or leave a position: whenever the Harbor is not closed — the stop does not
 * apply, so nobody's money is ever held in by it. The engine's gate still decides.
 */
export function admitPierExit(_owner: string | null, env: Env): boolean {
  return pierMode(env[PIER_MODE_ENV]) !== 'closed';
}

/** An add's worth, priced, against the engine's own bound if it names one (null — none): a deposit without a price is refused rather than guessed. */
export function withinCeiling(depositUsd: number | null, ceilingUsd: number | null): boolean {
  return depositUsd !== null && Number.isFinite(depositUsd) && depositUsd > 0 && (ceilingUsd === null || depositUsd <= ceilingUsd);
}

/** Two different coins: a pool an add of its own two coins builds on, whatever they are. */
export function isPair(xMint: string, yMint: string): boolean {
  return typeof xMint === 'string' && typeof yMint === 'string' && xMint.length > 0 && yMint.length > 0 && xMint !== yMint;
}

/**
 * SOL against any other coin: a pool a pier's add from SOL builds on. The coin's program, a hook, a pause or a step of its units is the Zap's and the doors' own to refuse
 * (`lib/liquidity/studio/zap.ts`, `lib/earn-dlmm/stocks.server.ts` `dlmmCoinHold`), each in its own words.
 */
export function isSolPair(xMint: string, yMint: string): boolean {
  const other = xMint === SOL_MINT ? yMint : yMint === SOL_MINT ? xMint : null;
  return other !== null && other !== SOL_MINT;
}

/** SOL against USDC or an LST of the SOL Saver: the pairs the city's own list of piers is made of (`/api/city/earn/piers`). */
export function isCityPair(xMint: string, yMint: string): boolean {
  const other = xMint === SOL_MINT ? yMint : yMint === SOL_MINT ? xMint : null;
  return other !== null && other !== SOL_MINT && (other === SOLANA_MAINNET_USDC_MINT || LST_BY_MINT.has(other));
}

type PricedToken = Readonly<{ mint: string; decimals: number | null; priceUsd: number | null }>;

export type AddCheck = Readonly<{ ok: true; usd: number | null }> | Readonly<{ ok: false; code: 'PIER_PAIR' | 'PIER_UNPRICED' | 'PIER_CEILING' }>;

/**
 * Before anything is built: the pool is a pair of two coins (any two), and — only where the engine names a bound of its own
 * (`ceilingUsd`) — the add is priced at the venue's own prices of those very mints and held to it. Without a bound
 * nothing asks for dollars: a coin the venue does not price is no reason to refuse; `usd` is the
 * add's worth where it is priced, null where not. The price a deposit goes in at is the guards' and the engine's to check
 * (`lib/earn-pools/first-deposit.server.ts`, the Zap's reference price and floor).
 */
export function checkPierAdd(amounts: Readonly<{ amountX: string; amountY: string }>, pool: Readonly<{ x: PricedToken; y: PricedToken }> | null, ceilingUsd: number | null = null): AddCheck {
  if (!pool || !isPair(pool.x.mint, pool.y.mint)) return { ok: false, code: 'PIER_PAIR' };
  if (ceilingUsd === null) {
    const priced =
      pool.x.decimals === null || pool.y.decimals === null
        ? null
        : depositUsd({ x: { units: amounts.amountX, decimals: pool.x.decimals }, y: { units: amounts.amountY, decimals: pool.y.decimals } }, { x: pool.x.priceUsd, y: pool.y.priceUsd });
    return { ok: true, usd: priced };
  }
  if (pool.x.decimals === null || pool.y.decimals === null) return { ok: false, code: 'PIER_UNPRICED' };
  const usd = depositUsd(
    { x: { units: amounts.amountX, decimals: pool.x.decimals }, y: { units: amounts.amountY, decimals: pool.y.decimals } },
    { x: pool.x.priceUsd, y: pool.y.priceUsd },
  );
  if (usd === null) return { ok: false, code: 'PIER_UNPRICED' };
  if (!withinCeiling(usd, null)) return { ok: false, code: 'PIER_UNPRICED' };
  return withinCeiling(usd, ceilingUsd) ? { ok: true, usd } : { ok: false, code: 'PIER_CEILING' };
}

/** What the window asks the server for one wallet: the city's word joined with the engine's states. */
export type PierStates = Readonly<{
  add: 'on' | 'off';
  exit: 'on' | 'off';
  /** The engine's own bound on one add in dollars, if it names one; null — none (no sum of Ryntra's). */
  ceilingUsd: number | null;
  /** New money is stopped by the switch (exits still on). */
  stopped: boolean;
}>;

export type EngineStates = Readonly<{ add: Readonly<{ status: string }>; remove: Readonly<{ status: string }>; claim: Readonly<{ status: string }>; maxDepositUsd: number | null }>;

/** The city's admission and the engine's together: on only where both say on. */
export function pierStates(owner: string | null, env: Env, engine: EngineStates): PierStates {
  const add = admitPierAdd(owner, 'meteora-dlmm', env);
  const exit = admitPierExit(owner, env) && engine.remove.status === 'on';
  const on = add.ok && engine.add.status === 'on';
  return {
    add: on ? 'on' : 'off',
    exit: exit ? 'on' : 'off',
    ceilingUsd: on ? engine.maxDepositUsd : null,
    // Said only to a wallet the Harbor is open to: the canary is not announced to anyone else.
    stopped: !add.ok && add.code === 'PIER_STOPPED',
  };
}

/**
 * The door of `./stocks.ts` wired for the routes: the pair read from the chain through the endpoints the
 * engine's own pool actions use (`positionsConnections`, the first that answers), the stocks engine's shelf as DLMM Pro's
 * stock piers read it (`lib/earn-pro/stocks.server.ts`), and the engine's own Review, unchanged.
 */

import "server-only";

import { readStockSeats } from "../earn-pro/stocks.server.ts";
import { positionsConnections } from "../liquidity/catalog/chain.server.ts";
import { reviewLiquidityAction } from "../liquidity/studio/actions.server.ts";
import type { CoinHold } from "../earn-pools/coin-door.ts";
import { pairHold, readPairOn, readStockPool, reviewDlmmStockAdd, stockReadOf, type DlmmPair, type DlmmStockDeps, type Env } from "./stocks.ts";

/** How long a door waits for the pair's coins beside its other reads. */
export const COIN_READ_MS = 6_000;

/** The first endpoint that answers decides; one that fails gives way to the next. */
export async function readPair(pool: string): Promise<DlmmPair | null> {
  let last: unknown = new Error("No Solana endpoint is configured.");
  for (const connection of positionsConnections()) {
    try {
      return await readPairOn(connection, pool);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

export function dlmmStockDeps(env: Env = process.env): DlmmStockDeps {
  return { env, pair: readPair, seats: readStockSeats, review: reviewLiquidityAction };
}

/** The screen's read of one pool for one wallet (or none). */
export async function readDlmmStockPool(pool: string, owner: string | null, env: Env = process.env) {
  const read = await readStockPool(pool, dlmmStockDeps(env));
  return read.ok ? ({ ok: true, value: stockReadOf(read.value, owner, env) } as const) : read;
}

export function reviewDlmmStockAction(body: unknown, env: Env = process.env) {
  return reviewDlmmStockAdd(body, dlmmStockDeps(env));
}

/**
 * Whether the coins of the DLMM pool at `pool` hold a new deposit back: a program of an issuer's on every
 * transfer, an issuer's pause, the window of a scheduled step of a coin's units (a dividend, a split — the Stock Pier's
 * rule, which the screen already says). Every door of new money into a DLMM pool asks it beside its other reads. Null —
 * nothing holds, or the pool was not read in time: the engine's own Review reads the pool again, and the chain itself
 * refuses what a paused coin cannot do.
 */
export async function dlmmCoinHold(pool: string, deps: Readonly<{ pair?: (pool: string) => Promise<DlmmPair | null>; now?: () => number; ms?: number; unread?: "hold" | "pass" }> = {}): Promise<CoinHold | Readonly<{ code: "COIN_UNREAD"; mint: null; message: string }> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deps.ms ?? COIN_READ_MS);
  });
  try {
    const pair = await Promise.race([(deps.pair ?? readPair)(pool).catch(() => undefined), late]);
    /*
     * Not read in time, or the chain did not answer: a two-coin add (`unread: "hold"`) could carry a Token-2022 coin's
     * hook or a step's window the engine's own add never asks — it waits. The Zap's door passes: the Zap's own build
     * reads the coin's mint again and holds to this very door before anything is built, so a read this door missed is not a deposit let through.
     */
    if (pair === undefined) return deps.unread === "hold" ? { code: "COIN_UNREAD", mint: null, message: "The pool's coins could not be read right now: try again in a moment. Nothing was built." } : null;
    return pair ? pairHold(pair, (deps.now ?? Date.now)()) : null;
  } finally {
    clearTimeout(timer);
  }
}

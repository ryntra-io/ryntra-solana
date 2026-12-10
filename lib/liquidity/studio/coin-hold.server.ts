/**
 * The coins' own door for an add of two coins into any pool (DAMM v2 beside DLMM's `dlmmCoinHold`): a
 * Token-2022 coin's hook, its issuer's pause or the window of a step of its units holds new money back, in the door's
 * own words (`lib/earn-pools/coin-door.ts`). The mints are read through the endpoints the engine's own pool actions use
 * (`positionsConnections`, the first that answers), held to their own deadline beside the door's other reads. A read
 * that did not come back holds the add — «try again in a moment» —: a two-coin add has no other read of the coins.
 */

import "server-only";

import { coinHold, readCoinFacts, type CoinHold, type CoinFacts } from "../../earn-pools/coin-door.ts";
import { positionsConnections } from "../catalog/chain.server.ts";

export const MINTS_READ_MS = 6_000;

export type MintsHold = CoinHold | Readonly<{ code: "COIN_UNREAD"; mint: null; message: string }>;

type Reader = (mints: readonly string[]) => Promise<ReadonlyMap<string, CoinFacts>>;

async function readOnChain(mints: readonly string[]): Promise<ReadonlyMap<string, CoinFacts>> {
  let last: unknown = new Error("No Solana endpoint is configured.");
  for (const connection of positionsConnections()) {
    try {
      return await readCoinFacts(connection, mints);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** Whether a coin among `mints` holds new money back now; null — none does. */
export async function mintsCoinHold(mints: readonly string[], deps: Readonly<{ read?: Reader; now?: () => number; ms?: number }> = {}): Promise<MintsHold | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deps.ms ?? MINTS_READ_MS);
  });
  try {
    const facts = await Promise.race([(deps.read ?? readOnChain)(mints).catch(() => undefined), late]);
    if (facts === undefined) return { code: "COIN_UNREAD", mint: null, message: "The pool's coins could not be read right now: try again in a moment. Nothing was built." };
    return coinHold([...facts.values()], (deps.now ?? Date.now)());
  } finally {
    clearTimeout(timer);
  }
}

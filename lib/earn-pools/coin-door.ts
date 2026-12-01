/**
 * What a pool's coin itself says before new money goes into its pool, read from its mint.
 *
 * A coin of the classic token program says nothing here. A coin of Token-2022 may carry three things a deposit must ask:
 *
 * - **a pause** (`PausableConfig`): its issuer stopped every transfer of it — nothing goes in while it holds;
 * - **a transfer hook** (`TransferHook`): a program of the issuer's runs on every transfer of it. Ryntra builds no
 *   deposit through it — that program would run inside the person's own signature (the same rule as the agents' coins,
 *   `lib/mandate/token-2022.ts`);
 * - **a scheduled step of its units** (`ScaledUiAmountConfig`): a tokenised stock's dividend or split arrives as a step
 *   of its multiplier at a set time. Between the market's move and the step the pool's price and the market's disagree,
 *   and arbitrage takes the difference from the pool — so new money waits by the Stock Pier's own rule
 *   (`city/lib/earn/stock-pier-hours.ts`, `dividendGuard`): a dividend from a day before the step, a split a quarter of
 *   an hour either side, until a quarter of an hour after. The screen already says it («Захист дивідендів · нові внески
 *   чекають до …», `lib/stocks/pool-facts.ts`); the doors of DLMM and DLMM Pro now hold to it, as the city's door does.
 *
 * Taking out is never asked any of it. Pure: the mint's account comes in; a mint that did not read says nothing here —
 * the chain itself refuses what a paused coin cannot do.
 */

import { TOKEN_2022_PROGRAM_ID, getPausableConfig, getScaledUiAmountConfig, getTransferHook, unpackMint, type Mint } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

import { dividendGuard, stepOf, type StepKind, type StockStep } from "../../city/lib/earn/stock-pier-hours.ts";

export type CoinFacts = Readonly<{
  mint: string;
  /** Its issuer stopped every transfer of it now. */
  paused: boolean;
  /** A program of its issuer's runs on every transfer of it. */
  hook: boolean;
  /** The scheduled step of its units (multiplier), pending or just taken; null — none. */
  step: StockStep | null;
}>;

export const plainCoin = (mint: string): CoinFacts => ({ mint, paused: false, hook: false, step: null });

type MintAccount = Readonly<{ owner: PublicKey | string; data: Uint8Array }>;

const ownerOf = (info: MintAccount): string => (typeof info.owner === "string" ? info.owner : info.owner.toBase58());

/** A coin's facts from its mint's account; a classic coin, an account that is no mint, or none — nothing to say. */
export function coinFactsOf(mint: string, info: MintAccount | null): CoinFacts {
  if (!info || ownerOf(info) !== TOKEN_2022_PROGRAM_ID.toBase58()) return plainCoin(mint);
  try {
    return coinFactsOfMint(unpackMint(new PublicKey(mint), { data: Buffer.from(info.data), owner: TOKEN_2022_PROGRAM_ID, lamports: 0, executable: false }, TOKEN_2022_PROGRAM_ID));
  } catch {
    return plainCoin(mint);
  }
}

/**
 * The same facts from a Token-2022 mint already unpacked (the engine's own build holds the pool's mints as
 * its SDK read them): the Zap asks the coin's door with no second read of the chain. A classic coin's mint carries no
 * extension and says nothing.
 */
export function coinFactsOfMint(unpacked: Mint): CoinFacts {
  const mint = unpacked.address.toBase58();
  const hook = getTransferHook(unpacked);
  const scaled = getScaledUiAmountConfig(unpacked);
  const at = scaled ? Number(scaled.newMultiplierEffectiveTimestamp) : 0;
  return {
    mint,
    paused: getPausableConfig(unpacked)?.paused === true,
    /* A hook whose program is the default key runs nothing. */
    hook: hook !== null && !hook.programId.equals(PublicKey.default),
    step: scaled ? stepOf({ multiplier: scaled.multiplier, newMultiplier: scaled.newMultiplier, newMultiplierEffectiveAt: Number.isFinite(at) && at > 0 ? new Date(at * 1000).toISOString() : null }) : null,
  };
}

/** What holds new money back, by the coin: the hook, the pause, or the step's window — the first that stands. */
export type CoinHold =
  | Readonly<{ code: "COIN_HOOK"; mint: string; message: string }>
  | Readonly<{ code: "COIN_PAUSED"; mint: string; message: string }>
  | Readonly<{ code: "COIN_STEP_HOLD"; mint: string; message: string; step: StepKind; at: number; until: number }>;

const STEP_WORD: Readonly<Record<StepKind, string>> = { dividend: "a dividend", split: "a split", units: "a change of its units" };

/** The sentence a door refuses with, for a hold a pier carries as its code and its end. */
export function coinHoldReason(code: CoinHold["code"], until: string | null): string {
  if (code === "COIN_HOOK") return "A program of the coin's issuer runs on every transfer of it (a Token-2022 transfer hook): Ryntra builds no deposit through it. Nothing was built.";
  if (code === "COIN_PAUSED") return "The coin's issuer paused it: no transfer of it goes through while the pause holds. Nothing was built.";
  return `The coin's issuer steps its units (a dividend or a split): new deposits wait${until ? ` until ${until}` : ""}, so arbitrage does not take the difference from the pool. Nothing was built.`;
}

/** Whether any of the pool's coins holds a new deposit back now; null — nothing does. */
export function coinHold(coins: readonly CoinFacts[], nowMs: number): CoinHold | null {
  for (const coin of coins) {
    if (coin.hook) return { code: "COIN_HOOK", mint: coin.mint, message: "A program of the coin's issuer runs on every transfer of it (a Token-2022 transfer hook): Ryntra builds no deposit through it. Nothing was built." };
  }
  for (const coin of coins) {
    if (coin.paused) return { code: "COIN_PAUSED", mint: coin.mint, message: "The coin's issuer paused it: no transfer of it goes through while the pause holds. Nothing was built." };
  }
  for (const coin of coins) {
    const guard = dividendGuard(coin.step, nowMs);
    if (guard.kind === "hold") {
      return {
        code: "COIN_STEP_HOLD",
        mint: coin.mint,
        message: `The coin's units step at ${new Date(guard.at).toISOString()} (${STEP_WORD[guard.step]}): new deposits wait until ${new Date(guard.until).toISOString()}, so arbitrage does not take the difference from the pool. Nothing was built.`,
        step: guard.step,
        at: guard.at,
        until: guard.until,
      };
    }
  }
  return null;
}

/** The facts of the coins among `mints` that Token-2022 keeps — one read of their accounts, a hundred a call. Throws where the chain did not answer. */
export async function readCoinFacts(connection: Readonly<{ getMultipleAccountsInfo: (keys: PublicKey[], commitment: "confirmed") => Promise<readonly (MintAccount | null)[]> }>, mints: readonly string[]): Promise<ReadonlyMap<string, CoinFacts>> {
  const out = new Map<string, CoinFacts>();
  const asked = [...new Set(mints)];
  for (let start = 0; start < asked.length; start += 100) {
    const chunk = asked.slice(start, start + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((mint) => new PublicKey(mint)), "confirmed");
    chunk.forEach((mint, index) => out.set(mint, coinFactsOf(mint, infos[index] ?? null)));
  }
  return out;
}

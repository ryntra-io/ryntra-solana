import { SOLANA_MAINNET_USDC_MINT } from "../solana/send-kinds.ts";
import { readSpotCandles } from "../spot/candles.server.ts";
import type { SpotTimeframe } from "../spot/candles.ts";
import { HOME_PULSE, type PulseMode } from "../spot/pulse.ts";
import { warmPulse, warmTokenTrades, type SharedPulseFeed } from "../spot/warm-reads.server.ts";

/**
 * The reads the first screens wait for, made before anyone asks.
 *
 * Why: the frame of a screen came at once and its data did not — Home's Pulse took 2.6–5 s with
 * a cold copy and 50–80 ms with a warm one, a coin's trades 1.3–4 s; with little traffic the copies were nearly always
 * cold, so every real visitor took the slow way.
 *
 * What it reads: Home's Pulse as it opens (`HOME_PULSE`), the main coins' coin pages — their candles on the interval a
 * chart opens on and their trades — the pools' catalogue and the stocks' universe. Each read goes through the layer the
 * routes answer from: the platform's data cache, one copy for every instance, for the Pulse, the trades, the candles and
 * the universe; this instance's memory for the pools (the routes' edge keeps their answer ten minutes past fresh). The
 * copy a visitor meets is warm, and the next one is read behind it.
 *
 * Run by the cron that already reads the market for everyone (`/api/cron/city-beacons`, every two minutes): no cron of
 * its own. It never throws and never asks twice: a read that fails is counted, and the next pass tries again. It reads
 * only — signs, sends and trades nothing. A coin's trades are warmed only where they spend nothing of the node's
 * (`warmTokenTrades`): with the chain's events or the wallets' ages open, a coin's tape is read by its own visitors —
 * and then still one copy for every instance. The Pulse's «soon» feed reads its candidate curves from the node as a
 * visitor's read would (a handful of account reads a pass).
 *
 * The swap's exact price. The same pass asks its own deployment for one quote — 1 USDC into SOL — so the
 * quote's function is warm when a person comes (measured 30.11: the first quote after a quiet spell waited 7–9 s for
 * the function to start, its own work taking 35 ms), and that quote keeps SOL's risk facts in their shared copy
 * (`readRiskFactsShared`); JUP's are kept by a read of their own. Two coins, read again behind the copy once it is six
 * minutes old, because the market-data gateway reads a token from the chain at 4–6 of its 5 000 calls a day: the two
 * cost about 2 000 a day. The quote spends one Jupiter price and two mint reads a pass; it signs and builds nothing.
 */

const SOL = "So11111111111111111111111111111111111111112";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

/** The coins whose pages are opened most: the market's first rows and the swap card's own pair. */
export const WARM_COINS: readonly string[] = [SOL, JUP, BONK];
/** The interval a coin's chart opens on (`DEFAULT_TIMEFRAME`, `city/lib/chart/candles.ts`). */
export const WARM_TIMEFRAME: SpotTimeframe = "15m";
/** The most a pass waits: the cron's own time is a minute, and the reads behind the copies run on after it. */
export const WARM_DEADLINE_MS = 25_000;
/**
 * The coins whose risk facts a read of their own keeps warm — JUP, which the swap card's SOL pair buys. SOL's
 * are kept by the warm quote, whose coin it is: one read of a coin per refresh, not two.
 */
export const WARM_FACTS: readonly string[] = [JUP];
/** The quote the warmer asks of its own deployment: 1 USDC into SOL, the swap card's first pair. */
export const WARM_QUOTE = { inputMint: SOLANA_MAINNET_USDC_MINT, outputMint: SOL, amountRaw: "1000000" } as const;

export type WarmReads = Readonly<{
  pulse: (feed: SharedPulseFeed, mode: PulseMode) => Promise<unknown>;
  candles: (mint: string, timeframe: SpotTimeframe) => Promise<unknown>;
  /** `null` — this coin's trades are not warmed (they would spend Helius credits). */
  trades: (mint: string) => Promise<unknown> | null;
  pools: () => Promise<unknown>;
  stocks: () => Promise<unknown>;
  /** A coin's risk facts into their shared copy. */
  facts: (mint: string) => Promise<unknown>;
  /** One quote of this deployment's own; `null` — no address to ask (a script, a test). */
  quote: () => Promise<unknown> | null;
}>;

/** Asks the deployment at `origin` for the warm quote, as a visitor's card would; `{ ok }` — it answered a price. */
export async function askWarmQuote(origin: string, fetchImpl: typeof fetch = fetch, timeoutMs: number = WARM_DEADLINE_MS): Promise<Readonly<{ ok: boolean }>> {
  const response = await fetchImpl(`${origin}/api/solana/swap/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(WARM_QUOTE),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { ok: response.ok };
}

/**
 * The reads a pass makes; `origin` — the deployment's own address, for its warm quote (the production domain on Vercel,
 * the cron's own address elsewhere).
 */
export function warmReads(origin: string | null = null): WarmReads {
  return {
    pulse: warmPulse,
    candles: (mint, timeframe) => readSpotCandles(mint, timeframe, "page"),
    trades: (mint) => warmTokenTrades(mint),
    /* Loaded when a pass runs: these are server-only modules, and the warmer's own tests never load them. */
    pools: async () => (await import("../earn-pools/service.server.ts")).readEarnPools(),
    stocks: async () => (await import("../stocks/universe.server.ts")).readStockUniverse(),
    facts: async (mint) => ({ ok: (await (await import("../solana/risk-facts-shared.server.ts")).readRiskFactsShared(mint)).state === "READ" }),
    quote: () => (origin ? askWarmQuote(origin) : null),
  };
}

/** Where the warm quote is asked: the project's production domain on Vercel, else the address the cron was called on. */
export function warmOrigin(requestUrl: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production) return `https://${production.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  try {
    return new URL(requestUrl).origin;
  } catch {
    return null;
  }
}

export type WarmReport = Readonly<{ asked: number; warm: number; skipped: number; ms: number }>;

/** One pass of the warmer: every read at once, within `deadlineMs`; what did not answer in time keeps reading behind. */
export async function warmMarket(reads: WarmReads = warmReads(), deadlineMs: number = WARM_DEADLINE_MS, now: () => number = Date.now): Promise<WarmReport> {
  const started = now();
  const asks: (() => Promise<unknown> | null)[] = [
    ...HOME_PULSE.map(({ feed, mode }) => () => reads.pulse(feed, mode)),
    ...WARM_COINS.map((mint) => () => reads.candles(mint, WARM_TIMEFRAME)),
    ...WARM_COINS.map((mint) => () => reads.trades(mint)),
    () => reads.pools(),
    () => reads.stocks(),
    ...WARM_FACTS.map((mint) => () => reads.facts(mint)),
    () => reads.quote(),
  ];
  let warm = 0;
  let skipped = 0;
  const all = Promise.all(
    asks.map(async (ask) => {
      try {
        const read = ask();
        if (read === null) skipped += 1;
        else if (answered(await read)) warm += 1;
      } catch {
        /* Counted as not warm: the next pass asks again. */
      }
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((resolve) => (timer = setTimeout(resolve, deadlineMs)))]);
  clearTimeout(timer);
  return { asked: asks.length - skipped, warm, skipped, ms: now() - started };
}

/** An answer a screen would draw: a read `ok`, or the pools' catalogue with pools in it. */
export function answered(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if ("ok" in value) return (value as { ok: unknown }).ok === true;
  if ("pools" in value) return Array.isArray((value as { pools: unknown }).pools) && (value as { pools: unknown[] }).pools.length > 0;
  return "universe" in value;
}

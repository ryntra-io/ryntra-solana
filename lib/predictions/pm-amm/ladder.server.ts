/**
 * The day's ladder from live data: Phoenix's mark price and hourly bars for each coin (`lib/phoenix/read.server.ts`),
 * the plan of `ladder.ts`, and where each of its markets stands on chain — not created yet, Ryntra's already, or taken
 * by another wallet. Reads only; the creation is `creator.server.ts`.
 */

import { PublicKey } from "@solana/web3.js";

import { readFuturesCandles, readFuturesMarkets } from "../../phoenix/read.server.ts";
import { symbolKey } from "../../phoenix/market-data.ts";
import { ryntraRecordOf, type RyntraMarketRecord } from "./catalog.ts";
import { pmAmmConnection, readMarkets } from "./chain.server.ts";
import { creatorAddress } from "./creator.server.ts";
import { hourlyVolatility, LADDER_ASSETS, ladderCoin, ladderEnd, type LadderAsset, type LadderCoin } from "./ladder.ts";
import { decodeMarket, marketAddress } from "./market.ts";

export type LadderStage = "planned" | "ryntra" | "foreign";

export type LadderPlanRow = Readonly<{
  threshold: string;
  question: string;
  marketId: string;
  address: string;
  /** The fair chance of «Yes», 0…1, and the opening price it rounds to. */
  chance: number;
  openingBps: number;
  rule: string;
  source: string;
  stage: LadderStage;
}>;

export type LadderPlanCoin = Readonly<{
  asset: LadderAsset;
  price: number;
  sigmaHour: number;
  hours: number;
  move: number;
  step: number;
  rows: readonly LadderPlanRow[];
}>;

export type LadderPlan = Readonly<{
  endsAt: string;
  coins: readonly LadderPlanCoin[];
  /** Coins left out, with why: Phoenix did not answer, or too few bars for a σ. */
  missing: readonly Readonly<{ asset: LadderAsset; reason: string }>[];
  observedAt: number;
  /** The end can no longer take a market: «past» — it has passed; «near» — too near to open one. Null otherwise. */
  late: "past" | "near" | null;
}>;

/** A market is opened at least this long before its end (as a creation refuses one nearer). */
const OPEN_BEFORE_END_MS = 600_000;

async function coinFromPhoenix(asset: LadderAsset, price: number | null, endsAt: string, nowMs: number): Promise<LadderCoin | string> {
  if (price === null || !(price > 0)) return "Phoenix has no price for it now";
  const candles = await readFuturesCandles(asset, "1h", () => nowMs);
  if (!candles.ok) return "Phoenix's bars did not read";
  const bars = candles.value.last.length >= 25 ? candles.value.last : candles.value.mark;
  const sigma = hourlyVolatility(bars, nowMs);
  if (sigma === null) return "too few hourly bars for its volatility";
  return ladderCoin(asset, price, sigma, endsAt, nowMs) ?? "no thresholds for it";
}

/**
 * The ladder for every coin, with each market's stage on chain: today's (or tomorrow's when today's is too near), or the
 * one ending at `endsAt` — any day's; its thresholds and chances are taken with the hours left to that end.
 */
export async function ladderPlan(nowMs = Date.now(), endsAt: string = ladderEnd(nowMs)): Promise<LadderPlan> {
  /* An end that cannot take a market says so once, rather than «no thresholds» for every coin. */
  const left = Date.parse(endsAt) - nowMs;
  if (left <= OPEN_BEFORE_END_MS) return { endsAt, observedAt: nowMs, missing: [], coins: [], late: left <= 0 ? "past" : "near" };
  const markets = await readFuturesMarkets(() => nowMs);
  const priceOf = (asset: LadderAsset): number | null => {
    if (!markets.ok) return null;
    return markets.value.markets.find((m) => symbolKey(m.symbol) === symbolKey(asset))?.markPrice ?? null;
  };
  const assets = Object.keys(LADDER_ASSETS) as LadderAsset[];
  const read = await Promise.all(assets.map((asset) => coinFromPhoenix(asset, priceOf(asset), endsAt, nowMs)));
  const coins = read.filter((c): c is LadderCoin => typeof c !== "string");
  const missing = read.flatMap((c, i) => (typeof c === "string" ? [{ asset: assets[i]!, reason: c }] : []));

  const addresses = coins.flatMap((c) => c.rows.map((r) => marketAddress(r.record.marketId)));
  const creator = creatorAddress();
  const infos = addresses.length > 0 ? await pmAmmConnection().getMultipleAccountsInfo(addresses.map((a) => new PublicKey(a)), "confirmed") : [];
  const stageAt = new Map<string, LadderStage>();
  addresses.forEach((address, i) => {
    const info = infos[i];
    if (!info) return stageAt.set(address, "planned");
    const state = decodeMarket(address, info.data);
    stageAt.set(address, state && state.authority === creator ? "ryntra" : "foreign");
  });

  return {
    endsAt,
    observedAt: nowMs,
    late: null,
    missing,
    coins: coins.map((c) => ({
      asset: c.asset,
      price: c.price,
      sigmaHour: c.sigmaHour,
      hours: c.hours,
      move: c.move,
      step: c.step,
      rows: c.rows.map((r) => {
        const address = marketAddress(r.record.marketId);
        return { threshold: r.threshold, question: r.record.question, marketId: r.record.marketId.toString(), address, chance: r.chance, openingBps: r.openingBps, rule: r.record.rule, source: r.record.source, stage: stageAt.get(address) ?? "planned" };
      }),
    })),
  };
}

/** How long a resolved ladder market stays in the pult after its end: time to collect its liquidity. */
const KEEP_RESOLVED_SECONDS = 14 * 86_400;

/**
 * The ladder markets Ryntra's creator made, from the chain — their records read back through the template — for the
 * pult to name their result and collect their liquidity, the same way as for the markets on record. A resolved one
 * stays two weeks past its end.
 */
export async function ladderOnChain(nowSeconds = Math.floor(Date.now() / 1000)): Promise<readonly RyntraMarketRecord[]> {
  const creator = creatorAddress();
  const out: RyntraMarketRecord[] = [];
  for (const state of await readMarkets()) {
    if (state.authority !== creator) continue;
    const record = ryntraRecordOf(state, creator);
    if (!record?.ladder) continue;
    if (state.resolved && state.endTs + KEEP_RESOLVED_SECONDS < nowSeconds) continue;
    out.push(record);
  }
  return out.sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt) || a.question.localeCompare(b.question));
}

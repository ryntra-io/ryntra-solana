/**
 * Live funding carry opportunity scanner across all Phoenix crypto and equity markets.
 *
 * Dynamically pairs every active Phoenix perpetual with its verified Solana spot asset:
 * - Crypto majors & native Solana assets: canonical wrapped mints (SOL, cbBTC, WETH, BONK/kBONK)
 *   plus dynamic verified-only match against Ryntra's Jupiter Tokens v2 catalog (`listSpotMarkets`),
 *   enforcing `verified === true`, `lookalikeOf === null`, liquidity floor, and a 10% price sanity check
 *   against the Phoenix mark price so spoofed tickers can never be paired.
 * - Tokenized equities: dynamic match against DFlow Equities (`/equities`) and Ryntra's verified
 *   Stock Universe (`getStockUniverse`), preferring DFlow Equities RFQ when open (24/5) and
 *   falling back cleanly to verified Solana liquidity pools otherwise.
 *
 * Respects Phoenix's public rate limits via shared in-process TTL cache and reuses warm funding reads
 * from `futuresBriefWarm` whenever fresh.
 */

import { FEE_POLICY_V2, FEE_RATES_BPS, JUP_MINT, USDC_MINT, WRAPPED_SOL_MINT, classifyPair } from "../../core/fee-policy.ts";
import { equitiesLaneOf, equitiesListed, equityFeeBps } from "../../core/venues/dflow-equities/lane.server.ts";
import { rfqOpenAt } from "../../core/venues/dflow-equities/hours.ts";
import { assetClassOf, catalogFrom, sessionOf, statsFrom } from "../../futures-brief/classes.ts";
import { loadWarm, MARKETS_PATH, STATS_PATH, warmDeep } from "../../futures-brief/warm.server.ts";
import { builderOf } from "../../phoenix/orders.ts";
import { fundingFrom, marketsFrom, symbolKey, type FuturesMarket } from "../../phoenix/market-data.ts";
import { getJson, readFuturesFunding } from "../../phoenix/read.server.ts";
import { resolveDFlowSpotEndpoint } from "../../solana/dflow.ts";
import { listSpotMarkets } from "../../spot/markets.server.ts";
import type { SpotMarketListRow } from "../../spot/markets.ts";
import { eventStateAt } from "../../stocks/instrument.ts";
import { lifecycleEventFor } from "../../stocks/lifecycle-events.ts";
import { peekStockUniverse, readStockUniverse } from "../../stocks/universe.server.ts";
import { isRetiredMint } from "../../stocks/retired.ts";
import { lookalikeOf } from "../../world/text-safety/lookalike.ts";
import {
  computeFundingEconomics,
  FALLBACK_MAINTENANCE_RATIO,
  FALLBACK_PERP_TAKER_RATE,
  FUNDING_DEFAULTS,
  perpUnderlyingOf,
  type FundingAssetClass,
  type FundingOpportunitiesSnapshot,
  type FundingOpportunity,
  type FundingSpotRoute,
} from "./model.ts";

/* ---------------------------------------------------------------- constants */

const CACHE_TTL_MS = 45_000;
/** Max fresh per-market `/v1/funding/{symbol}/rates` reads when warm cache is cold. */
const MAX_FRESH_FUNDING_READS = 8;
/** Minimum spot liquidity for dynamic crypto token pairing to avoid illiquid traps. */
const MIN_DYNAMIC_SPOT_LIQUIDITY_USD = 100_000;
/** Spot price vs perp mark sanity band (10%) to guard against ticker collisions or broken feeds. */
const MAX_PAIR_PRICE_DEVIATION = 0.10;
/** Conservative one-way book + swap price impact baseline (bps) before live quote refinement. */
const BASELINE_CRYPTO_SPOT_IMPACT_BPS = 4;
const BASELINE_EQUITY_RFQ_IMPACT_BPS = 6;
const BASELINE_EQUITY_POOL_IMPACT_BPS = 15;
const BASELINE_PERP_IMPACT_BPS = 3;

/**
 * Canonical verified Solana mints for cross-chain majors whose on-chain ticker differs
 * from Phoenix's symbol (e.g. Phoenix BTC -> cbBTC, ETH -> Wormhole WETH, kBONK -> BONK).
 * Dynamic discovery handles every other verified Solana asset and all tokenized stocks.
 */
export const CANONICAL_CRYPTO_MINTS: Readonly<Record<string, Readonly<{ mint: string; symbol: string; decimals: number }>>> = {
  SOL: { mint: WRAPPED_SOL_MINT, symbol: "SOL", decimals: 9 },
  BTC: { mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", symbol: "cbBTC", decimals: 8 },
  ETH: { mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", symbol: "WETH", decimals: 8 },
  JUP: { mint: JUP_MINT, symbol: "JUP", decimals: 6 },
  BONK: { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", decimals: 5 },
  RAY: { mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", symbol: "RAY", decimals: 6 },
  ORCA: { mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", symbol: "ORCA", decimals: 6 },
  RENDER: { mint: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof", symbol: "RENDER", decimals: 8 },
  WIF: { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", decimals: 6 },
  JTO: { mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", symbol: "JTO", decimals: 9 },
  PYTH: { mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", symbol: "PYTH", decimals: 6 },
  HNT: { mint: "hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux", symbol: "HNT", decimals: 8 },
};

/* -------------------------------------------------------------------- cache */

type RawMarketContext = Readonly<{
  observedAt: number;
  equitiesEnabled: boolean;
  equitiesRfqOpen: boolean;
  dflowSpotEnabled: boolean;
  builderBps: number;
  stockUniverseReady: boolean;
  entries: readonly BaseOpportunity[];
}>;

type BaseOpportunity = Readonly<{
  symbol: string;
  name: string;
  assetClass: FundingAssetClass;
  spotMint: string;
  spotSymbol: string;
  spotDecimals: number;
  spotUiMultiplier: number;
  spotIcon: string | null;
  spotIssuer: string | null;
  spotPerPerpUnit: number;
  spotRoute: FundingSpotRoute;
  equitiesRfqOpen: boolean | null;
  perpMarkUsd: number;
  perpOracleUsd: number | null;
  spotPriceUsd: number;
  fundingAnnualPct: number | null;
  fundingPeriodPct: number | null;
  fundingIntervalSeconds: number;
  fundingSource: "phoenix.funding" | "phoenix.stats" | "none";
  fundingAt: number | null;
  maxLeverage: number;
  maintenanceRatio: number;
  takerRate: number;
  builderBps: number;
  spotFeeBps: number;
  spotImpactBps: number;
  perpImpactBps: number;
  tickSize: number;
  baseLotsDecimals: number;
  sessionState: FuturesMarket["state"] & string;
  underlyingOpen: boolean | null;
  nextEarningsAt: number | null;
  tradableNow: boolean;
  unavailableReason: string | null;
}>;

let cachedContext: { at: number; value: RawMarketContext } | null = null;
let inflightContext: Promise<RawMarketContext> | null = null;

export function resetFundingOpportunitiesCache(): void {
  cachedContext = null;
  inflightContext = null;
}

/* ----------------------------------------------------------- spot matching */

type ResolvedSpot = Readonly<{
  mint: string;
  symbol: string;
  decimals: number;
  uiMultiplier: number;
  icon: string | null;
  priceUsd: number;
  issuer: string | null;
  route: FundingSpotRoute;
  spotFeeBps: number;
  spotImpactBps: number;
  equitiesRfqOpen: boolean | null;
}>;

function resolveCryptoSpot(
  symbol: string,
  perpMarkUsd: number,
  spotPerPerpUnit: number,
  byMint: ReadonlyMap<string, SpotMarketListRow>,
  bySymbol: ReadonlyMap<string, readonly SpotMarketListRow[]>,
  dflowSpotEnabled: boolean,
  nowMs: number,
): ResolvedSpot | null {
  const { baseTicker } = perpUnderlyingOf(symbol);
  const canonical = CANONICAL_CRYPTO_MINTS[baseTicker];
  let row: SpotMarketListRow | null = null;
  let fallbackDecimals = 6;
  let fallbackSymbol = baseTicker;

  if (canonical) {
    fallbackDecimals = canonical.decimals;
    fallbackSymbol = canonical.symbol;
    row = byMint.get(canonical.mint) ?? null;
  } else {
    const candidates = bySymbol.get(baseTicker) ?? [];
    for (const candidate of candidates) {
      if (!candidate.verified || candidate.suspicious) continue;
      if (isRetiredMint(candidate.mint)) continue;
      if (lookalikeOf(candidate.symbol, candidate.mint) !== null) continue;
      if (candidate.price === null || candidate.price <= 0) continue;
      if ((candidate.liquidityUsd ?? 0) < MIN_DYNAMIC_SPOT_LIQUIDITY_USD) continue;
      const adjusted = candidate.price * spotPerPerpUnit;
      const dev = Math.abs(adjusted - perpMarkUsd) / perpMarkUsd;
      if (dev > MAX_PAIR_PRICE_DEVIATION) continue;
      if (!row || (candidate.liquidityUsd ?? 0) > (row.liquidityUsd ?? 0)) {
        row = candidate;
      }
    }
  }

  if (!row || row.price === null || row.price <= 0) return null;
  const adjusted = row.price * spotPerPerpUnit;
  if (Math.abs(adjusted - perpMarkUsd) / perpMarkUsd > MAX_PAIR_PRICE_DEVIATION) return null;

  const flow = classifyPair({
    inputMint: USDC_MINT,
    outputMint: row.mint,
    input: { mint: USDC_MINT, verified: true, tags: [], firstPoolAt: null },
    output: { mint: row.mint, verified: row.verified, tags: row.issuer ? [row.issuer.tag] : [], firstPoolAt: null },
    nowMs,
  });
  const feeBps = FEE_POLICY_V2[flow].bps;
  const impactBps =
    row.liquidityUsd !== null && row.liquidityUsd >= 5_000_000
      ? BASELINE_CRYPTO_SPOT_IMPACT_BPS
      : row.liquidityUsd !== null && row.liquidityUsd >= 1_000_000
        ? 8
        : 15;

  return {
    mint: row.mint,
    symbol: canonical ? fallbackSymbol : row.symbol,
    decimals: row.decimals ?? fallbackDecimals,
    uiMultiplier: 1,
    icon: row.icon ?? null,
    priceUsd: row.price,
    issuer: null,
    route: dflowSpotEnabled ? "dflow" : "jupiter",
    spotFeeBps: feeBps,
    spotImpactBps: impactBps,
    equitiesRfqOpen: null,
  };
}

type StockIndexRow = Readonly<{
  mint: string;
  priceUsd: number | null;
  decimals: number | null;
  uiMultiplier: number;
  symbol: string;
  issuer: string;
  icon: string | null;
  liquidityUsd: number | null;
}>;

function resolveEquitySpot(
  symbol: string,
  perpMarkUsd: number,
  dflowByTicker: ReadonlyMap<string, readonly Readonly<{ mint: string; ticker: string; provider: string }>[]>,
  stockByMint: ReadonlyMap<string, StockIndexRow>,
  stockByTicker: ReadonlyMap<string, readonly StockIndexRow[]>,
  excludedStockMints: ReadonlySet<string>,
  equitiesRfqOpen: boolean,
  dflowSpotEnabled: boolean,
): ResolvedSpot | null {
  const ticker = symbol.toUpperCase();
  const dflowList = dflowByTicker.get(ticker) ?? [];

  // 1. Prefer mints explicitly listed on DFlow Equities whose live price matches Phoenix mark.
  let bestDflow: ResolvedSpot | null = null;
  let bestDflowLiq = -1;
  for (const eq of dflowList) {
    if (isRetiredMint(eq.mint) || excludedStockMints.has(eq.mint)) continue;
    const stock = stockByMint.get(eq.mint);
    const priceUsd = stock?.priceUsd ?? null;
    if (priceUsd === null || priceUsd <= 0) continue;
    if (Math.abs(priceUsd - perpMarkUsd) / perpMarkUsd > MAX_PAIR_PRICE_DEVIATION) continue;
    const liq = stock?.liquidityUsd ?? 0;
    if (liq > bestDflowLiq) {
      bestDflowLiq = liq;
      bestDflow = {
        mint: eq.mint,
        symbol: stock?.symbol ?? `${ticker}x`,
        decimals: stock?.decimals ?? 8,
        uiMultiplier: stock?.uiMultiplier ?? 1,
        icon: stock?.icon ?? null,
        priceUsd,
        issuer: eq.provider,
        route: equitiesRfqOpen ? "dflow-equities" : dflowSpotEnabled ? "dflow" : "jupiter",
        spotFeeBps: equityFeeBps(eq.provider),
        spotImpactBps: equitiesRfqOpen ? BASELINE_EQUITY_RFQ_IMPACT_BPS : BASELINE_EQUITY_POOL_IMPACT_BPS,
        equitiesRfqOpen,
      };
    }
  }
  if (bestDflow) return bestDflow;

  // 2. Fallback to verified Stock Universe representation when DFlow Equities is not configured or does not list the ticker.
  const universeCandidates = stockByTicker.get(ticker) ?? [];
  let bestPool: ResolvedSpot | null = null;
  let bestPoolLiq = -1;
  for (const stock of universeCandidates) {
    if (isRetiredMint(stock.mint) || excludedStockMints.has(stock.mint)) continue;
    if (stock.priceUsd === null || stock.priceUsd <= 0) continue;
    if (Math.abs(stock.priceUsd - perpMarkUsd) / perpMarkUsd > MAX_PAIR_PRICE_DEVIATION) continue;
    const liq = stock.liquidityUsd ?? 0;
    if (liq < 25_000) continue;
    if (liq > bestPoolLiq) {
      bestPoolLiq = liq;
      bestPool = {
        mint: stock.mint,
        symbol: stock.symbol,
        decimals: stock.decimals ?? 8,
        uiMultiplier: stock.uiMultiplier,
        icon: stock.icon ?? null,
        priceUsd: stock.priceUsd,
        issuer: stock.issuer,
        route: dflowSpotEnabled ? "dflow" : "jupiter",
        spotFeeBps: FEE_RATES_BPS.standard,
        spotImpactBps: BASELINE_EQUITY_POOL_IMPACT_BPS,
        equitiesRfqOpen: false,
      };
    }
  }
  return bestPool;
}

/* ----------------------------------------------------------- context loader */

async function loadRawContext(env: Readonly<Record<string, string | undefined>> = process.env, now: () => number = Date.now): Promise<RawMarketContext> {
  const at = now();
  const eqLane = equitiesLaneOf({ env, now });
  const equitiesRfqOpen = eqLane !== null && rfqOpenAt(at);
  const dflowSpotEnabled = resolveDFlowSpotEndpoint(env) !== null;
  const builderBps = builderOf(env) ? 2 : 0;

  const [configRead, statsRead, spotRead, dflowEquitiesMap] = await Promise.all([
    getJson(MARKETS_PATH),
    getJson(STATS_PATH),
    listSpotMarkets("all", 4000).catch(() => null),
    eqLane ? equitiesListed(eqLane, at).catch(() => null) : Promise.resolve(null),
  ]);
  // Read Stock Universe AFTER listSpotMarkets warms the shared Jupiter list, with a bounded wait so cold scans stay fast.
  let stockUniverse = peekStockUniverse(at);
  if (!stockUniverse) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    stockUniverse = await Promise.race([
      readStockUniverse()
        .then((res) => (res.ok ? res.universe : null))
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 8_000);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  if (!configRead.ok) {
    return {
      observedAt: at,
      equitiesEnabled: eqLane !== null && dflowEquitiesMap !== null && dflowEquitiesMap.size > 0,
      equitiesRfqOpen,
      dflowSpotEnabled,
      builderBps,
      stockUniverseReady: stockUniverse !== null,
      entries: [],
    };
  }

  const statsValue = statsRead.ok ? statsRead.value : null;
  const { markets } = marketsFrom(configRead.value, statsValue, at);
  const catalog = catalogFrom(configRead.value);
  const statsMap = statsFrom(statsValue);

  // Index spot markets for O(1) verified lookup.
  const spotByMint = new Map<string, SpotMarketListRow>();
  const spotBySymbol = new Map<string, SpotMarketListRow[]>();
  if (spotRead?.ok) {
    for (const row of spotRead.rows) {
      spotByMint.set(row.mint, row);
      const sym = row.symbol.toUpperCase();
      const list = spotBySymbol.get(sym);
      if (list) list.push(row);
      else spotBySymbol.set(sym, [row]);
    }
  }

  // Index DFlow Equities and verified Stock Universe.
  const dflowByTicker = new Map<string, Array<{ mint: string; ticker: string; provider: string }>>();
  if (dflowEquitiesMap) {
    for (const eq of dflowEquitiesMap.values()) {
      const t = eq.ticker.toUpperCase();
      const list = dflowByTicker.get(t);
      if (list) list.push(eq);
      else dflowByTicker.set(t, [eq]);
    }
  }

  const stockByMint = new Map<string, StockIndexRow>();
  const stockByTicker = new Map<string, StockIndexRow[]>();
  const excludedStockMints = new Set<string>();
  const pushStock = (ticker: string, entry: StockIndexRow) => {
    stockByMint.set(entry.mint, entry);
    const list = stockByTicker.get(ticker);
    if (list) list.push(entry);
    else stockByTicker.set(ticker, [entry]);
  };
  if (stockUniverse) {
    for (const row of stockUniverse.rows) {
      const rep = row.representation;
      const ev = lifecycleEventFor(rep.mint);
      const retiredOrExpired = isRetiredMint(rep.mint) || (ev !== null && eventStateAt(ev, at) !== "conversion-open");
      if (
        retiredOrExpired ||
        rep.tradingHalted === true ||
        rep.instrument.class === "pre-ipo" ||
        !row.lifecycle.tradable ||
        row.multiplierState === "activation-window" ||
        !row.multiplier ||
        !Number.isFinite(row.multiplier.current) ||
        row.multiplier.current <= 0 ||
        row.tokenPerShareUsd === null ||
        !Number.isFinite(row.tokenPerShareUsd) ||
        row.tokenPerShareUsd <= 0
      ) {
        excludedStockMints.add(rep.mint);
        continue;
      }
      const entry: StockIndexRow = {
        mint: rep.mint,
        priceUsd: row.tokenPerShareUsd,
        decimals: rep.decimals ?? spotByMint.get(rep.mint)?.decimals ?? 8,
        uiMultiplier: row.multiplier.current,
        symbol: rep.symbol,
        issuer: rep.issuer.id,
        icon: row.market.icon ?? null,
        liquidityUsd: row.market.liquidityUsd,
      };
      pushStock(rep.underlying.symbol.toUpperCase(), entry);
    }
  }

  // Pair active non-isolated Phoenix crypto & equity markets with verified Solana spot mints.
  const paired: Array<{ market: FuturesMarket; assetClass: FundingAssetClass; spot: ResolvedSpot; spotPerPerpUnit: number; session: ReturnType<typeof sessionOf> }> = [];
  for (const market of markets) {
    if (market.status !== "active" || market.isolatedOnly) continue;
    if (market.markPrice === null || market.markPrice <= 0) continue;
    if (market.tickSize === null || market.baseLotsDecimals === null) continue;
    const cat = catalog.get(symbolKey(market.symbol));
    const cls = assetClassOf(market, cat);
    if (cls !== "crypto" && cls !== "equity") continue;
    const session = sessionOf(market, cls, cat, at);
    const { spotPerPerpUnit } = perpUnderlyingOf(market.symbol);
    const spot =
      cls === "crypto"
        ? resolveCryptoSpot(market.symbol, market.markPrice, spotPerPerpUnit, spotByMint, spotBySymbol, dflowSpotEnabled, at)
        : resolveEquitySpot(market.symbol, market.markPrice, dflowByTicker, stockByMint, stockByTicker, excludedStockMints, equitiesRfqOpen, dflowSpotEnabled);
    if (!spot) continue;
    paired.push({ market, assetClass: cls, spot, spotPerPerpUnit, session });
  }

  // Load warm Phoenix funding snapshots from Guard store (zero extra Phoenix calls when warm).
  const pairedSymbols = paired.map((p) => p.market.symbol);
  await loadWarm(pairedSymbols, at).catch(() => null);
  const warm = warmDeep(pairedSymbols, at);

  // Identify top candidates lacking fresh settled funding from warm cache and fetch bounded `/v1/funding/{symbol}/rates`.
  const freshFunding = new Map<string, { ratePercent: number; periodSeconds: number; at: number }>();
  const needingFetch = paired
    .filter((p) => {
      const w = warm[p.market.symbol];
      if (w?.funding) {
        const parsed = fundingFrom(w.funding, p.market.symbol, w.fundingAt ?? at);
        if (parsed) {
          freshFunding.set(symbolKey(p.market.symbol), {
            ratePercent: parsed.ratePercent,
            periodSeconds: parsed.periodSeconds ?? p.market.fundingIntervalSeconds ?? 3_600,
            at: parsed.at,
          });
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      const fa = statsMap.get(symbolKey(a.market.symbol))?.fundingNowAnnualPercent ?? -999;
      const fb = statsMap.get(symbolKey(b.market.symbol))?.fundingNowAnnualPercent ?? -999;
      return fb - fa;
    })
    .slice(0, MAX_FRESH_FUNDING_READS);

  await Promise.all(
    needingFetch.map(async (item) => {
      const res = await readFuturesFunding(item.market.symbol, now).catch(() => null);
      if (res?.ok) {
        freshFunding.set(symbolKey(item.market.symbol), {
          ratePercent: res.value.ratePercent,
          periodSeconds: res.value.periodSeconds ?? item.market.fundingIntervalSeconds ?? 3_600,
          at: res.value.at,
        });
      }
    }),
  );

  const entries: BaseOpportunity[] = paired.map(({ market, assetClass, spot, spotPerPerpUnit, session }) => {
    const key = symbolKey(market.symbol);
    const settled = freshFunding.get(key) ?? null;
    const stats = statsMap.get(key) ?? null;
    const intervalSeconds = market.fundingIntervalSeconds ?? settled?.periodSeconds ?? 3_600;
    const periodsPerYear = intervalSeconds > 0 ? (365 * 86_400) / intervalSeconds : 8_760;

    let fundingAnnualPct: number | null = null;
    let fundingPeriodPct: number | null = null;
    let fundingSource: "phoenix.funding" | "phoenix.stats" | "none" = "none";
    let fundingAt: number | null = null;

    if (settled) {
      fundingPeriodPct = settled.ratePercent;
      fundingAnnualPct = settled.ratePercent * periodsPerYear;
      fundingSource = "phoenix.funding";
      fundingAt = settled.at;
    } else if (stats?.fundingNowAnnualPercent !== null && stats?.fundingNowAnnualPercent !== undefined) {
      fundingAnnualPct = stats.fundingNowAnnualPercent;
      fundingPeriodPct = stats.fundingNowAnnualPercent / periodsPerYear;
      fundingSource = "phoenix.stats";
      fundingAt = stats.at ?? at;
    }

    const sessionTradable = session.state === "trading";
    const unavailableReason = !sessionTradable
      ? session.state === "paused"
        ? "MARKET_PAUSED"
        : "MARKET_CLOSED"
      : fundingAnnualPct === null
        ? "FUNDING_UNKNOWN"
        : null;

    return {
      symbol: market.symbol,
      name: market.name ?? market.symbol,
      assetClass,
      spotMint: spot.mint,
      spotSymbol: spot.symbol,
      spotDecimals: spot.decimals,
      spotUiMultiplier: spot.uiMultiplier,
      spotIcon: spot.icon,
      spotIssuer: spot.issuer,
      spotPerPerpUnit,
      spotRoute: spot.route,
      equitiesRfqOpen: spot.equitiesRfqOpen,
      perpMarkUsd: market.markPrice!,
      perpOracleUsd: market.oraclePrice,
      spotPriceUsd: spot.priceUsd,
      fundingAnnualPct,
      fundingPeriodPct,
      fundingIntervalSeconds: intervalSeconds,
      fundingSource,
      fundingAt,
      maxLeverage: market.maxLeverage ?? 5,
      maintenanceRatio: market.maintenanceRatio ?? FALLBACK_MAINTENANCE_RATIO,
      takerRate: market.takerRate ?? FALLBACK_PERP_TAKER_RATE,
      builderBps,
      spotFeeBps: spot.spotFeeBps,
      spotImpactBps: spot.spotImpactBps,
      perpImpactBps: BASELINE_PERP_IMPACT_BPS,
      tickSize: market.tickSize!,
      baseLotsDecimals: market.baseLotsDecimals!,
      sessionState: session.state,
      underlyingOpen: session.underlyingOpen,
      nextEarningsAt: session.nextEarningsAt,
      tradableNow: sessionTradable && fundingAnnualPct !== null,
      unavailableReason,
    };
  });

  return {
    observedAt: at,
    equitiesEnabled: eqLane !== null && dflowEquitiesMap !== null && dflowEquitiesMap.size > 0,
    equitiesRfqOpen,
    dflowSpotEnabled,
    builderBps,
    stockUniverseReady: stockUniverse !== null,
    entries,
  };
}

async function sharedContext(env: Readonly<Record<string, string | undefined>> = process.env, now: () => number = Date.now): Promise<RawMarketContext> {
  const at = now();
  const degraded = cachedContext !== null && (!cachedContext.value.stockUniverseReady || cachedContext.value.entries.length === 0);
  const ttl = degraded ? 10_000 : CACHE_TTL_MS;
  if (cachedContext && at - cachedContext.at < ttl) return cachedContext.value;
  if (!inflightContext) {
    inflightContext = loadRawContext(env, now)
      .then((value) => {
        cachedContext = { at: now(), value };
        inflightContext = null;
        return value;
      })
      .catch((error) => {
        inflightContext = null;
        throw error;
      });
  }
  return inflightContext;
}

/* ----------------------------------------------------------- public exports */

export type ScanFundingInput = Readonly<{
  notionalUsd?: number;
  leverage?: number;
  termDays?: number;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
}>;

/**
 * Evaluates all live Phoenix crypto & equity funding carry pairs for the requested notional,
 * leverage, and term, applying the strict 2x round-trip cost coverage gate.
 */
export async function scanFundingOpportunities(input: ScanFundingInput = {}): Promise<FundingOpportunitiesSnapshot> {
  const notionalUsd = input.notionalUsd && Number.isFinite(input.notionalUsd) && input.notionalUsd >= 1 ? input.notionalUsd : FUNDING_DEFAULTS.notionalUsd;
  const requestedLeverage = input.leverage && Number.isFinite(input.leverage) && input.leverage >= 1 ? input.leverage : FUNDING_DEFAULTS.leverage;
  const termDays = input.termDays && Number.isInteger(input.termDays) && input.termDays >= 1 ? input.termDays : FUNDING_DEFAULTS.termDays;
  const ctx = await sharedContext(input.env ?? process.env, input.now ?? Date.now);

  const opportunities: FundingOpportunity[] = ctx.entries.map((entry) => {
    const leverage = Math.min(requestedLeverage, entry.maxLeverage);
    const economics = computeFundingEconomics({
      notionalUsd,
      leverage,
      termDays,
      fundingAnnualPct: entry.fundingAnnualPct,
      perpMarkUsd: entry.perpMarkUsd,
      spotPriceUsd: entry.spotPriceUsd,
      spotPerPerpUnit: entry.spotPerPerpUnit,
      perpTakerRate: entry.takerRate,
      builderBps: entry.builderBps,
      perpImpactBps: entry.perpImpactBps,
      spotFeeBps: entry.spotFeeBps,
      spotImpactBps: entry.spotImpactBps,
      maintenanceRatio: entry.maintenanceRatio,
    });
    return {
      ...entry,
      basisBps: economics.basisBps,
      economics,
      tradableNow: entry.tradableNow,
    };
  });

  // Sort: worthTaking first (highest coverageRatio), then positive tradable markets by coverage, then the rest by funding APR.
  opportunities.sort((a, b) => {
    const aGood = a.tradableNow && a.economics.worthTaking ? 1 : 0;
    const bGood = b.tradableNow && b.economics.worthTaking ? 1 : 0;
    if (aGood !== bGood) return bGood - aGood;
    if (a.economics.coverageRatio !== b.economics.coverageRatio) return b.economics.coverageRatio - a.economics.coverageRatio;
    return (b.fundingAnnualPct ?? -9_999) - (a.fundingAnnualPct ?? -9_999);
  });

  const tradable = opportunities.filter((o) => o.tradableNow);
  const worthTaking = tradable.filter((o) => o.economics.worthTaking);
  const best = tradable[0] ?? opportunities[0] ?? null;

  return {
    opportunities,
    worthTakingCount: worthTaking.length,
    nothingWorthTaking: worthTaking.length === 0,
    bestCoverageRatio: best ? best.economics.coverageRatio : 0,
    bestSymbol: best ? best.symbol : null,
    equitiesEnabled: ctx.equitiesEnabled,
    termDays,
    notionalUsd,
    leverage: requestedLeverage,
    observedAt: ctx.observedAt,
  };
}

/** Looks up one specific Phoenix symbol from the live funding opportunity scanner. */
export async function findFundingOpportunity(
  symbol: string,
  input: ScanFundingInput = {},
): Promise<FundingOpportunity | null> {
  const snapshot = await scanFundingOpportunities(input);
  const wanted = symbolKey(symbol);
  return snapshot.opportunities.find((o) => symbolKey(o.symbol) === wanted) ?? null;
}

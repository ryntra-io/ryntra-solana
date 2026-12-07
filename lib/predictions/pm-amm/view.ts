/**
 * pm-AMM markets in Ryntra's own prediction view models — the same `PredictionEventSummary` and `PredictionEvent`
 * every provider of the «Predictions» shelf answers, so a pm-AMM market is a card beside the others and opens on the
 * same market page.
 *
 * One pm-AMM market is one event with one binary market: «Yes» and «No», the price of «Yes» from the reserves. The
 * rule and the source a Ryntra market is resolved by come from its record (`catalog.ts`) — only when Ryntra's creator
 * wallet made it (`ryntraRecordOf`); a market another creator made, even at a record's address, has neither, and its
 * «i» says so plainly — its creator decides. `creator` is Ryntra's creator wallet.
 */

import type { PredictionEvent, PredictionEventSummary, PredictionMarket, PredictionMarketStatus, PredictionPoolFacts } from "../model.ts";
import { PM_AMM_VENUE, SWAP_FEE_BPS, USDC_MINT } from "./constants.ts";
import { ryntraRecordOf } from "./catalog.ts";
import { marketPhase, winner, type MarketState } from "./market.ts";
import { yesPrice } from "./math.ts";

export const outcomeId = (market: string, side: "yes" | "no") => `${market}:${side}`;

export function parseOutcomeId(id: string): Readonly<{ market: string; side: "yes" | "no" }> | null {
  const match = /^([1-9A-HJ-NP-Za-km-z]{32,44}):(yes|no)$/.exec(id);
  return match ? { market: match[1], side: match[2] as "yes" | "no" } : null;
}

function status(state: MarketState, nowSeconds: number): PredictionMarketStatus {
  const phase = marketPhase(state, nowSeconds);
  if (phase === "resolved") return "resolved";
  if (phase === "closed") return "closed";
  if (phase === "open") return "open";
  return "unknown";
}

/**
 * Whether a market belongs on the shelf's list of markets: it has liquidity, and it stands alone — an outcome of a
 * group is listed under its group (`pool.server.ts`, `groups`), where it trades like any market and resolves with the
 * group. Any collateral the program takes is listed; a market not in USDC says
 * what it is paid in under its title.
 */
export function listable(state: MarketState, nowSeconds: number): boolean {
  if (state.group) return false;
  const phase = marketPhase(state, nowSeconds);
  return phase === "open" || phase === "closed" || phase === "resolved";
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** What a market's vault holds, as the chain was asked: raw collateral, and its decimals where they were read. */
export type VaultRead = Readonly<{ held: bigint | null; decimals?: number | null }>;

/**
 * The pool's facts a card and a market's page show, each from the chain: when the market opened and who made it (the
 * market's own account), whether that is Ryntra (the creator wallet and the record), what its vault holds now (the
 * vault's token account, when it was read), the program's fee, and the side its creator named.
 */
export function poolFacts(state: MarketState, creator: string | null, vault: VaultRead = { held: null }): PredictionPoolFacts {
  const usdc = state.collateralMint === USDC_MINT;
  return {
    createdAt: iso(state.startTs),
    creator: state.authority,
    ryntra: ryntraRecordOf(state, creator) !== null,
    heldRaw: vault.held === null ? null : vault.held.toString(),
    coin: { mint: state.collateralMint, symbol: usdc ? "USDC" : null, decimals: vault.decimals ?? (usdc ? 6 : null) },
    feeBps: SWAP_FEE_BPS,
    winner: winner(state),
  };
}

export function eventSummary(state: MarketState, nowSeconds: number, creator: string | null, vault: VaultRead = { held: null }): PredictionEventSummary {
  const yes = yesPrice(state, nowSeconds);
  const record = ryntraRecordOf(state, creator);
  return {
    id: state.address,
    title: record?.question ?? state.name,
    subtitle: state.collateralMint === USDC_MINT ? null : `Paid in ${state.collateralMint.slice(0, 4)}…${state.collateralMint.slice(-4)}`,
    image: null,
    status: status(state, nowSeconds),
    venue: PM_AMM_VENUE,
    venues: [PM_AMM_VENUE],
    volume: null,
    endDate: iso(state.endTs),
    categories: [],
    marketCount: 1,
    aggKey: null,
    structureType: "binary",
    arbReturn: null,
    leading: [
      { id: outcomeId(state.address, "yes"), label: "Yes", probability: yes, venueMarketId: state.address },
      { id: outcomeId(state.address, "no"), label: "No", probability: yes === null ? null : 1 - yes, venueMarketId: state.address },
    ],
    pool: poolFacts(state, creator, vault),
  };
}

export function eventOf(state: MarketState, nowSeconds: number, creator: string | null, vault: VaultRead = { held: null }): PredictionEvent {
  const summary = eventSummary(state, nowSeconds, creator, vault);
  const record = ryntraRecordOf(state, creator);
  const won = winner(state);
  const market: PredictionMarket = {
    id: state.address,
    venue: PM_AMM_VENUE,
    question: summary.title,
    status: summary.status,
    outcomes: summary.leading.map((o) => ({
      id: o.id,
      label: o.label,
      probability: o.probability,
      venueMarketId: state.address,
      winner: won === null ? null : (o.label === "Yes") === (won === "yes"),
      matched: [],
    })),
    volume: null,
    endDate: summary.endDate,
    resolutionDate: null,
    description: record?.rule ?? null,
    rules: { primary: record?.rule ?? null, secondary: record ? `Source: ${record.source}` : null },
    tickSize: null,
    minOrderSize: null,
    aggKey: null,
    arbReturn: null,
    matched: [],
    image: null,
  };
  return { ...summary, description: record?.rule ?? null, startDate: iso(state.startTs), markets: [market], settlement: null };
}

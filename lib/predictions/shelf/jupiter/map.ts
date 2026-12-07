/**
 * Jupiter's prediction answers in the shelf's own view models: an event is a `PredictionEventSummary` on the
 * shelf and a `PredictionEvent` on its page, each market «Yes / No» with the price of «Yes» as its probability; a
 * market's four prices stand apart (buying and selling each side); a position is a `ShelfPosition`.
 *
 * Nothing is invented: a figure the answer leaves out is null. Prices and money are micro-USD as Jupiter gives them.
 * Pure.
 */

import type { PredictionEvent, PredictionEventSummary, PredictionMarket, PredictionMarketStatus } from "../../model.ts";
import type { MarketPrices, PositionState, ShelfPosition } from "../types.ts";
import { JUPITER_PROVIDER_ID } from "./constants.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const num = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** A whole number as a decimal string (micro-units), or null. */
const whole = (value: unknown): string | null => {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && /^-?\d+$/.test(value.trim()) ? value.trim() : null;
};
/** Seconds or an ISO time as an ISO time. */
const iso = (value: unknown): string | null => {
  const n = num(value);
  if (n !== null && n > 1e9 && n < 1e11) return new Date(n * 1000).toISOString();
  const text = str(value);
  return text && Number.isFinite(Date.parse(text)) ? new Date(Date.parse(text)).toISOString() : null;
};
const price = (value: unknown): number | null => {
  const n = num(value);
  return n !== null && n >= 0 && n <= 1_000_000 ? n : null;
};

export function pricesOf(market: Json): MarketPrices {
  const p = isObject(market.pricing) ? market.pricing : {};
  return { buyYes: price(p.buyYesPriceUsd), buyNo: price(p.buyNoPriceUsd), sellYes: price(p.sellYesPriceUsd), sellNo: price(p.sellNoPriceUsd) };
}

/** The probability of «Yes», 0–1: the middle of buying and selling «Yes» where both stand, else whichever does. */
export function yesProbability(prices: MarketPrices): number | null {
  const { buyYes, sellYes } = prices;
  const mid = buyYes !== null && sellYes !== null ? (buyYes + sellYes) / 2 : (buyYes ?? sellYes);
  return mid === null ? null : Math.round(mid) / 1_000_000;
}

function statusOf(market: Json): PredictionMarketStatus {
  const status = str(market.status);
  if (str(market.result) === "yes" || str(market.result) === "no") return "resolved";
  return status === "open" ? "open" : status === "closed" || status === "cancelled" ? "closed" : "unknown";
}

function marketOf(raw: Json, eventId: string): PredictionMarket | null {
  const id = str(raw.marketId);
  if (!id) return null;
  const prices = pricesOf(raw);
  const yes = yesProbability(prices);
  const result = str(raw.result);
  const winner = (side: "yes" | "no") => (result === "yes" || result === "no" ? result === side : null);
  return {
    id,
    venue: JUPITER_PROVIDER_ID,
    question: str(raw.title) ?? eventId,
    status: statusOf(raw),
    outcomes: [
      { id: `${id}:yes`, label: "Yes", probability: yes, venueMarketId: id, winner: winner("yes"), matched: [] },
      { id: `${id}:no`, label: "No", probability: yes === null ? null : Math.round((1 - yes) * 1_000_000) / 1_000_000, venueMarketId: id, winner: winner("no"), matched: [] },
    ],
    volume: num(isObject(raw.pricing) ? raw.pricing.volume : null),
    endDate: iso(raw.closeTime),
    resolutionDate: iso(raw.resolveAt),
    description: str(raw.rulesPrimary),
    rules: { primary: str(raw.rulesPrimary), secondary: str(raw.rulesSecondary) },
    tickSize: null,
    minOrderSize: null,
    aggKey: null,
    arbReturn: null,
    matched: [],
    image: str(raw.imageUrl),
  };
}

/** Markets that trade first, then by their price of «Yes», highest first: the market's likeliest outcome leads. */
function lead(markets: readonly PredictionMarket[]): PredictionMarket[] {
  const rank = (m: PredictionMarket) => (m.status === "open" ? 0 : m.status === "resolved" ? 2 : 1);
  return [...markets].sort((a, b) => rank(a) - rank(b) || (b.outcomes[0]?.probability ?? -1) - (a.outcomes[0]?.probability ?? -1));
}

function eventParts(raw: Json): Readonly<{ id: string; title: string; markets: PredictionMarket[]; summary: PredictionEventSummary }> | null {
  const id = str(raw.eventId);
  const meta = isObject(raw.metadata) ? raw.metadata : {};
  if (!id) return null;
  const title = str(meta.title) ?? id;
  const markets = lead((Array.isArray(raw.markets) ? raw.markets : []).filter(isObject).map((m) => marketOf(m, id)).filter((m): m is PredictionMarket => m !== null));
  const first = markets[0] ?? null;
  const open = markets.some((m) => m.status === "open");
  const category = str(raw.category);
  const status: PredictionMarketStatus = open ? "open" : markets.length && markets.every((m) => m.status === "resolved") ? "resolved" : markets.length ? "closed" : "unknown";
  // Jupiter counts money in micro-USD.
  const volume = num(raw.volumeUsd);
  const summary: PredictionEventSummary = {
    id,
    title,
    subtitle: str(meta.subtitle),
    image: str(meta.imageUrl),
    status,
    venue: JUPITER_PROVIDER_ID,
    venues: [JUPITER_PROVIDER_ID],
    volume: volume === null ? null : volume / 1_000_000,
    endDate: iso(meta.closeTime) ?? first?.endDate ?? null,
    categories: category ? [{ id: category, slug: category, name: category }] : [],
    marketCount: markets.length,
    aggKey: null,
    structureType: markets.length > 1 ? "multi" : "binary",
    arbReturn: null,
    leading: first ? first.outcomes.map((o) => ({ id: o.id, label: o.label, probability: o.probability, venueMarketId: o.venueMarketId })) : [],
    leadingQuestion: markets.length > 1 && first ? first.question : null,
    recurrence: null,
    sport: category === "sports" ? str(raw.subcategory) : null,
    gameStartTime: category === "sports" ? iso(raw.beginAt) : null,
  };
  return { id, title, markets, summary };
}

export function eventSummaryOf(raw: unknown): PredictionEventSummary | null {
  return isObject(raw) ? (eventParts(raw)?.summary ?? null) : null;
}

/** The events of a list answer (`{ data: [...] }`), the ones that read; none for a shape that is not a list. */
export function eventsOf(answer: unknown): PredictionEventSummary[] {
  const rows = isObject(answer) && Array.isArray(answer.data) ? answer.data : [];
  return rows.map(eventSummaryOf).filter((e): e is PredictionEventSummary => e !== null);
}

export function eventOf(raw: unknown): Readonly<{ event: PredictionEvent; prices: Record<string, MarketPrices> }> | null {
  if (!isObject(raw)) return null;
  const parts = eventParts(raw);
  if (!parts) return null;
  const prices: Record<string, MarketPrices> = {};
  for (const m of (Array.isArray(raw.markets) ? raw.markets : []).filter(isObject)) {
    const id = str(m.marketId);
    if (id) prices[id] = pricesOf(m);
  }
  const event: PredictionEvent = { ...parts.summary, description: str(raw.closeCondition), startDate: iso(raw.beginAt), markets: parts.markets, settlement: null };
  return { event, prices };
}

function stateOf(raw: Json, meta: Json): PositionState {
  if (raw.claimed === true) return "claimed";
  if (raw.claimable === true) return "claimable";
  const result = str(meta.result);
  if (result === "yes" || result === "no") return (result === "yes") === (raw.isYes === true) ? "claimable" : "lost";
  return str(meta.status) === "open" ? "open" : "closed";
}

export function positionOf(raw: unknown): ShelfPosition | null {
  if (!isObject(raw)) return null;
  const id = str(raw.pubkey);
  const market = str(raw.marketId);
  const contracts = whole(raw.contractsMicro);
  if (!id || !market || contracts === null || typeof raw.isYes !== "boolean") return null;
  const meta = isObject(raw.marketMetadata) ? raw.marketMetadata : {};
  const event = isObject(raw.eventMetadata) ? raw.eventMetadata : {};
  const state = stateOf(raw, meta);
  return {
    provider: JUPITER_PROVIDER_ID,
    id,
    event: str(raw.eventId) ?? str(event.eventId) ?? market,
    market,
    title: str(event.title) ?? str(meta.title) ?? market,
    question: str(meta.title),
    image: str(event.imageUrl),
    side: raw.isYes ? "yes" : "no",
    contractsMicro: contracts,
    costMicroUsd: whole(raw.totalCostUsd),
    valueMicroUsd: state === "open" ? whole(raw.valueUsd) : null,
    pnlMicroUsd: state === "open" ? whole(raw.pnlUsd) : null,
    payoutMicroUsd: state === "claimed" ? whole(raw.claimedUsd) : state === "lost" ? "0" : whole(raw.payoutUsd),
    state,
    endsAt: iso(meta.closeTime) ?? iso(event.closeTime),
  };
}

/** The hash Jupiter's own answer gives the market of one position, by the position's account; null when it names none. */
export function positionMarketHash(answer: unknown, position: string): string | null {
  const rows = isObject(answer) && Array.isArray(answer.data) ? answer.data : [];
  const row = rows.filter(isObject).find((raw) => str(raw.pubkey) === position);
  const hash = row ? str(row.marketIdHash) : null;
  return hash && /^[0-9a-f]{32}$/.test(hash) ? hash : null;
}

/** The positions of an answer (`{ data: [...] }`) that hold contracts or a payout still to take. */
export function positionsOf(answer: unknown): ShelfPosition[] {
  const rows = isObject(answer) && Array.isArray(answer.data) ? answer.data : [];
  return rows.map(positionOf).filter((p): p is ShelfPosition => p !== null && (p.contractsMicro !== "0" || p.state === "claimable"));
}

/** Jupiter's own refusal of a build, in the shelf's few words: what the person can do about it. */
export type BuildRefusal = "region" | "minimum" | "balance" | "closed" | "paused" | "busy" | "other";

export function buildRefusalOf(status: number, body: unknown): BuildRefusal {
  const code = isObject(body) ? (str(body.code) ?? "") : "";
  const message = isObject(body) ? (str(body.message) ?? "").toLowerCase() : "";
  if (status === 429) return "busy";
  if (code === "unsupported_region" || message.includes("region")) return "region";
  if (message.includes("minimum")) return "minimum";
  if (code.toLowerCase().includes("insufficient") || message.includes("insufficient")) return "balance";
  if (message.includes("not open") || message.includes("closed") || message.includes("settled")) return "closed";
  if (message.includes("trading") && (message.includes("disabled") || message.includes("paused"))) return "paused";
  return "other";
}

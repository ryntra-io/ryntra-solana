/**
 * A closed trade of a wallet on Phoenix, measured again on Ryntra's server for its card: the request names the trade by
 * its closing fill, and every figure on the card comes from the wallet's own fills and funding read here — never from
 * the browser. Phoenix's public reads only.
 */

import type { PerpMoment } from "../growth/card-store.ts";
import { getJson, readFuturesFundingHistory, readFuturesOrderHistory, readFuturesTrades } from "../phoenix/read.server.ts";
import { JOURNAL_PAGE_SIZE, JOURNAL_PAGES, readJournal, type PageAnswer, type PageRead } from "./read.ts";
import { tripsFrom } from "./trips.ts";

/** A card's trade key: `PERP:` and the closing fill's id as Phoenix writes it. */
export const PERP_KEY = /^PERP:[0-9A-Za-z_-]{1,120}$/;

/** The server's page read: straight to Phoenix, a thousand rows a page. */
export function serverPages(wallet: string): PageRead {
  const page = { limit: JOURNAL_PAGE_SIZE };
  return (async (kind: "trades" | "funding" | "orders", cursor: string | null): Promise<PageAnswer<unknown>> => {
    const ask = { ...page, cursor };
    const read = kind === "trades" ? await readFuturesTrades(wallet, null, Date.now, ask) : kind === "funding" ? await readFuturesFundingHistory(wallet, null, Date.now, ask) : await readFuturesOrderHistory(wallet, null, Date.now, ask);
    if (!read.ok) return { ok: false, limited: read.code === "RATE_LIMITED" };
    const value = read.value as unknown as { trades?: unknown[]; events?: unknown[]; orders?: unknown[]; next: string | null };
    return { ok: true, rows: value.trades ?? value.events ?? value.orders ?? [], next: value.next };
  }) as PageRead;
}

export type PerpLookup = Readonly<{ ok: true; moment: PerpMoment }> | Readonly<{ ok: false; code: "NOT_FOUND" | "UNAVAILABLE" }>;

/** How many goes of pages the card reads back for its trade: the journal's own, three times over. */
const GOES = 3;

export async function perpMomentOf(wallet: string, key: string, read: PageRead = serverPages(wallet)): Promise<PerpLookup> {
  if (!PERP_KEY.test(key)) return { ok: false, code: "NOT_FOUND" };
  const fillId = key.slice("PERP:".length);
  let outcome = await readJournal(read);
  for (let go = 1; ; go += 1) {
    if (!outcome.ok) return { ok: false, code: "UNAVAILABLE" };
    const history = outcome.history;
    const trips = tripsFrom(history.trades, history.funding, null, history.fundingFrom);
    const trip = trips.closed.find((one) => one.fills[one.fills.length - 1]?.id === fillId);
    /* A trade whose funding is not read back to its open has no final result yet: the read goes on, the card waits. */
    if (trip && trip.fundingPartial && (!history.more || go >= GOES)) return { ok: false, code: "UNAVAILABLE" };
    if (trip && !trip.fundingPartial && trip.closedAt !== null && trip.entryPriceUsd !== null && trip.exitPriceUsd !== null) {
      const market = await marketOf(trip.symbol);
      if (!market) return { ok: false, code: "UNAVAILABLE" };
      return {
        ok: true,
        moment: {
          key,
          symbol: trip.symbol,
          market: market.address,
          name: market.name,
          side: trip.side,
          openedAt: new Date(trip.openedAt).toISOString(),
          closedAt: new Date(trip.closedAt).toISOString(),
          entryNotionalUsd: trip.entryNotionalUsd,
          netUsd: trip.netUsd,
          enteredUnits: trip.entryNotionalUsd / trip.entryPriceUsd,
          entryPrice: trip.entryPriceUsd,
          exitPrice: trip.exitPriceUsd,
        },
      };
    }
    if (!history.more || go >= GOES) return { ok: false, code: "NOT_FOUND" };
    outcome = await readJournal(read, history, JOURNAL_PAGES);
  }
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The market's own account and name on Phoenix, from its public list of markets. */
async function marketOf(symbol: string): Promise<Readonly<{ address: string; name: string | null }> | null> {
  const read = await getJson("/v1/view/exchange/markets");
  if (!read.ok) return null;
  const raw = read.value as unknown;
  const list = Array.isArray(raw) ? raw : typeof raw === "object" && raw !== null ? (Object.values(raw).find(Array.isArray) ?? []) : [];
  for (const item of list as Record<string, unknown>[]) {
    if (typeof item?.symbol !== "string" || item.symbol.toUpperCase() !== symbol.toUpperCase()) continue;
    if (typeof item.marketPubkey !== "string" || !ADDRESS.test(item.marketPubkey)) return null;
    const meta = typeof item.metadata === "object" && item.metadata !== null ? (item.metadata as Record<string, unknown>) : {};
    return { address: item.marketPubkey, name: typeof meta.name === "string" ? meta.name : null };
  }
  return null;
}

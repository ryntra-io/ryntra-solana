import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { contextThin, symbolsOf } from "@/lib/futures-brief/context";
import { readBriefContext } from "@/lib/futures-brief/context.server";
import { publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";

import { failure } from "../../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The reads wait two and a half seconds at most, side by side. */
export const maxDuration = 10;

/**
 * The market around the day's plans, by CoinGecko: for each Phoenix market named in `?symbols=` (up to eight), the same
 * asset's funding and open interest on the other venues, its place among the day's biggest movers, the last day's news
 * that names it and CoinGecko's latest insight on it — each with the time it was read (`lib/futures-brief/context.ts`).
 * Apart from the brief, so a plan never waits for it: what CoinGecko did not give is absent, and the card shows the
 * plan alone. Public and read only; shared at the edge for two minutes — but an answer the reads did not fill in time
 * (no venue, a coin's news missing) is not shared, so the next ask reads again.
 */
export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", rate);
  const symbols = symbolsOf(new URL(request.url).searchParams.get("symbols"));
  if (!symbols) return failure(400, "VALIDATION_ERROR", "symbols is a comma-separated list of market symbols.", rate);
  const context = await readBriefContext(symbols);
  const cache = contextThin(context) ? { "Cache-Control": "no-store" } : publicCacheHeaders(120, 300);
  return Response.json(context, { headers: { ...cache, ...rateLimitHeaders(rate) } });
}

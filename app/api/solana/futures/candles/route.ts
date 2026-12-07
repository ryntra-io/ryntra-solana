import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { SYMBOL, candlesCacheSeconds, isFuturesTimeframe } from "@/lib/phoenix/market-data";
import { readFuturesCandles } from "@/lib/phoenix/read.server";

import { answer, failure } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

/**
 * One Phoenix market's bars: `?symbol=SOL&tf=1h` — the traded price's and the mark price's, for the core chart.
 * Public and read only; at the edge for five seconds on the minute's bars, up to thirty on the day's.
 *
 * `&to=<ms>` — the bars up to that moment instead of up to now (the journal's chart of one past trade); a closed past
 * does not change, so such a read stays at the edge for an hour.
 */
export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", rate);
  const url = new URL(request.url);
  const symbol = url.searchParams.get("symbol") ?? "";
  const timeframe = url.searchParams.get("tf") ?? "1h";
  if (!SYMBOL.test(symbol)) return failure(400, "VALIDATION_ERROR", "A chart is addressed by its market's symbol.", rate);
  if (!isFuturesTimeframe(timeframe)) return failure(400, "VALIDATION_ERROR", "Unknown timeframe.", rate);
  const toText = url.searchParams.get("to");
  const to = toText !== null && /^[0-9]{10,14}$/.test(toText) ? Number(toText) : null;
  if (toText !== null && to === null) return failure(400, "VALIDATION_ERROR", "A chart ends at a moment in milliseconds.", rate);
  const now = Date.now();
  const past = to !== null && to < now - 2 * 60_000;
  const ttl = past ? 3_600 : candlesCacheSeconds(timeframe);
  return answer(await readFuturesCandles(symbol, timeframe, to !== null && to < now ? () => to : Date.now), rate, { ttl, stale: ttl });
}

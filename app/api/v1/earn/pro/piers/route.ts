import { NextResponse } from "next/server";

import type { EarnProPiersResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiHeaders } from "@/lib/api/v1/http";
import { openEarnProRead, earnProClosed } from "@/lib/earn-pro/http.server";
import { isPoolAddress } from "@/lib/earn-pools/bins";
import { earnProPierAnswer, earnProPiersAnswer } from "@/lib/earn-pro/service.server";
import { readStockSeats } from "@/lib/earn-pro/stocks.server";
import { publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * `GET /api/v1/earn/pro/piers` — the piers of Meteora DLMM Pro: its pools of SOL against a
 * coin Earn knows, read from the chain — the program has no Data API — with each one's price, fee now, depth in SOL
 * and reward — and, where `RYNTRA_EARN_PRO_STOCKS` opens them, its pools of SOL against a checked stock of the
 * stocks engine's shelf. Public; kept a minute. Closed wherever `RYNTRA_EARN_PRO` does not open it.
 *
 * `?pool=<address>` — that one pool, read now, in the same shape: the list carries the deepest 200, and a pool
 * past them takes a position from its own page all the same. `piers` is empty where new money may not go in.
 */
export async function GET(request: Request) {
  const door = openEarnProRead(request);
  if (!door.ok) return door.response;
  const pool = new URL(request.url).searchParams.get("pool");
  if (pool !== null && !isPoolAddress(pool)) return apiFailure("VALIDATION_ERROR", "The pool is not an address.", { headers: rateLimitHeaders(door.rate) });
  const answer = await (pool !== null ? earnProPierAnswer(pool, process.env, { stocks: readStockSeats }) : earnProPiersAnswer(process.env, { stocks: readStockSeats })).catch(() => undefined);
  if (answer === undefined) return apiFailure("UNAVAILABLE", "The chain did not answer for the piers. Try again.", { headers: rateLimitHeaders(door.rate) });
  if (answer === null) return earnProClosed(door.rate);
  return NextResponse.json(answer satisfies EarnProPiersResponse, { headers: { ...apiHeaders(), ...publicCacheHeaders(30, 60), ...rateLimitHeaders(door.rate), Vary: "X-Ryntra-API" } });
}

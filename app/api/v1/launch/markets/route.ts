import { after } from "next/server";

import type { LaunchMarketsResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";
import { launchNetwork } from "@/lib/launch/config.server";
import { launchMarketsPage, readLaunchMarkets, readMarketsBehind } from "@/lib/launch/markets.server";
import { launchHealthDeps } from "@/lib/launch/runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `GET /api/v1/launch/markets` (contract 1.36.0) — every market launched on
 * Ryntra on this network, a row each: its state of the cycle, the curve's way
 * to the DEX, the pool's liquidity, the market's budget, depth at −5 %, days
 * since the DEX, holders and the creator; with a trade in the last day first.
 * Public: no wallet. A market not read in time, or read a while ago, is read
 * again behind the answer — the next answer has it.
 *
 * The list has no end of Ryntra's — every market is listed, a page at a time: `?offset=`
 * and `?limit=` (500 a page at most, and by default) cut it, `total` counts it and `next` names the next page;
 * `?creator=<wallet>` is one creator's markets alone. A page is cut from the same list everyone is served.
 *
 * The list is the same for everyone, and every coin page asks it to know whether its coin is a Ryntra launch
 * (its name, its Conviction Pool); the edge keeps it ten seconds and hands its copy out twenty more while it reads the
 * next one behind it — so busy coin pages meet a copy, not a cold read, and a new launch is in the list within seconds.
 */
export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  if (!launchNetwork()) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const deps = launchHealthDeps();
  if (!deps) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const query = new URL(request.url).searchParams;
  const number = (name: string): number | undefined | null => {
    const raw = query.get(name);
    if (raw === null) return undefined;
    return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
  };
  const offset = number("offset");
  const limit = number("limit");
  const creator = query.get("creator");
  if (offset === null || limit === null || limit === 0) return apiFailure("VALIDATION_ERROR", "offset and limit are whole numbers; a page has at least one row.");
  if (creator !== null && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(creator)) return apiFailure("VALIDATION_ERROR", "creator: not an address");
  try {
    const list = launchMarketsPage(await readLaunchMarkets(deps), { offset, limit, creator });
    after(() => readMarketsBehind());
    return apiJson(list satisfies LaunchMarketsResponse, 200, { ...publicCacheHeaders(10, 20), Vary: "X-Ryntra-API" });
  } catch {
    return apiFailure("UNAVAILABLE", "The markets could not be read now; try again.");
  }
}

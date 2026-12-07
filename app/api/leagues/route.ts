/**
 * `GET /api/leagues` — public weekly league standings, division ladder, and weekly fund pool.
 *
 * Query parameters:
 * - `league`: `"traders" | "predictors" | "agents"` (default `"traders"`)
 * - `season`: UTC Monday `YYYY-MM-DD` (default current live week; rejects future/non-Monday dates)
 * - `division`: `"all" | "master" | "gold" | "silver" | "bronze"` (default `"all"`)
 * - `wallet`: optional Solana wallet address to highlight public standing (`me`)
 */

import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { clientIp, FixedWindowLimiter, privateNoStoreHeaders, publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";
import { isDivisionId, isLeagueKind, isSolanaWallet, type LeagueKind } from "@/lib/leagues/model";
import { getLeagueBoard } from "@/lib/leagues/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const readLimiter = new FixedWindowLimiter({ limit: 120, windowMs: 60_000, maxKeys: 5_000 });

export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;

  const rate = readLimiter.consume(clientIp(request.headers));
  if (!rate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many league requests in a minute; try again shortly.", {
      headers: { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() },
    });
  }

  const url = new URL(request.url);
  const rawLeague = url.searchParams.get("league") ?? "traders";
  if (!isLeagueKind(rawLeague)) {
    return apiFailure("VALIDATION_ERROR", "League must be traders, predictors, or agents.", {
      headers: privateNoStoreHeaders(),
    });
  }
  const league: LeagueKind = rawLeague;

  const rawSeason = url.searchParams.get("season")?.trim() || null;
  const rawDivision = url.searchParams.get("division")?.trim() || "all";
  if (rawDivision !== "all" && !isDivisionId(rawDivision)) {
    return apiFailure("VALIDATION_ERROR", "Division must be all, master, gold, silver, or bronze.", {
      headers: privateNoStoreHeaders(),
    });
  }

  const rawWallet = url.searchParams.get("wallet")?.trim() || null;
  if (rawWallet !== null && !isSolanaWallet(rawWallet)) {
    return apiFailure("VALIDATION_ERROR", "Wallet must be a valid Solana address.", {
      headers: privateNoStoreHeaders(),
    });
  }

  const board = await getLeagueBoard({
    league,
    seasonId: rawSeason,
    wallet: rawWallet,
  });

  if (!board) {
    return apiFailure("VALIDATION_ERROR", "Season must be a past or current UTC Monday date (YYYY-MM-DD).", {
      headers: privateNoStoreHeaders(),
    });
  }

  const payload =
    rawDivision === "all"
      ? board
      : {
          ...board,
          entries: board.entries.filter((entry) => entry.division === rawDivision),
        };

  const hasPartial = board.entries.some((entry) => entry.partial);
  const fundUnread = board.fund.configured && board.fund.balanceMicro === null;
  const headers =
    rawWallet !== null || hasPartial || fundUnread
      ? { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() }
      : { ...rateLimitHeaders(rate), ...publicCacheHeaders(30, 120) };

  return apiJson(payload, 200, headers);
}

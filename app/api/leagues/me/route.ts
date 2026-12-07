/**
 * `GET /api/leagues/me` — returns a wallet's standing across all three weekly leagues.
 *
 * Accepts either a public `?wallet=<pubkey>` query parameter or a proven session cookie.
 */

import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { clientIp, FixedWindowLimiter, privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";
import { isSolanaWallet } from "@/lib/leagues/model";
import { getMyLeaguesSummary } from "@/lib/leagues/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const limiter = new FixedWindowLimiter({ limit: 60, windowMs: 60_000, maxKeys: 5_000 });

export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;

  const rate = limiter.consume(clientIp(request.headers));
  if (!rate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many requests in a minute; try again shortly.", {
      headers: { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() },
    });
  }

  const url = new URL(request.url);
  const rawWallet = url.searchParams.get("wallet")?.trim() || null;
  let wallet: string;

  if (rawWallet !== null) {
    if (!isSolanaWallet(rawWallet)) {
      return apiFailure("VALIDATION_ERROR", "Wallet must be a valid Solana address.", {
        headers: privateNoStoreHeaders(),
      });
    }
    wallet = rawWallet;
  } else {
    const proof = await requireWalletProof(request, "read");
    if (!proof.ok) return proof.response;
    wallet = proof.address;
  }

  const seasonId = url.searchParams.get("season")?.trim() || null;
  const summary = await getMyLeaguesSummary(wallet, seasonId);
  if (!summary) {
    return apiFailure("VALIDATION_ERROR", "Season must be a past or current UTC Monday date (YYYY-MM-DD).", {
      headers: privateNoStoreHeaders(),
    });
  }

  return apiJson(summary, 200, { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() });
}

/**
 * `POST /api/leagues/join` — enrolls a proven Solana wallet into one of the three weekly leagues.
 *
 * Requires wallet proof (`requireWalletProof` with `"mutation"`, enforcing signature + origin).
 * Idempotent: joining twice preserves the original `joinedAt` timestamp and current division.
 * Never signs or submits a blockchain transaction; no money moves here.
 */

import { z } from "zod";

import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { clientIp, FixedWindowLimiter, privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";
import { LEAGUE_KINDS } from "@/lib/leagues/model";
import { joinLeague } from "@/lib/leagues/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ipLimiter = new FixedWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 5_000 });
const walletLimiter = new FixedWindowLimiter({ limit: 15, windowMs: 60_000, maxKeys: 5_000 });

const JoinSchema = z
  .object({
    league: z.enum(LEAGUE_KINDS),
  })
  .strict();

export async function POST(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;

  const ipRate = ipLimiter.consume(clientIp(request.headers));
  if (!ipRate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many league joins from this address; try again shortly.", {
      headers: { ...rateLimitHeaders(ipRate), ...privateNoStoreHeaders() },
    });
  }

  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;

  const rate = walletLimiter.consume(proof.address);
  if (!rate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many league joins in a minute; try again shortly.", {
      headers: { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() },
    });
  }

  const body = await readApiBody(request, JoinSchema, 512);
  if (!body.ok) return body.response;

  const result = await joinLeague(body.body.league, proof.address);
  if (!result.ok) {
    return apiFailure("UNAVAILABLE", result.reason, { headers: { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() } });
  }

  return apiJson(
    {
      ok: true,
      alreadyJoined: result.outcome.alreadyJoined,
      member: result.outcome.member,
      seasonId: result.seasonId,
    },
    result.outcome.alreadyJoined ? 200 : 201,
    { ...rateLimitHeaders(rate), ...privateNoStoreHeaders() },
  );
}

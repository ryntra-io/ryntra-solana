import { apiFailure, apiJson } from "@/lib/api/v1/http";
import { earnProFailure, openEarnProDoor } from "@/lib/earn-pro/http.server";
import { readStockSeats } from "@/lib/earn-pro/stocks.server";
import { parseEarnProZapOut, reviewEarnProZapOut } from "@/lib/earn-pro/zap-out.server";
import { rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * `POST /api/city/earn/pro/zap-out` — single-position DLMM Pro Zap Out to SOL:
 * withdraws all unlocked liquidity + collects fees/rewards, then swaps the withdrawn non-SOL coin to SOL
 * under one Wallet Standard multi-tx approval. Never blocked by the new-deposits emergency stop.
 */
export async function POST(request: Request) {
  const door = await openEarnProDoor(request);
  if (!door.ok) return door.response;
  const headers = rateLimitHeaders(door.rate);
  const input = parseEarnProZapOut(door.body);
  if (!input) return apiFailure("VALIDATION_ERROR", "The body is not a Zap Out review request.", { headers });
  if (door.mismatch(input.owner)) return apiFailure("WALLET_MISMATCH", "The session's wallet is not this action's wallet.", { headers });
  const reviewed = await reviewEarnProZapOut(input, { stocks: readStockSeats });
  if (!reviewed.ok) return earnProFailure(reviewed, door.rate);
  const { expiresAt, ...rest } = reviewed.value;
  return apiJson({ ...rest, transactions: [...rest.transactions], expiresAt: new Date(expiresAt).toISOString() }, 200, headers);
}

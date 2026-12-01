import { apiFailure, apiJson } from "@/lib/api/v1/http";
import { earnProFailure, openEarnProDoor } from "@/lib/earn-pro/http.server";
import { parseEarnProReposition, reviewEarnProReposition } from "@/lib/earn-pro/reposition.server";
import { readStockSeats } from "@/lib/earn-pro/stocks.server";
import { rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * `POST /api/city/earn/pro/reposition` — human-signed one-ticket DLMM Pro reposition («Перекласти»):
 * withdraws the old position, rebalances in-pool if out of range or skewed, and opens a new range around
 * the active price under one Wallet Standard multi-tx approval.
 */
export async function POST(request: Request) {
  const door = await openEarnProDoor(request);
  if (!door.ok) return door.response;
  const headers = rateLimitHeaders(door.rate);
  const input = parseEarnProReposition(door.body);
  if (!input) return apiFailure("VALIDATION_ERROR", "The body is not a Reposition review request.", { headers });
  if (door.mismatch(input.owner)) return apiFailure("WALLET_MISMATCH", "The session's wallet is not this action's wallet.", { headers });
  const reviewed = await reviewEarnProReposition(input, { stocks: readStockSeats });
  if (!reviewed.ok) return earnProFailure(reviewed, door.rate);
  const { expiresAt, ...rest } = reviewed.value;
  return apiJson({ ...rest, transactions: [...rest.transactions], expiresAt: new Date(expiresAt).toISOString() }, 200, headers);
}

import { apiFailure, apiJson } from "@/lib/api/v1/http";
import { readEarnProExtraTicket } from "@/lib/earn-pro/extra-ticket";
import { earnProFailure, openEarnProDoor } from "@/lib/earn-pro/http.server";
import { submitEarnProExtra } from "@/lib/earn-pro/reposition.server";
import { rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `POST /api/city/earn/pro/submit` — relays signed transactions for DLMM Pro `reposition` and `zap_out` reviews,
 * verified against `earn-pro.extra.v1` HMAC tickets and sent once each in order.
 */
export async function POST(request: Request) {
  const door = await openEarnProDoor(request);
  if (!door.ok) return door.response;
  const headers = rateLimitHeaders(door.rate);
  if (!door.body || typeof door.body !== "object") {
    return apiFailure("VALIDATION_ERROR", "A relay takes a ticket and the signed transactions.", { headers });
  }
  const { ticket, signed } = door.body as Record<string, unknown>;
  if (typeof ticket !== "string" || !Array.isArray(signed)) {
    return apiFailure("VALIDATION_ERROR", "A relay takes a ticket and the signed transactions.", { headers });
  }
  const read = readEarnProExtraTicket(ticket, process.env);
  if (read.ok && door.mismatch(read.ticket.owner)) {
    return apiFailure("WALLET_MISMATCH", "The session's wallet is not this action's wallet.", { headers });
  }
  const relayed = await submitEarnProExtra({ ticket, signed });
  if (!relayed.ok) return earnProFailure(relayed, door.rate);
  return apiJson(
    {
      action: relayed.value.action,
      nftMint: relayed.value.nftMint,
      newNftMint: relayed.value.newNftMint,
      results: relayed.value.results.map((result) => ({ ...result, reason: result.reason?.slice(0, 240) ?? null })),
      settled: relayed.value.settled,
    },
    200,
    headers,
  );
}

import { BASE58, type ConvictionReadResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { readConviction } from "@/lib/launch/conviction.server";
import { convictionReadDeps } from "@/lib/launch/conviction-runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * `GET /api/v1/launch/{mint}/conviction` (1.111.0; `complete` and `blockHeight` 1.112.0) — the coin's ladders as the chain shows them: the
 * creator's («sells only above $X · locked until D») and «Тримаю й вірю» — how many other holders hold above a price,
 * with how many coins. Public.
 */
export async function GET(request: Request, context: { params: Promise<{ mint: string }> }) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const deps = convictionReadDeps();
  if (!deps) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const { mint } = await context.params;
  if (!BASE58.test(mint)) return apiFailure("VALIDATION_ERROR", "mint: not an address");
  const read = await readConviction(deps, mint).catch(() => undefined);
  if (read === undefined) return apiFailure("UNAVAILABLE", "The chain could not be read now. Try again.");
  if (read === null) return apiFailure("LAUNCH_NOT_FOUND", "No Ryntra launch of this coin here.");
  return apiJson({ ...read, positions: [...read.positions] } satisfies ConvictionReadResponse);
}

import { BASE58, ConvictionRequestSchema, type ConvictionQuoteResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { quoteConviction } from "@/lib/launch/conviction.server";
import { convictionReadDeps } from "@/lib/launch/conviction-runtime.server";
import { consumeSharedLaunchWrite } from "@/lib/launch/runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * `POST /api/v1/launch/{mint}/conviction/quote` — the ladder a wallet's coins would make in the
 * coin's DLMM Pro pool above ×X of the price now, under the lock of so many months: where it sells from, until when, the
 * rent and the fee — built and held to the chain exactly as `build` would, nothing kept and nothing to sign. So it is
 * counted in its own window shared across instances (`convictionQuote`, 300 an hour an address), not the plain reads'.
 */
export async function POST(request: Request, context: { params: Promise<{ mint: string }> }) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const deps = convictionReadDeps();
  if (!deps) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const rate = await consumeSharedLaunchWrite("convictionQuote", request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const { mint } = await context.params;
  if (!BASE58.test(mint)) return apiFailure("VALIDATION_ERROR", "mint: not an address");
  const read = await readApiBody(request, ConvictionRequestSchema);
  if (!read.ok) return read.response;
  const quote = await quoteConviction(deps, mint, read.body).catch(() => null);
  if (!quote) return apiFailure("UNAVAILABLE", "The network could not be read now; nothing was built. Try again.");
  if (!quote.ok) return apiFailure(quote.code, quote.message);
  return apiJson({ ...quote, ranges: [...quote.ranges] } satisfies ConvictionQuoteResponse);
}

import { BASE58, ConvictionSubmitRequestSchema, type ConvictionSubmitResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { submitConviction } from "@/lib/launch/conviction.server";
import { convictionWriteDeps } from "@/lib/launch/conviction-runtime.server";
import { consumeSharedLaunchWrite } from "@/lib/launch/runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `POST /api/v1/launch/{mint}/conviction/submit` — the ladder's transactions signed by the wallet:
 * each the built message (or the same with what a wallet adds on signing). The NFT's fresh key then signs over the exact
 * message, and they go one after the other, each once. One the network has not answered for is said as PENDING.
 */
export async function POST(request: Request, context: { params: Promise<{ mint: string }> }) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const deps = convictionWriteDeps();
  if (!deps) return apiFailure("LAUNCH_PAUSED", "Launching is paused; nothing was sent.");
  const rate = await consumeSharedLaunchWrite("submit", request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const { mint } = await context.params;
  if (!BASE58.test(mint)) return apiFailure("VALIDATION_ERROR", "mint: not an address");
  const read = await readApiBody(request, ConvictionSubmitRequestSchema, 40_000);
  if (!read.ok) return read.response;
  const submitted = await submitConviction(deps, { ...read.body, mint }).catch(() => null);
  if (!submitted) return apiFailure("UNAVAILABLE", "No answer could be read from the network now; if the ladder was sent, the coin shows it.");
  if (!submitted.ok) return apiFailure(submitted.code, submitted.message);
  return apiJson({ ok: true, state: submitted.state, signatures: [...submitted.signatures], ...(submitted.reason ? { reason: submitted.reason } : {}) } satisfies ConvictionSubmitResponse);
}

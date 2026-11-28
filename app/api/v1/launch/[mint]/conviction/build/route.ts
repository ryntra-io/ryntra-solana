import { BASE58, ConvictionRequestSchema, type ConvictionBuildResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { buildConviction } from "@/lib/launch/conviction.server";
import { convictionWriteDeps } from "@/lib/launch/conviction-runtime.server";
import { consumeSharedLaunchWrite } from "@/lib/launch/runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * `POST /api/v1/launch/{mint}/conviction/build` (1.111.0; `position`, `nftMint`, `lastValidBlockHeight` 1.112.0) — the ladder as unsigned transactions the wallet
 * signs at once: the coin's DLMM Pro pool first where it is new, then the position, its deposit and its vesting lock.
 * The ladder's fresh NFT key stays on the server, sealed, until `submit` brings the same messages back signed. Ryntra
 * signs nothing. Closed on mainnet only with `RYNTRA_CONVICTION=closed`.
 */
export async function POST(request: Request, context: { params: Promise<{ mint: string }> }) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const deps = convictionWriteDeps();
  if (!deps) return apiFailure("LAUNCH_PAUSED", "Launching is paused; nothing was built.");
  const rate = await consumeSharedLaunchWrite("build", request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const { mint } = await context.params;
  if (!BASE58.test(mint)) return apiFailure("VALIDATION_ERROR", "mint: not an address");
  const read = await readApiBody(request, ConvictionRequestSchema);
  if (!read.ok) return read.response;
  const built = await buildConviction(deps, mint, read.body).catch(() => null);
  if (!built) return apiFailure("UNAVAILABLE", "The network could not be read now; nothing was built. Try again.");
  if (!built.ok) return apiFailure(built.code, built.message);
  return apiJson({ ...built, ranges: [...built.ranges], unsignedWireBase64: [...built.unsignedWireBase64] } satisfies ConvictionBuildResponse);
}

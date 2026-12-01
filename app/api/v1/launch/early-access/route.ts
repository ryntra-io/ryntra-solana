import { BASE58, type LaunchEarlyAccessListResponse } from "@/lib/api/v1/contract";
import { apiFailure, apiJson, apiMajorRefusal } from "@/lib/api/v1/http";
import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { launchNetwork } from "@/lib/launch/config.server";
import { earlyAccessReadDeps } from "@/lib/launch/early-access-runtime.server";
import { earlyAccessLaunchesOf } from "@/lib/launch/early-access.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/v1/launch/early-access?creator=<wallet>` — a creator's own early-access
 * launches as Ryntra keeps them, newest first: the coin, whether its three steps are on chain, when its people get in
 * and when everyone trades. So the link for their people is found again after the page that made the launch is gone.
 * The records only, no chain read; a launch's live figures are `GET /api/v1/launch/{mint}/early-access`. Public.
 */
export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  if (!launchNetwork()) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const deps = earlyAccessReadDeps();
  if (!deps) return apiFailure("LAUNCH_UNAVAILABLE", "Launch is not served here.");
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return apiFailure("RATE_LIMITED", "Too many requests.", { headers: rateLimitHeaders(rate) });
  const creator = new URL(request.url).searchParams.get("creator");
  if (creator === null || !BASE58.test(creator)) return apiFailure("VALIDATION_ERROR", "creator: not an address");
  const launches = await earlyAccessLaunchesOf(deps.store, deps.network.cluster, creator).catch(() => null);
  if (!launches) return apiFailure("UNAVAILABLE", "The launches could not be read now. Try again.");
  return apiJson({ network: deps.network.chain, launches: [...launches] } satisfies LaunchEarlyAccessListResponse, 200, rateLimitHeaders(rate));
}

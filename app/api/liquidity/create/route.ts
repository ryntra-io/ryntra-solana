import { reviewCreateAction } from "@/lib/liquidity/studio/actions.server";
import { liquidityFailure, liquidityHeaders, openLiquidityDoor } from "@/lib/liquidity/studio/http.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The Review of a new pool: a DAMM v2 pool of any two coins the program takes, a coin launched anywhere
 * included, with the person's first position in it. The venue reads both mints and the pair's pool address, builds the
 * pool, and the bytes are checked to call only the venue and simulated on the chain as it stands; the answer is what
 * Review shows with a ticket that seals those exact bytes. Nothing is signed or sent here — the relay is
 * `/api/liquidity/submit`, as for every pool action — and no fee of Ryntra's is added.
 */
export async function POST(request: Request) {
  const door = await openLiquidityDoor(request);
  if (!door.ok) return door.response;
  const owner = (door.body as { request?: { owner?: unknown } } | null)?.request?.owner;
  if (typeof owner === "string" && door.mismatch(owner)) return liquidityFailure(403, "WALLET_MISMATCH", "The session's wallet is not this action's wallet.", door.rate);
  const reviewed = await reviewCreateAction(door.body);
  if (!reviewed.ok) return liquidityFailure(reviewed.status, reviewed.code, reviewed.reason, door.rate);
  return Response.json(reviewed.value, { headers: liquidityHeaders(door.rate) });
}

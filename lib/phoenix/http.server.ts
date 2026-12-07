/**
 * The collateral routes' shared door, the pools' own (`lib/liquidity/studio/http.server.ts`): the site's origin
 * for a browser or the bearer for the phone (a bearer acts only for its own wallet), a rate limit and a bounded JSON
 * body. Whether the wallet may act at all is the gate's, asked by the action itself; the routes' own decisions are
 * `collateral-routes.ts`.
 *
 * The rate limit by lane (`lanes.ts`): an action takes the actions' window; a Review built ahead takes its
 * own; the person's way out takes none; a status read takes the reads'. The body is read first (bounded) to know which.
 */

import "server-only";

import { consumeAgentControlRequest, consumeSolanaReadRequest, createFairRateLimiter, readAgentControlJson } from "../agent-control/http.ts";
import { readSwapCarrier, walletMismatch } from "../solana/swap-carrier.server.ts";

import { collateralFailure, type CollateralDoor } from "./collateral-routes.ts";
import { AHEAD_WINDOW, countBy, type DoorLane, type LaneOf } from "./lanes.ts";

const COUNTERS = Object.freeze({
  action: (headers: Headers) => consumeAgentControlRequest(headers),
  ahead: createFairRateLimiter(AHEAD_WINDOW),
  read: (headers: Headers) => consumeSolanaReadRequest(headers),
});

export async function openCollateralDoor(request: Request, laneOf?: LaneOf): Promise<CollateralDoor> {
  const body = await readAgentControlJson(request);
  const lane: DoorLane = body.ok && laneOf ? laneOf(body.value, request) : "action";
  const rate = countBy(lane, request.headers, COUNTERS);
  if (!rate.allowed) return { ok: false, response: collateralFailure(429, "RATE_LIMITED", "Too many requests.", rate) };
  const carrier = await readSwapCarrier(request, "Collateral actions must be asked for from this site.");
  if (!carrier.ok) return { ok: false, response: collateralFailure(carrier.status, carrier.code, carrier.message, rate) };
  if (!body.ok) return { ok: false, response: collateralFailure(body.status, body.code, "The request body was not accepted.", rate) };
  return { ok: true, body: body.value, rate, mismatch: (owner) => walletMismatch(carrier, owner) };
}

/** The door for one route: its lanes by `laneOf`. */
export const doorFor =
  (laneOf: LaneOf) =>
  (request: Request): Promise<CollateralDoor> =>
    openCollateralDoor(request, laneOf);

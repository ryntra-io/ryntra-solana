import { NextResponse } from "next/server";

import { collateralFailure, collateralHeaders } from "@/lib/phoenix/collateral-routes";
import { buildDelegate, readDelegate } from "@/lib/phoenix/delegate.server";
import { openCollateralDoor } from "@/lib/phoenix/http.server";
import { delegateLane } from "@/lib/phoenix/lanes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Trades in one tap through the trader's delegate (`lib/phoenix/delegate.ts`): `status` reads whether this
 * device's key is the account's delegate now; `enable`, `stop` and `sweep` build the transaction the wallet (or, for the
 * sweep, the device key) signs, held byte for byte to the plan and sealed. Nothing is signed or sent here; the key's
 * secret never comes here — only its public address.
 */
export async function POST(request: Request) {
  const door = await openCollateralDoor(request, delegateLane);
  if (!door.ok) return door.response;
  const body = door.body as { owner?: unknown; action?: unknown } | null;
  if (typeof body?.owner === "string" && door.mismatch(body.owner)) return collateralFailure(403, "WALLET_MISMATCH", "Only the connected wallet's delegate is handled here.", door.rate);
  const answer = body?.action === "status" ? await readDelegate(door.body) : await buildDelegate(door.body);
  if (!answer.ok) return collateralFailure(answer.status, answer.code, answer.message, door.rate);
  const { ok: _ok, ...value } = answer;
  return NextResponse.json(value, { headers: { ...collateralHeaders(door.rate), "cache-control": "no-store" } });
}

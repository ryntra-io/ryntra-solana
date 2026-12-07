import { NextResponse } from "next/server";

import { collateralFailure, collateralHeaders } from "@/lib/phoenix/collateral-routes";
import { readDelegateTicket } from "@/lib/phoenix/delegate";
import { sendDelegate } from "@/lib/phoenix/delegate.server";
import { openCollateralDoor } from "@/lib/phoenix/http.server";
import { delegateSubmitLane } from "@/lib/phoenix/lanes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The signed delegate's transaction (`../route.ts` built it): held to its seal — the same bytes, the same signer, the
 * signature real — then sent once and waited for. A refusal before the send means nothing moved.
 */
export async function POST(request: Request) {
  const door = await openCollateralDoor(request, delegateSubmitLane(() => process.env));
  if (!door.ok) return door.response;
  const read = readDelegateTicket((door.body as { ticket?: unknown } | null)?.ticket, process.env);
  if (read.ok && door.mismatch(read.ticket.owner)) return collateralFailure(403, "WALLET_MISMATCH", "Only the connected wallet's delegate is handled here.", door.rate);
  const answer = await sendDelegate(door.body);
  if (!answer.ok) return collateralFailure(answer.status, answer.code, answer.message, door.rate);
  return NextResponse.json({ signature: answer.signature, state: answer.state, reason: answer.reason }, { headers: { ...collateralHeaders(door.rate), "cache-control": "no-store" } });
}

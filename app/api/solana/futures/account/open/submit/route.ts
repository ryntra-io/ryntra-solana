import { NextResponse } from "next/server";

import { collateralFailure, collateralHeaders } from "@/lib/phoenix/collateral-routes";
import { openCollateralDoor } from "@/lib/phoenix/http.server";
import { readRegisterTicket } from "@/lib/phoenix/onboard";
import { sendRegister } from "@/lib/phoenix/onboard.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The wallet's signed registration (`../route.ts` built it): held to its seal — the same bytes, the same wallet, the
 * wallet's signature real — then sent through Phoenix, which adds its onboarder's signature, and waited for until it
 * lands. A refusal before the send means nothing moved.
 */
export async function POST(request: Request) {
  const door = await openCollateralDoor(request);
  if (!door.ok) return door.response;
  const read = readRegisterTicket((door.body as { ticket?: unknown } | null)?.ticket, process.env);
  if (read.ok && door.mismatch(read.ticket.owner)) return collateralFailure(403, "WALLET_MISMATCH", "Only the connected wallet's account opens here.", door.rate);
  const answer = await sendRegister(door.body);
  if (!answer.ok) return collateralFailure(answer.status, answer.code, answer.message, door.rate);
  return NextResponse.json({ opened: answer.opened, signature: answer.signature }, { headers: { ...collateralHeaders(door.rate), "cache-control": "no-store" } });
}

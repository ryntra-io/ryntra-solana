import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";

import { collateralFailure, collateralHeaders } from "@/lib/phoenix/collateral-routes";
import { openCollateralDoor } from "@/lib/phoenix/http.server";
import { buildRegister, registerTerms } from "@/lib/phoenix/onboard.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Whether a Phoenix account opens from the ticket here, what the wallet pays once for it and keeps beside it (lamports). No address, no key. */
export async function GET() {
  return NextResponse.json(await registerTerms(), { headers: { "cache-control": "no-store" } });
}

/**
 * The registration of the connected wallet's Phoenix account, for the wallet to sign (`lib/phoenix/onboard.ts`): the
 * wallet pays the account's rent, Phoenix signs as the onboarder when the signed bytes come back to `./submit`. Nothing
 * is signed or sent here; a wallet with an account already is answered at once.
 */
export async function POST(request: Request) {
  const door = await openCollateralDoor(request);
  if (!door.ok) return door.response;
  const owner = (door.body as { owner?: unknown } | null)?.owner;
  let valid = false;
  if (typeof owner === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) {
    try {
      // A wallet signs with a key on the curve: an address off it (a program's) has no one to sign for it.
      valid = PublicKey.isOnCurve(new PublicKey(owner).toBytes());
    } catch {
      valid = false;
    }
  }
  if (!valid || typeof owner !== "string") return collateralFailure(400, "BAD_REQUEST", "A wallet address is needed.", door.rate);
  if (door.mismatch(owner)) return collateralFailure(403, "WALLET_MISMATCH", "Only the connected wallet's account opens here.", door.rate);
  const answer = await buildRegister(owner);
  if (!answer.ok) return collateralFailure(answer.status, answer.code, answer.message, door.rate);
  const body = answer.there
    ? { there: true }
    : { there: false, transaction: answer.transaction, ticket: answer.ticket, costLamports: answer.costLamports, signableMs: answer.signableMs, expiresAt: answer.expiresAt };
  return NextResponse.json(body, { headers: { ...collateralHeaders(door.rate), "cache-control": "no-store" } });
}

import { NextRequest, NextResponse } from "next/server";

import { privateNoStoreHeaders } from "@/lib/http-control";
import { convictionAutoGate } from "@/lib/conviction-auto/gate";
import { proCollectMinute } from "@/lib/pro-limits/service.server";
import { decideBearerAuth } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The agent collects what filled of the ladders people let it collect: each build opens nothing, is judged
 * byte by byte, and only then signed by the agent's key; the program pays what is collected into the holder's own
 * accounts. It runs only where `RYNTRA_PRO_LIMITS` names an open network and the agent's key is there; anywhere else
 * it sits still and says why. Called with `CRON_SECRET`; it has no schedule of its own until ladders open (D-M4).
 *
 * The grids that run by themselves have their own pass every minute (`/api/cron/grid-auto`); this
 * one no longer runs them.
 *
 * Where the Conviction Pool is open (`RYNTRA_CONVICTION`, `lib/conviction-auto/gate.ts`), the same pass also watches the
 * ladders people asked their agent to put in: once a coin leaves its curve for its pool, the agent makes the pool where
 * it is not there, opens the ladder from the person's smart-account vault and locks it. Closed — nothing of it loads.
 */
export async function GET(req: NextRequest) {
  const authorized = decideBearerAuth({ authorization: req.headers.get("authorization"), legacyKeyPresent: req.nextUrl.searchParams.has("key") }, process.env.CRON_SECRET);
  if (authorized !== "authorized") return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  const ladders = convictionAutoGate(process.env).open
    ? await import("@/lib/conviction-auto/service.server").then((module) => module.convictionAutoMinute(process.env)).catch(() => ({ ran: false, reason: "failed" }) as const)
    : null;
  const withLadders = <T extends Record<string, unknown>>(body: T) => (ladders ? { ...body, ladders } : body);
  try {
    const answer = await proCollectMinute();
    if (!answer.ok) return NextResponse.json(withLadders({ ok: true, ran: false, why: answer.code }), { headers: privateNoStoreHeaders() });
    return NextResponse.json(withLadders({ ok: true, ran: true, lines: answer.value.map((line) => ({ order: line.order, did: line.did, why: line.why })) }), { headers: privateNoStoreHeaders() });
  } catch {
    return NextResponse.json(withLadders({ ok: false, error: "LADDERS_UNAVAILABLE" }), { status: 503, headers: privateNoStoreHeaders() });
  }
}

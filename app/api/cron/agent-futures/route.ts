import { NextRequest, NextResponse } from "next/server";

import { privateNoStoreHeaders } from "@/lib/http-control";
import { futuresCron } from "@/lib/futures-agent/door.server";
import { decideBearerAuth } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The futures agent's minute (vercel.json): one move for each agent at work — open, carry, close by her stop, bring the
 * money home, hand the key back — each under its own lease. Where the gate is closed, or the key or a durable store is
 * not there, it sits still and says why. Called by Vercel's cron with `CRON_SECRET`; anything else is refused.
 */
export async function GET(req: NextRequest) {
  const authorized = decideBearerAuth({ authorization: req.headers.get("authorization"), legacyKeyPresent: req.nextUrl.searchParams.has("key") }, process.env.CRON_SECRET);
  if (authorized !== "authorized") return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  try {
    const answer = await futuresCron(process.env);
    return NextResponse.json({ ...answer, lines: answer.lines.length }, { headers: privateNoStoreHeaders() });
  } catch {
    return NextResponse.json({ ok: false, error: "AGENT_UNAVAILABLE" }, { status: 503, headers: privateNoStoreHeaders() });
  }
}

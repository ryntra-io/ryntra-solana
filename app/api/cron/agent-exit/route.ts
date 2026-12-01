import { NextRequest, NextResponse } from "next/server";

import { privateNoStoreHeaders } from "@/lib/http-control";
import { agentExitMinute } from "@/lib/mandate/agent-service.server";
import { decideBearerAuth } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The agent's exit every minute (vercel.json): one pass over the agents that hold a coin for her, only her rules
 * — her stop among them, a frozen agent's too — the very exit the five minutes' pass runs (`/api/cron/agent-mandate`),
 * each agent under its own lease so the two passes never work it at once. Where the mandate's switch is closed, or the key
 * or the store is not there, it sits still and says why. Called by Vercel's cron with `CRON_SECRET`; anything else is
 * refused.
 */
export async function GET(req: NextRequest) {
  const authorized = decideBearerAuth({ authorization: req.headers.get("authorization"), legacyKeyPresent: req.nextUrl.searchParams.has("key") }, process.env.CRON_SECRET);
  if (authorized !== "authorized") return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  try {
    const answer = await agentExitMinute(process.env);
    return NextResponse.json({ ok: true, ...answer }, { headers: privateNoStoreHeaders() });
  } catch {
    return NextResponse.json({ ok: false, error: "AGENT_UNAVAILABLE" }, { status: 503, headers: privateNoStoreHeaders() });
  }
}

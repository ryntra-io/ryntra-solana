import { NextRequest, NextResponse } from "next/server";

import { privateNoStoreHeaders } from "@/lib/http-control";
import { reportError } from "@/lib/monitor";
import { scoutMoneyMinute } from "@/lib/scout/money-minute.server";
import { decideBearerAuth, LEGACY_KEY_ERROR } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The Scout with money at work (vercel.json, every minute — a budget makes at most one order a minute): one pass of her
 * budgets on mainnet (`lib/scout/money-minute.server.ts`). Closed, it reads nothing, sends nothing and says why. Called by
 * Vercel's cron with `CRON_SECRET`; anything else is refused.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth({ authorization: req.headers.get("authorization"), legacyKeyPresent: req.nextUrl.searchParams.has("key") }, process.env.CRON_SECRET);
  if (decision === "legacy-rejected") return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401, headers: privateNoStoreHeaders() });
  if (decision !== "authorized") return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  try {
    const answer = await scoutMoneyMinute(process.env);
    return NextResponse.json({ ok: true, ...answer }, { headers: privateNoStoreHeaders() });
  } catch (error) {
    /* A pass that failed whole is taken again a minute on: each order is written down before it is sent. */
    void reportError("cron:scout-money", error, {});
    return NextResponse.json({ ok: false, error: "SCOUT_MONEY_UNAVAILABLE" }, { status: 503, headers: privateNoStoreHeaders() });
  }
}

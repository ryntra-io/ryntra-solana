import { NextRequest, NextResponse } from "next/server";

import { privateNoStoreHeaders } from "@/lib/http-control";
import { gridAutoGate } from "@/lib/grid-auto/gate";
import { reportError } from "@/lib/monitor";
import { decideBearerAuth, LEGACY_KEY_ERROR } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The grids that run by themselves (`lib/grid-auto/`), every minute (vercel.json): each collects what filled and
 * places it again from the person's smart-account vault, inside the policies she signed, and her stop is seen within a
 * minute. Before, the grids rode the ladders' pass every ten minutes (`/api/cron/agent-ladders`). Closed
 * (`RYNTRA_GRID_AUTO=closed`), nothing of it loads and the answer says so. Called with `CRON_SECRET`; anything else is refused.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth({ authorization: req.headers.get("authorization"), legacyKeyPresent: req.nextUrl.searchParams.has("key") }, process.env.CRON_SECRET);
  if (decision === "legacy-rejected") return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401, headers: privateNoStoreHeaders() });
  if (decision !== "authorized") return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  if (!gridAutoGate(process.env).open) return NextResponse.json({ ok: true, ran: false, reason: "closed" }, { headers: privateNoStoreHeaders() });
  try {
    const grids = await import("@/lib/grid-auto/service.server").then((module) => module.gridAutoMinute(process.env));
    return NextResponse.json({ ok: true, ...grids }, { headers: privateNoStoreHeaders() });
  } catch (error) {
    /* A pass that failed whole is taken again a minute on: each order is written down before it is sent. */
    void reportError("cron:grid-auto", error, {});
    return NextResponse.json({ ok: false, error: "GRIDS_UNAVAILABLE" }, { status: 503, headers: privateNoStoreHeaders() });
  }
}

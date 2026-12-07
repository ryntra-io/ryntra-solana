import { NextRequest, NextResponse } from "next/server";

import { getGuardRuntime } from "@/lib/guard/runtime";
import { watchPhoenixSnapshotNow } from "@/lib/monitoring/phoenix-snapshot.server";
import { tickMonitoring } from "@/lib/monitoring/service.server";
import { decideBearerAuth, LEGACY_KEY_ERROR } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Evaluate every monitor, write inbox rows, deliver the outbox. Never executes a trade. Beside it, on its own: the watch
 * over Phoenix's exchange snapshot, so a failed monitor pass never hides a format change that stops futures orders.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth(
    { authorization: req.headers.get("authorization"), legacyKeyPresent: new URL(req.url).searchParams.has("key") },
    process.env.CRON_SECRET,
  );
  if (decision === "legacy-rejected") {
    return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401 });
  }
  if (decision !== "authorized") return NextResponse.json({ ok: false }, { status: 401 });
  const store = getGuardRuntime().store;
  const now = Date.now();
  const snapshot = watchPhoenixSnapshotNow(store, now).catch((error) => console.warn("[phoenix-snapshot] check skipped", error));
  try {
    await tickMonitoring(store, now, "en");
  } finally {
    await snapshot;
  }
  return NextResponse.json({ ok: true });
}

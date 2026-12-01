import { NextRequest, NextResponse } from "next/server";

import { earnProGate } from "@/lib/earn-pro/gate";
import { purgeEntriesDue } from "@/lib/earn/entries-node.server";
import { decideBearerAuth, LEGACY_KEY_ERROR } from "@/lib/security";
import { proPoolsIndexerOpen, runProPoolsStep } from "@/lib/pro-pools/store.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

/**
 * The indexer of the Meteora DLMM Pro pools' tape, every minute (`lib/pro-pools/indexer.server.ts`): what landed in
 * the listed pools since the last step is read from the node, kept in the database, and each pool's day counted again
 * from it — the rows `/api/pro/pools/days` and a pool's own page answer from. One step at a time for the whole
 * deployment (a lease in the database): a pass that finds another running, or the database away, does nothing.
 * Once an hour the same pass also lets go of the positions' entries nobody asked about for a month — wherever those are served, DLMM Pro open or not.
 * Internal — the cron's bearer only. Shut wherever DLMM Pro is. Reads only: signs, sends and trades nothing.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth(
    { authorization: req.headers.get("authorization"), legacyKeyPresent: new URL(req.url).searchParams.has("key") },
    process.env.CRON_SECRET,
  );
  if (decision === "legacy-rejected") return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401 });
  if (decision !== "authorized") return NextResponse.json({ ok: false }, { status: 401 });
  /* The pass's own minute, taken as it starts: a long step does not move the broom out of its hour's turn. */
  const passAt = Date.now();
  const gate = earnProGate(process.env);
  if (!gate.open) return NextResponse.json({ ok: true, skipped: "closed", ...(await sweepEntries(passAt)) });
  if (!proPoolsIndexerOpen(process.env)) return NextResponse.json({ ok: true, skipped: "indexer_paused", ...(await sweepEntries(passAt)) });
  /*
   * The step never throws: what went wrong is in its report, and the next pass goes on from what was written. The broom
   * runs beside it, not after: a long step never leaves it short of the pass's time.
   */
  const [report, swept] = await Promise.all([runProPoolsStep(gate.network), sweepEntries(passAt)]);
  return NextResponse.json({ ok: true, ...report, ...swept });
}

/** The entries' broom, this pass's turn or not; it never throws: a database away is `null`, and the next hour tries again. */
async function sweepEntries(passAt: number): Promise<{ entriesPurged?: number | null }> {
  const purged = await purgeEntriesDue(passAt).catch(() => null);
  return purged === undefined ? {} : { entriesPurged: purged };
}

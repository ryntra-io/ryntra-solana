import { NextRequest, NextResponse } from "next/server";

import { reportError } from "@/lib/monitor";
import { warmMarket, warmOrigin, warmReads } from "@/lib/warm/market.server";
import { decideBearerAuth, LEGACY_KEY_ERROR } from "@/lib/security";
import { runServerBeacons } from "@/lib/world/beacons/server";
import { beaconsMode } from "@/lib/world/beacons/switch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The city's beacons, every two minutes: one market read of the city for all, every account's beacons
 * checked by the engine, and a Telegram message for each one that lit where the person connected a chat. Internal —
 * the cron's bearer only. Signs, sends money and trades nothing.
 *
 * The same pass warms the reads the first screens wait for (`warmMarket`: Home's Pulse, the main coins'
 * candles and trades, the pools, the stocks) — beside the beacons, open or shut, and never failing the pass.
 * And the swap's — the main coins' risk facts and one quote of the deployment's own, so its function is warm.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth(
    { authorization: req.headers.get("authorization"), legacyKeyPresent: new URL(req.url).searchParams.has("key") },
    process.env.CRON_SECRET,
  );
  if (decision === "legacy-rejected") return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401 });
  if (decision !== "authorized") return NextResponse.json({ ok: false }, { status: 401 });
  /* The warm quote is asked of this deployment's own address. */
  const warm = warmMarket(warmReads(warmOrigin(req.url))).catch(() => null);
  const warmed = async <T extends object>(body: T) => ({ ...body, warm: await warm });
  /* Closed until the owner applies the migration and opens the account's beacons: nothing is read, nobody is told. */
  if (beaconsMode(process.env.NEXT_PUBLIC_RYNTRA_CITY_BEACONS) !== "open") return NextResponse.json(await warmed({ ok: true, closed: true }));
  try {
    const run = await runServerBeacons();
    return NextResponse.json(await warmed({ ok: true, ...run }));
  } catch (error) {
    /* Until the beacons' migration is applied the store does not answer: the pass waits for the next one. */
    void reportError("cron:city-beacons", error, {});
    return NextResponse.json(await warmed({ ok: false }), { status: 500 });
  }
}

import { NextRequest, NextResponse } from 'next/server';

import { probeOfac } from '@/lib/privacy/gate/ofac';
import { logOfac } from '@/lib/privacy/gate/sources.server';
import { decideBearerAuth, LEGACY_KEY_ERROR } from '@/lib/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The private gate's SDN list, checked once a day: one read of OFAC's file from this server, as the gate
 * makes it, and one line in the log — the list's date, its record count, how many Solana addresses it holds, how
 * long the read took and whether it fits the gate's deadline. Counts only: no address is logged or answered.
 * Internal — the cron's bearer only. Reads public data; signs, sends and keeps nothing.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth(
    { authorization: req.headers.get('authorization'), legacyKeyPresent: new URL(req.url).searchParams.has('key') },
    process.env.CRON_SECRET,
  );
  if (decision === 'legacy-rejected') return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401 });
  if (decision !== 'authorized') return NextResponse.json({ ok: false }, { status: 401 });
  const probe = await probeOfac();
  logOfac(probe);
  // A probe that read no list answers 503, so the cron's own record shows it failed.
  return NextResponse.json(probe, { status: probe.ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}

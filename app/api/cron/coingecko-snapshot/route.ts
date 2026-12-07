import { NextRequest, NextResponse } from 'next/server';

import { collectSnapshot } from '@/lib/coingecko/snapshot.server';
import { privateNoStoreHeaders } from '@/lib/http-control';
import { reportError } from '@/lib/monitor';
import { decideBearerAuth, LEGACY_KEY_ERROR } from '@/lib/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Funding and open interest by venue, every hour: Phoenix's perpetuals and the same assets,
 * Binance, Bybit, OKX, Drift and Pacifica, from CoinGecko, cut to the hour's compact table and put in its place of
 * the week's ring in the Guard store (`lib/coingecko/snapshot.ts`: 168 hours, at most 64 KB each, no table of its
 * own). Internal — the cron's bearer only. Reads only; signs, sends and trades nothing.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth({ authorization: req.headers.get('authorization'), legacyKeyPresent: req.nextUrl.searchParams.has('key') }, process.env.CRON_SECRET);
  if (decision === 'legacy-rejected') return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401, headers: privateNoStoreHeaders() });
  if (decision !== 'authorized') return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  try {
    const answer = await collectSnapshot();
    return NextResponse.json({ ok: true, ...answer }, { headers: privateNoStoreHeaders() });
  } catch (error) {
    void reportError('cron:coingecko-snapshot', error, {});
    return NextResponse.json({ ok: false }, { status: 500, headers: privateNoStoreHeaders() });
  }
}

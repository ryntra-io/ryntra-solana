import { NextRequest, NextResponse } from 'next/server';

import { warmFuturesBrief } from '@/lib/futures-brief/warm.server';
import { privateNoStoreHeaders } from '@/lib/http-control';
import { pariSentinelStep } from '@/lib/predictions/sentinel/cron.server';
import { reportError } from '@/lib/monitor';
import { decideBearerAuth, LEGACY_KEY_ERROR } from '@/lib/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Above the longest a step can take: 36 s in which its reads may start and Phoenix's 8 s deadline on the last. */
export const maxDuration = 60;
/** The pari sentinel's round inside this step, ms: its reads and steps stop before it; the step answers by 53 s. */
const PARI_DEADLINE_MS = 50_000;

/**
 * The futures brief's deep reads of Phoenix, kept warm every minute: one step reads the markets due — the unread
 * first, then the stalest — one read after another under Phoenix's limit, and puts each market's candles, book and
 * funding rates in the Guard store, where every instance answers a brief from (`lib/futures-brief/warm.server.ts`).
 * Two runs at once do not add up: the second finds the turn taken and reads nothing. A 429 ends the step and the next
 * waits out Phoenix's `Retry-After`. Internal — the cron's bearer only. Reads only; signs, sends and trades nothing.
 *
 * Beside it, with its own deadline, the pari sentinel's round (`lib/predictions/sentinel/**`): the agent's
 * call, launches, results and the return of launch rents — signed only by a pari key under its own bounds, and only
 * where the key is set up; a failing round never fails the warm-up.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth({ authorization: req.headers.get('authorization'), legacyKeyPresent: req.nextUrl.searchParams.has('key') }, process.env.CRON_SECRET);
  if (decision === 'legacy-rejected') return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401, headers: privateNoStoreHeaders() });
  if (decision !== 'authorized') return NextResponse.json({ ok: false }, { status: 401, headers: privateNoStoreHeaders() });
  try {
    const started = Date.now();
    const deadline = started + PARI_DEADLINE_MS;
    /* The sentinel keeps to its deadline; the cron never waits for it past its own — the round's turn ends by itself. */
    let late: ReturnType<typeof setTimeout> | undefined;
    const pari = Promise.race([
      pariSentinelStep(deadline).catch((error: unknown) => {
        void reportError('cron:pari-sentinel', error, {});
        return { ran: false, reason: 'error' };
      }),
      new Promise<{ ran: false; reason: string }>((resolve) => {
        late = setTimeout(() => resolve({ ran: false, reason: 'over its time' }), PARI_DEADLINE_MS + 3_000);
      }),
    ]).finally(() => clearTimeout(late));
    const [step, pariAnswer] = await Promise.all([warmFuturesBrief(), pari]);
    return NextResponse.json({ ok: true, ...step, pari: pariAnswer }, { headers: privateNoStoreHeaders() });
  } catch (error) {
    void reportError('cron:futures-brief', error, {});
    return NextResponse.json({ ok: false }, { status: 500, headers: privateNoStoreHeaders() });
  }
}

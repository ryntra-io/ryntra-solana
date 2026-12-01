import { answerCareDoor } from '@/lib/care/door.server';
import { careActions, careGate } from '@/lib/care/service.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * «Your agent looks after it»: one door for the window. Every change is the proven wallet's own — `review`
 * builds the care's transactions, `submit` relays the ones the wallet signed, `stop` builds everything back, `relay`
 * sends that signed: each needs the wallet's own proof and is asked for the proven address. `status` reads the cares of
 * the wallet the body names — public data, what the chain already shows — and asks for no proof: the window reads it
 * before any proof is in the browser (`lib/care/door.server.ts`). The switch closed answers 404.
 */
export async function POST(request: Request) {
  if (!careGate(process.env).open) return Response.json({ error: { code: 'CARE_CLOSED', message: 'Closed here.' } }, { status: 404, headers: { 'cache-control': 'no-store' } });
  return answerCareDoor(request, careActions(), { closed: 'CARE_CLOSED' });
}

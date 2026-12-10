import { consumeSolanaReadRequest } from '@/lib/agent-control/http';
import { earnOpen } from '@/city/lib/earn/flag';
import { admitPierAdd, pierStopped } from '@/city/lib/earn/pier-gate';
import { isPoolAddress } from '@/lib/liquidity/catalog/model';
import { readPoolRecord } from '@/lib/liquidity/catalog/service.server';
import { liquidityActionStates } from '@/lib/liquidity/studio/gate';
import { kindOfVenue, twoCoinPoolOf, venueOfKind } from '@/lib/liquidity/studio/two-coin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/**
 * Any DLMM or DAMM v2 pool, read for an add of its own two coins (`/api/city/earn/piers/review`): each coin's
 * ticker and decimals, the pool's price, whether its price stands far from the market's, and whether this wallet may put
 * new money in now (the Harbor, its stop and the engine's gate — all open until `closed`). Read-only.
 */
export async function GET(request: Request) {
  const headers = { 'cache-control': 'private, no-store' };
  if (!earnOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_EARN)) return Response.json({ error: { code: 'EARN_CLOSED', message: 'Earn is closed here.' } }, { status: 404, headers });
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return Response.json({ error: { code: 'RATE_LIMITED', message: 'Too many requests.' } }, { status: 429, headers });
  const url = new URL(request.url);
  const pool = url.searchParams.get('pool');
  const owner = url.searchParams.get('owner');
  const kind = kindOfVenue(url.searchParams.get('venue'));
  if (!isPoolAddress(pool) || kind === null) return Response.json({ error: { code: 'BAD_REQUEST', message: 'A pool address and its venue are needed.' } }, { status: 400, headers });
  if (owner !== null && !isPoolAddress(owner)) return Response.json({ error: { code: 'BAD_REQUEST', message: 'The wallet is not an address.' } }, { status: 400, headers });
  const record = await readPoolRecord(kind, pool, { meteora: { timeoutMs: 4_000 } });
  if (!record.ok) return Response.json({ error: { code: 'UNAVAILABLE', message: 'The pool could not be read right now.' } }, { status: 503, headers });
  const admitted = admitPierAdd(owner, venueOfKind(kind), process.env);
  const engine = liquidityActionStates(owner, process.env);
  const read = twoCoinPoolOf(record.pool, { add: admitted.ok && engine.add.status === 'on', stopped: pierStopped(process.env) });
  if (!read) return Response.json({ error: { code: 'POOL_NOT_FOUND', message: 'This pool takes no add of two coins here.' } }, { status: 404, headers });
  return Response.json(read, { headers });
}

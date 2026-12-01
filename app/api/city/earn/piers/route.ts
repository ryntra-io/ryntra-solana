import { earnOpen } from '@/city/lib/earn/flag';
import { LSTS, SOL_MINT } from '@/city/lib/earn/lst';
import { cityPierOf, pierOf } from '@/city/lib/earn/pier';
import { harborPools, poolOfRecord } from '@/city/lib/districts/harbor/pools';
import { pairHold } from '@/lib/earn-dlmm/stocks';
import { readPair } from '@/lib/earn-dlmm/stocks.server';
import { isPoolAddress } from '@/lib/earn-pools/bins';
import { mergeCatalog } from '@/lib/liquidity/catalog/model';
import { readPoolCatalog, readPoolRecord } from '@/lib/liquidity/catalog/service.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/**
 * The Piers tab: the SOL piers — Meteora DLMM pools of SOL against USDC or an LST of the SOL Saver —
 * from the engine's catalogue, cut to the verified, deep ones. The top of the catalogue carries SOL–USDC; each LST is
 * looked up by its mint too (each look-up is the catalogue's own, kept two minutes and within its search budget).
 * Read-only, so Earn can show it while the Harbor's own switch — which moves money — is still closed.
 *
 * `?pool=<address>` — one DLMM pool of SOL against any other coin, for its own page's Position tab: its record
 * from the venue whatever its depth or its coins' marks (the list keeps its own bar); `zap` — the token program that
 * keeps its other coin, `token` or `token-2022` (a deposit from SOL alone is built for either); and `coin` —
 * what that coin's own mint says before a deposit: the fee it takes from every transfer of it (`feeBps`, or null), and
 * what holds new money back now (`hold`: a program of its issuer's on every transfer, its issuer's pause, the window of
 * a step of its units — the coin door's codes — or null), and `issuer` — its issuer keeps a right over the coin (to
 * freeze, pause or move it, to change its fee or set a program on its transfers). Not a DLMM pool of SOL — 404 `NOT_A_PIER`.
 */
export async function GET(request: Request) {
  if (!earnOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_EARN)) {
    return Response.json({ error: { code: 'EARN_CLOSED', message: 'Earn is closed here.' } }, { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  const asked = new URL(request.url).searchParams.get('pool');
  if (asked !== null) return onePool(asked);
  const [top, ...lsts] = await Promise.all([readPoolCatalog(null), ...LSTS.map((lst) => readPoolCatalog(lst.mint))]);
  const reads = [top!, ...lsts];
  const times = reads.flatMap((read) => [read.sources.dlmm.at, read.sources['damm-v2'].at]).filter((at): at is string => at !== null).sort();
  const pools = harborPools(mergeCatalog(reads.map((read) => read.pools))).filter((pool) => cityPierOf(pool) !== null);
  if (!pools.length && !reads.some((read) => read.sources.dlmm.ok)) {
    return Response.json({ error: { code: 'UNAVAILABLE', message: 'Meteora did not answer.' } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  return Response.json({ pools, at: times[0] ?? null }, { headers: { 'cache-control': 'public, s-maxage=60, stale-while-revalidate=120' } });
}

/** One DLMM pool of SOL for its own page: the venue's record and the other coin's program, read side by side. */
async function onePool(address: string): Promise<Response> {
  const none = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } });
  if (!isPoolAddress(address)) return none(400, 'BAD_REQUEST', 'The pool is not an address.');
  const [record, pair] = await Promise.all([readPoolRecord('dlmm', address, { meteora: { timeoutMs: 4_000 } }), readPair(address).catch(() => undefined)]);
  const pool = record.pool ? poolOfRecord(record.pool) : null;
  if (!pool || pool.kind !== 'dlmm' || !pierOf(pool)) return record.ok || record.pool ? none(404, 'NOT_A_PIER', 'No DLMM pool of SOL at this address.') : none(503, 'UNAVAILABLE', 'Meteora did not answer.');
  // The other coin's program and its mint's own word, from the chain: the page says the coin's fee and its hold before a signature.
  const other = pair ? (pair.x.mint === SOL_MINT ? pair.y : pair.y.mint === SOL_MINT ? pair.x : null) : null;
  const zap = other === null ? null : other.program === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'token-2022' : 'token';
  const held = pair && other ? pairHold(pair, Date.now()) : null;
  const coin = other === null ? null : { feeBps: other.feeBps > 0 ? other.feeBps : null, hold: held ? { code: held.code, until: held.code === 'COIN_STEP_HOLD' ? new Date(held.until).toISOString() : null } : null, issuer: other.issuer };
  return Response.json({ pools: [pool], at: record.at, zap, coin }, { headers: { 'cache-control': 'public, s-maxage=30, stale-while-revalidate=60' } });
}

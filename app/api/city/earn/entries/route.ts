import { after } from 'next/server';

import { requireWalletProof } from '@/lib/api/v1/proof';
import { entriesAsked } from '@/lib/earn/entries';
import { acceptDeviceEntries, deviceEntriesOf, entriesAnswer } from '@/lib/earn/entries.server';
import { entriesDeps, entriesGate, entryStore, nodeHoldings } from '@/lib/earn/entries-node.server';
import { clientIp, FixedWindowLimiter } from '@/lib/http-control';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const READS = new FixedWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 5_000 });
const WRITES = new FixedWindowLimiter({ limit: 10, windowMs: 60_000, maxKeys: 5_000 });
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEADERS = { 'cache-control': 'private, no-store' };
const fail = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: HEADERS });

/**
 * What went into pool positions, so the result against holding is counted on any device and for a position
 * opened anywhere: `?pro=<nft>:<pool>,…&dlmm=<position>,…` (at most 24 of each; `fresh=1` after the person acted;
 * `owner` — the wallet on screen, whose own device's entries answer where the chain says nothing — only when the request
 * proves that wallet). Read from the chain — DLMM Pro's own history, Meteora's index of DLMM's — and kept
 * (`lib/earn/entries.server.ts`). What the chain says is public and the same for anyone who asks; a device's entry is
 * served only to its own proven wallet. Writes only what the chain showed of a position that exists.
 */
export async function GET(request: Request) {
  const gate = entriesGate();
  if (!gate.proNetwork && !gate.dlmmOpen) return fail(404, 'EARN_CLOSED', 'Earn is closed here.');
  if (!READS.consume(`city-earn-entries:${clientIp(request.headers)}`).allowed) return fail(429, 'RATE_LIMITED', 'Too many requests.');
  const params = new URL(request.url).searchParams;
  const asked = entriesAsked(params);
  if (!asked) return fail(400, 'BAD_REQUEST', 'pro=<nft>:<pool> and dlmm=<position>, at most 24 of each.');
  const named = params.get('owner');
  /* A device's entry is its wallet's own: served only where the request proves that wallet; anyone else gets the chain's. */
  const proof = named && WALLET.test(named) ? await requireWalletProof(request, 'read').catch(() => null) : null;
  const owner = proof?.ok === true && proof.address === named ? named : null;
  /* What the proven wallet holds is read, and its DLMM rows kept, after the answer has left. */
  const answer = await entriesAnswer({ ...asked, fresh: params.get('fresh') === '1', owner }, { ...entriesDeps(), later: (task) => after(task) });
  return Response.json(answer, { headers: HEADERS });
}

/**
 * What the device that opened a position kept of it, for the positions whose history the chain does not tell: written
 * only by the proven wallet itself (its signed message — no transaction), only for positions it holds now on the chain,
 * never over the chain's own figure. Writes rows of the entries' store; signs, sends and trades nothing.
 */
export async function POST(request: Request) {
  const gate = entriesGate();
  if (!gate.proNetwork && !gate.dlmmOpen) return fail(404, 'EARN_CLOSED', 'Earn is closed here.');
  if (!WRITES.consume(`city-earn-entries-write:${clientIp(request.headers)}`).allowed) return fail(429, 'RATE_LIMITED', 'Too many requests.');
  const proof = await requireWalletProof(request, 'mutation');
  if (!proof.ok) return proof.response;
  const body = (await request.json().catch(() => null)) as { owner?: unknown } | null;
  const owner = typeof body?.owner === 'string' && WALLET.test(body.owner) ? body.owner : null;
  const entries = deviceEntriesOf(body);
  if (!owner || !entries) return fail(400, 'BAD_REQUEST', 'A wallet and its entries, at most 24 of each kind.');
  if (owner !== proof.address) return fail(403, 'FORBIDDEN', 'Only the proven wallet writes its own entries.');
  try {
    const { kept } = await acceptDeviceEntries(owner, entries, { ...gate, store: entryStore(), holdings: nodeHoldings() });
    return Response.json({ ok: true, kept }, { headers: HEADERS });
  } catch {
    return fail(503, 'UNAVAILABLE', 'The wallet’s positions did not read. Try again in a moment.');
  }
}

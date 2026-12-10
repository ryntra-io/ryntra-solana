import { earnOpen } from '@/city/lib/earn/flag';
import { admitPierAdd, admitPierExit, checkPierAdd } from '@/city/lib/earn/pier-gate';
import { dlmmCoinHold } from '@/lib/earn-dlmm/stocks.server';
import { dlmmFirstDepositHold } from '@/lib/earn-pools/first-deposit.server';
import { readPoolRecord } from '@/lib/liquidity/catalog/service.server';
import { parseReviewInput } from '@/lib/liquidity/studio/actions';
import { mintsCoinHold } from '@/lib/liquidity/studio/coin-hold.server';
import { dammFirstDepositHold } from '@/lib/liquidity/studio/damm-first.server';
import { unitsAgree } from '@/lib/liquidity/studio/two-coin';
import { reviewLiquidityAction } from '@/lib/liquidity/studio/actions.server';
import { liquidityFailure, liquidityHeaders, openLiquidityDoor } from '@/lib/liquidity/studio/http.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * The Review of a pool action from the terminal and the city: the Harbor's own door in front of the
 * engine's. An add is let through wherever the Harbor is open (the stop aside), on any pool of DLMM or DAMM v2 — a pair
 * of any two coins, not only SOL against another — with the pool's price held against the market's (DLMM by its active
 * bin, DAMM v2 by its curve, both read on the chain right before the Review) and the coins' own door (a hook, an issuer's
 * pause, a step of its units), and the Review's units held to the ones the form counted in; taking fees and
 * leaving pass wherever the Harbor is not closed — the stop never holds money in. Past the door it is the engine's own
 * Review, unchanged: its gate, its checks and simulation, its sealed ticket. Nothing is signed or sent.
 */
export async function POST(request: Request) {
  if (!earnOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_EARN)) {
    return Response.json({ error: { code: 'EARN_CLOSED', message: 'Earn is closed here.' } }, { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  const door = await openLiquidityDoor(request);
  if (!door.ok) return door.response;
  const input = parseReviewInput(door.body);
  if (!input) return liquidityFailure(400, 'BAD_REQUEST', 'The request was not understood.', door.rate);
  const owner = input.request.owner;
  if (door.mismatch(owner)) return liquidityFailure(403, 'WALLET_MISMATCH', "The session's wallet is not this action's wallet.", door.rate);

  let mints: Readonly<{ pool: string; x: string; y: string; units: Readonly<{ x: { decimals: number | null }; y: { decimals: number | null } }> }> | null = null;
  if (input.action === 'add') {
    const admitted = admitPierAdd(owner, input.venue, process.env);
    if (!admitted.ok) return liquidityFailure(403, admitted.code, 'The Harbor takes no new money from this wallet now.', door.rate);
    if (input.request.position) return liquidityFailure(400, 'BAD_REQUEST', 'The city opens new positions only.', door.rate);
    const damm = input.venue === 'meteora-damm2';
    // The pool's active bin and the market's price, read beside the pool's record — the door keeps its time.
    // A two-coin add has no other check of the price: a pool not read in time waits («try again in a moment»).
    // DAMM v2 by its own account on the chain — the indexed record is seconds behind — and the deposit it would
    // take: a pool far from the market that holds no more than this deposit is held as an empty one is; one not read, held.
    const stale = damm ? dammFirstDepositHold(input.request.pool, { x: BigInt(input.request.amountX), y: BigInt(input.request.amountY) }) : dlmmFirstDepositHold(input.request.pool, { unread: 'hold' });
    // And the pair's own coins — a hook, an issuer's pause, a step of a coin's units — read beside them too.
    const coin = damm ? null : dlmmCoinHold(input.request.pool, { unread: 'hold' });
    const record = await readPoolRecord(damm ? 'damm-v2' : 'dlmm', input.request.pool, { meteora: { timeoutMs: 4_000 } });
    const check = checkPierAdd(input.request, record.pool);
    if (!check.ok) return liquidityFailure(403, check.code, 'This add is outside what the Harbor takes.', door.rate);
    // Nothing on the active bin and the price far from the market's — or no market's price at all: the deposit would be sold to arbitrage.
    const held = await stale;
    if (held) return liquidityFailure(409, held.code, held.message, door.rate);
    // DAMM v2's coins through the same door, by their mints.
    const coinHeld = damm ? await mintsCoinHold([record.pool!.x.mint, record.pool!.y.mint]) : await coin;
    if (coinHeld) return liquidityFailure(409, coinHeld.code, coinHeld.message, door.rate);
    mints = { pool: input.request.pool, x: record.pool!.x.mint, y: record.pool!.y.mint, units: { x: record.pool!.x, y: record.pool!.y } };
  } else if (!admitPierExit(owner, process.env)) {
    return liquidityFailure(403, 'PIER_CLOSED', 'The Harbor is closed to this wallet.', door.rate);
  }

  const reviewed = await reviewLiquidityAction(door.body);
  if (!reviewed.ok) return liquidityFailure(reviewed.status, reviewed.code, reviewed.reason, door.rate);
  if (mints) {
    const preview = reviewed.value.preview;
    // What goes in is never more than was asked; it must also be the very coins the ceiling was priced on, else the
    // ticket is dropped here and never reaches the wallet.
    const same = preview.action === 'add' && preview.pool === mints.pool && preview.deposit.x.asset === mints.x && preview.deposit.y.asset === mints.y;
    if (!same) return liquidityFailure(403, 'PIER_PAIR', 'This add is outside what the Harbor takes.', door.rate);
    // The form turned the typed amounts into base units with the record's decimals; the Review read each mint's
    // own on the chain. Where they differ every amount is tenfold off: refused in one line, never signed.
    if (!unitsAgree(mints.units, preview)) return liquidityFailure(409, 'COIN_UNITS', "This pool's coins read in other units on the chain right now. Nothing was built.", door.rate);
  }
  return Response.json(reviewed.value, { headers: liquidityHeaders(door.rate) });
}

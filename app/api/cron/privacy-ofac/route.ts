import { NextRequest, NextResponse } from 'next/server';

import { getGuardRuntime } from '@/lib/guard/runtime';
import { probeOfac } from '@/lib/privacy/gate/ofac';
import { keepOfac, logOfac } from '@/lib/privacy/gate/sources.server';
import { readRelayBudget, relayBudget, sweepAddressShares } from '@/lib/privacy/relay-budget.server';
import { openNetwork } from '@/lib/privacy/relay-key.server';
import { decideBearerAuth, LEGACY_KEY_ERROR } from '@/lib/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * The private gate's SDN list, checked once a day: one read of OFAC's file from this server, as the gate
 * makes it, and one line in the log — the list's date, its record count, how many Solana addresses it holds, how
 * long the read took and whether it fits the gate's deadline. Counts only: no address is logged or answered.
 * Internal — the cron's bearer only. Reads public data; signs and sends nothing.
 *
 * The list it read is kept as the one shared copy every instance answers from (`keepOfac`), so no instance has
 * to read the whole file in front of a person's question; and the relay's ceilings are said in one more line — how many
 * proofs and reads the network has spent of its day and its billing cycle.
 */
export async function GET(req: NextRequest) {
  const decision = decideBearerAuth(
    { authorization: req.headers.get('authorization'), legacyKeyPresent: new URL(req.url).searchParams.has('key') },
    process.env.CRON_SECRET,
  );
  if (decision === 'legacy-rejected') return NextResponse.json({ ok: false, error: LEGACY_KEY_ERROR }, { status: 401 });
  if (decision !== 'authorized') return NextResponse.json({ ok: false }, { status: 401 });
  const probe = await probeOfac({ onList: keepOfac });
  logOfac(probe);
  const budget = await relayBudgetLine().catch(() => null);
  if (budget) console.info(budget);
  // A probe that read no list answers 503, so the cron's own record shows it failed.
  return NextResponse.json(probe, { status: probe.ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}

/** The relay's ceilings now, as one line of counts; null where the private balance is shut or runs on the test network. */
async function relayBudgetLine(): Promise<string | null> {
  const network = openNetwork();
  if (network !== 'mainnet') return null;
  const store = getGuardRuntime().store;
  // The callers' shares of the days that are over go here, once a day.
  await sweepAddressShares(store, { network, nowMs: Date.now() }).catch(() => 0);
  const use = await readRelayBudget(store, { network, nowMs: Date.now(), budget: relayBudget() });
  return `privacy relay budget: state network=${network} ${use.map((one) => `${one.window}_${one.kind}=${one.used}/${one.limit}`).join(' ')}`;
}

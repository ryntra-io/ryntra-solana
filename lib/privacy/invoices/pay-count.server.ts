/**
 * The count of a Solana Pay request (`solana-pay.server.ts`, the review). A wallet's POST needs no sign-in
 * and asks Helius on Ryntra's privacy key up to `PAY_HELIUS_CALLS` times — the seller's registration, the payer's record,
 * the blockhash and, for a coin, its interface. So it is counted as the relay counts a call with no sign-in
 * (`relay-handler.server.ts`), in the same shared store:
 * - first the caller's own minute, by its address (the route passes an IPv6 one by its /64) — `PAY_MINUTE_LIMIT`;
 * - then each Helius call against the network's day and cycle as `linkReads`, the count a private link's session spends
 *   (`relay-budget.server.ts`): held to the address's share of the day, with the reserve kept for callers who used
 *   little. The reads and proofs a proven wallet needs to bring its money back («Return») are another count and the
 *   exit reserve besides — this never touches them.
 * One caller in a loop slows at its minute and stops at its share of the day; a person who scans once passes. A store
 * that does not answer refuses — never lets a call through uncounted. A POST refused partway leaves the calls it was
 * counted for: the count errs toward slowing, never toward letting through.
 */

import type { GuardStore } from '../../guard/store.ts';
import type { PrivateNetwork } from '../network.ts';
import { consumeRelayBudget, type BudgetSignal, type RelayBudget } from '../relay-budget.server.ts';
import { consumeRelayQuotas, releaseRelayQuota } from '../relay-limit.server.ts';

/** POSTs one address may make in a minute: a wallet asks once a scan, a few retries pass. */
export const PAY_MINUTE_LIMIT = 12;

/** The most Helius calls one POST makes: registration, the payer's record, the blockhash, a coin's interface. */
export const PAY_HELIUS_CALLS = 4;

export type PayCount = Readonly<{ kind: 'counted' }> | Readonly<{ kind: 'spent'; retryAfterSeconds: number }> | Readonly<{ kind: 'refused' }>;

export type PayCountInput = Readonly<{
  network: PrivateNetwork;
  /** The caller's address as the relay counts it. */
  address: string;
  nowMs: number;
  budget?: RelayBudget;
  signal?: (signal: BudgetSignal) => void;
}>;

/** The minute's subject of a caller of the Solana Pay request: apart from its relay calls' own minute. */
export function payMinuteSubject(address: string): string {
  return `pay:address:${address}`;
}

/** Counts one POST before it reaches Helius. Never throws. */
export async function countPay(store: GuardStore, input: PayCountInput): Promise<PayCount> {
  const { network, address, nowMs } = input;
  const subject = payMinuteSubject(address);
  const minute = await consumeRelayQuotas(store, { network, buckets: [{ subject, limit: PAY_MINUTE_LIMIT }], nowMs }).catch(() => null);
  if (!minute || minute.kind === 'refused') return { kind: 'refused' };
  if (minute.kind === 'counted' && !minute.decision.allowed) return { kind: 'spent', retryAfterSeconds: minute.decision.retryAfterSeconds };
  for (let call = 0; call < PAY_HELIUS_CALLS; call += 1) {
    const spent = await consumeRelayBudget(store, { network, kind: 'linkReads', nowMs, budget: input.budget, address, signal: input.signal });
    if (spent.kind === 'refused' || spent.kind === 'spent') {
      await releaseRelayQuota(store, { network, address: subject, nowMs }).catch(() => undefined);
      return spent.kind === 'spent' ? { kind: 'spent', retryAfterSeconds: spent.retryAfterSeconds } : { kind: 'refused' };
    }
  }
  return { kind: 'counted' };
}

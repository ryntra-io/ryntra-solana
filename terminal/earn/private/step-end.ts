/**
 * How a step that brings money back ended, as the private balance's flow reads a step's end
 * (`lib/privacy/earn/flow.ts` `PoolEnd`): landed — what arrived goes in; in part — what arrived goes in, the rest is
 * read again; not known yet — nothing is hidden over it; nothing went out — nothing moves. Type imports only.
 */

import type { GridStopEnd } from '../../../city/lib/bots/grid-auto.ts';
import type { ClaimPhase } from '../../../city/lib/launch/berth-flow.ts';
import type { PoolEnd } from '../../../lib/privacy/earn/flow.ts';

/** A grid's «Stop». */
export function poolEndOfStop(end: GridStopEnd): PoolEnd {
  if (end === 'done') return { kind: 'done', signatures: [] };
  if (end === 'sent') return { kind: 'partial', signatures: [] };
  if (end === 'checking') return { kind: 'unknown' };
  return { kind: 'stopped' };
}

/** A creator's «Take» (`city/lib/launch/berth-flow.ts` `runClaim`). */
export function poolEndOfClaim(phase: ClaimPhase): PoolEnd {
  if (phase.step === 'done') {
    if (phase.done.state === 'CONFIRMED') return { kind: 'done', signatures: phase.done.signatures };
    if (phase.done.state === 'PARTIAL') return { kind: 'partial', signatures: phase.done.signatures };
    return { kind: 'unknown' };
  }
  // Sent, and the engine said it did not go all the way: what may have landed is read on the wallet. The engine's
  // refusals before it sends anything, and the network's refusal of the first transaction, landed nothing.
  if (phase.step === 'failed' && phase.failure.stage === 'send' && !NOTHING_SENT.has(phase.failure.code)) return { kind: 'partial', signatures: [] };
  return { kind: 'stopped' };
}

/** The claim's submit refusals that come before anything is sent (`lib/launch/creator.server.ts` `submitLaunchClaim`). */
const NOTHING_SENT: ReadonlySet<string> = new Set(['LAUNCH_SUBMIT_FAILED', 'LAUNCH_NOT_FOUND', 'WALLET_MISMATCH', 'LAUNCH_BUILD_EXPIRED', 'LAUNCH_SIGNED_OTHER_BYTES']);

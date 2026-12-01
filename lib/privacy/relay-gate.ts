/**
 * The gate's rules where they cannot be stepped around: on Ryntra's relay, before a transaction is sent with
 * Ryntra's Helius key. Pure — the list's answer comes in.
 *
 * Why. The rules before money (`gate/core.ts`) were asked by the page alone: a changed page skipped them and still sent
 * through the relay, and taking a link asked nothing at all. The relay knows the wallet its session was given to and
 * reads every account a transaction names, so it holds the same list against them itself.
 *
 * What it refuses, from what it can read in a transaction's bytes:
 * - new deposits while they are paused (`GATE_PAUSED`) — the ring's `deposit` instructions;
 * - any transaction that names a flagged address other than the session's wallet — a payer, a recipient of a withdrawal,
 *   the wallet a link is taken to (`GATE_FLAGGED_TO`);
 * - a flagged wallet's own deposit (`GATE_FLAGGED`), a link taken by a flagged wallet (`GATE_FLAGGED_TO`), and anything
 *   else of a flagged wallet's but its own way back (`GATE_BACK_ONLY`);
 * - while the list has no answer — not read in time (`GATE_UNCHECKED`) or past its age (`GATE_STALE`) — every transaction
 *   of the private balance that puts money in or sends it on from the open: a deposit, a link's fee top-up. Not the
 *   wallet's own way back, not one that moves nothing (turning the balance on), and not a link being taken: that money
 *   has left its sender already, and holding it would close it to the person it is for and to its maker alike — a link's take is held to the list's flags only.
 *
 * **The way back stays open** — paused, flagged or unanswered, as on the page: the ring's own `transact` (and the merge
 * before it), paid and signed by the session's wallet alone, with no deposit beside it. That is how «Return» travels.
 *
 * What it cannot read, said plainly: a private transfer inside the ring is the same `transact`, and its recipient is not
 * among the transaction's accounts — so a flagged wallet with a changed page could still send inside the ring, and a
 * transfer to a flagged recipient is held by the page alone. A withdrawal to another address names that address, and a
 * flagged one is refused; a clean one is not told from the wallet's own. Closing the rest takes the proof's own inputs or
 * a ring with lists at the protocol level. A route of a private trade — an ordinary swap the wallet pays for
 * itself — is held to the list's flags only: it moves nothing into the ring. A route that carries the pool's own
 * instruction beside it (the one-transaction swap: out, the route, back in) is held as the ring's own. The starting cap
 * of a private balance needs what the balance holds, which never comes here: it stays the page's.
 */

import type { GateCode, Mark } from './gate/core.ts';
import { RING_PROGRAMS } from './relay.ts';
import type { ReadTransaction } from './relay-tx.ts';

/** The ring's pool and its registry of private addresses. */
const POOL = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';

/** The pool's instructions that put money in from the open: `deposit` and `ringDeposit` (the SDK's own tags, 15 and 18). */
export const RING_DEPOSIT_TAGS: ReadonlySet<number> = new Set([15, 18]);
/**
 * The pool's instructions a spend of one's own balance is made of: `transact` and `mergeTransact` (16 and 17), and the
 * cache a large one writes its inputs to and closes (`createCache`, `closeCache` — 22 and 23), which holds no money.
 */
export const RING_SPEND_TAGS: ReadonlySet<number> = new Set([16, 17, 22, 23]);

/** The gate's state as the relay asks it: the pause, whether the list is past its age, and a mark for each address. */
export type RelayGateState = Readonly<{ paused: boolean; stale: boolean; marks: Readonly<Record<string, Mark>> }>;

/** The gate when it gave no answer at all: nothing is clear. */
export const NO_GATE_ANSWER: RelayGateState = Object.freeze({ paused: false, stale: false, marks: Object.freeze({}) });

/** The addresses the list is asked about for a transaction: the session's wallet and every account the message names. */
export function gateParties(read: ReadTransaction, wallet: string | null): readonly string[] {
  return [...new Set([...(wallet ? [wallet] : []), ...read.accounts])];
}

/** Whether a transaction puts money into the ring from the open. */
export function depositsIn(read: ReadTransaction): boolean {
  return read.instructions.some((instruction) => instruction.program === POOL && RING_DEPOSIT_TAGS.has(instruction.data[0]));
}

/**
 * The wallet's own way back: paid by the session's wallet, signed by it alone, the pool called only to spend the wallet's
 * own balance (`transact`, `mergeTransact`), the registry not at all. «Return» is one of these; so is a private transfer,
 * which the relay cannot tell from it (the file's head).
 */
export function ownWayBack(read: ReadTransaction, wallet: string | null): boolean {
  if (wallet === null || read.payer !== wallet || read.signers !== 1) return false;
  const pool = read.instructions.filter((instruction) => instruction.program === POOL);
  if (pool.length === 0 || !pool.every((instruction) => RING_SPEND_TAGS.has(instruction.data[0]))) return false;
  return read.instructions.every((instruction) => instruction.program === POOL || !RING_PROGRAMS.has(instruction.program));
}

/** Whether a transaction calls the ring's pool at its top level. */
export function callsPool(read: ReadTransaction): boolean {
  return read.instructions.some((instruction) => instruction.program === POOL);
}

/**
 * A link being taken: the pool called only to spend a balance, paid and signed by one key that is not the session's
 * wallet — the link's own (`flows.ts`, `takeLink`). The relay cannot tell whose link it is; what it reads is that no
 * money goes in and the session's wallet signs nothing.
 */
export function linkTake(read: ReadTransaction, wallet: string | null): boolean {
  return wallet !== null && read.payer !== wallet && ownWayBack(read, read.payer);
}

/** A transaction that moves nothing: the registry's own (turning a private balance on), with a compute budget at most. */
export function movesNothing(read: ReadTransaction): boolean {
  return read.instructions.length > 0 && read.instructions.every((instruction) => instruction.program !== POOL && (RING_PROGRAMS.has(instruction.program) || instruction.program === COMPUTE_BUDGET));
}

/**
 * Why the relay does not send a transaction; null — it goes. `ring` — a transaction of the private balance (the ring's
 * own, or a link's fee top-up); false — a private trade's route, held to the list's flags only.
 */
export function relayGateRefusal(input: Readonly<{ read: ReadTransaction; wallet: string | null; state: RelayGateState; ring: boolean }>): GateCode | 'GATE_STALE' | null {
  const { read, wallet, state, ring } = input;
  const markOf = (address: string): Mark => state.marks[address] ?? 'unchecked';
  const parties = gateParties(read, wallet);
  const deposit = depositsIn(read);
  if (state.paused && deposit) return 'GATE_PAUSED';
  if (parties.some((address) => address !== wallet && markOf(address) === 'flagged')) return 'GATE_FLAGGED_TO';
  const back = ownWayBack(read, wallet);
  if (wallet !== null && markOf(wallet) === 'flagged') {
    if (back) return null;
    if (read.payer !== wallet) return 'GATE_FLAGGED_TO';
    return deposit ? 'GATE_FLAGGED' : 'GATE_BACK_ONLY';
  }
  if (!ring || back || movesNothing(read) || linkTake(read, wallet)) return null;
  if (parties.some((address) => markOf(address) !== 'clear')) return state.stale ? 'GATE_STALE' : 'GATE_UNCHECKED';
  return null;
}

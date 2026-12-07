import type { Cosign } from '../../../city/lib/exchange/store.ts';
import type { Built, Sent, Settled } from '../../predict/flow.ts';
import { betGoes, type PerpEnd } from './floor.ts';

/**
 * «Perp with a floor» from the tap to the chain's answer. Every step's reach is passed in, so the order and
 * every partial outcome are tested without a network:
 *
 * 1. the bet's ticket — built by the server for this wallet, checked byte for byte and simulated on mainnet — is taken
 *    young, or built again; a bet that cannot be built stops here and no perp goes as «with a floor»;
 * 2. the perp's own Review is confirmed with the bet as its second transaction: one wallet approval signs both (with the
 *    trader's key, the bet is the wallet's one window); a «no» in the wallet sends nothing;
 * 3. the perp goes first; only once the chain confirms it does the bet go, to the shelf's send, which holds the signed
 *    bytes to the ticket's seal before sending them once;
 * 4. a perp that failed or never went takes the bet with it, unsent; a bet that does not go after a perp that did is
 *    said in one line with a way to place it again — the perp is never closed on its own.
 */

export type BetTicket = Extract<Built, { ok: true }>;

export type FloorDeps = Readonly<{
  /** The bet's ticket, built now. */
  build: () => Promise<Built>;
  /** Whether a ticket's bytes may still go to the wallet. */
  fresh: (ticket: BetTicket) => boolean;
  /** The perp's Review confirmed, the bet signed in the same approval; what its transaction came to. */
  confirmPerp: (cosign: Cosign) => Promise<PerpEnd>;
  /** The bet's signed bytes to the shelf's send: held to the ticket's seal, sent once. */
  send: (ticket: BetTicket, signed: string) => Promise<Sent>;
  /** The chain's word on the bet. */
  follow: (signature: string, ticket: BetTicket) => Promise<Settled>;
  /** The wallet signs the bet alone — the bet placed again after a perp that went. */
  signAlone: (wire: string) => Promise<Readonly<{ ok: true; signed: string }> | Readonly<{ ok: false }>>;
}>;

export type FloorEnd =
  /** The bet's ticket could not be built: nothing was sent, and the perp did not go as «with a floor». */
  | Readonly<{ stage: 'unbuilt'; reason: string | null }>
  /** No perp went, or it failed: the bet was not sent either. */
  | Readonly<{ stage: 'none' }>
  /** The perp is on its way and the chain has not said: the bet waits, unsent, to be placed again. */
  | Readonly<{ stage: 'held' }>
  /** Both are on the chain. */
  | Readonly<{ stage: 'done'; signature: string }>
  /** The bet was sent and the chain has not said yet. */
  | Readonly<{ stage: 'unclear'; signature: string | null }>
  /** The perp is open, the bet did not go: one line, and a way to place it again. */
  | Readonly<{ stage: 'betFailed'; reason: string | null }>;

const failedReason = (sent: Extract<Sent, { kind: 'refused' }>): string => sent.reason ?? sent.refusal;

/** The signed bet sent and followed: the chain's word as a floor's end. */
async function sendBet(deps: FloorDeps, ticket: BetTicket, signed: string): Promise<FloorEnd> {
  const sent = await deps.send(ticket, signed);
  if (sent.kind === 'refused') return { stage: 'betFailed', reason: failedReason(sent) };
  if (sent.signature === null) return { stage: 'unclear', signature: null };
  const settled = await deps.follow(sent.signature, ticket);
  if (settled.chain === 'landed') return { stage: 'done', signature: sent.signature };
  if (settled.chain === 'failed') return { stage: 'betFailed', reason: 'failed' };
  return { stage: 'unclear', signature: sent.signature };
}

/** The bet's ticket, young: the one in hand while it may still be signed, else one built now. */
async function youngTicket(deps: FloorDeps, ticket: BetTicket | null): Promise<BetTicket | Readonly<{ ok: false; reason: string }>> {
  if (ticket && deps.fresh(ticket)) return ticket;
  const built = await deps.build();
  return built.ok ? built : { ok: false, reason: built.refusal };
}

/** The tap on a Review with a floor: the perp and the bet under one approval, the perp first. */
export async function confirmWithFloor(deps: FloorDeps, ticket: BetTicket | null): Promise<FloorEnd> {
  const young = await youngTicket(deps, ticket);
  if (!young.ok) return { stage: 'unbuilt', reason: young.reason };
  let signed: string | null = null;
  const end = await deps.confirmPerp({ wire: young.ticket.transaction, signed: (wire) => (signed = wire) });
  const next = betGoes(end);
  if (next === 'none') return { stage: 'none' };
  if (next === 'hold') return { stage: 'held' };
  // The perp is on the chain; a wallet that handed back no bet leaves it to be placed again.
  if (signed === null) return { stage: 'betFailed', reason: 'cancelled' };
  return sendBet(deps, young, signed);
}

/**
 * The bet placed again after a perp that went: a fresh ticket, the wallet's one window, sent once. A «no» in the wallet
 * leaves it where it was — the bet not placed, nothing sent.
 */
export async function placeBetAgain(deps: FloorDeps): Promise<FloorEnd> {
  const built = await deps.build();
  if (!built.ok) return { stage: 'betFailed', reason: built.refusal };
  const signed = await deps.signAlone(built.ticket.transaction).catch(() => ({ ok: false }) as const);
  if (!signed.ok) return { stage: 'betFailed', reason: 'cancelled' };
  return sendBet(deps, built, signed.signed);
}

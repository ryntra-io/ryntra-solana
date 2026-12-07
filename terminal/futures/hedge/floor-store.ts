'use client';

import { create } from 'zustand';
import { citySigner } from '@/city/lib/app-bridge/route';
import { useExchange, type Connection } from '@/city/lib/exchange/store';
import { buildTicket, follow, signAndSend, ticketFresh, type FlowDeps } from '@/terminal/predict/flow';
import { deviceStorage, keepFloor } from '../journal/notes';
import { onWantFloor, type FloorPick, type FloorWant, type PerpEnd } from './floor';
import { confirmWithFloor, placeBetAgain, type BetTicket, type FloorDeps, type FloorEnd } from './floor-flow';
import { askSwitch, tapSwitch } from './floor-link';

/**
 * «Perp with a floor» on the futures ticket: the floor the ticket counted, whether the person turned it on,
 * and — from the tap on — the bet's ticket beside the perp's Review and what both came to. One floor at a time, for the
 * wallet that asked; another wallet or «Back» lets it go.
 */

/** The floor as the ticket's row counted it for the order on the ticket. */
export type FloorPlan = Readonly<{
  pick: FloorPick;
  symbol: string;
  position: 'long' | 'short';
  /** The stake, raw units of the market's coin, as the bet's ticket will carry it. */
  stakeRaw: bigint;
  /** What the bet pays if its side wins, raw. */
  winsRaw: bigint;
  decimals: number;
  /** How far the stake moves the side's price, a fraction. */
  shift: number;
}>;

/** Where the floor stands from the tap on. */
export type FloorStage = 'building' | 'ready' | 'signing' | 'sending' | FloorEnd['stage'];

type Armed = Readonly<{ plan: FloorPlan; owner: string; ticket: BetTicket | null }>;

type FloorStore = Readonly<{
  on: boolean;
  /** The floor a sentence or an address asked for on this market's ticket: the switch turned on for it; null — none. */
  asked: Readonly<{ symbol: string }> | null;
  /** The switch is on because a request turned it on; the next request without a floor turns it off again. */
  byAsk: boolean;
  /** The floor an address or a sentence named last (`wantFloor`): a ticket already open counts its floor again by it. */
  want: FloorWant | null;
  plan: FloorPlan | null;
  armed: Armed | null;
  stage: FloorStage | null;
  reason: string | null;
  setOn: (on: boolean) => void;
  /**
   * «… with a floor» said or linked: the switch on for `symbol`'s ticket. Null — a request without a floor, or the screen
   * left: the ask goes, and a switch a request turned on goes off with it; one the person turned on stays.
   */
  ask: (symbol: string | null) => void;
  setPlan: (plan: FloorPlan | null) => void;
  /** The tap on the ticket with the floor on: the bet's ticket is built beside the perp's Review. */
  arm: (connection: Connection) => Promise<void>;
  /** The Review's tap: the perp and the bet under one approval. */
  confirm: (connection: Connection) => Promise<void>;
  /** The bet placed again after a perp that went. */
  again: (connection: Connection) => Promise<void>;
  /** «Back», another wallet, a new order: the floor of the last tap let go; the switch stays as the person set it. */
  reset: () => void;
}>;

let flowDeps: ((connection: Connection) => FlowDeps) | null = null;

/** Tests and the stand put their own reach here. */
export function setFloorDeps(next: ((connection: Connection) => FlowDeps) | null): void {
  flowDeps = next;
}

const browserDeps = (connection: Connection): FlowDeps => ({
  fetch: (url, init) => fetch(url, init),
  sign: async (unsigned) => {
    try {
      const signed = await citySigner.signTransaction({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' });
      return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
    } catch {
      // A Seeker wallet that closes its session says no this way: nothing was signed, nothing is sent.
      return { ok: false };
    }
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/** The perp's transaction as the store's answer left it: null — no perp went. */
export function perpEndOf(st: Pick<ReturnType<typeof useExchange.getState>, 'phase' | 'result'>): PerpEnd {
  const result = st.result;
  if (st.phase !== 'done' || result?.kind !== 'order' || result.intent.kind !== 'open') return null;
  return { landed: result.receipt.landed, failed: result.receipt.outcome === 'failed' };
}

const intentOf = (plan: FloorPlan, owner: string) => ({
  provider: plan.pick.provider,
  owner,
  event: plan.pick.event,
  market: plan.pick.market,
  action: 'buy' as const,
  side: plan.pick.side,
  amountRaw: plan.stakeRaw.toString(),
  slippageBps: 100,
});

function depsFor(connection: Connection, plan: FloorPlan): FloorDeps {
  const flow = (flowDeps ?? browserDeps)(connection);
  return {
    build: () => buildTicket(flow, intentOf(plan, connection.address)),
    fresh: (ticket) => ticketFresh(ticket, flow.now()),
    confirmPerp: async (cosign) => {
      await useExchange.getState().confirm(connection, cosign);
      return perpEndOf(useExchange.getState());
    },
    // The bet's bytes are signed already, in the perp's approval: the send only hands them over.
    send: (ticket, signed) => signAndSend({ ...flow, sign: async () => ({ ok: true, signed }) }, ticket),
    follow: (signature, ticket) => follow(flow, signature, ticket.ticket),
    signAlone: (wire) => flow.sign(wire),
  };
}

export const useFloor = create<FloorStore>((set, get) => ({
  on: false,
  asked: null,
  byAsk: false,
  want: null,
  plan: null,
  armed: null,
  stage: null,
  reason: null,
  setOn: (on) => set((st) => tapSwitch(st, on)),
  ask: (symbol) => set((st) => askSwitch(st, symbol)),
  setPlan: (plan) => {
    // The row's count follows the ticket; a floor already armed keeps the plan it was armed with.
    if (get().plan !== plan) set({ plan });
  },
  arm: async (connection) => {
    const { on, plan } = get();
    if (!on || !plan) return set({ armed: null, stage: null, reason: null });
    const armed: Armed = { plan, owner: connection.address, ticket: null };
    set({ armed, stage: 'building', reason: null });
    const built = await buildTicket((flowDeps ?? browserDeps)(connection), intentOf(plan, connection.address));
    if (get().armed !== armed) return;
    set(built.ok ? { armed: { ...armed, ticket: built }, stage: 'ready' } : { stage: 'unbuilt', reason: built.refusal });
  },
  confirm: async (connection) => {
    const armed = get().armed;
    if (!armed || armed.owner !== connection.address || (get().stage !== 'ready' && get().stage !== 'none')) return;
    set({ stage: 'signing', reason: null });
    const deps = depsFor(connection, armed.plan);
    const end = await confirmWithFloor({ ...deps, send: (ticket, signed) => (set({ stage: 'sending' }), deps.send(ticket, signed)) }, armed.ticket);
    if (get().armed !== armed) return;
    // Nothing went: the Review stays to sign again, its bet built again then if it aged.
    if (end.stage === 'none') return set({ stage: 'none' });
    if (end.stage === 'unbuilt') return set({ stage: 'unbuilt', reason: end.reason });
    if (end.stage === 'done') keepFloor(deviceStorage(), armed.owner, { at: Date.now(), symbol: armed.plan.symbol, side: armed.plan.position, line: armed.plan.pick.line, event: armed.plan.pick.event, market: armed.plan.pick.market }, Date.now());
    set({ stage: end.stage, reason: 'reason' in end ? end.reason : null });
  },
  again: async (connection) => {
    const armed = get().armed;
    if (!armed || armed.owner !== connection.address) return;
    const stage = get().stage;
    if (stage !== 'betFailed' && stage !== 'held') return;
    set({ stage: 'sending', reason: null });
    const end = await placeBetAgain(depsFor(connection, armed.plan));
    if (get().armed !== armed) return;
    if (end.stage === 'done') keepFloor(deviceStorage(), armed.owner, { at: Date.now(), symbol: armed.plan.symbol, side: armed.plan.position, line: armed.plan.pick.line, event: armed.plan.pick.event, market: armed.plan.pick.market }, Date.now());
    set({ stage: end.stage, reason: 'reason' in end ? end.reason : null });
  },
  reset: () => set({ armed: null, stage: null, reason: null }),
}));

// A floor named while a ticket is open: the store hears it, and the ticket's pick is counted again.
onWantFloor((want) => useFloor.setState({ want }));

import { create } from 'zustand';
import { citySigner } from '../../city/lib/app-bridge/route.ts';
import type { PmAmmActionTicket, ShelfIntent, ShelfTicket } from '../../lib/predictions/shelf/types.ts';
import type { ActionIntent } from './actions.ts';
import { buildAction, buildTicket, follow, signAndSend, ticketFresh, type FlowDeps, type SendTo } from './flow.ts';
import type { Refusal } from './model.ts';

/**
 * A prediction ticket's state: the exact bytes the server checked and simulated for what is on the form,
 * built while the person reads it; the wallet's one signature; the one send; and the chain's and the provider's answer.
 * One flow for every ticket of the shelf — a trade's (the buy on a market's page, the sell or collect in «My
 * predictions») and an action's (a market created, liquidity, a result named): only where the bytes are built and
 * where they are sent differs.
 */

export type Phase = 'idle' | 'building' | 'ready' | 'wallet' | 'sending' | 'following' | 'settled';
/** While the wallet is open or the bytes travel, what is being signed holds still: nothing rebuilds or drops it. */
export const LOCKED: ReadonlySet<Phase> = new Set(['wallet', 'sending', 'following']);

export type Outcome = Readonly<{
  /** `done` — an action landed: what it did is its screen's to say. */
  kind: 'placed' | 'filled' | 'notFilled' | 'sold' | 'collected' | 'done' | 'failed' | 'unknown';
  signature: string | null;
}>;

export type Connection = Readonly<{ wallet: string; address: string }>;

type Carried = Readonly<{ transaction: string; provider: string; signableMs?: number; track?: string | null }>;
type BuiltOf<T> = Readonly<{ ticket: T; seal: string; at: number; signableMs?: number }>;

type State<I, T> = {
  key: string | null;
  intent: I | null;
  built: BuiltOf<T> | null;
  refusal: Refusal | null;
  /** The server's own line for the refusal, where it gave one. */
  reason: string | null;
  phase: Phase;
  outcome: Outcome | null;
  prepare: (intent: I | null, key: string | null) => Promise<void>;
  confirm: (connection: Connection) => Promise<void>;
  recheck: () => Promise<void>;
  again: () => void;
};

/** What differs between a trade's ticket and an action's: who builds the bytes, where they are sent, how the end reads. */
type Kind<I, T> = Readonly<{
  build: (deps: FlowDeps, intent: I) => Promise<(BuiltOf<T> & Readonly<{ ok: true }>) | Readonly<{ ok: false; refusal: Refusal; reason?: string | null }>>;
  to: SendTo;
  settled: (intent: I, chain: 'landed' | 'failed' | 'unknown', fill: 'pending' | 'filled' | 'failed' | null, tracked: boolean) => Outcome['kind'];
}>;

let deps: ((connection: Connection | null) => FlowDeps) | null = null;
const browserDeps = (connection: Connection | null): FlowDeps => ({
  fetch: (url, init) => fetch(url, init),
  sign: async (unsigned) => {
    if (!connection) return { ok: false };
    try {
      const signed = await citySigner.signTransaction({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' });
      return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
    } catch {
      return { ok: false };
    }
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
const depsOf = (connection: Connection | null) => (deps ?? browserDeps)(connection);

/** Tests and the stand put their own reach here. */
export function setPredictDeps(next: ((connection: Connection | null) => FlowDeps) | null): void {
  deps = next;
}

function settledOf(action: ShelfIntent['action'], chain: 'landed' | 'failed' | 'unknown', fill: 'pending' | 'filled' | 'failed' | null, tracked: boolean): Outcome['kind'] {
  if (chain === 'failed') return 'failed';
  if (chain === 'unknown') return 'unknown';
  if (action === 'claim') return 'collected';
  if (tracked && fill === 'failed') return 'notFilled';
  if (tracked && fill !== 'filled') return 'placed';
  return action === 'sell' ? 'sold' : 'filled';
}

function createFlowStore<I, T extends Carried>(kind: Kind<I, T>) {
  let run = 0;
  let lastSignature: string | null = null;
  return create<State<I, T>>((set, get) => {
    const settle = async (signature: string | null, ticket: T, intent: I) => {
      // Signed bytes that do not read as a transaction have no id to ask the chain by: not known, and not sent anew.
      if (!signature) return set({ phase: 'settled', outcome: { kind: 'unknown', signature: null } });
      lastSignature = signature;
      set({ phase: 'following', outcome: { kind: 'placed', signature } });
      const done = await follow(depsOf(null), signature, ticket);
      set({ phase: 'settled', outcome: { kind: kind.settled(intent, done.chain, done.fill, Boolean(ticket.track)), signature } });
    };
    return {
      key: null,
      intent: null,
      built: null,
      refusal: null,
      reason: null,
      phase: 'idle',
      outcome: null,

      prepare: async (intent, key) => {
        if (LOCKED.has(get().phase)) return;
        const mine = ++run;
        if (!intent || !key) return set({ key: null, intent: null, built: null, refusal: null, reason: null, phase: 'idle', outcome: null });
        set({ key, intent, built: null, refusal: null, reason: null, phase: 'building', outcome: null });
        const built = await kind.build(depsOf(null), intent);
        if (mine !== run) return;
        set(built.ok ? { built: { ticket: built.ticket, seal: built.seal, at: built.at, signableMs: built.signableMs }, phase: 'ready' } : { refusal: built.refusal, reason: built.reason ?? null, phase: 'idle' });
      },

      confirm: async (connection) => {
        const { built, intent, key, phase } = get();
        if (!built || !intent || phase !== 'ready') return;
        if (!ticketFresh(built, Date.now())) return void get().prepare(intent, key);
        const mine = ++run;
        set({ phase: 'wallet', refusal: null, reason: null });
        const env = depsOf(connection);
        const sent = await signAndSend({ ...env, sign: async (unsigned) => {
          const signed = await env.sign(unsigned);
          if (signed.ok && mine === run) set({ phase: 'sending' });
          return signed;
        } }, built, kind.to);
        if (mine !== run) return;
        // Refused before anything left: a new ticket may be asked for. Signed and unclear: only the chain is asked.
        if (sent.kind === 'refused') return set({ phase: 'idle', built: null, refusal: sent.refusal, reason: sent.reason ?? null });
        await settle(sent.signature, built.ticket, intent);
      },

      recheck: async () => {
        const { built, intent } = get();
        if (!built || !intent || !lastSignature || get().phase === 'following') return;
        await settle(lastSignature, built.ticket, intent);
      },

      again: () => {
        // Leaving a screen while the wallet is open or the bytes travel does not drop them: the move finishes and says how.
        if (LOCKED.has(get().phase)) return;
        ++run;
        lastSignature = null;
        set({ key: null, intent: null, built: null, refusal: null, reason: null, phase: 'idle', outcome: null });
      },
    };
  });
}

/** A trade's ticket: the provider's bytes, checked and simulated by the server. */
export function createTicketStore() {
  return createFlowStore<ShelfIntent, ShelfTicket>({ build: buildTicket, to: 'send', settled: (intent, chain, fill, tracked) => settledOf(intent.action, chain, fill, tracked) });
}

/** An action's ticket: the server's own bytes for a market created, liquidity, a result named or collected. */
export function createActionStore() {
  return createFlowStore<ActionIntent, PmAmmActionTicket>({ build: buildAction, to: 'action/send', settled: (_intent, chain) => (chain === 'failed' ? 'failed' : chain === 'unknown' ? 'unknown' : 'done') });
}

export const useBuyTicket = createTicketStore();
export const useExitTicket = createTicketStore();
/** A market being created. */
export const useCreateTicket = createActionStore();
/** A wallet's liquidity on the market in front: added, withdrawn, its residuals, a pair redeemed. */
export const usePoolTicket = createActionStore();
/** A market's result named by its creator, and what a resolved market owes collected. */
export const useCreatorTicket = createActionStore();

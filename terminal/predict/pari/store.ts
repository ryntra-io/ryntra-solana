import { create } from 'zustand';
import { citySigner } from '../../../city/lib/app-bridge/route.ts';
import { buildPari, followPari, pariFresh, signAndSendPari, type BuiltPari, type FlowDeps } from './flow.ts';
import { refusalRebuilds, type Refusal } from './model.ts';

/**
 * A bet's ticket: the exact bytes the server checked and ran for what is on the screen, built while the person
 * reads it; the wallet's one signature; the one send; the chain's answer. Two stand apart — a new bet's form and a bet's
 * own page — so one never holds the other.
 */

export type Phase = 'idle' | 'building' | 'ready' | 'wallet' | 'sending' | 'following' | 'settled';
/** While the wallet is open or the bytes travel, what is being signed holds still. */
export const LOCKED: ReadonlySet<Phase> = new Set(['wallet', 'sending', 'following']);

export type Outcome = Readonly<{ kind: 'sent' | 'done' | 'failed' | 'unknown'; signature: string | null }>;
export type Connection = Readonly<{ wallet: string; address: string }>;

type Body = Record<string, unknown>;
/** A move's body, or how to make it at a moment: a new bet's minutes are counted from the moment its ticket is built. */
export type Make = Body | ((at: number) => Body | null);

type State = {
  key: string | null;
  make: Make | null;
  built: BuiltPari | null;
  refusal: Refusal | null;
  /** The server's own words for the refusal — behind «Why» only. */
  reason: string;
  phase: Phase;
  outcome: Outcome | null;
  prepare: (make: Make | null, key: string | null) => Promise<void>;
  confirm: (connection: Connection) => Promise<void>;
  recheck: () => Promise<void>;
  again: () => void;
};

const bodyOf = (make: Make, at: number): Body | null => (typeof make === 'function' ? make(at) : make);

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

export function createPariStore(depsOf: (connection: Connection | null) => FlowDeps = browserDeps) {
  let run = 0;
  /** The last signature, with the ticket it belongs to: checked again only for that ticket. */
  let signed: Readonly<{ key: string | null; signature: string }> | null = null;
  return create<State>((set, get) => {
    const settle = async (signature: string | null, key: string | null) => {
      if (!signature) return set({ phase: 'settled', outcome: { kind: 'unknown', signature: null } });
      signed = { key, signature };
      set({ phase: 'following', outcome: { kind: 'sent', signature } });
      const landed = await followPari(depsOf(null), signature);
      if (get().key !== key) return;
      set({ phase: 'settled', outcome: { kind: landed === 'landed' ? 'done' : landed, signature } });
    };
    return {
      key: null,
      make: null,
      built: null,
      refusal: null,
      reason: '',
      phase: 'idle',
      outcome: null,

      prepare: async (make, key) => {
        // What is being signed or sent holds still, whoever asks.
        if (LOCKED.has(get().phase)) return;
        const mine = ++run;
        if (!make || !key) return set({ key: null, make: null, built: null, refusal: null, reason: '', phase: 'idle', outcome: null });
        set({ key, make, built: null, refusal: null, reason: '', phase: 'building', outcome: null });
        const env = depsOf(null);
        // Made at this moment; a form that no longer stands (its minutes passed) says so on the screen, not here.
        const build = () => {
          const body = bodyOf(make, Math.floor(env.now() / 1000));
          return body ? buildPari(env, body) : null;
        };
        let built = await build();
        // A price that aged while the ticket was built is asked for afresh once, as the line says.
        if (mine === run && built && !built.ok && built.refusal === 'aged') built = await build();
        if (mine !== run) return;
        if (!built) return set({ phase: 'idle' });
        set(built.ok ? { built: { ticket: built.ticket, seal: built.seal, at: built.at, signableMs: built.signableMs }, phase: 'ready' } : { refusal: built.refusal, reason: built.reason, phase: 'idle' });
      },

      confirm: async (connection) => {
        const { built, make, key, phase } = get();
        if (!built || !make || phase !== 'ready') return;
        const env = depsOf(connection);
        // Aged bytes are built afresh, a new bet's minutes counted from now.
        if (!pariFresh(built, env.now())) return void get().prepare(make, key);
        const mine = ++run;
        set({ phase: 'wallet', refusal: null, reason: '' });
        const sent = await signAndSendPari(
          {
            ...env,
            sign: async (unsigned) => {
              const answer = await env.sign(unsigned);
              if (answer.ok && mine === run) set({ phase: 'sending' });
              return answer;
            },
          },
          built,
        );
        if (mine !== run) return;
        if (sent.kind === 'refused') {
          set({ phase: 'idle', built: null, refusal: sent.refusal, reason: sent.reason });
          // Bytes that aged are built afresh at once; bytes the wallet moved to another blockhash wait for the person to
          // ask for a new ticket (the line says so). The old bytes are never sent again.
          if (sent.refusal === 'aged' && refusalRebuilds(sent.refusal)) void get().prepare(make, key);
          return;
        }
        await settle(sent.signature, key);
      },

      recheck: async () => {
        const { key, phase } = get();
        if (!signed || signed.key !== key || phase === 'following') return;
        await settle(signed.signature, key);
      },

      again: () => {
        // Leaving a screen while the wallet is open or the bytes travel does not drop them: the move finishes and says how.
        if (LOCKED.has(get().phase)) return;
        ++run;
        signed = null;
        set({ key: null, make: null, built: null, refusal: null, reason: '', phase: 'idle', outcome: null });
      },
    };
  });
}

/** A new bet's form. */
export const useOpenTicket = createPariStore();
/** A bet's own page and its row in «Mine»: a stake, a start, a result, a claim, a refund. */
export const usePariTicket = createPariStore();
/** A coin creator's one-tap graduation bet on Launch's success screen. */
export const useCreatorBetTicket = createPariStore();

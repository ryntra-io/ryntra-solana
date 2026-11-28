import { create } from 'zustand';
import { citySigner } from '../app-bridge/route.ts';
import type { HoldFill } from './hold-fill.ts';

/*
 * Who asks: the launch form of the Conviction Pool's screens, once the launch lands, with the fill the agent's sentence
 * left (`./hold-fill.ts`, `byAgent`) — `useAgentLadder.getState().ask(connection, { coin: mint, fill })`; the coin's own
 * «Hold & believe» the same way for a coin already held. Those screens are their own task's; this store is what they call.
 */
/**
 * «Launch me a token Kite and hold my coins above 2x until summer» — and the agent does the rest: the window's half of
 * the ladder the agent puts in by itself (`lib/conviction-auto/**`, the door `/api/bots/conviction-auto`). The person
 * signs once — her coins and the SOL for the rent into her own smart account's vault, under a policy the chain holds —
 * and from then the agent watches the coin: when it reaches its pool, the agent makes the pool where it is not there,
 * puts the ladder in and locks it, with no signature of hers. On screen it is one line; «Stop» is one more
 * signature, and everything — the ladder with its lock — comes back to her wallet. The line's words are the screen's
 * (`terminal/agents/ladder-words.ts`).
 *
 * The launch form takes the fill (`./hold-fill.ts`): once the launch lands, `ask(connection, { coin, fill })` asks the
 * one approval. A door that answers closed leaves the form's own way — the person puts the ladder in herself once the
 * coin is on its pool. Nothing here holds a key or builds a transaction.
 */

export type AgentLadderStatus = 'partial' | 'checking' | 'watching' | 'standing' | 'stopping' | 'stopped';

export type AgentLadderRow = Readonly<{
  key: string;
  cluster: "devnet" | "mainnet";
  coin: string;
  symbol: string;
  status: AgentLadderStatus;
  line: string;
  x: number;
  lockMonths: number;
  /** Whether anything of the ladder is still in the vault to take back; null — not read. */
  left: boolean | null;
}>;

/** The ladders a screen shows: the agent's at work, and any with something left to take back. */
export const agentLadderShown = (row: Pick<AgentLadderRow, 'status' | 'left'>): boolean => row.status !== 'stopped' || row.left === true;

/** What the door's `review` takes for a fill: the coin, the engine's multiple and lock, the holder's sum where it was said. */
export function ladderAsk(coin: string, fill: Pick<HoldFill, 'x' | 'lockMonths' | 'amount'>): Readonly<{ coin: string; x: number; lockMonths: number; amount?: string }> {
  return { coin, x: fill.x, lockMonths: fill.lockMonths, ...(fill.amount ? { amount: fill.amount } : {}) };
}

export type AgentLadderPhase = 'idle' | 'building' | 'wallet' | 'sending' | 'done';
/** `closed` — the door does not take ladders here: the form's own way stands. */
export type AgentLadderNotice = 'cancelled' | 'failed' | 'partial' | 'checking' | 'closed' | null;

type Connection = Readonly<{ wallet: unknown; address: string }>;
type Answer<T> = (T & { ok: true }) | Readonly<{ ok: false; code: string | null }>;

async function post<T>(body: Record<string, unknown>): Promise<Answer<T>> {
  try {
    const response = await fetch('/api/bots/conviction-auto', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
    const json = (await response.json().catch(() => null)) as (T & { ok?: boolean; code?: unknown; error?: { code?: unknown } }) | null;
    if (response.ok && json?.ok) return json as T & { ok: true };
    const code = typeof json?.error?.code === 'string' ? json.error.code : typeof json?.code === 'string' ? json.code : null;
    return { ok: false, code };
  } catch {
    return { ok: false, code: null };
  }
}

async function proven(connection: Connection): Promise<'ok' | 'cancelled' | 'failed'> {
  const { proveWallet } = await import('../trade/proof.ts');
  const proof = await proveWallet({ wallet: connection.wallet as string, address: connection.address });
  return proof.ok ? 'ok' : proof.state === 'declined' ? 'cancelled' : 'failed';
}

async function signAll(connection: Connection, unsigned: readonly string[], cluster: 'devnet' | 'mainnet'): Promise<readonly string[] | 'cancelled'> {
  const chain = cluster === 'devnet' ? 'solana:devnet' : 'solana:mainnet';
  const signed = await citySigner.signTransactions({ wallet: connection.wallet as never, address: connection.address, unsignedWireBase64: [...unsigned], chain } as never);
  return signed.ok ? (signed as { signedWireBase64: readonly string[] }).signedWireBase64 : 'cancelled';
}

type Store = {
  phase: AgentLadderPhase;
  notice: AgentLadderNotice;
  rows: readonly AgentLadderRow[] | null;
  stopping: string | null;
  ask: (connection: Connection, input: Readonly<{ coin: string; fill: Pick<HoldFill, 'x' | 'lockMonths' | 'amount'> }>) => Promise<AgentLadderNotice | 'done'>;
  /** The rest of an approval that landed in part: the policy, signed once more. */
  resume: (connection: Connection, key: string) => Promise<void>;
  load: (owner: string) => Promise<void>;
  stop: (connection: Connection, key: string) => Promise<void>;
};

export const useAgentLadder = create<Store>((set, get) => ({
  phase: 'idle',
  notice: null,
  rows: null,
  stopping: null,
  async ask(connection, input) {
    if (get().phase !== 'idle' && get().phase !== 'done') return null;
    set({ phase: 'building', notice: null });
    const done = (notice: AgentLadderNotice) => {
      set({ phase: 'idle', notice });
      return notice;
    };
    const proof = await proven(connection);
    if (proof !== 'ok') return done(proof);
    const built = await post<{ key: string; cluster: 'devnet' | 'mainnet'; transactions: string[] }>({ action: 'review', owner: connection.address, ...ladderAsk(input.coin, input.fill) });
    if (!built.ok) return done(built.code === 'LADDER_CLOSED' ? 'closed' : 'failed');
    set({ phase: 'wallet' });
    const signed = await signAll(connection, built.transactions, built.cluster);
    if (signed === 'cancelled') return done('cancelled');
    set({ phase: 'sending' });
    const sent = await post<{ signatures: string[] }>({ action: 'submit', owner: connection.address, key: built.key, signed });
    void get().load(connection.address);
    if (!sent.ok) return done(sent.code === 'LADDER_PARTIAL' ? 'partial' : sent.code === 'LADDER_CHECKING' ? 'checking' : 'failed');
    set({ phase: 'done' });
    return 'done';
  },
  async resume(connection, key) {
    if (get().stopping) return;
    set({ stopping: key, notice: null });
    try {
      if ((await proven(connection)) !== 'ok') return void set({ notice: 'cancelled' });
      const built = await post<{ key: string; cluster: 'devnet' | 'mainnet'; transactions: string[] }>({ action: 'review', owner: connection.address, resume: key });
      if (!built.ok) return void set({ notice: 'failed' });
      if (built.transactions.length) {
        const signed = await signAll(connection, built.transactions, built.cluster);
        if (signed === 'cancelled') return void set({ notice: 'cancelled' });
        const sent = await post({ action: 'submit', owner: connection.address, key, signed });
        if (!sent.ok) set({ notice: sent.code === 'LADDER_CHECKING' ? 'checking' : 'failed' });
      }
    } finally {
      set({ stopping: null });
      void get().load(connection.address);
    }
  },
  async load(owner) {
    const status = await post<{ ladders: AgentLadderRow[] }>({ action: 'status', owner });
    if (status.ok) set({ rows: status.ladders });
  },
  async stop(connection, key) {
    if (get().stopping) return;
    set({ stopping: key, notice: null });
    try {
      if ((await proven(connection)) !== 'ok') return void set({ notice: 'cancelled' });
      const built = await post<{ transactions: string[] }>({ action: 'stop', owner: connection.address, key });
      if (!built.ok) return void set({ notice: 'failed' });
      if (built.transactions.length) {
        const cluster = get().rows?.find((row) => row.key === key)?.cluster ?? 'mainnet';
        const signed = await signAll(connection, built.transactions, cluster);
        if (signed === 'cancelled') {
          await post({ action: 'relay', owner: connection.address, key, signed: [], cancelled: true });
          return void set({ notice: 'cancelled' });
        }
        const sent = await post({ action: 'relay', owner: connection.address, key, signed });
        if (!sent.ok) set({ notice: sent.code === 'LADDER_CHECKING' ? 'checking' : 'failed' });
      }
    } finally {
      set({ stopping: null });
      void get().load(connection.address);
    }
  },
}));

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __agentLadder: useAgentLadder });

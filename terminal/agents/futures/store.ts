import { create } from 'zustand';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { citySigner } from '@/city/lib/app-bridge/route';
import type { AgentCardJson, PlanModeJson, ReviewBody } from './model';

/**
 * The futures agent from the browser: her agents read for her proven wallet, turned on and stopped — each with one
 * prompt of her wallet through the city's one door to a signature (`city/lib/app-bridge/route.ts`). The server builds,
 * seals and relays; it holds no key here. Before the wallet sees anything the bytes are read here: she pays, and only
 * the programs of this job are called.
 */

export type Who = Readonly<{ wallet: string; owner: string }>;
/** `home` — her stop brought everything back in its own signature; `stopped` — it closed a position, the money follows. */
export type Outcome = Readonly<{ kind: 'on' | 'stopped' | 'home' }> |Readonly<{ kind: 'walletNo' }> | Readonly<{ kind: 'refused'; reason: string }> | Readonly<{ kind: 'unreachable' }>;
export type ReadState = 'idle' | 'reading' | 'locked' | 'failed' | 'ready';

type Store = {
  owner: string | null;
  agents: readonly AgentCardJson[] | null;
  read: ReadState;
  busy: 'enable' | 'stop' | null;
  /** The policy of the agent whose stop is on its way. */
  stopping: string | null;
  outcome: Outcome | null;
  load: (owner: string | null) => Promise<void>;
  unlock: (who: Who) => Promise<void>;
  enable: (who: Who, body: ReviewBody) => Promise<Outcome>;
  stop: (who: Who, policy: string) => Promise<Outcome>;
  /** «Trade from the day's plan» and the price check's gap for one agent: her proven wallet, nothing signed or moved. */
  setPlan: (who: Who, policy: string, plan: PlanModeJson) => Promise<boolean>;
  /** The policy of the agent whose settings are on their way. */
  saving: string | null;
  clear: () => void;
};

const HEADERS = { 'Content-Type': 'application/json' };

async function post<T>(url: string, body: unknown): Promise<Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; status: number; reason: string }>> {
  try {
    const response = await fetch(url, { method: 'POST', headers: HEADERS, body: JSON.stringify(body), cache: 'no-store' });
    const value = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
    if (!response.ok || !value) return { ok: false, status: response.status, reason: value?.error?.message ?? 'Refused.' };
    return { ok: true, value };
  } catch {
    return { ok: false, status: 0, reason: 'Unreachable.' };
  }
}

const SSA = 'SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG';
const PHOENIX = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const BUDGET = new Set([SSA, PHOENIX, SYSTEM, TOKEN, ATA]);

/**
 * The bytes before her wallet sees them: each paid by her, calling only the smart account, Phoenix, the token and system
 * programs — and the registration only Phoenix, with her and Phoenix's onboarder its two signers.
 */
export function bytesOk(owner: string, wires: readonly string[], register: string | null): boolean {
  const read = (wire: string) => {
    try {
      return VersionedTransaction.deserialize(Uint8Array.from(atob(wire), (c) => c.charCodeAt(0)));
    } catch {
      return null;
    }
  };
  const key = new PublicKey(owner);
  for (const wire of wires) {
    const tx = read(wire);
    if (!tx || !tx.message.staticAccountKeys[0]?.equals(key) || tx.message.header.numRequiredSignatures !== 1) return false;
    const programs = tx.message.compiledInstructions.map((ix) => tx.message.staticAccountKeys[ix.programIdIndex]?.toBase58() ?? '');
    if (programs.some((program) => !BUDGET.has(program))) return false;
  }
  if (register) {
    const tx = read(register);
    if (!tx || !tx.message.staticAccountKeys[0]?.equals(key) || tx.message.header.numRequiredSignatures !== 2) return false;
    if (tx.message.compiledInstructions.some((ix) => tx.message.staticAccountKeys[ix.programIdIndex]?.toBase58() !== PHOENIX)) return false;
  }
  return true;
}

const prove = async (who: Who) => (await import('@/city/lib/trade/proof')).proveWallet({ wallet: who.wallet, address: who.owner });
const failed = (status: number, reason: string): Outcome => (status === 0 || status >= 500 ? { kind: 'unreachable' } : { kind: 'refused', reason });

export const useFuturesAgent = create<Store>((set, get) => ({
  owner: null,
  agents: null,
  read: 'idle',
  busy: null,
  stopping: null,
  saving: null,
  outcome: null,
  async load(owner) {
    if (!owner) return set({ owner: null, agents: null, read: 'idle' });
    if (get().owner !== owner) set({ owner, agents: null, read: 'reading' });
    const answer = await post<{ agents: AgentCardJson[] }>('/api/agents/futures', { owner });
    if (get().owner !== owner) return;
    if (answer.ok) return set({ agents: answer.value.agents, read: 'ready' });
    set({ read: answer.status === 401 || answer.status === 403 ? 'locked' : answer.status === 404 ? 'ready' : 'failed', ...(answer.status === 404 ? { agents: [] } : {}) });
  },
  async unlock(who) {
    const proof = await prove(who).catch(() => ({ ok: false as const }));
    if (proof.ok) await get().load(who.owner);
  },
  async enable(who, body) {
    if (get().busy) return { kind: 'refused', reason: '' };
    set({ busy: 'enable', outcome: null });
    const done = (outcome: Outcome) => {
      set({ busy: null, outcome });
      return outcome;
    };
    const proof = await prove(who).catch(() => ({ ok: false as const, state: 'failed' as const, message: '' }));
    if (!proof.ok) return done(proof.state === 'declined' ? { kind: 'walletNo' } : { kind: 'unreachable' });
    const built = await post<{ register: string | null; transactions: string[]; ticket: string; record: { owner: string } }>('/api/agents/futures/review', body);
    if (!built.ok) return done(failed(built.status, built.reason));
    const { register, transactions, ticket } = built.value;
    if (built.value.record.owner !== who.owner || !bytesOk(who.owner, transactions, register)) return done({ kind: 'refused', reason: 'not the budget shown' });
    const all = register ? [register, ...transactions] : transactions;
    const signed = await citySigner.signTransactions({ wallet: who.wallet, address: who.owner, unsignedWireBase64: all, chain: 'solana:mainnet' });
    if (!signed.ok) return done({ kind: 'walletNo' });
    const signedRegister = register ? signed.signedWireBase64[0]! : null;
    const signedRest = register ? signed.signedWireBase64.slice(1) : signed.signedWireBase64;
    const sent = await post<{ signatures: string[] }>('/api/agents/futures/submit', { owner: who.owner, ticket, register: signedRegister, signed: signedRest });
    if (!sent.ok) return done(failed(sent.status, sent.reason));
    void get().load(who.owner);
    return done({ kind: 'on' });
  },
  async stop(who, policy) {
    if (get().busy) return { kind: 'refused', reason: '' };
    set({ busy: 'stop', stopping: policy, outcome: null });
    const done = (outcome: Outcome) => {
      set({ busy: null, stopping: null, outcome });
      return outcome;
    };
    const built = await post<{ transactions: string[]; ticket: string; closes: boolean }>('/api/agents/futures/stop', { owner: who.owner, policy });
    if (!built.ok) return done(failed(built.status, built.reason));
    if (!bytesOk(who.owner, built.value.transactions, null)) return done({ kind: 'refused', reason: 'not the stop shown' });
    const signed = await citySigner.signTransactions({ wallet: who.wallet, address: who.owner, unsignedWireBase64: built.value.transactions, chain: 'solana:mainnet' });
    if (!signed.ok) return done({ kind: 'walletNo' });
    const sent = await post<{ signatures: string[] }>('/api/agents/futures/stop/submit', { owner: who.owner, ticket: built.value.ticket, signed: signed.signedWireBase64 });
    if (!sent.ok) return done(failed(sent.status, sent.reason));
    void get().load(who.owner);
    return done({ kind: built.value.closes ? 'stopped' : 'home' });
  },
  async setPlan(who, policy, plan) {
    if (get().saving) return false;
    set({ saving: policy });
    const proof = await prove(who).catch(() => ({ ok: false as const }));
    const saved = proof.ok ? await post<{ plan: PlanModeJson }>('/api/agents/futures/plan', { owner: who.owner, policy, plan }) : null;
    set({ saving: null });
    if (!saved?.ok) return false;
    void get().load(who.owner);
    return true;
  },
  clear: () => set({ outcome: null }),
}));

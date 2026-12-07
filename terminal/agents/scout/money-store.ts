import { create } from 'zustand';
import { proveWallet, type ProofOutcome } from '../../../city/lib/trade/proof.ts';
import type { AgentBudget } from '../../../lib/mandate/budget.ts';
import { SCOUT_MONEY_PATH, budgetCardsOf, type ScoutBudgetCard, type ScoutSign } from './money.ts';

/**
 * The Scout with money in the browser: her budgets where the engine keeps them (`GET /api/scout/money`, with her wallet
 * proven by one signed message — no transaction), and her start, stop and freeze through `./money.ts`, loaded on the tap.
 * Her wallet signs; the server builds and relays.
 */

export type ScoutMoneyStatus = 'idle' | 'reading' | 'ready' | 'proof' | 'proving' | 'failed';
export type ScoutMoneyNote = 'started' | 'partial' | 'declined' | 'failed' | 'already' | 'budget' | 'stopped' | 'rest' | 'nothing' | null;

type Connection = Readonly<{ wallet: string; address: string }>;
type Answer = Readonly<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export type ScoutMoneyEnv = Readonly<{
  fetch: (url: string, init?: RequestInit) => Promise<Answer>;
  prove: (connection: Connection) => Promise<ProofOutcome>;
  sign: ScoutSign;
}>;

let env: ScoutMoneyEnv = {
  fetch: (url, init) => fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init, headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } }),
  prove: proveWallet,
  sign: async (args) => (await import('../../../city/lib/app-bridge/route.ts')).citySigner.signTransactions(args),
};

/** Swap what the store reaches: for tests, and nothing else. */
export function setScoutMoneyEnv(next: Partial<ScoutMoneyEnv>): void {
  env = { ...env, ...next };
}

type Store = {
  owner: string | null;
  status: ScoutMoneyStatus;
  cards: readonly ScoutBudgetCard[];
  /** Whether a new budget is taken on this deployment, as the server says; true until read. */
  open: boolean;
  note: ScoutMoneyNote;
  /** What a verb is busy with: `start`, or a budget's policy. */
  busy: string | null;
  follow: (owner: string | null) => Promise<void>;
  prove: (connection: Connection) => Promise<boolean>;
  start: (connection: Connection, budget: AgentBudget) => Promise<boolean>;
  stop: (connection: Connection, card: Pick<ScoutBudgetCard, 'policy' | 'review'>) => Promise<void>;
  freeze: (connection: Connection, policy: string, frozen: boolean) => Promise<void>;
};

let round = 0;

export const useScoutMoney = create<Store>((set, get) => {
  /** Proven once, then the verb once more when the proof lapsed: nothing was relayed before the 401. */
  const proven = async <T extends Readonly<{ kind: string }>>(connection: Connection, run: () => Promise<T>): Promise<T | null> => {
    if (get().status === 'proof' && !(await get().prove(connection))) return null;
    const first = await run();
    if (first.kind !== 'proof') return first;
    set({ status: 'proof' });
    if (!(await get().prove(connection))) return null;
    return run();
  };

  return {
    owner: null,
    status: 'idle',
    cards: [],
    open: true,
    note: null,
    busy: null,

    follow: async (owner) => {
      const my = ++round;
      if (!owner) {
        set({ owner: null, status: 'idle', cards: [], note: null });
        return;
      }
      set({ owner, status: 'reading', ...(get().owner !== owner ? { cards: [], note: null } : {}) });
      const answer = await env.fetch(`${SCOUT_MONEY_PATH}?${new URLSearchParams({ address: owner })}`).catch(() => null);
      if (my !== round) return;
      if (answer?.status === 401) {
        set({ status: 'proof' });
        return;
      }
      const body = answer?.ok ? await answer.json().catch(() => null) : null;
      if (!body || typeof body !== 'object') {
        set({ status: 'failed' });
        return;
      }
      set({ status: 'ready', cards: budgetCardsOf(body), open: (body as { open?: unknown }).open !== false });
    },

    prove: async (connection) => {
      if (get().status === 'proving') return false;
      set({ status: 'proving', note: null });
      const proof = await env.prove(connection);
      if (get().owner !== connection.address) return false;
      if (!proof.ok) {
        set({ status: 'proof', note: proof.state === 'declined' ? 'declined' : 'failed' });
        return false;
      }
      await get().follow(connection.address);
      return get().status === 'ready';
    },

    start: async (connection, budget) => {
      if (get().busy) return false;
      set({ busy: 'start', note: null });
      try {
        const money = await import('./money.ts');
        const deps = { fetch: env.fetch, sign: env.sign };
        const outcome = await proven(connection, () => money.startScout(connection, budget, deps));
        if (!outcome) return false;
        if (outcome.kind === 'started') {
          await get().follow(connection.address);
          set({ note: 'started' });
          return true;
        }
        set({ note: outcome.kind === 'partial' ? 'partial' : outcome.kind === 'declined' ? 'declined' : outcome.kind === 'refused' ? (outcome.code === 'ALREADY' ? 'already' : outcome.code === 'BUDGET' ? 'budget' : 'failed') : 'failed' });
        if (outcome.kind === 'partial') await get().follow(connection.address);
        return false;
      } finally {
        set({ busy: null });
      }
    },

    stop: async (connection, card) => {
      if (get().busy) return;
      set({ busy: card.policy, note: null });
      try {
        const money = await import('./money.ts');
        const deps = { fetch: env.fetch, sign: env.sign };
        const outcome = await proven(connection, () => money.stopScout(connection, card.policy, deps, card.review));
        if (outcome) set({ note: outcome.kind === 'stopped' ? (outcome.rest ? 'rest' : 'stopped') : outcome.kind === 'nothing' ? 'nothing' : outcome.kind === 'declined' ? 'declined' : 'failed' });
        /* Built or not, her budget was frozen first: the screen says what stands now. */
        await get().follow(connection.address);
      } finally {
        set({ busy: null });
      }
    },

    freeze: async (connection, policy, frozen) => {
      if (get().busy) return;
      set({ busy: policy, note: null });
      try {
        const money = await import('./money.ts');
        const outcome = await proven(connection, () => money.freezeScout(connection, policy, frozen, { fetch: env.fetch }));
        if (outcome && outcome.kind !== 'done') set({ note: 'failed' });
        await get().follow(connection.address);
      } finally {
        set({ busy: null });
      }
    },
  };
});

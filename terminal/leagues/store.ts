import { create } from 'zustand';
import { proveWallet, type ProofOutcome } from '../../city/lib/trade/proof.ts';
import type { LeagueBoardResponse, LeagueKind } from '../../lib/leagues/model.ts';
import { parseBoardResponse, type JoinStatus, type LeaguesStatus } from './view.ts';

type FetchAnswer = Readonly<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export type LeaguesEnv = Readonly<{
  fetch: (url: string, init?: RequestInit) => Promise<FetchAnswer>;
  prove: (connection: Readonly<{ wallet: string; address: string }>) => Promise<ProofOutcome>;
}>;

let env: LeaguesEnv = {
  fetch: (url, init) =>
    fetch(url, {
      ...init,
      cache: 'no-store',
      headers: { accept: 'application/json', ...(init?.headers ?? {}) },
    }),
  prove: proveWallet,
};

/** Swap client IO for unit tests only. */
export function setLeaguesEnv(next: Partial<LeaguesEnv>): void {
  env = { ...env, ...next };
}

type Store = {
  league: LeagueKind;
  seasonId: string | null;
  wallet: string | null;
  status: LeaguesStatus;
  board: LeagueBoardResponse | null;
  joinStatus: JoinStatus;
  joinError: 'failed' | 'declined' | null;
  read: (params: Readonly<{ league: LeagueKind; seasonId: string | null; wallet: string | null; force?: boolean }>) => Promise<void>;
  join: (connection: Readonly<{ wallet: string; address: string }>, league: LeagueKind, seasonId: string | null) => Promise<boolean>;
};

let ticket = 0;

export const useLeaguesStore = create<Store>((set, get) => ({
  league: 'traders',
  seasonId: null,
  wallet: null,
  status: 'idle',
  board: null,
  joinStatus: 'idle',
  joinError: null,

  read: async ({ league, seasonId, wallet, force = false }) => {
    const prev = get();
    const sameQuery = prev.league === league && prev.seasonId === seasonId && prev.wallet === wallet;
    if (sameQuery && !force && prev.status === 'reading') return;
    const my = ++ticket;
    set({
      league,
      seasonId,
      wallet,
      status: 'reading',
      joinError: null,
      /* Clear board only when switching league or season so wallet connection does not flash empty bones. */
      ...(prev.league === league && prev.seasonId === seasonId ? {} : { board: null }),
    });

    const query = new URLSearchParams({ league });
    if (seasonId) query.set('season', seasonId);
    if (wallet) query.set('wallet', wallet);

    let answer: FetchAnswer;
    try {
      answer = await env.fetch(`/api/leagues?${query.toString()}`);
    } catch {
      if (my === ticket) set({ status: 'failed' });
      return;
    }
    if (my !== ticket) return;

    let parsed: LeagueBoardResponse | null = null;
    if (answer.ok) {
      try {
        parsed = parseBoardResponse(await answer.json());
      } catch {
        parsed = null;
      }
    }
    if (my !== ticket) return;
    if (!parsed) set({ status: 'failed' });
    else set({ status: 'ready', board: parsed });
  },

  join: async (connection, league, seasonId) => {
    if (get().joinStatus === 'joining') return false;
    set({ joinStatus: 'joining', joinError: null });
    const proof = await env.prove(connection);
    if (!proof.ok) {
      set({ joinStatus: 'failed', joinError: proof.state === 'declined' ? 'declined' : 'failed' });
      return false;
    }
    try {
      const answer = await env.fetch('/api/leagues/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ league }),
      });
      if (!answer.ok) {
        set({ joinStatus: 'failed', joinError: 'failed' });
        return false;
      }
      set({ joinStatus: 'idle', joinError: null });
      /* Avoid overwriting a newly selected league, season, or switched wallet if state changed while signing. */
      const cur = get();
      if (cur.league === league && cur.seasonId === seasonId && cur.wallet === connection.address) {
        await cur.read({ league, seasonId, wallet: connection.address, force: true });
      }
      return true;
    } catch {
      set({ joinStatus: 'failed', joinError: 'failed' });
      return false;
    }
  },
}));

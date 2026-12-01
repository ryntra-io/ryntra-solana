import { create } from 'zustand';
import type { PositionView } from '../../../lib/liquidity/catalog/positions.ts';
import type { ZapReview } from '../../../lib/liquidity/studio/actions.ts';
import { MAX_SIGNABLE_WINDOW_MS } from '../../../lib/solana/blockhash-life.ts';
import { citySigner } from '../app-bridge/route.ts';
import { follow, outcomeOf, reviewFresh, signAndSend, type ActionOutcome, type SignableReview } from '../districts/harbor/flow.ts';
import { useEarn } from './open.ts';
import { pierRepositionBody, type PierGoal, type PierStyle } from './pier.ts';
import { createPierEngine } from './pier-engine.ts';
import { pierFailure, type Connection, type PierNotice, type PierPhase } from './pier-store.ts';
import type { ProBoat, ProGoal } from './pro.ts';
import { createProEngine, type ProExtraReview } from './pro-engine.ts';
import { proFailure, useProPier, type ProNotice, type ProPhase } from './pro-store.ts';
import { useEarnData } from './store.ts';
import { earnWords } from './words.ts';

/**
 * Isolated stores for terminal-only multi-tx position actions (classic DLMM one-ticket Reposition,
 * and DLMM Pro one-ticket Reposition & single-position Zap Out to SOL).
 *
 * Kept separate from `usePier` / `useProPier` v1 target/review types so frozen city components
 * continue consuming strictly their original v1 contracts while sharing the same Wallet Standard
 * signing flow, `useEarn.busy` lock, and partial-landing safety rules.
 */

const BUSY_PHASES: ReadonlySet<PierPhase> = new Set(['reviewing', 'wallet', 'sending']);
const LOCKED_PHASES: ReadonlySet<PierPhase> = new Set(['wallet', 'sending']);

function signableExtra(review: ProExtraReview, receivedAt: number): SignableReview {
  const left = Date.parse(review.expiresAt) - receivedAt;
  return {
    transactions: review.transactions.map((wireBase64) => ({ wireBase64 })) as unknown as SignableReview['transactions'],
    ticket: review.ticket,
    signableMs: Math.max(0, Math.min(MAX_SIGNABLE_WINDOW_MS, Number.isFinite(left) ? left - 5_000 : 0)),
  };
}

/* ----------------------------------------------------- classic DLMM Reposition */

export type PierRepositionTarget = Readonly<{ position: PositionView; style: PierStyle; goal: PierGoal }>;
export type PierRepositionReviewed = Readonly<{ key: string; review: ZapReview; at: number }>;

export function repositionKey(owner: string, target: PierRepositionTarget): string {
  return `reposition:${owner}:${target.position.address}:${target.style}:${target.goal}`;
}

type PierRepositionStore = {
  target: PierRepositionTarget | null;
  reviewed: PierRepositionReviewed | null;
  phase: PierPhase;
  outcome: ActionOutcome | null;
  sent: PierRepositionReviewed | null;
  notice: PierNotice | null;
  prepare: (connection: Connection, target: PierRepositionTarget) => Promise<void>;
  confirm: (connection: Connection) => Promise<void>;
  recheck: (owner: string) => Promise<void>;
  reset: () => void;
};

let pierExtraTicket = 0;

export const usePierReposition = create<PierRepositionStore>((set, get) => {
  const hold = (phase: PierPhase) => {
    set({ phase });
    useEarn.getState().setBusy(LOCKED_PHASES.has(phase));
  };
  const engine = createPierEngine();
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  return {
    target: null,
    reviewed: null,
    phase: 'idle',
    outcome: null,
    sent: null,
    notice: null,

    prepare: async (connection, target) => {
      if (BUSY_PHASES.has(get().phase) || target.position.kind !== 'dlmm') return;
      const key = repositionKey(connection.address, target);
      const mine = ++pierExtraTicket;
      const kept = get().reviewed?.key === key ? get().reviewed : null;
      set({ target, notice: null, outcome: null, reviewed: kept });
      hold('reviewing');
      const body = pierRepositionBody(target.position.pool, target.position.address, connection.address, target.style, target.goal);
      const answer = await engine.zap(body);
      if (mine !== pierExtraTicket) return;
      if (!answer.ok) {
        set({ reviewed: null, notice: { tone: 'error', text: pierFailure(answer.failure.code) } });
        return hold('idle');
      }
      set({ reviewed: { key, review: answer.value, at: Date.now() } });
      hold('idle');
    },

    confirm: async (connection) => {
      const st = get();
      const target = st.target;
      if (!target || BUSY_PHASES.has(st.phase)) return;
      const key = repositionKey(connection.address, target);
      const reviewed = st.reviewed?.key === key ? st.reviewed : null;
      if (!reviewed || !reviewFresh(reviewed.review, reviewed.at, Date.now())) {
        await get().prepare(connection, target);
        if (get().reviewed) set({ notice: { tone: 'warn', text: earnWords().pier.fresh } });
        return;
      }
      const mine = ++pierExtraTicket;
      hold('wallet');
      const outcome = await signAndSend(reviewed.review, reviewed.at, {
        engine,
        now: Date.now,
        sleep,
        sign: async (unsigned) => {
          const signed = await citySigner.signTransactions({
            wallet: connection.wallet,
            address: connection.address,
            unsignedWireBase64: unsigned,
            chain: 'solana:mainnet',
          });
          if (signed.ok && mine === pierExtraTicket) hold('sending');
          return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
        },
      });
      if (mine !== pierExtraTicket) return;
      if (outcome.kind === 'aged') {
        set({ reviewed: null });
        hold('idle');
        await get().prepare(connection, target);
        if (get().reviewed) set({ notice: { tone: 'warn', text: earnWords().pier.fresh } });
        return;
      }
      if (outcome.kind === 'refused') {
        set({ notice: { tone: 'error', text: pierFailure(outcome.code) }, ...(outcome.code === 'WALLET_REFUSED' ? {} : { reviewed: null }) });
        return hold('idle');
      }
      set({ outcome, sent: reviewed, reviewed: null });
      hold(outcome.kind);
      if (outcome.kind === 'done' || outcome.kind === 'partial') {
        void useEarnData.getState().loadPositions(connection.address);
      }
    },

    recheck: async (owner) => {
      const outcome = get().outcome;
      if (outcome?.kind !== 'unknown' || BUSY_PHASES.has(get().phase)) return;
      const mine = ++pierExtraTicket;
      hold('sending');
      const relay = await follow(
        { results: outcome.signatures.map((signature) => ({ signature, state: 'UNKNOWN' as const, reason: null })), settled: false },
        { engine, now: Date.now, sleep, sign: async () => ({ ok: false }), followMs: 20_000 },
      );
      if (mine !== pierExtraTicket) return;
      const next = outcomeOf(relay);
      set({ outcome: next });
      hold(next.kind === 'aged' || next.kind === 'refused' ? 'idle' : next.kind);
      if (next.kind === 'done' || next.kind === 'partial') {
        void useEarnData.getState().loadPositions(owner);
      }
    },

    reset: () => {
      if (LOCKED_PHASES.has(get().phase)) return;
      pierExtraTicket += 1;
      useEarn.getState().setBusy(false);
      set({ target: null, reviewed: null, phase: 'idle', outcome: null, sent: null, notice: null });
    },
  };
});

/* -------------------------------------------- DLMM Pro Reposition & Zap Out */

export type ProExtraTarget =
  | Readonly<{ kind: 'reposition'; boat: ProBoat; style: PierStyle; goal: ProGoal }>
  | Readonly<{ kind: 'zap_out'; boat: ProBoat }>;

export type ProExtraReviewed = Readonly<{ key: string; review: ProExtraReview; at: number }>;

export function proExtraKey(owner: string, target: ProExtraTarget): string {
  return target.kind === 'reposition'
    ? `pro:reposition:${owner}:${target.boat.nftMint}:${target.style}:${target.goal}`
    : `pro:zap_out:${owner}:${target.boat.nftMint}`;
}

type ProExtraStore = {
  target: ProExtraTarget | null;
  reviewed: ProExtraReviewed | null;
  phase: ProPhase;
  outcome: ActionOutcome | null;
  sent: ProExtraReviewed | null;
  notice: ProNotice | null;
  prepare: (connection: Connection, target: ProExtraTarget) => Promise<void>;
  confirm: (connection: Connection) => Promise<void>;
  recheck: (owner: string) => Promise<void>;
  reset: () => void;
};

let proExtraTicket = 0;

export const useProExtra = create<ProExtraStore>((set, get) => {
  const hold = (phase: ProPhase) => {
    set({ phase });
    useEarn.getState().setBusy(LOCKED_PHASES.has(phase));
  };
  const engine = createProEngine();
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  return {
    target: null,
    reviewed: null,
    phase: 'idle',
    outcome: null,
    sent: null,
    notice: null,

    prepare: async (connection, target) => {
      if (BUSY_PHASES.has(get().phase)) return;
      const key = proExtraKey(connection.address, target);
      const mine = ++proExtraTicket;
      const kept = get().reviewed?.key === key ? get().reviewed : null;
      set({ target, notice: null, outcome: null, reviewed: kept });
      hold('reviewing');
      const answer =
        target.kind === 'reposition'
          ? await engine.reposition!({
              owner: connection.address,
              pool: target.boat.pool,
              nftMint: target.boat.nftMint,
              style: target.style,
              goal: target.goal,
            })
          : await engine.zapOut!({
              owner: connection.address,
              pool: target.boat.pool,
              nftMint: target.boat.nftMint,
            });
      if (mine !== proExtraTicket) return;
      if (!answer.ok) {
        set({ reviewed: null, notice: { tone: answer.failure.code === 'NOTHING_TO_DO' ? 'warn' : 'error', text: proFailure(answer.failure.code) } });
        return hold('idle');
      }
      set({ reviewed: { key, review: answer.value, at: Date.now() } });
      hold('idle');
    },

    confirm: async (connection) => {
      const st = get();
      const target = st.target;
      if (!target || BUSY_PHASES.has(st.phase)) return;
      const key = proExtraKey(connection.address, target);
      const reviewed = st.reviewed?.key === key ? st.reviewed : null;
      if (!reviewed || !reviewFresh(signableExtra(reviewed.review, reviewed.at), reviewed.at, Date.now())) {
        await get().prepare(connection, target);
        if (get().reviewed) set({ notice: { tone: 'warn', text: earnWords().pro.fresh } });
        return;
      }
      const mine = ++proExtraTicket;
      hold('wallet');
      const relayEngine = { submit: engine.submitExtra!, status: engine.status };
      const outcome = await signAndSend(signableExtra(reviewed.review, reviewed.at), reviewed.at, {
        engine: relayEngine,
        now: Date.now,
        sleep,
        sign: async (unsigned) => {
          const signed = await citySigner.signTransactions({
            wallet: connection.wallet,
            address: connection.address,
            unsignedWireBase64: unsigned,
            chain: `solana:${reviewed.review.network}`,
          });
          if (signed.ok && mine === proExtraTicket) hold('sending');
          return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
        },
      });
      if (mine !== proExtraTicket) return;
      if (outcome.kind === 'aged') {
        set({ reviewed: null });
        hold('idle');
        await get().prepare(connection, target);
        if (get().reviewed) set({ notice: { tone: 'warn', text: earnWords().pro.fresh } });
        return;
      }
      if (outcome.kind === 'refused') {
        set({ notice: { tone: 'error', text: proFailure(outcome.code) }, ...(outcome.code === 'WALLET_REFUSED' ? {} : { reviewed: null }) });
        return hold('idle');
      }
      set({ outcome, sent: reviewed, reviewed: null });
      hold(outcome.kind);
      if (outcome.kind === 'done' || outcome.kind === 'partial') {
        void useProPier.getState().loadBoats(connection.address, true);
      }
    },

    recheck: async (owner) => {
      const outcome = get().outcome;
      if (outcome?.kind !== 'unknown' || BUSY_PHASES.has(get().phase)) return;
      const mine = ++proExtraTicket;
      hold('sending');
      const relay = await follow(
        { results: outcome.signatures.map((signature) => ({ signature, state: 'UNKNOWN' as const, reason: null })), settled: false },
        { engine: { submit: engine.submitExtra!, status: engine.status }, now: Date.now, sleep, sign: async () => ({ ok: false }), followMs: 20_000 },
      );
      if (mine !== proExtraTicket) return;
      const next = outcomeOf(relay);
      set({ outcome: next });
      hold(next.kind === 'aged' || next.kind === 'refused' ? 'idle' : next.kind);
      if (next.kind === 'done' || next.kind === 'partial') {
        void useProPier.getState().loadBoats(owner, true);
      }
    },

    reset: () => {
      if (LOCKED_PHASES.has(get().phase)) return;
      proExtraTicket += 1;
      useEarn.getState().setBusy(false);
      set({ target: null, reviewed: null, phase: 'idle', outcome: null, sent: null, notice: null });
    },
  };
});

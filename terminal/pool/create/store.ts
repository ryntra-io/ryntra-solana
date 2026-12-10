import { create } from 'zustand';
import { citySigner } from '../../../city/lib/app-bridge/route.ts';
import { createHarborEngine, type GetLike, type HarborEngine } from '../../../city/lib/districts/harbor/engine.ts';
import { follow, outcomeOf, reviewFresh, signAndSend, type ActionOutcome, type SignMany } from '../../../city/lib/districts/harbor/flow.ts';
import { postJson, type EngineResult, type FetchLike } from '../../../city/lib/trade/engine.ts';
import type { CreateReview } from '../../../lib/liquidity/studio/actions.ts';
import { DEFAULT_FEE_BPS, NO_TYPED, createChoice, createFigures, existingPoolOf, isCreateReview, type CreateBody, type CreateCoin, type CreateSide, type CreateTyped } from './model.ts';

/**
 * The state of «Create a pool»: the two coins picked from the wallet, their amounts, the fee, the engine's
 * Review of exactly that (`/api/liquidity/create`, built while the person reads it), and where the action is. One approval
 * of the wallet signs the Review's bytes; the engine's own relay (`/api/liquidity/submit`) sends them once; an answer that
 * never came back is asked of the chain — never sent again. Bytes that aged while the wallet was open are not sent: a
 * fresh Review is built and shown.
 */

export type CreatePhase = 'idle' | 'reviewing' | 'wallet' | 'sending' | 'done' | 'partial' | 'failed' | 'unknown';
export const CREATE_BUSY: ReadonlySet<CreatePhase> = new Set(['reviewing', 'wallet', 'sending']);
export const CREATE_LOCKED: ReadonlySet<CreatePhase> = new Set(['wallet', 'sending']);

export type CreateReviewed = Readonly<{ key: string; body: CreateBody; review: CreateReview; at: number }>;
export type CreateNotice = Readonly<{ tone: 'warn' | 'error'; code: string; pool?: string | null }>;

export type CreateEngine = Pick<HarborEngine, 'submit' | 'status'> & Readonly<{ review: (body: CreateBody) => Promise<EngineResult<CreateReview>> }>;

const REVIEW_MS = 32_000;

export function createCreateEngine(
  fetchImpl: FetchLike & GetLike = ((url: string, init: RequestInit) => fetch(url, { cache: 'no-store', ...init })) as unknown as FetchLike & GetLike,
): CreateEngine {
  const harbor = createHarborEngine(fetchImpl);
  return { submit: harbor.submit, status: harbor.status, review: (body) => postJson<CreateReview>(fetchImpl, '/api/liquidity/create', body, REVIEW_MS) };
}

export type Connection = Readonly<{ wallet: string; address: string }>;
export type CreateEnv = Readonly<{ engine: CreateEngine; sign: (connection: Connection) => SignMany; now: () => number; sleep: (ms: number) => Promise<void> }>;

let env: CreateEnv | null = null;
const browserEnv = (): CreateEnv => ({
  engine: createCreateEngine(),
  sign: (connection) => async (unsigned) => {
    const signed = await citySigner.signTransactions({ wallet: connection.wallet, address: connection.address, unsignedWireBase64: unsigned, chain: 'solana:mainnet' });
    return signed.ok ? { ok: true, signed: signed.signedWireBase64 } : { ok: false };
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
const createEnv = (): CreateEnv => (env ??= browserEnv());

/** Tests and the stand put their own reach here. */
export function setCreateEnv(next: Partial<CreateEnv>): void {
  env = { ...createEnv(), ...next };
}

/** What the form is, from the store and the wallet: the screen and the store ask it the same way. */
export type CreateForm = Readonly<{ owner: string | null; a: CreateCoin | null; b: CreateCoin | null; solFree: bigint | null }>;

type Store = {
  mintA: string | null;
  mintB: string | null;
  typed: CreateTyped;
  feeBps: number;
  reviewed: CreateReviewed | null;
  /** What the last Review kept aside in SOL: the new accounts and the network. */
  reserve: bigint | null;
  phase: CreatePhase;
  outcome: ActionOutcome | null;
  sent: CreateReviewed | null;
  notice: CreateNotice | null;
  pickA: (mint: string) => void;
  pickB: (mint: string) => void;
  setTyped: (side: CreateSide, text: string) => void;
  setFee: (bps: number) => void;
  prepare: (connection: Connection, form: CreateForm) => Promise<void>;
  confirm: (connection: Connection, form: CreateForm) => Promise<void>;
  recheck: () => Promise<void>;
  again: () => void;
};

let ticket = 0;

export const useCreatePool = create<Store>((set, get) => {
  const asked = (form: CreateForm) => {
    const st = get();
    const choice = createChoice(form.owner, form.a, form.b, st.typed, st.feeBps, form.solFree, st.reserve ?? undefined);
    return choice.key && choice.body ? { key: choice.key, body: choice.body } : null;
  };
  const edited = () => {
    ticket += 1;
    return { reviewed: null, notice: null, phase: get().phase === 'reviewing' ? ('idle' as const) : get().phase };
  };
  return {
    mintA: null,
    mintB: null,
    typed: NO_TYPED,
    feeBps: DEFAULT_FEE_BPS,
    reviewed: null,
    reserve: null,
    phase: 'idle',
    outcome: null,
    sent: null,
    notice: null,

    pickA: (mint) => {
      if (CREATE_LOCKED.has(get().phase) || mint === get().mintA) return;
      set({ mintA: mint, ...(mint === get().mintB ? { mintB: null } : {}), typed: { ...get().typed, a: '' }, ...edited() });
    },
    pickB: (mint) => {
      if (CREATE_LOCKED.has(get().phase) || mint === get().mintB) return;
      set({ mintB: mint, ...(mint === get().mintA ? { mintA: null } : {}), typed: { ...get().typed, b: '' }, ...edited() });
    },
    setTyped: (side, text) => {
      if (CREATE_LOCKED.has(get().phase)) return;
      set({ typed: { ...get().typed, [side]: text }, ...edited() });
    },
    setFee: (bps) => {
      if (CREATE_LOCKED.has(get().phase) || bps === get().feeBps) return;
      set({ feeBps: bps, ...edited() });
    },

    prepare: async (connection, form) => {
      if (CREATE_BUSY.has(get().phase)) return;
      const want = asked(form);
      if (!want || !form.a || !form.b) return;
      const mine = ++ticket;
      set({ phase: 'reviewing', notice: null, outcome: null });
      const answer = await createEnv().engine.review(want.body);
      if (mine !== ticket) return;
      if (!answer.ok) return set({ phase: 'idle', reviewed: null, notice: { tone: 'error', code: answer.failure.code, pool: existingPoolOf(answer.failure.code, answer.failure.message) } });
      // An answer that is not a Review is said as one that did not come: nothing on it is drawn or signed.
      if (!isCreateReview(answer.value)) return set({ phase: 'idle', reviewed: null, notice: { tone: 'error', code: 'NETWORK', pool: null } });
      const reserve = createFigures(answer.value, form.a, form.b).reserve;
      set({ phase: 'idle', reviewed: { key: want.key, body: want.body, review: answer.value, at: createEnv().now() }, reserve: reserve > 0n ? reserve : get().reserve });
      // The Review's own reserve can make the SOL on screen more than the wallet holds: then it is not offered for signing.
      if (asked(form)?.key !== want.key) set({ reviewed: null });
    },

    confirm: async (connection, form) => {
      const st = get();
      if (CREATE_BUSY.has(st.phase)) return;
      const want = asked(form);
      const reviewed = want && st.reviewed?.key === want.key ? st.reviewed : null;
      const e = createEnv();
      if (!reviewed || !reviewFresh(reviewed.review, reviewed.at, e.now())) {
        await get().prepare(connection, form);
        if (get().reviewed) set({ notice: { tone: 'warn', code: 'FRESH' } });
        return;
      }
      const mine = ++ticket;
      set({ phase: 'wallet', notice: null });
      const sign = e.sign(connection);
      const outcome = await signAndSend(reviewed.review, reviewed.at, {
        engine: e.engine,
        now: e.now,
        sleep: e.sleep,
        sign: async (unsigned) => {
          const signed = await sign(unsigned);
          if (signed.ok && mine === ticket) set({ phase: 'sending' });
          return signed;
        },
      });
      if (mine !== ticket) return;
      if (outcome.kind === 'aged') {
        set({ phase: 'idle', reviewed: null });
        await get().prepare(connection, form);
        if (get().reviewed) set({ notice: { tone: 'warn', code: 'FRESH' } });
        return;
      }
      if (outcome.kind === 'refused') return set({ phase: 'idle', notice: { tone: 'error', code: outcome.code }, ...(outcome.code === 'WALLET_REFUSED' ? {} : { reviewed: null }) });
      set({ phase: outcome.kind, outcome, sent: reviewed, reviewed: null });
    },

    recheck: async () => {
      const outcome = get().outcome;
      if (outcome?.kind !== 'unknown' || CREATE_BUSY.has(get().phase)) return;
      const mine = ++ticket;
      set({ phase: 'sending' });
      const e = createEnv();
      const relay = await follow(
        { results: outcome.signatures.map((signature) => ({ signature, state: 'UNKNOWN' as const, reason: null })), settled: false },
        { engine: e.engine, now: e.now, sleep: e.sleep, sign: async () => ({ ok: false }), followMs: 20_000 },
      );
      if (mine !== ticket) return;
      const next = outcomeOf(relay);
      set({ outcome: next, phase: next.kind === 'aged' || next.kind === 'refused' ? 'idle' : next.kind });
    },

    again: () => {
      if (CREATE_BUSY.has(get().phase)) return;
      ticket += 1;
      const landed = get().outcome?.kind === 'done';
      set({ phase: 'idle', outcome: null, sent: null, reviewed: null, notice: null, ...(landed ? { typed: NO_TYPED, mintA: null, mintB: null, reserve: null } : {}) });
    },
  };
});

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __createPool: useCreatePool });

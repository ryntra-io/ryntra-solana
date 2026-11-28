/**
 * «Earn» from the private balance, as the Earn screen holds it: which flow runs, which step it is on, and how
 * it ended. The order is `lib/privacy/earn/flow.ts`; this file hands it the real pieces:
 * - the private balance's own store (`usePrivate`: «Open», «Return», «Hide» — the rules before money, the stages, the
 *   re-read, the keys in this tab only);
 * - the pool's own store as the Earn engine runs it (`usePier`: its Review and its one approval, its card for every
 *   outcome — nothing of it is changed here);
 * - the wallet's balances through the private balance's relay (`lib/privacy/earn/read.ts`).
 * Nothing here builds a transaction, holds a key or keeps anything in storage.
 */

import { create } from 'zustand';
import type { PositionView } from '@/lib/liquidity/catalog/positions';
import type { ActionOutcome } from '@/city/lib/districts/harbor/flow';
import { targetKey, usePier, type Connection, type PierTarget } from '@/city/lib/earn/pier-store';
import type { ProBoat, ProPier } from '@/city/lib/earn/pro';
import { proNetwork, useProPier } from '@/city/lib/earn/pro-store';
import { useWallet } from '@/city/lib/trade/wallet';
import { againOf, addFromPrivate, backToPrivate, hideAgain, type Deps, type EarnEnd, type PoolEnd } from '@/lib/privacy/earn/flow';
import { walletMints, type Coin, type EarnFlow, type EarnStep } from '@/lib/privacy/earn/plan';
import { ringTakes, snapshotOf } from '@/lib/privacy/earn/read';
import type { Ctx } from '@/lib/privacy/flows';
import { PRIVATE_CHAIN, RING_SOL } from '@/lib/privacy/network';
import { loadPrivate } from '@/lib/privacy/sdk.client';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { holdForPrivateFlow } from './held';
import { holdsProTarget, proMints, proReviewKeyOf, proTargetOf, type ProPress } from './pro-press';

/** The network the Earn engine builds and signs its pool actions for. */
export const POOL_CHAIN = 'solana:mainnet';

let ctx: Ctx | null = null;
const context = async () => (ctx ??= await loadPrivate());

/** The engine's outcome as the flow reads it: landed, in part, not known yet, or nothing landed. */
export function poolEndOf(outcome: ActionOutcome | null): PoolEnd {
  if (!outcome) return { kind: 'stopped' };
  if (outcome.kind === 'done' || outcome.kind === 'partial') return { kind: outcome.kind, signatures: outcome.signatures };
  if (outcome.kind === 'unknown') return { kind: 'unknown' };
  return { kind: 'stopped' };
}

/** Whether the pool's store holds exactly the target pressed: the same pool, or the same position. */
export function holdsTarget(pier: Readonly<{ pool: { address: string } | null; boat: { address: string } | null; target: PierTarget | null }>, target: PierTarget, pool: string | null): boolean {
  if (target.kind === 'add') return pier.target?.kind === 'add' && pier.boat === null && pier.pool?.address === pool;
  return pier.boat?.address === target.position.address && (pier.target === null || (pier.target.kind === target.kind && 'position' in pier.target && pier.target.position.address === target.position.address));
}

/** Whether the Review in the pool's store is of the target pressed — its key names the owner and the pool or position. */
function reviewOf(owner: string, target: PierTarget, pool: string | null): boolean {
  const key = usePier.getState().reviewed?.key ?? null;
  if (!key) return false;
  return target.kind === 'add' ? key.startsWith(`zap:${owner}:${pool}:`) : key === targetKey(owner, target);
}

/**
 * The pool's own flow, run to its end — for the target pressed only: before its Review and before its signature the
 * pool's store must hold that very pool or position, or nothing is signed (`MOVED`). Its Review when it has none for this
 * target, then its one approval. A Review that aged before the signature is built again by the engine itself — then it
 * is signed once more, never twice landed.
 */
async function runPool(connection: Connection, target: PierTarget, pool: string | null): Promise<PoolEnd> {
  for (let round = 0; round < 2; round++) {
    if (usePier.getState().outcome) return poolEndOf(usePier.getState().outcome);
    if (!holdsTarget(usePier.getState(), target, pool)) return { kind: 'stopped', code: 'MOVED' };
    if (!reviewOf(connection.address, target, pool)) await usePier.getState().prepare(connection, target, null);
    if (!holdsTarget(usePier.getState(), target, pool)) return { kind: 'stopped', code: 'MOVED' };
    if (!reviewOf(connection.address, target, pool)) return { kind: 'stopped' };
    if (useWallet.getState().connection?.address !== connection.address) return { kind: 'stopped', code: 'MOVED' };
    await usePier.getState().confirm(connection, null);
    const after = usePier.getState();
    if (after.outcome) return poolEndOf(after.outcome);
    // Refused in the wallet or by the engine: nothing landed. Otherwise the Review was built afresh: sign that one.
    if (after.notice?.tone === 'error' || !after.reviewed) return { kind: 'stopped' };
  }
  return { kind: 'stopped' };
}

/** The network a pool of DLMM Pro builds and signs for: the engine's own list says it (devnet or mainnet). */
export const proChain = (): string => `solana:${proNetwork()}`;

/**
 * A pool of DLMM Pro's own flow, run to its end the way `runPool` runs Earn's: for the target pressed only,
 * its Review when it has none, then its one approval; a Review that aged is built again by the engine and signed once
 * more, never twice landed. The opening asks one transaction (`zap`), as the terminal's ticket does.
 */
async function runProPool(connection: Connection, press: ProPress, pool: string | null): Promise<PoolEnd> {
  const target = proTargetOf(press);
  const key = () => useProPier.getState().reviewed?.key ?? null;
  for (let round = 0; round < 2; round++) {
    if (useProPier.getState().outcome) return poolEndOf(useProPier.getState().outcome);
    if (!holdsProTarget(useProPier.getState(), press, pool)) return { kind: 'stopped', code: 'MOVED' };
    if (!proReviewKeyOf(key(), connection.address, press, pool)) await useProPier.getState().prepare(connection, target, null);
    if (!holdsProTarget(useProPier.getState(), press, pool)) return { kind: 'stopped', code: 'MOVED' };
    if (!proReviewKeyOf(key(), connection.address, press, pool)) return { kind: 'stopped' };
    if (useWallet.getState().connection?.address !== connection.address) return { kind: 'stopped', code: 'MOVED' };
    await useProPier.getState().confirm(connection, null);
    const after = useProPier.getState();
    if (after.outcome) return poolEndOf(after.outcome);
    if (after.notice?.tone === 'error' || !after.reviewed) return { kind: 'stopped' };
  }
  return { kind: 'stopped' };
}

/**
 * The private balance's store, as the flow takes it — for this wallet only: another wallet connected mid-flow stops the
 * next step before anything is signed (`WALLET_SWITCHED`), so no step signs with a wallet the flow did not start with.
 */
function pocketOf(owner: string): Deps['pocket'] {
  const last = () => usePrivate.getState().last?.signature ?? null;
  let switched = false;
  const same = () => {
    switched = usePrivate.getState().owner !== owner || useWallet.getState().connection?.address !== owner;
    return !switched;
  };
  return {
    phase: () => usePrivate.getState().phase,
    open: () => usePrivate.getState().unlock(),
    sol: () => {
      const held = usePrivate.getState().held;
      return held ? (held.find((h) => h.mint === RING_SOL)?.amount ?? 0n) : null;
    },
    giveBack: async (lamports) => (same() && (await usePrivate.getState().giveBack(lamports)) ? last() : null),
    hide: async (amount, mint) => (same() && (await usePrivate.getState().hide(amount, mint)) ? last() : null),
    failure: () => (switched ? 'WALLET_SWITCHED' : (usePrivate.getState().failure?.code ?? null)),
  };
}

/** How a flow's private balance steps are taken: as they are, or wrapped (deposits signed beside a step used first). */
export type PocketWrap = (pocket: Deps['pocket']) => Deps['pocket'];

function depsFor(owner: string, pool: () => Promise<PoolEnd>, on: (step: EarnStep) => void, wrap?: PocketWrap): Deps {
  const pocket = pocketOf(owner);
  return {
    pocket: wrap ? wrap(pocket) : pocket,
    pool,
    wallet: {
      snapshot: async (mints) => snapshotOf(await context(), owner, mints),
      takes: async (mint) => ringTakes(await context(), mint),
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    on,
  };
}

type State = Readonly<{
  flow: EarnFlow | null;
  /** The wallet the flow ran for: another wallet starts clean. */
  owner: string | null;
  /** The pool or the position the flow runs for. */
  on: string | null;
  step: EarnStep | null;
  end: EarnEnd | null;
}>;

type Actions = Readonly<{
  /** Into the open pool of `usePier` from the private balance. `walletSol` — the wallet's open SOL; `reserve` — the Zap's costs. */
  add: (connection: Connection, pool: string, ask: Readonly<{ lamports: bigint | null; walletSol: bigint | null; reserve: bigint }>) => Promise<void>;
  /** A position's fees, or the whole position, back into the private balance. */
  back: (connection: Connection, act: 'claim' | 'exit', position: PositionView) => Promise<void>;
  /** Into the open pier of `useProPier` (DLMM Pro) from the private balance, the same way as `add`. */
  addPro: (connection: Connection, pier: string, ask: Readonly<{ lamports: bigint | null; walletSol: bigint | null; reserve: bigint }>) => Promise<void>;
  /** A Pro position's fees (`collect`), the whole of it (`leave`) or its deposit (`close`) back into the private balance. */
  backPro: (connection: Connection, act: 'collect' | 'leave' | 'close', boat: ProBoat, pier: Pick<ProPier, 'x' | 'y'>) => Promise<void>;
  /**
   * Any step that brings money back to the wallet (a grid's «Stop», a creator's «Take»), its arrivals back
   * into the private balance: `on` — what the screen keys it by, `mints` — the coins to read, `chain` — the step's
   * network, `step` — the step itself, `wrap` — the private balance's steps as the step's deposits signed beside it use
   * them. Whether the step ran — false when it never started (the private balance not open, the wallet not read).
   */
  backVia: (connection: Connection, on: string, mints: readonly string[], chain: string, step: () => Promise<PoolEnd>, wrap?: PocketWrap, firstReadMs?: number) => Promise<boolean>;
  /** What a break left on the wallet, back into the private balance. */
  again: (connection: Connection) => Promise<void>;
  clear: () => void;
}>;

/** The coins a break left on the wallet, from the end that says so. */
export function leftOnWallet(end: EarnEnd | null): readonly Coin[] {
  return end?.kind === 'wallet' ? end.onWallet : [];
}

/** Whether an end offers «Back to private balance»: a break, a pool not answered or landed in part, a step unseen. */
export function offersAgain(end: EarnEnd | null): boolean {
  return againOf(end) !== null;
}

export const usePrivateEarn = create<State & Actions>((set, get) => {
  const running = () => get().step !== null;
  const onStep = (step: EarnStep) => set({ step });
  /** One flow at a time, the Earn ticket held still from its first step to its last. */
  const run = async (start: Partial<State>, go: () => Promise<EarnEnd | null>) => {
    if (running()) return;
    holdForPrivateFlow(true);
    set({ ...start, step: start.step ?? 'open' });
    try {
      const end = await go();
      if (end) set({ end });
    } finally {
      holdForPrivateFlow(false);
      set({ step: null });
    }
  };
  /** An add into a pool of either kind from the private balance: `chain` — the pool's network, `pool` — its own run. */
  const addVia = (connection: Connection, pool: string, ask: Readonly<{ lamports: bigint | null; walletSol: bigint | null; reserve: bigint }>, chain: string, runIt: () => Promise<PoolEnd>) => {
    const st = get();
    const last = st.owner === connection.address && st.on === pool && st.flow === 'add' ? st.end : null;
    // An unfinished last try — a break, a pool not answered, a step unseen: what it took out is read on the wallet first.
    const before = last && last.kind !== 'done' && last.floor && last.taken ? { floor: last.floor, taken: last.taken } : undefined;
    return run({ flow: 'add', owner: connection.address, on: pool, end: last }, async () => {
      const end = await addFromPrivate(depsFor(connection.address, runIt, onStep), { ...ask, poolChain: chain, ringChain: PRIVATE_CHAIN, before });
      // A refusal of the second press before anything moved keeps the first one's end in front, with its way back.
      return end.kind === 'nothing' && end.code !== 'UNSURE' && last && againOf(last) ? last : end;
    });
  };
  return {
    flow: null,
    owner: null,
    on: null,
    step: null,
    end: null,

    add: (connection, pool, ask) => addVia(connection, pool, ask, POOL_CHAIN, () => runPool(connection, { kind: 'add' }, pool)),

    back: (connection, act, position) =>
      run({ flow: act, owner: connection.address, on: position.address, end: null }, () =>
        backToPrivate(depsFor(connection.address, () => runPool(connection, { kind: act, position }, null), onStep), { flow: act, mints: walletMints(position.x.mint, position.y.mint), poolChain: POOL_CHAIN, ringChain: PRIVATE_CHAIN }),
      ),

    addPro: (connection, pier, ask) => addVia(connection, pier, ask, proChain(), () => runProPool(connection, { kind: 'open' }, pier)),

    backVia: async (connection, on, mints, chain, step, wrap, firstReadMs) => {
      let ran = false;
      const once = async () => {
        ran = true;
        return step();
      };
      const deps = depsFor(connection.address, once, onStep, wrap);
      // The wallet as it was before the step, read within its deadline: a read that does not come lets the step go alone.
      let first = firstReadMs !== undefined;
      const snapshot = deps.wallet.snapshot;
      const bounded: Deps = {
        ...deps,
        wallet: {
          ...deps.wallet,
          snapshot: async (asked) => {
            if (!first) return snapshot(asked);
            first = false;
            const read = await Promise.race([snapshot(asked).catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), firstReadMs))]);
            if (!read) throw new Error('READ');
            return read;
          },
        },
      };
      try {
        await run({ flow: 'exit', owner: connection.address, on, end: null }, () => backToPrivate(bounded, { flow: 'exit', mints, poolChain: chain, ringChain: PRIVATE_CHAIN }));
      } catch {
        // A break after the step started leaves the end as it was set; before it, the caller runs the step alone.
      }
      return ran;
    },

    backPro: (connection, act, boat, pier) => {
      const flow = act === 'collect' ? 'claim' : 'exit';
      const press = { kind: act, nftMint: boat.nftMint } as const;
      return run({ flow, owner: connection.address, on: boat.nftMint, end: null }, () =>
        backToPrivate(depsFor(connection.address, () => runProPool(connection, press, null), onStep), { flow, mints: proMints(pier, boat), poolChain: proChain(), ringChain: PRIVATE_CHAIN }),
      );
    },

    again: (connection) => {
      const st = get();
      const end = st.end;
      const way = againOf(end);
      if (!end || !way || st.owner !== connection.address) return Promise.resolve();
      return run({ step: 'back' }, async () => {
        const kept = await hideAgain(depsFor(connection.address, async () => ({ kind: 'stopped' }), onStep), way, way.cap);
        const pool = end.kind === 'wallet' ? end.pool : [];
        const hidden = [...(end.kind === 'wallet' ? end.hidden : []), ...kept.hidden];
        // An add's SOL that went back in is no longer out: the next press reads only what is still on the wallet.
        const back = kept.hidden.filter((h) => h.mint === 'SOL').reduce((sum, h) => sum + h.amount, 0n);
        const taken = end.taken && end.taken > back ? end.taken - back : 0n;
        const base = { flow: end.flow, floor: way.floor, mints: way.mints, out: end.kind === 'nothing' ? null : end.out, pool, hidden, stays: kept.stays, taken };
        return kept.onWallet.length || kept.unread ? { ...base, kind: 'wallet', onWallet: kept.onWallet, unread: kept.unread } : { ...base, kind: 'done' };
      });
    },

    clear: () => {
      if (!running()) set({ flow: null, owner: null, on: null, step: null, end: null });
    },
  };
});

// Another wallet starts clean: what one wallet's flow left is never offered to the next.
if (typeof window !== 'undefined') {
  useWallet.subscribe((st) => {
    const owner = st.connection?.address ?? null;
    const held = usePrivateEarn.getState().owner;
    if (held && held !== owner) usePrivateEarn.getState().clear();
  });
}

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') Object.assign(window, { __privateEarn: usePrivateEarn });

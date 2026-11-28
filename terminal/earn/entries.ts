'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { proofCanAct, revalidateWalletFact, walletFact } from '../../lib/account/wallet-proof-store.client.ts';
import { readEntriesAnswer, type DlmmEntryRow, type ProEntryRow } from '../../lib/earn/entries.ts';
import { isProLedger, type ProLedger } from '../../lib/portfolio/pool-result.ts';
import type { PositionEntry } from '../../lib/liquidity/catalog/track.ts';
import { entriesToHand, handOnce, NO_ENGINE_ENTRIES, type EngineEntries } from './entry-pick.ts';

export { poolEntryFor, proEntryFor, type EngineEntries } from './entry-pick.ts';

/**
 * What went into the wallet's pool positions, as the engine reads it from the chain
 * (`/api/city/earn/entries`, `lib/earn/entries.server.ts`): the same figure on every device, and for a position opened
 * anywhere. The device's own entry (`./ledger.ts`, `city/lib/earn/device.ts`) stays the spare: it answers while the
 * engine has not, or where the engine's read says nothing.
 *
 * Where the engine knows nothing of a position this device kept an entry for — or keeps this device's earlier word on
 * it, and the entry here moved since — and the browser already holds the wallet's proof, the device's entry
 * is handed to the engine — never with a new signature asked for: no proof, no write. Nothing here signs or sends a
 * transaction.
 */

/** How long an answer stands before the same positions are asked again. */
const AGAIN_MS = 120_000;
const READ_MS = 25_000;

type Kept = { owner: string; pro: Map<string, ProEntryRow>; dlmm: Map<string, DlmmEntryRow>; asked: string; at: number };
let kept: Kept | null = null;
let inflight: string | null = null;
let version = 0;
const listeners = new Set<() => void>();
const told = () => {
  version += 1;
  for (const listen of listeners) listen();
};
const subscribe = (listen: () => void) => {
  listeners.add(listen);
  return () => listeners.delete(listen);
};

/** The engine's entries of a wallet's positions, as last read; empty before the first answer. */
export function engineEntriesOf(owner: string | null): EngineEntries {
  return owner && kept?.owner === owner ? kept : NO_ENGINE_ENTRIES;
}

/** The store's turn: a screen reads `engineEntriesOf` again when it changes. */
export const useEngineTurn = (): number => useSyncExternalStore(subscribe, () => version, () => 0);

export type EntryAsk = Readonly<{ pro: readonly Readonly<{ nftMint: string; pool: string }>[]; dlmm: readonly string[] }>;

const askKey = (ask: EntryAsk) => `${ask.pro.map((item) => `${item.nftMint}:${item.pool}`).sort().join(',')}|${[...ask.dlmm].sort().join(',')}`;

/** Asks the engine for these positions' entries; `fresh` — the person just acted, so the chain is read past the kept answer. */
export async function readEngineEntries(owner: string, ask: EntryAsk, fresh = false, track = true): Promise<void> {
  const pro = ask.pro.slice(0, 24);
  const dlmm = ask.dlmm.slice(0, 24);
  if (!pro.length && !dlmm.length) return;
  const key = `${owner}|${askKey({ pro, dlmm })}|${fresh ? 'fresh' : ''}`;
  if (inflight === key) return;
  inflight = key;
  try {
    const query = new URLSearchParams();
    if (pro.length) query.set('pro', pro.map((item) => `${item.nftMint}:${item.pool}`).join(','));
    if (dlmm.length) query.set('dlmm', dlmm.join(','));
    query.set('owner', owner);
    if (fresh) query.set('fresh', '1');
    const response = await fetch(`/api/city/earn/entries?${query.toString()}`, { cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(READ_MS) });
    if (!response.ok) return;
    const answer = readEntriesAnswer(await response.json().catch(() => null), isProLedger);
    if (!answer) return;
    const same = kept?.owner === owner ? kept : null;
    kept = {
      owner,
      pro: new Map([...(same?.pro ?? []), ...answer.pro.map((row) => [row.nftMint, row] as const)]),
      dlmm: new Map([...(same?.dlmm ?? []), ...answer.dlmm.map((row) => [row.position, row] as const)]),
      asked: track || !same ? askKey(ask) : same.asked,
      at: Date.now(),
    };
    told();
  } catch {
    // The engine did not answer: the device's own entries answer, as before.
  } finally {
    if (inflight === key) inflight = null;
  }
}

let lastAsk: Readonly<{ owner: string; ask: EntryAsk }> | null = null;

/** After the person acted on a position: the positions on screen are asked again, past the engine's kept answer. */
export function refreshEngineEntries(owner: string): void {
  if (lastAsk?.owner === owner) void readEngineEntries(owner, lastAsk.ask, true);
}

/**
 * Keeps the engine's entries of the positions on screen: asked once the positions are read, again when they change, and
 * again after a while. `ask` is the screen's own list; nothing is asked without a wallet.
 */
export function useEngineEntries(owner: string | null, ask: EntryAsk): number {
  const key = askKey(ask);
  useEffect(() => {
    if (!owner || key === '|') return;
    lastAsk = { owner, ask };
    const fresh = kept?.owner === owner && kept.asked === key && Date.now() - kept.at < AGAIN_MS;
    if (!fresh) void readEngineEntries(owner, ask);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void readEngineEntries(owner, ask);
    }, AGAIN_MS);
    return () => clearInterval(timer);
    // `ask` is read through its key: the same positions are one ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, key]);
  return useEngineTurn();
}

/* ── the device's entries, handed to the engine ──────────────────────────────────────────────────────────────────── */

const handed = new Set<string>();

/**
 * The device's entries of the positions the engine answered `unknown` for — and of those whose entry the engine keeps
 * from this device's word but which moved here since — written to the engine by the
 * wallet's proof the browser already holds; each entry once a page until its figures change; never a signature asked
 * for. A position the wallet does not hold on the chain the engine drops itself.
 */
export async function handDeviceEntries(owner: string, engine: EngineEntries, proLedgers: ReadonlyMap<string, ProLedger>, poolEntries: ReadonlyMap<string, PositionEntry>): Promise<void> {
  const { pro, dlmm, keys } = entriesToHand(owner, engine, proLedgers, poolEntries, handed);
  if (!pro.length && !dlmm.length) return;
  // Not written (no proof, the engine busy, no network): the device keeps answering for itself, and hands them next turn.
  const taken = await handOnce(keys, handed, async () => {
    const fact = walletFact().status === 'known' ? walletFact() : await revalidateWalletFact();
    if (!proofCanAct(fact, owner)) return false;
    const response = await fetch('/api/city/earn/entries', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', cache: 'no-store', body: JSON.stringify({ owner, pro, dlmm }) });
    return response.ok;
  });
  if (!taken) return;
  const ask: EntryAsk = { pro: pro.map((ledger) => ({ nftMint: ledger.nftMint, pool: ledger.pool })), dlmm: dlmm.map((item) => item.position) };
  await readEngineEntries(owner, ask, false, false).catch(() => undefined);
}

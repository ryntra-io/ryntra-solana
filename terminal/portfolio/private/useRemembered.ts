'use client';

import { useEffect, useState } from 'react';
import { PRIVATE_NET } from '@/lib/privacy/network';
import { seal, unseal } from '@/lib/privacy/vault.client';

/**
 * What the private balance remembers of a coin it hid: its name and decimals, as the wallet read them at the
 * moment of «Hide». A coin hidden in full no longer stands in the wallet's read; the screen still names it and reads its
 * amount. Kept in the browser's sealed vault, like the keys — nothing about the private balance goes to another route.
 */
export type Remembered = Readonly<{ symbol: string | null; decimals: number }>;

const MOST = 64;
const idOf = (owner: string) => `coins:${PRIVATE_NET}:${owner}`;
const memory = new Map<string, Record<string, Remembered>>();

/** Keeps a hidden coin's name and decimals for this wallet; the oldest beyond the bound is let go. */
export async function rememberCoin(owner: string, mint: string, coin: Remembered): Promise<void> {
  if (!Number.isInteger(coin.decimals) || coin.decimals < 0 || coin.decimals > 18) return;
  const had = memory.get(owner) ?? (await unseal<Record<string, Remembered>>(idOf(owner))) ?? {};
  const next = Object.fromEntries([...Object.entries(had).filter(([m]) => m !== mint), [mint, { symbol: coin.symbol, decimals: coin.decimals }]].slice(-MOST));
  memory.set(owner, next);
  await seal(idOf(owner), next);
}

/** What this wallet's private balance remembers of its coins; empty until read. */
export function useRemembered(owner: string | null): (mint: string) => Remembered | null {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!owner || memory.has(owner)) return;
    let live = true;
    void unseal<Record<string, Remembered>>(idOf(owner))
      .then((kept) => {
        if (!memory.has(owner)) memory.set(owner, kept ?? {});
      })
      .catch(() => undefined)
      .then(() => {
        if (live) setTick((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, [owner]);
  return (mint) => (owner ? (memory.get(owner)?.[mint] ?? null) : null);
}
